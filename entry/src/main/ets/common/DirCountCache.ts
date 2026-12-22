/**
 * common/DirCountCache.ts —— 目录「内含档案数量」持久化缓存的唯一真值源（R311）
 *
 *  背景 / 症状：
 *   R64 的「内容量」（左栏目录行在既有字节列位显示的「N 项」）只有
 *   `Index.ets` 里的**会话内** `dirCountCache: Map<string, DirCountEntry>`。
 *   退出重开后整张表清空，每个目录行又回到「…」，靠空闲心跳逐个
 *   `fs.listFile` 重算；TTL 一到也会无条件重列举，即使目录内容毫无变化。
 *   同时档案新增 / 删除 / 内容变化只失效了「本层目录行」，父层显示当前
 *   目录的那一行仍留着旧数字 —— 数量没有被缓存，也没有被正确更新。
 *
 *  本模块的口径（与 R64 / R310 严格同源）：
 *   · 数量 = 该目录**下一层**的可见条目数（过滤空名 / `.` / `..` / 点隐藏文件），
 *     不递归、不 stat；嵌套目录本身只算 1 项，绝不展开（R64 既有口径）。
 *   · `sig` = 该层**名字集合**的顺序无关签名。名字集合决定数量，排序重排
 *     rows 不会改变签名；增删档案 / 改名必然改变签名；内容变化（size / mtime）
 *     由 R310 `dirMetaChangedOf` 负责检测，并在这里触发一次重算落地。
 *   · 缓存计划三态（`dccPlanOf`）：
 *       REUSE  —— 缓存新鲜，直接用旧数字，零 IO；
 *       TOUCH  —— TTL 到期但名字签名一致（内容确认没变），只刷新 at 续期，
 *                 **不重列举**，这就是「避免重复计算」的关键；
 *       RESCAN —— 缺失 / PENDING / 失败过期 / 签名变化，才允许真异步列举。
 *
 *  持久化格式（全部可打印字符，绝不引入 XML 非法控制字符）：
 *    层间 ';'，字段间 ','，path 用 encodeURIComponent 转义。
 *    一条 = enc(path),state,count,images,at,born,sig
 *    state 走 R64 四态；at = 上次核对时刻，born = 上次**真实列举复核**时刻；
 *    sig 为 8 位小写十六进制（缺失 = 空串）。
 *
 *  `born` 的用途：签名一致时 TTL 到期只续期（零 IO），但无限续期会让
 *  「从没进过、元数据也没更新」的目录永远不复核 ⇒ 每 DCC_VERIFY_MAX_MS
 *  后台真列举复核一次（R313：旧数字继续显示，不回「…」），把准确性兜回来；
 *  扫描预算仍由 R64 的 DC_SCAN_PER_TICK 限流。
 *
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态；
 *  可用 Node 24 的 `node --experimental-strip-types` 直接回归。
 */

import { DC_PENDING, DC_OK, DC_EMPTY, DC_FAIL, DC_ENTRY_CAP,
  dcExpiredOf, dcVisibleNamesOf } from './DirCount.ts';
import type { DirCountEntry } from './DirCount.ts';

/** R315：最多保留的目录层数。一层目录常有几十个子目录（实机截图 30+ 行），
 *  R311 的 12 层装不下整层，扫出来的数量刚落盘就被 dccMergeOf 挤掉，
 *  于是重开只剩「…」，看起来就是「数量不更新」。64 层足够覆盖一层完整清单。 */
export const DCC_MAX_ENTRIES: number = 64;
/** R315：编码文本总长上限（preferences 是轻量 KV，绝不塞大 value）。
 *  64 条 × 平均 150 字符 ≈ 10 KB，24 KB 留足长路径余量，仍远低于
 *  R312 的 256 KB 写入护栏。 */
export const DCC_MAX_CHARS: number = 24000;
/** 单目录计数封顶，与 R64 DC_ENTRY_CAP 同源，防御异常大目录。 */
export const DCC_MAX_ROWS: number = DC_ENTRY_CAP;
/** 强制复核周期：即使名字签名一直一致，也至少每 1 小时真列举复核一次，
 *  避免「无限续期」把外部改动永久漏掉；空闲 + 每次最多 2 个目录，开销可忽略。 */
export const DCC_VERIFY_MAX_MS: number = 3600000;

/** 缓存计划：复用 / 续期 / 重扫。数字常量而非 enum：ArkTS 对纯数值常量最稳。 */
export const DCC_REUSE: number = 0;
export const DCC_TOUCH: number = 1;
export const DCC_RESCAN: number = 2;

/** 回前台 / 冷启动补刷 / mtime 变化时的「对账」决策（R313）。
 *  背景：`invalidateDirCounts()` 原本无条件把会话内与磁盘两份缓存一起打回
 *  PENDING —— 重开一次就把刚恢复的「N 项」洗成「…」，空闲心跳再逐个
 *  `fs.listFile` 重读目录，长期缓存形同虚设。现在只失效「签名证明变过」的层。 */
export const DCC_RESUME_KEEP: number = 0;    // 沿用磁盘权威数字，零 IO
export const DCC_RESUME_VERIFY: number = 1;  // 数字继续显示，空闲时后台真列举复核一次
export const DCC_RESUME_DROP: number = 2;    // 真变化 / 缺失 / 失败，回「…」等重扫

/** 一条持久化的目录内容量缓存。 */
export interface DccEntry {
  path: string;    // 目录路径（编码前 / 解码后原文）
  state: number;   // DC_PENDING / DC_OK / DC_EMPTY / DC_FAIL
  count: number;   // 可见条目数（PENDING / FAIL 时为 0）
  images: number;  // 其中可预览图片张数（诊断用）
  at: number;      // 统计落地时刻（ms），0 = 缺失 / 已失效
  born: number;    // 上次真实列举复核时刻（ms），0 = 老版本数据 / 未知
  sig: string;     // 该层名字集合签名（8 位 hex），缺失 = 空串
}

function dccEncode(s: string): string {
  try {
    return encodeURIComponent(s);
  } catch (e) {
    return '';
  }
}

function dccDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return '';
  }
}

function dccFinite(v: number): boolean {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 状态归一：只认 R64 四态，脏值一律回 PENDING（不把旧数字当权威）。 */
export function dccSafeStateOf(v: number): number {
  if (!dccFinite(v)) {
    return DC_PENDING;
  }
  const n: number = Math.floor(v);
  if (n === DC_OK || n === DC_EMPTY || n === DC_FAIL) {
    return n;
  }
  return DC_PENDING;
}

/** 计数归一：有限整数、夹在 [0, DCC_MAX_ROWS]；脏值回 0。 */
export function dccSafeCountOf(v: number): number {
  if (!dccFinite(v) || v <= 0) {
    return 0;
  }
  const n: number = Math.floor(v);
  return n > DCC_MAX_ROWS ? DCC_MAX_ROWS : n;
}

/** 时间戳归一：只认有限正整数；时钟未就绪 / 回拨脏值回 0（= 已失效）。 */
export function dccSafeAtOf(v: number): number {
  if (!dccFinite(v) || v <= 0) {
    return 0;
  }
  return Math.floor(v);
}

/** 签名归一：只认 8 位小写十六进制，脏值回空串（= 无签名可比）。 */
export function dccSafeSigOf(v: string): string {
  if (typeof v !== 'string' || v.length !== 8) {
    return '';
  }
  for (let i: number = 0; i < 8; i++) {
    const c: string = v.charAt(i);
    const isDigit: boolean = c >= '0' && c <= '9';
    const isHex: boolean = c >= 'a' && c <= 'f';
    if (!isDigit && !isHex) {
      return '';
    }
  }
  return v;
}

/** 名字集合签名：顺序无关（左栏排序 / 重扫不改变签名）、与 R64 可见条目同口径。
 *  用 31 多项式哈希：`h*31 < 2^37`，不触 JS number 精度上限，ArkTS / Node 同结果。
 *  混入条目数，避免 ['ab','c'] 与 ['a','bc'] 之类别名碰撞；空集合返回固定非零常量。 */
export function dccSigOf(names: Array<string>): string {
  const visible: Array<string> = dcVisibleNamesOf(names, true, DCC_MAX_ROWS);
  const sorted: Array<string> = visible.slice();
  sorted.sort();
  let h: number = 2166136261 >>> 0;
  h = (h * 31 + sorted.length) >>> 0;
  for (let i: number = 0; i < sorted.length; i++) {
    const s: string = sorted[i] + ':';   // 项间分隔，避免拼接歧义
    h = (h * 31 + s.length) >>> 0;
    for (let j: number = 0; j < s.length; j++) {
      h = (h * 31 + s.charCodeAt(j)) >>> 0;
    }
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

/** 缓存签名：把「名字集合签名」与「完整可见条目数」再混合一次。
 *  为什么要混 count：R310 元数据每层只记前 64 个名字（DM_MAX_NAMES），
 *  大目录第 65 项之后的增删不会改变名字签名，但**必然改变条目数** ⇒
 *  混入 count 后签名仍能感知尾部增删，且顺序无关、跨会话可复算。
 *  调用方两侧（真实列举落地 / 心跳派生）都用本函数，口径唯一。 */
export function dccSigForCountOf(names: Array<string>, count: number): string {
  const base: string = dccSigOf(names);
  let h: number = 0;
  for (let i: number = 0; i < base.length; i++) {
    h = (h * 31 + base.charCodeAt(i)) >>> 0;
  }
  const s: string = dccSafeCountOf(count) + ':';
  for (let i: number = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

/** 构造 / 归一化一条缓存（所有外部写入的唯一入口）。 */
export function dccEntryOf(path: string, state: number, count: number,
  images: number, at: number, sig: string, born: number = 0): DccEntry {
  const st: number = dccSafeStateOf(state);
  const okCount: boolean = st === DC_OK || st === DC_EMPTY;
  return {
    path: path,
    state: st,
    count: okCount ? dccSafeCountOf(count) : 0,
    images: okCount ? dccSafeCountOf(images) : 0,
    at: st === DC_PENDING ? 0 : dccSafeAtOf(at),
    born: dccSafeAtOf(born),
    sig: dccSafeSigOf(sig)
  };
}

/** 编码：只收尾部 DCC_MAX_ENTRIES 层、总长封顶；单行超长或总长将超限时
 *  直接停止，绝不截断出半条记录。同路径去重保留最后一份。 */
export function encodeDccText(entries: Array<DccEntry>, maxChars: number): string {
  if (entries.length === 0 || !(maxChars > 0)) {
    return '';
  }
  const cap: number = maxChars;
  const start: number = entries.length > DCC_MAX_ENTRIES ? entries.length - DCC_MAX_ENTRIES : 0;
  const lines: Array<string> = [];
  let total: number = 0;
  for (let i: number = start; i < entries.length; i++) {
    const e: DccEntry = dccEntryOf(entries[i].path, entries[i].state, entries[i].count,
      entries[i].images, entries[i].at, entries[i].sig, entries[i].born);
    const p: string = dccEncode(e.path);
    if (p.length === 0) {
      continue;
    }
    const line: string = p + ',' + e.state + ',' + e.count + ',' + e.images + ',' +
      e.at + ',' + e.born + ',' + e.sig;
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

/** 解码并逐段校验：坏转义 / 字段数不对 / 数值 NaN / 空路径一律跳过；
 *  同层重复保留最后一份；层数封顶。读失败与缺记录的调用方都拿到空数组。 */
export function decodeDccText(text: string, maxEntries: number): Array<DccEntry> {
  const out: Array<DccEntry> = [];
  if (typeof text !== 'string' || text.length === 0 || !(maxEntries > 0)) {
    return out;
  }
  const lines: Array<string> = text.split(';');
  for (let i: number = 0; i < lines.length; i++) {
    const f: Array<string> = lines[i].split(',');
    if (f.length !== 7) {
      continue;
    }
    const p: string = dccDecode(f[0]);
    if (p.length === 0) {
      continue;
    }
    const st: number = Number(f[1]);
    const cnt: number = Number(f[2]);
    const img: number = Number(f[3]);
    const at: number = Number(f[4]);
    const born: number = Number(f[5]);
    if (!dccFinite(st) || !dccFinite(cnt) || !dccFinite(img) ||
      !dccFinite(at) || !dccFinite(born)) {
      continue;
    }
    const e: DccEntry = dccEntryOf(p, st, cnt, img, at, f[6], born);
    let hit: number = -1;
    for (let k: number = 0; k < out.length; k++) {
      if (out[k].path === p) {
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
  return out.length > maxEntries ? out.slice(out.length - maxEntries) : out;
}

/** 按精确路径串查一条；路径归一（尾斜杠 / 多种 URI 写法）由调用方 sameDirPath 负责。 */
export function dccFindOf(entries: Array<DccEntry>, path: string): DccEntry | undefined {
  if (path.length === 0) {
    return undefined;
  }
  for (let i: number = 0; i < entries.length; i++) {
    if (entries[i].path === path) {
      return entries[i];
    }
  }
  return undefined;
}

/** 同路径替换、其余保留、尾部封顶（LRU 语义由调用方维护顺序）。 */
export function dccMergeOf(entries: Array<DccEntry>, fresh: DccEntry,
  maxEntries: number): Array<DccEntry> {
  const out: Array<DccEntry> = [];
  for (let i: number = 0; i < entries.length; i++) {
    if (entries[i].path !== fresh.path) {
      out.push(entries[i]);
    }
  }
  out.push(fresh);
  const cap: number = maxEntries > 0 ? maxEntries : DCC_MAX_ENTRIES;
  return out.length > cap ? out.slice(out.length - cap) : out;
}

/** 内容是否变化：没有缓存 / 没有签名 / 名字签名不一致一律视为变化。
 *  「变化」= 旧数量不再可信，必须由真实列举重算落地。 */
export function dccChangedOf(cached: DccEntry | undefined, sig: string): boolean {
  if (cached === undefined) {
    return true;
  }
  const s: string = dccSafeSigOf(sig);
  if (s.length === 0 || cached.sig.length === 0) {
    return true;
  }
  return cached.sig !== s;
}

/** 缓存计划三态（本轮核心决策，纯函数、当场可重算）：
 *  · PENDING / 缺失恒 RESCAN；
 *  · 有可比签名且一致 → 内容确认没变：TTL 到期只 TOUCH 续期（零 IO），否则 REUSE；
 *  · 签名不一致 → 立即 RESCAN（档案新增 / 删除 / 改名，不必等 TTL）；
 *  · 无可比签名 → 退化为 R64 的 TTL 判定（保守重扫，结果依然准确）。 */
export function dccPlanOf(entry: DccEntry | undefined, now: number,
  ttlMs: number, sig: string): number {
  if (entry === undefined || entry.state === DC_PENDING) {
    return DCC_RESCAN;
  }
  const s: string = dccSafeSigOf(sig);
  if (s.length > 0 && entry.sig.length > 0) {
    if (s !== entry.sig) {
      return DCC_RESCAN;
    }
    // 失败态沿用 R64 语义：TTL 内保留「失败」不重扫，到期才重试，绝不续期伪装。
    if (entry.state === DC_FAIL) {
      return dcExpiredOf(entry.at, now, ttlMs) ? DCC_RESCAN : DCC_REUSE;
    }
    // TTL 非法 / 时钟回拨一律不做「续期」伪装，按真实重扫重试；
    //  否则时钟跳变后的旧数字会被一直延寿，失去兜底。
    if (!(ttlMs > 0) || now < entry.at) {
      return DCC_RESCAN;
    }
    // R313：签名一致时「到点复核」不再把展示打回「…」——旧数字仍是权威，
    //  由调用方 dccVerifyWantedOf 登记后台真列举，settle 时再回写权威数字。
    //  这样重开立即显示档案数，同时外部改动仍能被 1 小时一次的对账兜住。
    return dcExpiredOf(entry.at, now, ttlMs) ? DCC_TOUCH : DCC_REUSE;
  }
  // R313 + R315：磁盘条目是「真实列举 / 空闲扫描」落地的**权威数字**。
  //  sig 为空 = 当时没有 R310 元数据可比（扫描新建的条目），不是「内容未知」：
  //  · 元数据仍不可比 ⇒ 沿用长期缓存（TTL 到期只 TOUCH 续期），绝不在每次
  //    心跳 / 重开把「N 项」打回「…」再重读目录（实机「不更新」的直接表现）；
  //  · 元数据首次可得 ⇒ 没有可比签名，RESCAN 一次把真签名落地（每层仅一次）；
  //  · 两种情况都由 dccVerifyWantedOf(born) 每 1 小时后台真列举复核兜准确性。
  if (entry.state === DC_OK || entry.state === DC_EMPTY) {
    if (entry.sig.length === 0 && s.length > 0) {
      return DCC_RESCAN;
    }
    return dcExpiredOf(entry.at, now, ttlMs) ? DCC_TOUCH : DCC_REUSE;
  }
  return dcExpiredOf(entry.at, now, ttlMs) ? DCC_RESCAN : DCC_REUSE;
}

/** 是否该做一次后台真列举复核（born 到期护栏，与展示解耦）。 */
export function dccVerifyWantedOf(entry: DccEntry, now: number): boolean {
  return entry.born > 0 && now >= entry.born && now - entry.born >= DCC_VERIFY_MAX_MS;
}

/** 对账决策：回前台 / 重扫 / mtime 变化时决定「沿用 / 后台复核 / 失效」。
 *  · 只有「有可比签名且不一致」才 DROP（档案真的新增 / 删除 / 改名）；
 *  · 失败态交由 R64 的 TTL 重试，不把权威数字续期成伪装；
 *  · 签名不可比但磁盘有权威签名 ⇒ 沿用长期缓存，由后台复核兜准确性；
 *  · TTL 非法 / 时钟回拨 ⇒ 失效重扫一次（dcExpiredOf 同源口径）。 */
export function dccResumeOf(entry: DccEntry | undefined, now: number,
  ttlMs: number, sig: string): number {
  if (entry === undefined || entry.state === DC_PENDING || entry.state === DC_FAIL) {
    return DCC_RESUME_DROP;
  }
  const s: string = dccSafeSigOf(sig);
  if (s.length > 0 && entry.sig.length > 0 && s !== entry.sig) {
    return DCC_RESUME_DROP;
  }
  if (!(ttlMs > 0) || now < entry.at) {
    return DCC_RESUME_DROP;
  }
  return dccVerifyWantedOf(entry, now) ? DCC_RESUME_VERIFY : DCC_RESUME_KEEP;
}

/** 续期：只刷新 at，count / state / sig / born 一律不动（不重列举）。 */
export function dccTouchOf(entry: DccEntry, now: number): DccEntry {
  return {
    path: entry.path, state: entry.state, count: entry.count,
    images: entry.images, at: dccSafeAtOf(now), born: entry.born, sig: entry.sig
  };
}

/** 失效：回到 PENDING 等重扫，**保留 sig 与 born** 作为「上次看到的内容」；
 *  旧数字绝不再当权威展示，也不会拿旧 sig 去骗过下一次变化检测。 */
export function dccInvalidateOf(entry: DccEntry): DccEntry {
  return {
    path: entry.path, state: DC_PENDING, count: 0,
    images: 0, at: 0, born: entry.born, sig: entry.sig
  };
}

/** 一次真列举 / 空闲扫描复核完成：数字、at、born、签名一起落地。
 *  born 重置为 now ⇒ 下一次强制复核从这次算起，绝不每心跳重扫。 */
export function dccRefreshedOf(entry: DccEntry, state: number, count: number,
  images: number, sig: string, now: number): DccEntry {
  return dccEntryOf(entry.path, state, count, images, now, sig, now);
}

/** R315：扫描结果落地磁盘权威条目的唯一决策（纯函数，调用方只负责 merge + 置脏）。
 *  返回 undefined = 不写盘；返回新条目 = 需要 dccMergeOf。
 *
 *  为什么必须允许「old 缺失时新建」：R311 的 refreshDirCountDiskFromScan 遇到
 *  `findDirCountDisk(uri) === undefined` 直接 return，于是左栏当前层几十个子目录
 *  里，只有被真实 openFolder 打开过的 3 个能落盘；其余靠空闲心跳算出的「N 项」
 *  只进会话内 Map，TTL（默认 5 分钟）一到就回「…」，重开 APP 全丢 ——
 *  这正是「档案数目不更新 / 再次进入会重新读取目录」的根因。
 *
 *  · PENDING / FAIL 绝不写盘（旧权威值等重试）；
 *  · 签名不可比且 old 有权威签名时保留旧签名，绝不拿空名字集合造假签名（R313）；
 *  · 数字 / 状态 / 图片数 / 签名全没变时零写盘；
 *  · born 重置为 now，1 小时后台复核从这次起算。 */
export function dccScanWriteOf(old: DccEntry | undefined, path: string,
  state: number, count: number, images: number, sig: string,
  now: number): DccEntry | undefined {
  const st: number = dccSafeStateOf(state);
  if (st === DC_PENDING || st === DC_FAIL) {
    return undefined;
  }
  const useSig: string = old !== undefined && sig.length === 0 && old.sig.length > 0
    ? old.sig : dccSafeSigOf(sig);
  const fresh: DccEntry = dccEntryOf(old !== undefined ? old.path : path,
    st, count, images, now, useSig, now);
  if (old !== undefined && old.state === fresh.state && old.count === fresh.count &&
    old.images === fresh.images && old.sig === fresh.sig) {
    return undefined;
  }
  return fresh;
}

/** 持久化条目 → R64 会话内条目（显式构造，避免 ArkTS 结构类型多吃字段）。 */
export function dccToSessionOf(entry: DccEntry): DirCountEntry {
  return { state: entry.state, count: entry.count, images: entry.images, at: entry.at };
}

/** 计划码 → 诊断文案（hilog 用；状态栏文案不动，零 UI 回归）。 */
export function dccHintOf(plan: number): string {
  if (plan === DCC_REUSE) {
    return '内容量命中缓存';
  }
  if (plan === DCC_TOUCH) {
    return '内容量缓存未变化，已续期';
  }
  return '内容量缓存需重算';
}
