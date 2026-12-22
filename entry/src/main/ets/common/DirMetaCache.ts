/**
 * common/DirMetaCache.ts —— 缓存目录「日期 / 大小」元数据与更新检测的唯一真值源（R310）
 *
 *  需求口径：
 *   · 左侧栏要能记录并显示缓存目录条目的日期（mtime）和大小（size）；
 *   · 每次进入该目录路径时检查是否存在缓存，并检测缓存是否有更新。
 *
 *  为什么独立一个 key / 独立一份格式，而不改 R30 的 POS_KEY_UPCACHE：
 *   · upcache 行式文本（SOH / STX 分隔）有 38 处静态契约与 R31 安全编解码链，
 *     往里插字段会把「兼容旧数据 / 容量上限 / 伪行过滤」全部重测一遍；
 *   · 独立 key 缺记录（老版本 / 首次运行 / 读失败）天然等价于「无元数据」→ 回退 -1 / 0，
 *     与「首次运行且无已保存配置」的既有容错口径一致。
 *
 *  编码格式（全部可打印字符，绝不引入 XML 非法控制字符）：
 *    层间 ';'，条间 '|'，字段间 ','；path / name 用 encodeURIComponent 转义。
 *    一层 = enc(path) + '|' + (enc(name) + ',' + size + ',' + mtime) * ';'
 *    size 未知 -1、mtime 未知 0；脏段一律跳过，绝不抛出。
 *
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

/** 一层缓存目录的元数据：names / sizes / mtimes 三个数组同下标。 */
export interface DirMetaEntry {
  path: string;
  names: Array<string>;
  sizes: Array<number>;
  mtimes: Array<number>;
}

export const DM_SIZE_UNKNOWN: number = -1;
export const DM_MTIME_UNKNOWN: number = 0;
/** 最多保留的目录层数（与 UP_CACHE_SAVE_LEVELS 同量级）。 */
export const DM_MAX_ENTRIES: number = 12;
/** 编码文本总长上限（preferences 是轻量 KV，绝不塞大 value）。 */
export const DM_MAX_CHARS: number = 12000;
/** 单层最多记录的条目数（与 UP_CACHE_SAVE_NAMES 同口径）。 */
export const DM_MAX_NAMES: number = 64;

/** 缓存检查结果（每次进入目录时由 dirCacheStateOf 给出）。 */
export const DM_CACHE_NONE: number = 0;    // 不存在缓存
export const DM_CACHE_FRESH: number = 1;   // 命中缓存且元数据无更新
export const DM_CACHE_STALE: number = 2;   // 命中缓存但元数据有更新 / 还没有元数据

/** 行形状的**最小接口**：不依赖 GalleryData，纯函数只认这三个字段。 */
export interface DirMetaRow {
  name: string;
  size: number;
  mtime?: number;
}

function dmSafeSize(v: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    return DM_SIZE_UNKNOWN;
  }
  return Math.floor(v);
}

function dmSafeMtime(v: number | undefined): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    return DM_MTIME_UNKNOWN;
  }
  return Math.floor(v);
}

function dmEncode(s: string): string {
  try {
    return encodeURIComponent(s);
  } catch (e) {
    return '';
  }
}

function dmDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return '';
  }
}

/** 编码：只收尾部 maxEntries 层、每层只收前 DM_MAX_NAMES 条、总长封顶。
 *  单行超长或总长将超限时直接停止，绝不截断出半个条目。 */
export function encodeDirMetaText(entries: Array<DirMetaEntry>, maxChars: number): string {
  if (entries.length === 0 || !(maxChars > 0)) {
    return '';
  }
  const cap: number = maxChars > 0 ? maxChars : DM_MAX_CHARS;
  const start: number = entries.length > DM_MAX_ENTRIES ? entries.length - DM_MAX_ENTRIES : 0;
  const lines: Array<string> = [];
  let total: number = 0;
  for (let i = start; i < entries.length; i++) {
    const e: DirMetaEntry = entries[i];
    const p: string = dmEncode(e.path);
    if (p.length === 0) {
      continue;
    }
    let line: string = p;
    const n: number = e.names.length > DM_MAX_NAMES ? DM_MAX_NAMES : e.names.length;
    for (let j = 0; j < n; j++) {
      const nm: string = dmEncode(e.names[j]);
      if (nm.length === 0) {
        continue;
      }
      line = line + '|' + nm + ',' + dmSafeSize(e.sizes[j]) + ',' +
        dmSafeMtime(e.mtimes[j]);
    }
    if (line.length > cap) {
      continue;
    }
    if (lines.length > 0 && total + line.length + 1 > cap) {
      break;
    }
    lines.push(line);
    total = total + line.length + 1;
  }
  return lines.join(';');
}

/** 解码并逐段校验：坏转义 / 字段数不对 / 数值 NaN / 空名一律跳过；
 *  同层重复保留最后一份；层数封顶。读失败与缺记录的调用方都拿到空数组。 */
export function decodeDirMetaText(text: string, maxEntries: number): Array<DirMetaEntry> {
  const out: Array<DirMetaEntry> = [];
  if (typeof text !== 'string' || text.length === 0 || !(maxEntries > 0)) {
    return out;
  }
  const lines: Array<string> = text.split(';');
  for (let i = 0; i < lines.length; i++) {
    const parts: Array<string> = lines[i].split('|');
    const p: string = dmDecode(parts[0]);
    if (p.length === 0) {
      continue;
    }
    const names: Array<string> = [];
    const sizes: Array<number> = [];
    const mtimes: Array<number> = [];
    for (let j = 1; j < parts.length; j++) {
      if (names.length >= DM_MAX_NAMES) {
        break;
      }
      const f: Array<string> = parts[j].split(',');
      if (f.length !== 3) {
        continue;
      }
      const nm: string = dmDecode(f[0]);
      const sz: number = Number(f[1]);
      const mt: number = Number(f[2]);
      if (nm.length === 0 || !Number.isFinite(sz) || !Number.isFinite(mt)) {
        continue;
      }
      names.push(nm);
      sizes.push(dmSafeSize(sz));
      mtimes.push(dmSafeMtime(mt));
    }
    if (names.length === 0) {
      continue;
    }
    const lv: DirMetaEntry = { path: p, names: names, sizes: sizes, mtimes: mtimes };
    let hit: number = -1;
    for (let k = 0; k < out.length; k++) {
      if (out[k].path === p) {
        hit = k;
        break;
      }
    }
    if (hit >= 0) {
      out[hit] = lv;
    } else {
      out.push(lv);
    }
  }
  return out.length > maxEntries ? out.slice(out.length - maxEntries) : out;
}

/** 按名字查大小（查不到 / 脏值 → -1）。左栏「大小」列与按大小排序共用。 */
export function dirMetaSizeOf(entry: DirMetaEntry | undefined, name: string): number {
  if (entry === undefined || name.length === 0) {
    return DM_SIZE_UNKNOWN;
  }
  for (let i = 0; i < entry.names.length; i++) {
    if (entry.names[i] === name) {
      return dmSafeSize(entry.sizes[i]);
    }
  }
  return DM_SIZE_UNKNOWN;
}

/** 按名字查修改时间（查不到 / 脏值 → 0）。左栏「日期」列与按日期排序共用。 */
export function dirMetaMtimeOf(entry: DirMetaEntry | undefined, name: string): number {
  if (entry === undefined || name.length === 0) {
    return DM_MTIME_UNKNOWN;
  }
  for (let i = 0; i < entry.names.length; i++) {
    if (entry.names[i] === name) {
      return dmSafeMtime(entry.mtimes[i]);
    }
  }
  return DM_MTIME_UNKNOWN;
}

/** 从一次**真实列举**的完整左栏行构造元数据（只有真实列举才有准确 size/mtime）。 */
export function dirMetaFromRows(path: string, rows: Array<DirMetaRow>): DirMetaEntry {
  const names: Array<string> = [];
  const sizes: Array<number> = [];
  const mtimes: Array<number> = [];
  for (let i = 0; i < rows.length && names.length < DM_MAX_NAMES; i++) {
    const r: DirMetaRow = rows[i];
    if (r.name.length === 0) {
      continue;
    }
    names.push(r.name);
    sizes.push(dmSafeSize(r.size));
    mtimes.push(dmSafeMtime(r.mtime));
  }
  return { path: path, names: names, sizes: sizes, mtimes: mtimes };
}

/** 同路径替换、其余保留、尾部封顶（LRU 语义由调用方维护顺序）。 */
export function dirMetaMergeOf(entries: Array<DirMetaEntry>, fresh: DirMetaEntry,
  maxEntries: number): Array<DirMetaEntry> {
  const out: Array<DirMetaEntry> = [];
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].path !== fresh.path) {
      out.push(entries[i]);
    }
  }
  out.push(fresh);
  const cap: number = maxEntries > 0 ? maxEntries : DM_MAX_ENTRIES;
  return out.length > cap ? out.slice(out.length - cap) : out;
}

/** 检测「缓存是否有更新」：名字集合或任一 size / mtime 与持久化元数据不一致即为更新。
 *  没有元数据（cached === undefined）视为「需要记录」，返回 true。 */
export function dirMetaChangedOf(cached: DirMetaEntry | undefined,
  rows: Array<DirMetaRow>): boolean {
  if (cached === undefined) {
    return true;
  }
  const fresh: DirMetaEntry = dirMetaFromRows(cached.path, rows);
  if (fresh.names.length !== cached.names.length) {
    return true;
  }
  for (let i = 0; i < fresh.names.length; i++) {
    const nm: string = fresh.names[i];
    let hit: number = -1;
    for (let j = 0; j < cached.names.length; j++) {
      if (cached.names[j] === nm) {
        hit = j;
        break;
      }
    }
    if (hit < 0) {
      return true;
    }
    if (dmSafeSize(cached.sizes[hit]) !== fresh.sizes[i] ||
      dmSafeMtime(cached.mtimes[hit]) !== fresh.mtimes[i]) {
      return true;
    }
  }
  return false;
}

/** 每次进入目录路径时的缓存检查结论：无缓存 / 命中且无更新 / 命中但有更新。 */
export function dirCacheStateOf(hasCache: boolean, changed: boolean): number {
  if (hasCache !== true) {
    return DM_CACHE_NONE;
  }
  return changed === true ? DM_CACHE_STALE : DM_CACHE_FRESH;
}

/** 缓存检查结论 → 状态栏 / 日志文案（点进目录必须看得见反应）。 */
export function dirCacheHintOf(state: number): string {
  if (state === DM_CACHE_FRESH) {
    return '已显示缓存目录（日期 / 大小无更新）';
  }
  if (state === DM_CACHE_STALE) {
    return '已显示缓存目录（检测到更新，后台核对中…）';
  }
  return '无目录缓存，正在列出…';
}
