/**
 * common/DirCountScan.ts —— 左栏目录计数「快且稳定跑完」的调度真值源（R314）
 *
 *  背景 / 症状（实机反馈）：左栏目录扫描档案数量很慢，平均一个目录等很久，
 *  而且扫到一半会停住不再继续。逐段核对 R64 调度链后定位到四条叠加根因：
 *
 *   ① 单目录慢：`listDirCount()` 把 `dirCandidates()` 生成的全部 URI 写法
 *      （raw / decode / FileUri.path / FileUri.toString / realPath / hierPath，
 *      常见 5~6 种）**串行** `await fs.listFile`，只在拿到非空结果时早停。
 *      网络目录（NAS）每个失败写法动辄数百毫秒到数秒，空目录 / 前几个写法
 *      列不出时会把整串候选跑完 ⇒ 单目录耗时 ≈ 各候选耗时之和。
 *   ② 一层慢：`runDirCountBatch()` 一条批内也是串行递归，一次心跳只有 2 个
 *      目标、心跳 3 秒 ⇒ 20 个子目录光排队就要 30 秒。
 *   ③ 中途停止（主犯甲）：`DC_SCAN_TIMEOUT_MS=4000` 的 watchdog 触发时推进
 *      `dirCountScanToken` 并放闸，整批**剩余目标全部作废**，也不推进到下一个。
 *   ④ 中途停止（主犯乙）：`invalidateDirCounts()` 在 onPageShow / applyItems
 *      (keepView) / mtime 轮询 / TTL 变更四处被调用，结尾无条件推进代际号并
 *      `dirCountScanBusy=false` ⇒ 任何一次回前台或自动重扫都打断在途批次；
 *      下一心跳 `pickDirCountTargets` 又从 rows 头部重选头 2 个，后面的目录
 *      永远轮不到（饥饿）。
 *
 *  本模块的口径（与 R64 / R311 / R313 严格同源，不改统计口径）：
 *   · 数量仍是「下一层可见条目数」，`dcCountOf` / `mergeExploreNames` 逐字保留；
 *   · 候选**并发**发起、上限 `DCS_CAND_MAX` 个，耗时从 Σ 降为 max；
 *     仍合并所有成功列举结果（与 openFolder R35 多写法口径一致，不漏兄弟目录）；
 *   · 一批目标由 `DCS_PARALLEL` 个 worker 按共享游标领取，结算幂等；
 *     超时只判当前目录、继续领下一个，绝不作废整批；
 *   · `dcsPickOf` 按游标轮转选目标，保证每层每个目录都有机会被扫到；
 *   · 超时失败用 `dcsRetryAtOf` 给一个「下一心跳即过期」的 at，
 *     既不会把「失败」当权威数字挂满 TTL，也不会退化成每心跳洪泛重试。
 *
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态；
 *  可用 Node 24 的 `node --experimental-strip-types` 直接回归。
 */

/** 单目录最多并发尝试的 URI 写法数：4 与既有 warm 的 `.slice(0, 4)` 同口径，
 *  覆盖 raw / decode / FileUri.path / FileUri.toString 四种最可能成功的写法，
 *  与 openFolder 的 R35 多写法合并同源，不漏兄弟目录；绝不把整串候选全推给 NAS。 */
export const DCS_CAND_MAX: number = 4;
/** 一批同时在途的目录数：有限并发，绝不把整层目录一次性推给 NAS。 */
export const DCS_PARALLEL: number = 2;
/** 一次心跳最多登记的目标数（与 R64 DC_SCAN_PER_TICK 同源）。 */
export const DCS_BATCH_MAX: number = 8;
/** 领取游标越界 / 批次领完的返回值。 */
export const DCS_CLAIM_END: number = -1;

function dcsFinite(v: number): boolean {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 归一为有限非负整数，脏值（NaN / Infinity / 负数 / 小数）按 floor 后夹到 0。 */
function dcsSafeCount(v: number): number {
  if (!dcsFinite(v) || v <= 0) {
    return 0;
  }
  return Math.floor(v);
}

/** 候选裁剪：只保留前 cap 个写法，cap 非法回默认上限；绝不改入参。
 *  与 `dirCandidates` 的顺序约定一致：首个始终是最贴近 picker 原值的写法。 */
export function dcsCandOf(candidates: Array<string>, cap: number): Array<string> {
  const c: number = dcsSafeCount(cap) > 0 ? dcsSafeCount(cap) : DCS_CAND_MAX;
  const out: Array<string> = [];
  if (candidates === undefined || candidates === null) {
    return out;
  }
  const n: number = candidates.length < c ? candidates.length : c;
  for (let i: number = 0; i < n; i++) {
    out.push(candidates[i]);
  }
  return out;
}

/** 实际启动的 worker 数：不超过目标数，也不超过并发上限；空批次返回 0。 */
export function dcsWorkerCountOf(total: number, parallel: number): number {
  const t: number = dcsSafeCount(total);
  const p: number = dcsSafeCount(parallel) > 0 ? dcsSafeCount(parallel) : DCS_PARALLEL;
  if (t === 0) {
    return 0;
  }
  return t < p ? t : p;
}

/** worker 领取下一个目标下标；领完返回 DCS_CLAIM_END。 */
export function dcsClaimOf(next: number, total: number): number {
  const n: number = dcsSafeCount(next);
  const t: number = dcsSafeCount(total);
  return n < t ? n : DCS_CLAIM_END;
}

/** 整批是否结算完毕（每个目标恰好由 watchdog 或真实结果之一结算一次）。 */
export function dcsDoneOf(done: number, total: number): boolean {
  return dcsSafeCount(total) > 0 && dcsSafeCount(done) >= dcsSafeCount(total);
}

/** 该目标是否已结算（幂等判据，避免 watchdog 与真实结果双重落地 / 双重放闸）。 */
export function dcsSettledOf(list: Array<string>, uri: string): boolean {
  if (list === undefined || list === null || uri.length === 0) {
    return false;
  }
  for (let i: number = 0; i < list.length; i++) {
    if (list[i] === uri) {
      return true;
    }
  }
  return false;
}

/** 幂等登记一次结算：已登记返回原引用（零改动），否则返回追加后的新数组。 */
export function dcsSettleOf(list: Array<string>, uri: string): Array<string> {
  const src: Array<string> = list === undefined || list === null ? [] : list;
  if (uri.length === 0 || dcsSettledOf(src, uri)) {
    return src;
  }
  const out: Array<string> = [];
  for (let i: number = 0; i < src.length; i++) {
    out.push(src[i]);
  }
  out.push(uri);
  return out;
}

/** 轮转：从 cursor 开始按序重排（不改入参），让「从头选」变成「轮流选」。 */
export function dcsRotateOf(list: Array<string>, cursor: number): Array<string> {
  const src: Array<string> = list === undefined || list === null ? [] : list;
  const out: Array<string> = [];
  if (src.length === 0) {
    return out;
  }
  const c: number = dcsSafeCount(cursor) % src.length;
  for (let k: number = 0; k < src.length; k++) {
    out.push(src[(c + k) % src.length]);
  }
  return out;
}

/** 下一轮游标：按本轮待扫规模推进，空表 / 脏值回 0。 */
export function dcsNextCursorOf(cursor: number, len: number): number {
  const n: number = dcsSafeCount(len);
  if (n === 0) {
    return 0;
  }
  return dcsSafeCount(cursor) % n;
}

/** 按轮转游标挑本轮目标，最多 budget 个；budget 非法回 DCS_BATCH_MAX。 */
export function dcsPickOf(need: Array<string>, budget: number,
  cursor: number): Array<string> {
  const rotated: Array<string> = dcsRotateOf(need, cursor);
  const b: number = dcsSafeCount(budget) > 0 ? dcsSafeCount(budget) : DCS_BATCH_MAX;
  const n: number = rotated.length < b ? rotated.length : b;
  const out: Array<string> = [];
  for (let i: number = 0; i < n; i++) {
    out.push(rotated[i]);
  }
  return out;
}

/** 超时 / 异常失败后的 at：让 `dcExpiredOf` 在「下一次心跳」恰好判过期，
 *  从而下一轮就能重试，而不是把「失败」挂满整个 TTL（默认 5 分钟）。
 *  tickMs 传心跳周期；TTL 非法时退化为 at=0（恒过期，与 R64 PENDING 同义）。 */
export function dcsRetryAtOf(now: number, ttlMs: number, tickMs: number): number {
  const t: number = dcsSafeCount(now);
  const ttl: number = dcsSafeCount(ttlMs);
  const tick: number = dcsSafeCount(tickMs);
  if (t === 0 || ttl === 0) {
    return 0;
  }
  const at: number = t - ttl + (tick > 0 ? tick : 1);
  return at > 0 ? at : 0;
}

/** 并发候选耗时 = 最慢的一个（用于验证「Σ → max」的加速口径，零 IO）。 */
export function dcsParallelCostOf(costs: Array<number>): number {
  const src: Array<number> = costs === undefined || costs === null ? [] : costs;
  let mx: number = 0;
  for (let i: number = 0; i < src.length; i++) {
    const v: number = dcsSafeCount(src[i]);
    if (v > mx) {
      mx = v;
    }
  }
  return mx;
}

/** 串行候选耗时 = 全部之和（旧实现的口径，仅作对照 / 回归基线）。 */
export function dcsSerialCostOf(costs: Array<number>): number {
  const src: Array<number> = costs === undefined || costs === null ? [] : costs;
  let sum: number = 0;
  for (let i: number = 0; i < src.length; i++) {
    sum = sum + dcsSafeCount(src[i]);
  }
  return sum;
}
