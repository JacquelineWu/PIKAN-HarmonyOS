/**
 * common/AppCache.ts —— 「应用缓存」持久化长期存储 / 命中账本 / 100MB 回卷的真值源（R312）
 *
 *  背景 / 症状：
 *   R42 的「目录整表 LRU 缓存（网盘秒开）」`dirRowsCache` 在 `IndexSupport.ets`
 *   里被明确标注「**只存内存，不落盘**」：退出重开整张表清空，第一次进目录又得
 *   `fs.listFile` + 逐条 `statSync` 全走网络，秒开能力随进程一起消失。
 *   同时没有任何「命中过几次 / 现在占了多少」的可观测口径，也没有占用上限 ——
 *   异常大目录的整表 rows 无限堆积时没有回到稳定状态的收口。
 *
 *  本模块的口径：
 *   · 缓存内容 = 每层真实列举出的完整左栏行（ImageItem 的纯数据投影 AcRow），
 *     队头最新、队尾最旧；`acMergeOf` 同路径先删后插，`acHitOf` 命中提到队头。
 *   · 持久化 = 独立 preferences key 的一段**全可打印文本**：累计命中数为头，
 *     各层编码后以 ';' 相连，层内以 '|' 分 rows、',' 分字段，字符串字段一律
 *     encodeURIComponent（',',';','|','#' 全被转义），绝不引入 XML 非法控制字符。
 *   · 占用量 = 该文本的字符数（可打印 ASCII ⇒ 字符数即字节数），由
 *     `acBytesOf` 从各层编码长度派生，**不留第二份真值**；界面与回卷判据同源。
 *   · 命中次数 = 跨会话累计（写在文本头，回卷清掉层后仍保留），并给每层记
 *     自己的 hits，便于「哪一层最常被秒开」的诊断。
 *   · 回卷（`acRolloverOf`）：占用 > AC_LIMIT_BYTES(100MB) 时**从队尾淘汰最旧层**，
 *     直到占用 ≤ 上限；即使单条就超上限也一路淘汰到空表 —— 空表是确定的稳定
 *     状态（占用 0 ≤ 上限），应用退化为 R42 原有的「无缓存、真实列举」，功能不受损。
 *   · 编码总长 `AC_MAX_CHARS` 与上限同源，`acEncodeTextOf` 超限直接丢尾部整层，
 *     绝不截断出半条记录 ⇒ preferences 的 value 永远有界。
 *
 *  数据一致性：全部纯函数、入参不可变、返回新数组 / 新对象；并发由调用方
 *  （`cacheDirRows` / `findDirRowsCache` 单线程收口）保证，不存在两份可漂移账本。
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态；
 *  可用 Node 24 的 `node --experimental-strip-types` 直接回归。
 */

/** 占用上限：100 MB。超过即触发回卷，恢复到限制内的稳定状态（界面显示的口径）。 */
export const AC_LIMIT_BYTES: number = 100 * 1024 * 1024;
/** 编码文本理论总长上限（与占用上限同源）。 */
export const AC_MAX_CHARS: number = AC_LIMIT_BYTES;
/** preferences 是轻量 KV：实际写盘用更紧的护栏（与 R124 快照分块同量级），
 *  避免把上百 KB 甚至 MB 的 value 塞进启动恢复链的一次 get。
 *  与 100MB 阈值**共用同一套 acPlanOf / acRolloverOf 回卷真值源**，
 *  取更紧者当下限 ⇒ 界面占用量永远等于落盘文本长度，不留漂移。 */
export const AC_SAVE_MAX_CHARS: number = 256 * 1024;
/** 最多保留的层数，与 R42 `DIR_ROWS_CACHE_MAX = 12` 同源。 */
export const AC_MAX_ENTRIES: number = 12;
/** 单层最多行数，防御异常大目录把整份预算吃光。 */
export const AC_MAX_ROWS: number = 4000;
/** 单个字符串字段的字符上限（截断后仍是可打印文本，绝不产生半条记录）。 */
export const AC_MAX_FIELD: number = 1024;
/** 命中数饱和上限，防止脏数据 / 极长时间运行把数字撑爆。 */
export const AC_HIT_CAP: number = 1000000000;

/** 计划码：占用在限制内 / 需要回卷。 */
export const AC_OK: number = 0;
export const AC_ROLL: number = 1;

/** 一条左栏行的纯数据投影（与 model/GalleryData.ets 的 ImageItem 一一对应）。
 *  刻意不 import .ets 类型：本模块要保持零 SDK、可被 Node 直接回归。 */
export interface AcRow {
  uri: string;
  name: string;
  size: number;
  mtime: number;
  kind: number;
  itemIndex: number;
}

/** 一层持久化缓存：路径 / 显示名 / 落地时刻 / 该层命中数 / 完整行集合。 */
export interface AcEntry {
  path: string;
  label: string;
  at: number;
  hits: number;
  rows: Array<AcRow>;
}

/** 持久化账本：跨会话累计命中数 + 队头最新、队尾最旧的层集合。 */
export interface AcLedger {
  hits: number;
  entries: Array<AcEntry>;
}

/** 一次回卷的结果：保留下来的层、被淘汰的条数与路径、回卷后的占用、是否发生。 */
export interface AcRoll {
  entries: Array<AcEntry>;
  evicted: number;
  bytes: number;
  paths: Array<string>;
  rolled: boolean;
}

function acFinite(v: number): boolean {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 数值归一：有限整数、夹在 [0, cap]；脏值（NaN / Infinity / 负）回 0。
 *  cap <= 0 表示不封顶（但仍拒绝非有限数）。 */
export function acSafeNumOf(v: number, cap: number): number {
  if (!acFinite(v) || v <= 0) {
    return 0;
  }
  const n: number = Math.floor(v);
  const c: number = acFinite(cap) && cap > 0 ? Math.floor(cap) : 0;
  if (c > 0 && n > c) {
    return c;
  }
  return n;
}

/** 「未知 = def」的有符号归一：size / itemIndex 允许 -1，其余负数回 def。 */
function acSignedOf(v: number, def: number): number {
  if (!acFinite(v)) {
    return def;
  }
  const n: number = Math.floor(v);
  return n >= 0 ? n : def;
}

/** 字符串字段归一：空 / 非字符串 / 超长一律收敛，保证编码后有界。 */
export function acSafeFieldOf(s: string, cap: number): string {
  if (typeof s !== 'string') {
    return '';
  }
  const c: number = acSafeNumOf(cap, 0);
  const lim: number = c > 0 ? c : AC_MAX_FIELD;
  return s.length > lim ? s.substring(0, lim) : s;
}

/** URI 百分号编码：',',';','|','#' 及控制字符全部转义，输出全可打印 ASCII。
 *  与 R311 `dccEncode` 同口径；坏代理对导致抛异常时回空串，绝不冒泡。 */
export function acEscOf(s: string): string {
  try {
    return encodeURIComponent(acSafeFieldOf(s, AC_MAX_FIELD));
  } catch (e) {
    return '';
  }
}

/** 与 acEscOf 严格互逆；坏 %XX 序列回空串（该条记录由解码侧跳过）。 */
export function acUnescOf(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return '';
  }
}

/** 构造 / 归一化一行（所有外部写入的唯一入口）。 */
export function acRowOf(uri: string, name: string, size: number, mtime: number,
  kind: number, itemIndex: number): AcRow {
  return {
    uri: acSafeFieldOf(uri, AC_MAX_FIELD),
    name: acSafeFieldOf(name, AC_MAX_FIELD),
    size: acSignedOf(size, -1),
    mtime: acSafeNumOf(mtime, 0),
    kind: acSafeNumOf(kind, 8),
    itemIndex: acSignedOf(itemIndex, -1)
  };
}

/** 构造 / 归一化一层（行数封顶，防御异常大目录）。 */
export function acEntryOf(path: string, label: string, at: number,
  hits: number, rows: Array<AcRow>): AcEntry {
  const out: Array<AcRow> = [];
  const src: Array<AcRow> = Array.isArray(rows) ? rows : [];
  const n: number = src.length > AC_MAX_ROWS ? AC_MAX_ROWS : src.length;
  for (let i: number = 0; i < n; i++) {
    const r: AcRow = src[i];
    out.push(acRowOf(r.uri, r.name, r.size, r.mtime, r.kind, r.itemIndex));
  }
  return {
    path: acSafeFieldOf(path, AC_MAX_FIELD),
    label: acSafeFieldOf(label, AC_MAX_FIELD),
    at: acSafeNumOf(at, 0),
    hits: acSafeNumOf(hits, AC_HIT_CAP),
    rows: out
  };
}

/** 行编码：enc(uri),enc(name),size,mtime,kind,itemIndex */
export function acEncodeRowOf(row: AcRow): string {
  const r: AcRow = acRowOf(row.uri, row.name, row.size, row.mtime, row.kind, row.itemIndex);
  return acEscOf(r.uri) + ',' + acEscOf(r.name) + ',' + r.size + ',' + r.mtime + ',' +
    r.kind + ',' + r.itemIndex;
}

/** 行解码：字段数 / 数值 / 转义严格校验，坏行返回 undefined。 */
export function acDecodeRowOf(s: string): AcRow | undefined {
  if (typeof s !== 'string' || s.length === 0) {
    return undefined;
  }
  const f: Array<string> = s.split(',');
  if (f.length !== 6) {
    return undefined;
  }
  const uri: string = acUnescOf(f[0]);
  const name: string = acUnescOf(f[1]);
  const size: number = Number(f[2]);
  const mtime: number = Number(f[3]);
  const kind: number = Number(f[4]);
  const itemIndex: number = Number(f[5]);
  if (uri.length === 0 || name.length === 0 || !acFinite(size) || !acFinite(mtime) ||
    !acFinite(kind) || !acFinite(itemIndex)) {
    return undefined;
  }
  return acRowOf(uri, name, size, mtime, kind, itemIndex);
}

/** 层编码：enc(path),enc(label),at,hits|row|row...（'#' 与 ';' 由转义隔离）。 */
export function acEncodeEntryOf(entry: AcEntry): string {
  const e: AcEntry = acEntryOf(entry.path, entry.label, entry.at, entry.hits, entry.rows);
  let line: string = acEscOf(e.path) + ',' + acEscOf(e.label) + ',' + e.at + ',' + e.hits;
  for (let i: number = 0; i < e.rows.length; i++) {
    line = line + '|' + acEncodeRowOf(e.rows[i]);
  }
  return line;
}

/** 层解码：坏转义 / 字段数不对 / 数值 NaN / 空路径一律跳过整层；行数封顶。 */
export function acDecodeEntryOf(s: string, maxRows: number): AcEntry | undefined {
  if (typeof s !== 'string' || s.length === 0) {
    return undefined;
  }
  const parts: Array<string> = s.split('|');
  const head: Array<string> = parts[0].split(',');
  if (head.length !== 4) {
    return undefined;
  }
  const path: string = acUnescOf(head[0]);
  if (path.length === 0) {
    return undefined;
  }
  const label: string = acUnescOf(head[1]);
  const at: number = Number(head[2]);
  const hits: number = Number(head[3]);
  if (!acFinite(at) || !acFinite(hits)) {
    return undefined;
  }
  const cap: number = acSafeNumOf(maxRows, 0) === 0 ? AC_MAX_ROWS : maxRows;
  const rows: Array<AcRow> = [];
  const n: number = parts.length - 1 > cap ? cap : parts.length - 1;
  for (let i: number = 1; i <= n; i++) {
    const r: AcRow | undefined = acDecodeRowOf(parts[i]);
    if (r !== undefined) {
      rows.push(r);
    }
  }
  return acEntryOf(path, label, at, hits, rows);
}

/** 头长度（累计命中数 + '#' 分隔符），占用核算与编码输出严格一致。 */
function acHeadOf(hits: number): string {
  return acSafeNumOf(hits, AC_HIT_CAP) + '#';
}

/** 当前占用量（字符数 = 可打印 ASCII 字节数）：头 + 各层编码 + 层间 ';'。
 *  与 acEncodeTextOf 的输出长度逐字相等，界面显示与回卷判据共用这一个口径。 */
export function acBytesOf(entries: Array<AcEntry>, hits: number): number {
  // 与 acEncodeTextOf 走同一份归一化，字符数与最终落盘文本长度逐字相等。
  const l: AcLedger = acLedgerOf({ hits: hits, entries: entries });
  let total: number = acHeadOf(l.hits).length;
  for (let i: number = 0; i < l.entries.length; i++) {
    total = total + acEncodeEntryOf(l.entries[i]).length;
    if (i > 0) {
      total = total + 1; // 层间 ';'
    }
  }
  return total;
}

/** 编码整份账本：队头（最新）优先，总长封顶；超限直接丢尾部整层，
 *  绝不截断出半条记录（等价于编码层的一次回卷，preferences value 永远有界）。 */
export function acEncodeTextOf(ledger: AcLedger, maxChars: number): string {
  const l: AcLedger = acLedgerOf(ledger);
  const cap: number = acSafeNumOf(maxChars, 0) === 0 ? AC_MAX_CHARS : maxChars;
  const head: string = acHeadOf(l.hits);
  if (head.length > cap) {
    return '';
  }
  const lines: Array<string> = [];
  let total: number = head.length;
  for (let i: number = 0; i < l.entries.length; i++) {
    const line: string = acEncodeEntryOf(l.entries[i]);
    const extra: number = line.length + (lines.length > 0 ? 1 : 0);
    if (total + extra > cap) {
      break;
    }
    lines.push(line);
    total = total + extra;
  }
  return head + lines.join(';');
}

/** 解码整份账本：坏头 / 坏层 / 坏行全部跳过，同路径重复保留最后一份，
 *  尾部封顶 maxEntries。缺 key / 读失败 / 脏文本 ⇒ 命中 0 + 空层集合（安全回退）。 */
export function acDecodeTextOf(text: string, maxEntries: number,
  maxRows: number): AcLedger {
  const empty: AcLedger = { hits: 0, entries: [] };
  if (typeof text !== 'string' || text.length === 0 || !(maxEntries > 0)) {
    return empty;
  }
  const hash: number = text.indexOf('#');
  if (hash < 0) {
    return empty;
  }
  const h: number = Number(text.substring(0, hash));
  if (!acFinite(h)) {
    return empty;
  }
  const out: Array<AcEntry> = [];
  const body: string = text.substring(hash + 1);
  if (body.length > 0) {
    const lines: Array<string> = body.split(';');
    for (let i: number = 0; i < lines.length; i++) {
      const e: AcEntry | undefined = acDecodeEntryOf(lines[i], maxRows);
      if (e === undefined) {
        continue;
      }
      let hit: number = -1;
      for (let k: number = 0; k < out.length; k++) {
        if (out[k].path === e.path) {
          hit = k;
          break;
        }
      }
      if (hit >= 0) {
        out[hit] = e;
      } else {
        out.push(e);
      }
    }
  }
  return {
    hits: acSafeNumOf(h, AC_HIT_CAP),
    entries: out.length > maxEntries ? out.slice(0, maxEntries) : out
  };
}

/** 账本归一：任何外部入参先过这里，绝不把 NaN / undefined 传进占用核算。 */
export function acLedgerOf(l: AcLedger): AcLedger {
  const src: AcLedger = l === undefined || l === null ? { hits: 0, entries: [] } : l;
  const list: Array<AcEntry> = Array.isArray(src.entries) ? src.entries : [];
  const out: Array<AcEntry> = [];
  const n: number = list.length > AC_MAX_ENTRIES ? AC_MAX_ENTRIES : list.length;
  for (let i: number = 0; i < n; i++) {
    out.push(acEntryOf(list[i].path, list[i].label, list[i].at, list[i].hits, list[i].rows));
  }
  return { hits: acSafeNumOf(src.hits, AC_HIT_CAP), entries: out };
}

/** 同路径替换、新层放队头、尾部封顶（与 R42 `dirRowsCache.unshift` 同语义）。 */
export function acMergeOf(entries: Array<AcEntry>, fresh: AcEntry,
  maxEntries: number): Array<AcEntry> {
  const e: AcEntry = acEntryOf(fresh.path, fresh.label, fresh.at, fresh.hits, fresh.rows);
  const out: Array<AcEntry> = [e];
  const src: Array<AcEntry> = Array.isArray(entries) ? entries : [];
  const cap: number = acSafeNumOf(maxEntries, 0) === 0 ? AC_MAX_ENTRIES : maxEntries;
  for (let i: number = 0; i < src.length && out.length < cap; i++) {
    if (src[i].path !== e.path) {
      out.push(src[i]);
    }
  }
  return out.length > cap ? out.slice(0, cap) : out;
}

/** 一次命中：累计命中 +1、该层命中 +1、该层提到队头（LRU），全部返回新对象。
 *  路径归一（尾斜杠 / 多种 URI 写法）由调用方 `sameDirPath` 负责，这里精确匹配。 */
export function acHitOf(ledger: AcLedger, path: string): AcLedger {
  const l: AcLedger = acLedgerOf(ledger);
  const hits: number = acSafeNumOf(l.hits + 1, AC_HIT_CAP);
  let idx: number = -1;
  for (let i: number = 0; i < l.entries.length; i++) {
    if (l.entries[i].path === path) {
      idx = i;
      break;
    }
  }
  if (idx < 0) {
    return { hits: hits, entries: l.entries };
  }
  const touched: AcEntry = acEntryOf(l.entries[idx].path, l.entries[idx].label,
    l.entries[idx].at, l.entries[idx].hits + 1, l.entries[idx].rows);
  const out: Array<AcEntry> = [touched];
  for (let i: number = 0; i < l.entries.length; i++) {
    if (i !== idx) {
      out.push(l.entries[i]);
    }
  }
  return { hits: hits, entries: out };
}

/** 占用计划：在限制内 / 需要回卷。纯判据，当场可重算。 */
export function acPlanOf(entries: Array<AcEntry>, hits: number, limit: number): number {
  const lim: number = acSafeNumOf(limit, 0) === 0 ? AC_LIMIT_BYTES : limit;
  return acBytesOf(entries, hits) > lim ? AC_ROLL : AC_OK;
}

/** 回卷：占用 > limit 时从队尾（最旧）逐层淘汰，直到占用 ≤ limit。
 *  · 单条就超 limit ⇒ 一路淘汰到空表（占用 0，确定的稳定状态）；
 *  · 每轮至少淘汰一层，entries 有限 ⇒ 绝不死循环；
 *  · 返回被淘汰路径，供调用方同步裁掉内存 LRU，保证两份视图一致。 */
export function acRolloverOf(entries: Array<AcEntry>, hits: number,
  limit: number): AcRoll {
  const l: AcLedger = acLedgerOf({ hits: hits, entries: entries });
  const lim: number = acSafeNumOf(limit, 0) === 0 ? AC_LIMIT_BYTES : limit;
  const keep: Array<AcEntry> = l.entries.slice();
  const paths: Array<string> = [];
  let bytes: number = acBytesOf(keep, l.hits);
  let evicted: number = 0;
  while (keep.length > 0 && bytes > lim) {
    const last: AcEntry = keep[keep.length - 1];
    keep.pop();
    paths.push(last.path);
    evicted++;
    // 增量扣减（O(n) 而非每轮全量重编码）：被淘汰层自身 + 它前面那个 ';'。
    bytes = bytes - acEncodeEntryOf(last).length - (keep.length > 0 ? 1 : 0);
  }
  // 末尾与真值口径校准一次，杜绝增量累计误差。
  bytes = acBytesOf(keep, l.hits);
  return {
    entries: keep,
    evicted: evicted,
    bytes: bytes,
    paths: paths,
    rolled: evicted > 0
  };
}

/** 占用量文案：小于 1KB 用 B，小于 1MB 用 KB，否则保留一位小数 MB。 */
export function acFormatOf(bytes: number): string {
  const b: number = acSafeNumOf(bytes, 0);
  if (b < 1024) {
    return b + ' B';
  }
  if (b < 1024 * 1024) {
    return Math.round(b / 1024) + ' KB';
  }
  return (Math.round(b / (1024 * 1024) * 10) / 10) + ' MB';
}

/** 状态栏文案：命中次数 + 当前占用量 / 上限，界面唯一真值源。 */
export function acStatTextOf(hits: number, bytes: number, limit: number): string {
  const lim: number = acSafeNumOf(limit, 0) === 0 ? AC_LIMIT_BYTES : limit;
  return '缓存命中 ' + acSafeNumOf(hits, AC_HIT_CAP) + ' 次 · 占用 ' +
    acFormatOf(bytes) + ' / ' + acFormatOf(lim);
}

/** 回卷诊断文案（hilog / 状态栏短提示共用）。 */
export function acRollHintOf(roll: AcRoll): string {
  if (!roll.rolled) {
    return '缓存占用在限制内';
  }
  return '缓存回卷：淘汰 ' + roll.evicted + ' 层，恢复到 ' + acFormatOf(roll.bytes);
}
