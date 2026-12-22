/**
 * common/GazeLibrary.ts —— 图案资料库（眼睛停留时长）的纯逻辑真值源
 *
 *  需求（2026-12-17）：
 *    ① 为软件里的图案 / 画面建立可持久化的资料库，每条记录：标识、名称或路径、
 *       累计眼睛停留时长、最近更新时间；
 *    ② 用户视线停留在某个画面时自动累计停留时长，离开时保存；
 *    ③ 资料库存放在软件的资料夹内，支持新增、查询、更新和基础管理；
 *    ④ 处理资料夹不存在、读写失败、重复记录等异常。
 *
 *  本模块只做「纯数值 / 字符串 / 状态机」判定：零 SDK 依赖、零文件 IO、零 await、
 *  零异常、零定时器，可被 Node 以 --experimental-strip-types 直接加载做回归。
 *  文件落盘（建目录 / 原子替换 / 读失败兜底）在 services/GazeLibraryStore.ts。
 *
 *  ⚠️ 本机（HarmonyOS / OpenHarmony，见 HANDOFF 第 3 节）SDK 26 没有眼动 / 视线 API
 *  （OpenHarmony 573 个 ets/api 与 HMS 全集里没有 gaze / eyeTracking；CoreVisionKit
 *  只有人脸 / 文字 / 目标检测 / 主体分割 / 超分）。所以「视线停留」的采集口径是：
 *    · 预览区当前显示的那张画面 = 视线目标（页面前台且图片已上屏）；
 *    · 时长 = 停留在该画面上的可见时长（1s 心跳累加，单次心跳上限封顶防休眠暴涨）；
 *    · 长时间无任何输入（空闲）不计「眼睛停留」—— 人走了屏幕还亮着；
 *    · 真实眼动传感器接入后，只需把 feedPause 的入参从「是否活跃」换成「注视是否落在画面上」，
 *      其余（累计、离开保存、持久化、管理）完全复用。
 */

// ================================================================== 常量
/** 资料库文件在应用资料夹内的文件名。 */
export const GAZE_LIB_FILE: string = 'gaze-library.json';
/** 格式版本：写入时带 version，读取时宽松兼容（缺省按 1 处理）。 */
export const GAZE_LIB_VERSION: number = 1;
/** 资料夹名：应用 filesDir 下的子目录（「软件的资料夹」）。
 *  ⚠️ 故意叫 `library`（不带 gaze 字样）：它是功能需求里的「资料夹」—— 放在
 *  应用沙箱里，用户可通过文件管理看到（应用私有目录下的 library/）。 */
export const GAZE_LIB_DIR: string = 'library';
/** 累计停留 1 秒的心跳步长（ms）。 */
export const GAZE_TICK_MS: number = 1000;
/** 单次心跳最多计入的时长（ms）：应用被挂起 / 定时器迟到时，只按这个上限记，
 *  避免「挂着一下午再回来」被一次性记成几小时「眼睛停留」。 */
export const GAZE_TICK_CAP_MS: number = 3000;
/** 无任何输入超过该时长（ms）视为「人不在」：这段不计入眼睛停留。
 *  与项目既有空闲口径（DirCount 的 DC_IDLE_MS = 1500）方向一致但更宽，
 *  因为看图时用户常长时间盯着画面不动鼠标 —— 10s 内没动作仍算在看。 */
export const GAZE_IDLE_MS: number = 10000;
/** 单次停留事件的最长计入（ms）：超过 1 小时视为异常（时钟跳变 / 休眠），截断。 */
export const GAZE_SESSION_CAP_MS: number = 3600000;
/** 单条记录累计停留的绝对上限（ms）= 24 小时。
 *  累计停留是「实际盯着画面的时间」，物理上不可能超过一天；用于清洗历史脏数据
 *  （旧版合并式写盘把全库累计反复相加，能涨到几千小时）。 */
export const GAZE_DWELL_MAX_MS: number = 86400000;
/** 记录条数上限：超出时淘汰「最近更新最早」的那条（基础管理，防文件无限涨）。 */
export const GAZE_MAX_RECORDS: number = 5000;
/** 单个文件名的展示长度上限（超长 Uri 只留尾部，避免列表被撑爆）。 */
export const GAZE_NAME_MAX: number = 80;

/** 结果码：调用方 / 测试 / 诊断串共用。数字比字符串好比对。 */
export const GR_OK: number = 0;          // 成功
export const GR_EMPTY_ID: number = -1;   // 空标识 → 拒绝（不建垃圾记录）
export const GR_BAD_MS: number = -2;     // 时长非法（负数 / NaN / 0）→ 拒绝
export const GR_NOT_FOUND: number = -3;  // 查询 / 更新 / 删除的目标不存在
export const GR_OVERFLOW: number = -4;   // 触到条数上限
export const GR_BAD_JSON: number = -5;   // 文件内容不是合法 JSON / 结构不对
export const GR_NO_DIR: number = -6;     // 资料夹不存在且建不起来
export const GR_IO_FAIL: number = -7;    // 读写失败
export const GR_DUP_ID: number = -8;     // （保留）重复标识（merge 时会自动合并，不返回此码）

// ================================================================== 诊断
/** 一次 UI 显示的「查看面板」快照（Index 的 @State 直接吃，纯数据）。 */
export interface GazePanelSnapshot {
  /** 面板是否打开。 */
  on: boolean;
  /** 摘要行（共 N 条 · 累计 X · 最近 Y）。 */
  summary: string;
  /** 展示行（名称 · 累计 · 最近更新），最多留 GAZE_PANEL_MAX 条。 */
  lines: Array<string>;
  /** 每条展示行对应的记录标识（行内「删除」按钮用）。 */
  ids: Array<string>;
  /** 面板过期提示（如读取失败 / 损坏），无则空串。 */
  warning: string;
}

/** 查看面板最多显示多少条（基础管理：展示前 N 条 + 清空全部）。 */
export const GAZE_PANEL_MAX: number = 200;

/** 生成查看面板快照（排序 + 截断 + 摘要 + 警告行）。 */
export function buildPanelOf(records: Array<GazeRecord>, mode: string,
  warning: string): GazePanelSnapshot {
  const sorted: Array<GazeRecord> = sortLibrary(records, mode);
  const lines: Array<string> = [];
  const ids: Array<string> = [];
  const n: number = Math.min(sorted.length, GAZE_PANEL_MAX);
  for (let i = 0; i < n; i++) {
    lines.push(recordLineOf(sorted[i]));
    ids.push(sorted[i].id);
  }
  return {
    on: true,
    summary: statsLineOf(statsOf(records)),
    lines: lines,
    ids: ids,
    warning: warning.length > 0 ? warning : ''
  };
}

/** 查看面板附加行：被截断时提示「仅显示前 N 条」。 */
export function panelTruncHintOf(total: number): string {
  if (total > GAZE_PANEL_MAX) {
    return '仅显示前 ' + GAZE_PANEL_MAX + ' 条（共 ' + total + ' 条）';
  }
  return '';
}

/** 状态栏摘要（查看 / 保存后的统一反馈）。 */
export function panelStatusOf(records: Array<GazeRecord>, savedOk: boolean): string {
  const st: GazeStats = statsOf(records);
  return libraryStatusOf(st.count, st.totalMs, savedOk);
}

/** 排序模式（查看面板用）。 */
export const GS_BY_TIME: string = 'time';   // 累计停留降序（默认：看最久的排最前）
export const GS_BY_RECENT: string = 'recent'; // 最近更新降序
export const GS_BY_NAME: string = 'name';   // 名称升序（本地化无关的稳定序）

// ================================================================== 记录类型
/** 资料库中的一条记录（纯数据，字段全部可序列化）。 */
export interface GazeRecord {
  /** 标识：稳定域名（见 gazeIdOf），不随显示形态变化。 */
  id: string;
  /** 图案名称（文件名，不含目录）。 */
  name: string;
  /** 图案路径（完整 Uri / 路径 —— 需求口径的「名称或路径」两者都存）。 */
  path: string;
  /** 累计眼睛停留时长（ms）。 */
  dwellMs: number;
  /** 最近更新时间（ms，Unix 纪元）。 */
  updatedAt: number;
  /** 首次入库时间（ms）。 */
  createdAt: number;
  /** 累计有效停留次数（一次「进来 → 离开」算一次）。 */
  views: number;
}

/** 落盘文件结构。 */
export interface GazeLibraryFile {
  version: number;
  /** 最近一次保存的时间（ms）。 */
  savedAt: number;
  /** 记录（保持插入 / 更新顺序由 sortLibrary 决定，文件里按 updatedAt 降序）。 */
  records: Array<GazeRecord>;
}

/** 一次停留会话（纯状态机）：enter → 多次 add → leave 得出本次有效时长。 */
export interface GazeSession {
  /** 是否在会话中。 */
  on: boolean;
  /** 正在停留的画面标识（空串 = 没有）。 */
  id: string;
  /** 已累计的本次时长（ms）。 */
  accumulatedMs: number;
  /** 每次 add 累计到的上限（ms）。 */
  capMs: number;
}

/** 时钟注入：测试与真机共用，默认 Date.now。 */
export type GazeClock = () => number;

// ================================================================== 标识
/**
 * 把图案的 uri / 路径归成稳定标识。
 *  - 纯函数；同一张图的不同书写形态（尾斜杠、file:// 前缀、大小写？不折叠 ——
 *    路径大小写敏感，折叠会把两个不同文件并成一条）归为一处；
 *  - 名字用尾部文件名（去掉 query / 编码不还原，避免与真实路径不一致）。
 */
export function gazeIdOf(uri: string): string {
  if (typeof uri !== 'string') {
    return '';
  }
  let s: string = uri.trim();
  if (s.length === 0) {
    return '';
  }
  // 去掉尾部斜杠（目录型 path 的尾巴），保留根 `/`。
  while (s.length > 1 && s.charAt(s.length - 1) === '/') {
    s = s.substring(0, s.length - 1);
  }
  return 'gz:' + s;
}

/** 从 uri / 路径取展示名：优先文件名；空串 / 纯目录时退回整串尾部。 */
export function gazeNameOf(uri: string): string {
  if (typeof uri !== 'string') {
    return '';
  }
  let s: string = uri.trim();
  if (s.length === 0) {
    return '';
  }
  // 去掉 query（file://a/b.jpg?x=1）后再取尾段。
  const q: number = s.indexOf('?');
  if (q >= 0) {
    s = s.substring(0, q);
  }
  while (s.length > 1 && s.charAt(s.length - 1) === '/') {
    s = s.substring(0, s.length - 1);
  }
  const slash: number = s.lastIndexOf('/');
  const tail: string = slash >= 0 ? s.substring(slash + 1) : s;
  if (tail.length === 0) {
    return clipText(s, GAZE_NAME_MAX);
  }
  return clipText(tail, GAZE_NAME_MAX);
}

/** 截断展示文本：超出上限只留尾部（文件名尾段信息量最大）。 */
export function clipText(s: string, max: number): string {
  if (typeof s !== 'string') {
    return '';
  }
  if (max <= 0) {
    return '';
  }
  if (s.length <= max) {
    return s;
  }
  return '…' + s.substring(s.length - max + 1);
}

// ================================================================== 创建 / 校验
/** 造一条新记录（时长 0，时间 = now）。 */
export function makeGazeRecord(uri: string, now: number): GazeRecord {
  return {
    id: gazeIdOf(uri),
    name: gazeNameOf(uri),
    path: typeof uri === 'string' ? uri : '',
    dwellMs: 0,
    updatedAt: now,
    createdAt: now,
    views: 0
  };
}

/** 时长是否可计入：有限正数。 */
export function validDwellOf(ms: number): boolean {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0;
}

/**
 * 把读到的 / 累加出的 dwellMs 夹回「物理上可能的范围」（R309 清洗脏值的核心）。
 *
 *  分两级处理，避免误伤合法数据：
 *   ① 值在绝对上限内（≤24h）→ **原样返回**。刚创建、只停留过一次的记录
 *      createdAt === updatedAt（跨度 0），按跨度夹会把合法时长夹没；
 *   ② 值明显超出物理可能（>24h，即旧版脏数据）→ 按「记录存在跨度 +
 *      GAZE_TICK_CAP_MS 容差」压回，时间戳也脏时退到绝对上限。
 *
 *  非法值（NaN / Infinity / 负数 / 字符串 / undefined）一律 0，绝不把脏数据带进展示。
 */
export function clampDwellOf(raw: number, createdAt: number, updatedAt: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return 0;
  }
  const v: number = Math.floor(raw);
  if (v <= GAZE_DWELL_MAX_MS) {
    return v;
  }
  let cap: number = GAZE_DWELL_MAX_MS;
  const spanOk: boolean = typeof createdAt === 'number' && typeof updatedAt === 'number' &&
    Number.isFinite(createdAt) && Number.isFinite(updatedAt) &&
    createdAt > 0 && updatedAt >= createdAt;
  if (spanOk) {
    const span: number = Math.floor(updatedAt - createdAt) + GAZE_TICK_CAP_MS;
    if (span < cap) {
      cap = span;
    }
  }
  return cap;
}

/** 把任意值夹成合法记录（坏字段给安全默认值，绝不抛）。 */
export function normalizeRecord(raw: Object | null | undefined, now: number): GazeRecord | undefined {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return undefined;
  }
  const o: Record<string, Object> = raw as Record<string, Object>;
  const idRaw: Object | undefined = o.id;
  const pathRaw: Object | undefined = o.path;
  const id: string = typeof idRaw === 'string' ? idRaw : '';
  const path: string = typeof pathRaw === 'string' ? pathRaw : '';
  // 标识缺失但有路径：用路径现算；两者都没有 ⇒ 不是记录。
  const finalId: string = id.length > 0 ? id : gazeIdOf(path);
  if (finalId.length === 0) {
    return undefined;
  }
  const nameRaw: Object | undefined = o.name;
  const name: string = typeof nameRaw === 'string' && nameRaw.length > 0
    ? nameRaw : gazeNameOf(path);
  const dwellRaw: Object | undefined = o.dwellMs;
  const upRaw: Object | undefined = o.updatedAt;
  const updatedAt: number = typeof upRaw === 'number' && Number.isFinite(upRaw) && upRaw > 0
    ? Math.floor(upRaw) : now;
  const crRaw: Object | undefined = o.createdAt;
  const createdAt: number = typeof crRaw === 'number' && Number.isFinite(crRaw) && crRaw > 0
    ? Math.floor(crRaw) : updatedAt;
  // R309：读盘 / 解析的唯一入口统一夹取，把旧版「合并写盘」留下的几千小时脏值压回合理范围。
  const dwellNum: number = typeof dwellRaw === 'number' ? dwellRaw : 0;
  const dwellMs: number = clampDwellOf(dwellNum, createdAt, updatedAt);
  const vRaw: Object | undefined = o.views;
  const views: number = typeof vRaw === 'number' && Number.isFinite(vRaw) && vRaw > 0
    ? Math.floor(vRaw) : 0;
  return {
    id: finalId,
    name: clipText(name, GAZE_NAME_MAX),
    path: path,
    dwellMs: dwellMs,
    updatedAt: updatedAt,
    createdAt: createdAt,
    views: views
  };
}

// ================================================================== 序列化 / 解析
/** 把库序列化成文件文本。records 先按更新时间降序（稳定：相等按 id 升序）。 */
export function serializeLibrary(records: Array<GazeRecord>, now: number): string {
  const sorted: Array<GazeRecord> = sortLibrary(records, GS_BY_RECENT);
  const file: GazeLibraryFile = {
    version: GAZE_LIB_VERSION,
    savedAt: now,
    records: sorted
  };
  return JSON.stringify(file);
}

/**
 * 解析文件文本。**任何坏输入都降级为空库**（绝不抛、绝不崩）：
 *  - 空串 / 非 JSON / 顶层不是对象 → 空库；
 *  - records 不是数组 → 空库；单条坏记录 → 跳过（其余照留）；
 *  - 重复 id → 合并（停留相加、取更新的时间、views 相加）。
 */
export function parseLibrary(text: string, now: number): Array<GazeRecord> {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return [];
  }
  let parsed: Object | null = null;
  try {
    parsed = JSON.parse(text) as Object;
  } catch (e) {
    return [];
  }
  if (parsed === null || parsed === undefined || typeof parsed !== 'object') {
    return [];
  }
  const root: Record<string, Object> = parsed as Record<string, Object>;
  const arrRaw: Object | undefined = root.records;
  if (arrRaw === undefined || arrRaw === null || !Array.isArray(arrRaw)) {
    return [];
  }
  const arr: Array<Object> = arrRaw as Array<Object>;
  const out: Array<GazeRecord> = [];
  for (let i = 0; i < arr.length; i++) {
    const rec: GazeRecord | undefined = normalizeRecord(arr[i], now);
    if (rec !== undefined) {
      mergeInto(out, rec);
    }
  }
  return out;
}

/** 把 rec 并入 out 中同 id 的记录（重复记录处理）；没有就追加。 */
export function mergeInto(out: Array<GazeRecord>, rec: GazeRecord): void {
  const idx: number = findIndexById(out, rec.id);
  if (idx < 0) {
    out.push(rec);
    return;
  }
  const cur: GazeRecord = out[idx];
  const createdAt: number = Math.min(cur.createdAt, rec.createdAt);
  const updatedAt: number = Math.max(cur.updatedAt, rec.updatedAt);
  // R309：合并重复记录后同样夹取，避免「同 id 多条脏记录相加」再次撑出几千小时。
  cur.dwellMs = clampDwellOf(cur.dwellMs + rec.dwellMs, createdAt, updatedAt);
  cur.views = cur.views + rec.views;
  cur.updatedAt = updatedAt;
  cur.createdAt = createdAt;
  if (cur.name.length === 0) {
    cur.name = rec.name;
  }
  if (cur.path.length === 0) {
    cur.path = rec.path;
  }
}

// ================================================================== 查询
/** 按标识找下标；找不到 -1。 */
export function findIndexById(records: Array<GazeRecord>, id: string): number {
  if (typeof id !== 'string' || id.length === 0) {
    return -1;
  }
  for (let i = 0; i < records.length; i++) {
    if (records[i].id === id) {
      return i;
    }
  }
  return -1;
}

/** 按标识查记录。 */
export function findRecordById(records: Array<GazeRecord>, id: string): GazeRecord | undefined {
  const i: number = findIndexById(records, id);
  return i >= 0 ? records[i] : undefined;
}

/** 按 uri / 路径查记录。 */
export function findRecordByUri(records: Array<GazeRecord>, uri: string): GazeRecord | undefined {
  return findRecordById(records, gazeIdOf(uri));
}

/** 排序（返回新数组，不改入参）。 */
export function sortLibrary(records: Array<GazeRecord>, mode: string): Array<GazeRecord> {
  const out: Array<GazeRecord> = records.slice();
  out.sort((a: GazeRecord, b: GazeRecord): number => {
    if (mode === GS_BY_NAME) {
      if (a.name < b.name) {
        return -1;
      }
      if (a.name > b.name) {
        return 1;
      }
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }
    if (mode === GS_BY_RECENT) {
      if (b.updatedAt !== a.updatedAt) {
        return b.updatedAt - a.updatedAt;
      }
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    }
    // 默认：累计停留降序。
    if (b.dwellMs !== a.dwellMs) {
      return b.dwellMs - a.dwellMs;
    }
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
  });
  return out;
}

/** 统计：总记录数 / 总停留（ms）/ 最近一次更新（ms，空库 0）。 */
export interface GazeStats {
  count: number;
  totalMs: number;
  lastAt: number;
}

export function statsOf(records: Array<GazeRecord>): GazeStats {
  let total: number = 0;
  let last: number = 0;
  for (let i = 0; i < records.length; i++) {
    // R309：只累加有限正数；NaN / Infinity / 负数 / 字符串一律跳过，绝不污染摘要。
    const d: number = records[i].dwellMs;
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
      total += d;
    }
    const up: number = records[i].updatedAt;
    if (typeof up === 'number' && Number.isFinite(up) && up > last) {
      last = up;
    }
  }
  return { count: records.length, totalMs: total, lastAt: last };
}

// ================================================================== 新增 / 更新 / 删除
/** 新增或合并：同标识（重复记录）→ 累加停留 + 刷新时间；新标识 → 追加。 */
export function addRecord(records: Array<GazeRecord>, uri: string, dwellMs: number,
  now: number): number {
  const id: string = gazeIdOf(uri);
  if (id.length === 0) {
    return GR_EMPTY_ID;
  }
  if (!validDwellOf(dwellMs)) {
    return GR_BAD_MS;
  }
  const idx: number = findIndexById(records, id);
  if (idx >= 0) {
    const r: GazeRecord = records[idx];
    r.updatedAt = Math.max(r.updatedAt, now);
    // R309：单次增量也要夹（正常增量远小于上界，只防异常值把记录撑爆）。
    r.dwellMs = clampDwellOf(r.dwellMs + Math.floor(dwellMs), r.createdAt, r.updatedAt);
    r.views += 1;
    if (r.name.length === 0) {
      r.name = gazeNameOf(uri);
    }
    if (r.path.length === 0) {
      r.path = uri;
    }
    return GR_OK;
  }
  if (records.length >= GAZE_MAX_RECORDS) {
    // 满了：淘汰最近更新最早的那条（基础管理的容量策略）。
    evictOldest(records);
  }
  const rec: GazeRecord = makeGazeRecord(uri, now);
  // 新记录 createdAt === updatedAt（跨度 0），不能走跨度夹取；单次增量本身已被
  // GAZE_SESSION_CAP_MS 限住，这里只兜绝对上限。
  rec.dwellMs = Math.min(Math.floor(dwellMs), GAZE_DWELL_MAX_MS);
  rec.views = 1;
  records.push(rec);
  return GR_OK;
}

/** 淘汰最近更新最早的一条（空库无操作）。 */
export function evictOldest(records: Array<GazeRecord>): boolean {
  if (records.length === 0) {
    return false;
  }
  let minI: number = 0;
  for (let i = 1; i < records.length; i++) {
    if (records[i].updatedAt < records[minI].updatedAt) {
      minI = i;
    }
  }
  records.splice(minI, 1);
  return true;
}

/** 更新记录的可变字段（改名 / 改路径 / 手动累计）。id 不可改（它是身份）。 */
export function updateRecord(records: Array<GazeRecord>, id: string,
  patch: GazeRecordPatch, now: number): number {
  const idx: number = findIndexById(records, id);
  if (idx < 0) {
    return GR_NOT_FOUND;
  }
  if (typeof patch.dwellDeltaMs === 'number' && patch.dwellDeltaMs !== 0) {
    if (!validDwellOf(patch.dwellDeltaMs)) {
      return GR_BAD_MS;
    }
    records[idx].dwellMs += Math.floor(patch.dwellDeltaMs);
  }
  if (typeof patch.name === 'string') {
    records[idx].name = clipText(patch.name, GAZE_NAME_MAX);
  }
  if (typeof patch.path === 'string' && patch.path.length > 0) {
    records[idx].path = patch.path;
  }
  if (typeof patch.dwellMs === 'number' && Number.isFinite(patch.dwellMs) && patch.dwellMs >= 0) {
    records[idx].dwellMs = Math.floor(patch.dwellMs);
  }
  records[idx].updatedAt = Math.max(records[idx].updatedAt, now);
  // R309：手动累计 / 覆盖后统一夹一次，任何入口都不会再写出物理上不可能的时长。
  records[idx].dwellMs = clampDwellOf(records[idx].dwellMs,
    records[idx].createdAt, records[idx].updatedAt);
  return GR_OK;
}

export interface GazeRecordPatch {
  name?: string;
  path?: string;
  dwellMs?: number;
  dwellDeltaMs?: number;
}

/** 删除一条（返回 GR_OK / GR_NOT_FOUND）。 */
export function removeRecord(records: Array<GazeRecord>, id: string): number {
  const idx: number = findIndexById(records, id);
  if (idx < 0) {
    return GR_NOT_FOUND;
  }
  records.splice(idx, 1);
  return GR_OK;
}

/** 清空（保留数组对象本身，便于复用引用）。返回被清掉的条数。 */
export function clearLibrary(records: Array<GazeRecord>): number {
  const n: number = records.length;
  records.splice(0, n);
  return n;
}

/** 合并两份库（文件合并用）：同 id 累加 / 取新，不同 id 并集。返回新数组。 */
export function mergeLibraries(a: Array<GazeRecord>, b: Array<GazeRecord>): Array<GazeRecord> {
  const out: Array<GazeRecord> = [];
  for (let i = 0; i < a.length; i++) {
    const r: GazeRecord | undefined = normalizeRecord(a[i], a[i].updatedAt);
    if (r !== undefined) {
      mergeInto(out, r);
    }
  }
  for (let i = 0; i < b.length; i++) {
    const r: GazeRecord | undefined = normalizeRecord(b[i], b[i].updatedAt);
    if (r !== undefined) {
      mergeInto(out, r);
    }
  }
  return out;
}

// ================================================================== 停留状态机
/**
 * 新会话（未开始）。on=false 时 add 不计、leave 返回 0。
 */
export function newGazeSession(capMs: number = GAZE_SESSION_CAP_MS): GazeSession {
  return {
    on: false,
    id: '',
    accumulatedMs: 0,
    capMs: capMs > 0 ? capMs : GAZE_SESSION_CAP_MS
  };
}

/**
 * 进入一个画面（离开旧画面时应先 leave 再 enter；若直接 enter 别的画面，
 * 旧画面的累计会被丢弃 —— 调用方必须保证「换画面先结算」）。
 * 返回：true = 真的开始了新会话（调用方可据此做「离开保存」）。
 */
export function sessionEnter(s: GazeSession, uri: string): boolean {
  const id: string = gazeIdOf(uri);
  if (id.length === 0) {
    return false;
  }
  if (s.on && s.id === id) {
    return false; // 已经在这张上：不重置累计
  }
  s.on = true;
  s.id = id;
  s.accumulatedMs = 0;
  return true;
}

/**
 * 心跳累计。参数：
 *  - `deltaMs`：上次心跳到现在的真实间隔（调用方用 Date.now 差给出）；
 *  - `active`：这段时间用户是否「在」（非空闲）。false 时不计入眼睛停留；
 *  - `paused`：画面不可见 / 失焦 / 被遮挡（应用进后台）。true 时不计。
 * 返回本次实际计入的毫秒数（0 = 没计）。
 */
export function sessionTick(s: GazeSession, deltaMs: number, active: boolean,
  paused: boolean): number {
  if (!s.on) {
    return 0;
  }
  if (paused || !active) {
    return 0;
  }
  if (!validDwellOf(deltaMs)) {
    return 0;
  }
  const step: number = Math.min(Math.floor(deltaMs), GAZE_TICK_CAP_MS);
  const room: number = s.capMs - s.accumulatedMs;
  if (room <= 0) {
    return 0;
  }
  const add: number = Math.min(step, room);
  s.accumulatedMs += add;
  return add;
}

/**
 * 离开当前画面 / 关闭资料库会话：返回本次累计（ms）并把会话复位。
 * 返回 0 时调用方不必写库（没有可记的停留）。
 */
export function sessionLeave(s: GazeSession): number {
  const ms: number = s.accumulatedMs;
  s.on = false;
  s.id = '';
  s.accumulatedMs = 0;
  return ms > 0 ? ms : 0;
}

/** 会话是否「有人在看」：on 且非空标识。 */
export function sessionActiveOf(s: GazeSession): boolean {
  return s.on === true && s.id.length > 0;
}

// ================================================================== 时钟 / 空闲
/** 距今是否已超时空闲窗口（now - lastInputAt > GAZE_IDLE_MS）。 */
export function idleOf(lastInputAt: number, now: number): boolean {
  if (!(lastInputAt > 0) || !(now > 0)) {
    return true;
  }
  return now - lastInputAt > GAZE_IDLE_MS;
}

/** 两个时刻的间隔（ms）：时钟回拨 / 脏值一律 0（绝不把「倒退」当停留）。 */
export function deltaOf(prev: number, now: number): number {
  if (typeof prev !== 'number' || typeof now !== 'number') {
    return 0;
  }
  if (!Number.isFinite(prev) || !Number.isFinite(now)) {
    return 0;
  }
  const d: number = now - prev;
  return d > 0 ? d : 0;
}

// ================================================================== 文本格式化（面板 / 状态栏用）
/** 毫秒 → 「1 分 05 秒」/「3 秒」/「2 小时 05 分」。 */
export function formatDwell(ms: number): string {
  if (!(ms > 0) || !Number.isFinite(ms)) {
    return '0 秒';
  }
  const totalSec: number = Math.floor(ms / 1000);
  if (totalSec < 60) {
    return totalSec + ' 秒';
  }
  const min: number = Math.floor(totalSec / 60);
  const sec: number = totalSec % 60;
  if (min < 60) {
    return sec > 0 ? (min + ' 分 ' + pad2(sec) + ' 秒') : (min + ' 分');
  }
  const hour: number = Math.floor(min / 60);
  const mm: number = min % 60;
  return mm > 0 ? (hour + ' 小时 ' + pad2(mm) + ' 分') : (hour + ' 小时');
}

/** 补两位（05）。 */
export function pad2(n: number): string {
  return n < 10 ? '0' + n : '' + n;
}

/** 毫秒 → 本地可读时间（MM-DD HH:mm）。测试用固定时区不可靠，只断言「非空 / 含冒号」。
 *  R309：超出 Date 有效范围（±8.64e15 ms）也按异常时间返回破折号，不出 'NaN-NaN'。 */
export function formatGazeTime(ms: number): string {
  if (!(ms > 0) || !Number.isFinite(ms) || ms > 8640000000000000) {
    return '—';
  }
  const d: Date = new Date(ms);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
    pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/** 一条记录 → 面板展示行文本（名称 + 累计 + 最近更新）。 */
export function recordLineOf(r: GazeRecord): string {
  return r.name + ' · ' + formatDwell(r.dwellMs) + ' · ' + formatGazeTime(r.updatedAt);
}

/** 面板摘要文本：「共 N 条 · 累计 X · 最近 Y」。 */
export function statsLineOf(st: GazeStats): string {
  if (st.count === 0) {
    return '暂无图案停留记录';
  }
  return '共 ' + st.count + ' 条 · 累计 ' + formatDwell(st.totalMs) +
    ' · 最近 ' + formatGazeTime(st.lastAt);
}

/** 秒表式格式（当前计时用）：「12 秒」「1:05」「1:02:05」（时:分:秒 / 分:秒）。 */
export function formatClock(ms: number): string {
  if (!(ms > 0) || !Number.isFinite(ms)) {
    return '0 秒';
  }
  const totalSec: number = Math.floor(ms / 1000);
  if (totalSec < 60) {
    return totalSec + ' 秒';
  }
  const min: number = Math.floor(totalSec / 60);
  const sec: number = totalSec % 60;
  if (min < 60) {
    return min + ':' + pad2(sec);
  }
  const hour: number = Math.floor(min / 60);
  return hour + ':' + pad2(min % 60) + ':' + pad2(sec);
}

// ================================================================== 浏览计时（暂停 / 恢复）
/**
 * 浏览计时状态机（需求：停留页面且图片处于预览显示状态才计时；切后台 / 图片关闭隐藏 /
 * 切图时暂停，恢复后继续累加）。
 *
 * 与 `GazeSession` 的关系：
 *   · GazeSession 是「一次停留会话」（进入 → 心跳累计 → 离开结算），用于把时长写进资料库；
 *   · BrowseClock 是「持续计时器」：它的累计跨暂停持续存在（暂停不清零），
 *     用来回答「现在这张图已经累计看了多久」「恢复后继续往上加」。
 *     `baseMs` 是之前已计入的时长（包括本会话之前累计的、已落库的部分），
 *     `elapsedMs` 是「本次进入后」累计（离开结算时作为增量写库）。
 *
 * 暂停的原因码（纯粹用于展示与断言）：
 *   BCK_NONE      未开始 / 不在计时
 *   BCK_ACTIVE    正在计时
 *   BCK_HIDDEN    页面切到后台 / 失焦（onPageHide）
 *   BCK_CLOSED    图片被关闭 / 隐藏（文本预览、无图源、查看面板遮住）
 *   BCK_SWITCHED  切到了另一张图（上一张暂停；新图重新开始）
 */
export const BCK_NONE: number = 0;
export const BCK_ACTIVE: number = 1;
export const BCK_HIDDEN: number = 2;
export const BCK_CLOSED: number = 3;
export const BCK_SWITCHED: number = 4;

export interface BrowseClock {
  /** 正在计时。 */
  running: boolean;
  /** 计时对象（图案标识，空串 = 没有）。 */
  id: string;
  /** 本次进入后累计的 ms（离开结算写库的增量）。 */
  elapsedMs: number;
  /** 进入本次计时前的累计（来自资料库的已落库时长）。 */
  baseMs: number;
  /** 上次累计到的时间点（ms，0 = 还没开始）。 */
  tickAt: number;
  /** 暂停原因码（BK_*）。 */
  pausedBy: number;
  /** 累计被暂停的次数（诊断用）。 */
  pauses: number;
}

/** 新一轮浏览的默认时钟（未开始）。 */
export function newBrowseClock(): BrowseClock {
  return {
    running: false, id: '', elapsedMs: 0, baseMs: 0,
    tickAt: 0, pausedBy: BCK_NONE, pauses: 0
  };
}

/**
 * 开始计时（进入画面）：
 *  · 若已在计时且同 id → 不重置（返回 false）；
 *  · 若在计时别的图 → 先结束旧会话（返回 true 且调用方应先结算旧会话）；
 *  · baseMs 传入该图已有的累计（资料库里那条记录的 dwellMs），用于展示「总计时」。
 */
export function clockEnter(c: BrowseClock, uri: string, baseMs: number, now: number): boolean {
  const id: string = gazeIdOf(uri);
  if (id.length === 0) {
    return false;
  }
  if (c.running && c.id === id) {
    return false;
  }
  c.running = true;
  c.id = id;
  c.elapsedMs = 0;
  c.baseMs = validDwellOf(baseMs) ? Math.floor(baseMs) : 0;
  c.tickAt = now > 0 ? now : 0;
  c.pausedBy = BCK_ACTIVE;
  return true;
}

/**
 * 暂停（切后台 / 图片隐藏 / 关闭）。暂停不清零累计；返回暂停瞬间的「已累计增量」，
 * 调用方用它把增量写进资料库（写库后可把 elapsedMs 归零、并入 baseMs）。
 * - 如果本来就没在计时 → 返回 0 且不改 pause 原因（只有 running 才记原因）。
 */
export function clockPause(c: BrowseClock, reason: number, now: number): number {
  if (!c.running) {
    return 0;
  }
  // 暂停前把「上次 tickAt 到现在」的尾巴先补上（否则暂停那一刻到上一个心跳之间的时间丢了）。
  if (c.tickAt > 0 && now > c.tickAt) {
    const tail: number = Math.min(now - c.tickAt, GAZE_TICK_CAP_MS);
    c.elapsedMs += tail;
  }
  c.running = false;
  c.pausedBy = reason > 0 ? reason : BCK_HIDDEN;
  c.pauses += 1;
  c.tickAt = 0;
  return c.elapsedMs;
}

/**
 * 恢复（重新显示）。只有「同一张图」才继续累加（返回 true）；
 * 换图要由调用方走 clockEnter；空画面不能恢复（false）。
 * - 恢复后 tickAt 重置为 now，不把暂停期间算进去。
 */
export function clockResume(c: BrowseClock, uri: string, now: number): boolean {
  const id: string = gazeIdOf(uri);
  if (id.length === 0) {
    return false;
  }
  if (c.id !== id) {
    return false;   // 不是暂停的那张：由调用方 clockEnter 开新图
  }
  if (c.running) {
    return false;
  }
  c.running = true;
  c.pausedBy = BCK_ACTIVE;
  c.tickAt = now > 0 ? now : 0;
  return true;
}

/**
 * 心跳累计：running 时把「上次 tickAt 到现在」记入 elapsedMs（单次封顶防休眠暴涨）。
 * 返回本次计入的毫秒数（0 = 没计）。
 */
export function clockTick(c: BrowseClock, now: number): number {
  if (!c.running) {
    return 0;
  }
  if (!(now > 0) || !(c.tickAt > 0)) {
    c.tickAt = now > 0 ? now : c.tickAt;
    return 0;
  }
  if (now <= c.tickAt) {
    return 0;
  }
  const step: number = Math.min(Math.floor(now - c.tickAt), GAZE_TICK_CAP_MS);
  c.elapsedMs += step;
  c.tickAt = now;
  return step;
}

/** 把「已计入的增量」并入 baseMs（写库成功后调用：避免重复写 / 重复计）。 */
export function clockCommit(c: BrowseClock): number {
  const moved: number = c.elapsedMs;
  c.baseMs += moved;
  c.elapsedMs = 0;
  return moved;
}

/** 当前总计时（ms）= base + 本次累计；用于界面展示「当前计时」。 */
export function clockShownMs(c: BrowseClock): number {
  return (c.baseMs > 0 ? c.baseMs : 0) + (c.elapsedMs > 0 ? c.elapsedMs : 0);
}

/** 当前这行的展示文案：「浏览 1:05（计时中）」；
 *  running=false 且有暂停原因时给「已暂停」。 */
export function clockLineOf(c: BrowseClock, name: string): string {
  if (c.id.length === 0) {
    return '未在浏览';
  }
  const shown: string = formatClock(clockShownMs(c));
  const nm: string = name.length > 0 ? name : c.id;
  if (c.running) {
    return nm + ' · 浏览 ' + shown + '（计时中）';
  }
  const why: string = c.pausedBy === BCK_HIDDEN ? '切到后台'
    : c.pausedBy === BCK_CLOSED ? '图片已关闭/隐藏'
      : c.pausedBy === BCK_SWITCHED ? '已切到其他图片'
        : '已暂停';
  return nm + ' · 浏览 ' + shown + '（已暂停：' + why + '）';
}

/** 状态栏短串：「浏览计时 1 秒」/ 暂停时「浏览计时 3 秒（已暂停）」。
 *  running=false 且从没开始过 → '浏览计时 0 秒'。
 *  （「累计」另由资料库统计面板展示；状态栏只显示当前计时，避免窄窗被挤爆。） */
export function clockStatusOf(c: BrowseClock): string {
  const shown: string = formatClock(clockShownMs(c));
  if (c.id.length === 0) {
    return '浏览计时 0 秒';
  }
  if (c.running) {
    return '浏览计时 ' + shown;
  }
  return '浏览计时 ' + shown + '（已暂停）';
}

/** 统计面板：一条图片的「总浏览时长」展示行（名称 + 总时长 + 最近时间）。 */
export function browseStatLineOf(r: GazeRecord): string {
  return r.name + ' · 总浏览 ' + formatDwell(r.dwellMs) + ' · ' + formatGazeTime(r.updatedAt);
}

/** 统计面板快照：摘要 + 各行（按总浏览时长降序）+ ids。 */
export interface BrowseStatsSnapshot {
  on: boolean;
  summary: string;
  lines: Array<string>;
  ids: Array<string>;
  warn: string;
}

export function buildBrowseStatsOf(records: Array<GazeRecord>, warn: string): BrowseStatsSnapshot {
  const sorted: Array<GazeRecord> = sortLibrary(records, GS_BY_TIME);
  const lines: Array<string> = [];
  const ids: Array<string> = [];
  const n: number = Math.min(sorted.length, GAZE_PANEL_MAX);
  for (let i = 0; i < n; i++) {
    lines.push(browseStatLineOf(sorted[i]));
    ids.push(sorted[i].id);
  }
  const st: GazeStats = statsOf(records);
  const sum: string = st.count === 0 ? '暂无浏览时长记录'
    : ('共 ' + st.count + ' 张图片 · 总浏览 ' + formatDwell(st.totalMs));
  return { on: true, summary: sum, lines: lines, ids: ids, warn: warn.length > 0 ? warn : '' };
}

/** 状态栏短文案（落盘 / 查看时用）。 */
export function libraryStatusOf(count: number, totalMs: number, savedOk: boolean): string {
  if (!savedOk) {
    return '图案资料库保存失败（读取仍可用）';
  }
  return '图案资料库：' + count + ' 条 · 累计 ' + formatDwell(totalMs);
}

// ================================================================== CSV 导出（基础管理）
/** 导出 CSV（含表头）。字段里的逗号 / 引号 / 换行按标准转义。 */
export function libraryCsvOf(records: Array<GazeRecord>): string {
  const rows: Array<string> = [];
  rows.push('id,name,path,dwellMs,dwell,updatedAt,updated,views');
  for (let i = 0; i < records.length; i++) {
    const r: GazeRecord = records[i];
    rows.push([csvField(r.id), csvField(r.name), csvField(r.path),
      '' + Math.floor(r.dwellMs), csvField(formatDwell(r.dwellMs)),
      '' + Math.floor(r.updatedAt), csvField(formatGazeTime(r.updatedAt)),
      '' + Math.floor(r.views)].join(','));
  }
  return rows.join('\n');
}

export function csvField(s: string): string {
  if (typeof s !== 'string') {
    return '';
  }
  if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}
