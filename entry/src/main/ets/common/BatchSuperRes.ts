/**
 * common/BatchSuperRes.ts — 第二百五十五轮：**目录批量超分 + 缓存管理的规则层（纯函数）**
 *
 * 需求：
 *   · 自动扫描同一目录中的图片（**不递归**），按**可配置门槛**筛选（低于门槛才处理）；
 *   · 执行超分并把结果**完整写入缓存**（独立后缀，绝不覆盖原图）；
 *   · **缓存命中判断**，避免重复处理；
 *   · 缓存**总大小上限 2GB**，超限时按"生成/访问时间从旧到新"释放，直到低于上限；
 *   · 覆盖扫描 / 筛选 / 写入 / 命中 / 容量统计 / 旧缓存释放 / 异常处理。
 *
 * 本模块零 SDK / 零 IO / 零全局状态：只做判定、命名与淘汰计算，
 * 便于静态契约测试直接跑。真正的文件 IO 与模型调用在 services/BatchSuperResService.ts。
 */

// ---------------------------------------------------------------- 配置

export interface BatchSrConfig {
  /** 分辨率门槛（**长边**像素）：低于它才需要超分。 */
  minEdge: number;
  /** 缓存标识后缀（**仅用于记忆/日志标注，不再生成文件**）。
   *  第二百六十三轮：缓存改为进程内 PixelMap 池，不落盘、不在用户目录留痕迹。 */
  cacheSuffix: string;
  /** 输出编码格式（**当前不再使用**：缓存保存 PixelMap，不做有损编码）。 */
  outFormat: string;
  /** 是否递归子目录（默认 false）。 */
  recursive: boolean;
  /** 单文件超时（毫秒）。 */
  perFileTimeoutMs: number;
}

export const BATCH_SR_DEFAULTS: BatchSrConfig = {
  minEdge: 2048,
  cacheSuffix: '.sr',
  outFormat: 'image/jpeg',
  recursive: false,
  // 第二百五十七轮：30s → **8s**。单张路径是 2.5s；批量给 3 倍余量足够，
  //  30s 会让"模型不可用"时 5 张干等 2.5 分钟，用户以为程序卡死。
  perFileTimeoutMs: 8000
};

/** 缓存总大小上限：**2GB**（需求明确）。 */
export const BATCH_SR_CACHE_CAP_BYTES: number = 2 * 1024 * 1024 * 1024;

/** 常见图片扩展名（小写含点）。 */
export const BATCH_SR_IMAGE_EXT: Array<string> = [
  '.jpg', '.jpeg', '.png', '.bmp', '.webp', '.heic', '.heif', '.gif', '.tif', '.tiff'
];

/** 门槛合理范围：<64 无意义，>16384 超出设备能力。 */
export const BATCH_SR_MIN_EDGE_FLOOR: number = 64;
export const BATCH_SR_MIN_EDGE_CEIL: number = 16384;

/** 缓存文件识别用的固定标记：只有带这个后缀的才是我们生成的缓存。
 *  单独抽出来是为了"扫描时跳过自己生成的缓存"，避免把缓存当原图再超分。 */
export const BATCH_SR_DEFAULT_SUFFIX: string = '.sr';

// ---------------------------------------------------------------- 配置规整

function clampInt(v: number, lo: number, hi: number, fallback: number): number {
  const n: number = Number(v);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  const i: number = Math.round(n);
  if (i < lo) {
    return lo;
  }
  if (i > hi) {
    return hi;
  }
  return i;
}

/**
 * 把外部配置规整成合法值（**唯一入口**）。
 *
 * 原则：非法项回落默认，绝不因为一个配置写错就让整批任务失败。
 * 后缀必须"以点开头、不含路径分隔符"——否则会写到别的目录 / 越过原图。
 */
export function batchSrConfigOf(raw: Partial<BatchSrConfig> | undefined): BatchSrConfig {
  const d: BatchSrConfig = BATCH_SR_DEFAULTS;
  const r: Partial<BatchSrConfig> = raw !== undefined && raw !== null ? raw : {};
  const minEdge: number = clampInt(
    r.minEdge !== undefined ? (r.minEdge as number) : d.minEdge,
    BATCH_SR_MIN_EDGE_FLOOR, BATCH_SR_MIN_EDGE_CEIL, d.minEdge);
  let suffix: string = r.cacheSuffix !== undefined ? String(r.cacheSuffix) : d.cacheSuffix;
  if (suffix.length === 0 || suffix.charAt(0) !== '.' ||
    suffix.indexOf('/') >= 0 || suffix.indexOf('\\') >= 0) {
    suffix = d.cacheSuffix;
  }
  const fmt: string = r.outFormat !== undefined ? String(r.outFormat) : d.outFormat;
  const outFormat: string = fmt.length > 0 ? fmt : d.outFormat;
  const per: number = clampInt(
    r.perFileTimeoutMs !== undefined ? (r.perFileTimeoutMs as number) : d.perFileTimeoutMs,
    1000, 600000, d.perFileTimeoutMs);
  return {
    minEdge: minEdge,
    cacheSuffix: suffix,
    outFormat: outFormat,
    // 递归默认 false：显式 true 才递归（需求默认不递归）。
    recursive: r.recursive === true,
    perFileTimeoutMs: per
  };
}

// ---------------------------------------------------------------- 扫描筛选

/** 取小写扩展名（含点）；没有扩展名返回 ''。 */
export function extOfName(name: string): string {
  const n: string = String(name);
  const dot: number = n.lastIndexOf('.');
  if (dot <= 0 || dot === n.length - 1) {
    return '';
  }
  return n.substring(dot).toLowerCase();
}

/** 是否常见图片文件。 */
export function isImageName(name: string): boolean {
  const e: string = extOfName(name);
  if (e.length === 0) {
    return false;
  }
  for (let i: number = 0; i < BATCH_SR_IMAGE_EXT.length; i++) {
    if (BATCH_SR_IMAGE_EXT[i] === e) {
      return true;
    }
  }
  return false;
}

/**
 * 这个文件名是不是**我们自己生成的缓存**（`name.sr.jpg`）。
 * 扫描时必须排除，否则会"对缓存再做一次超分"，越滚越多。
 */
export function isCacheName(name: string, suffix: string): boolean {
  const n: string = String(name);
  const s: string = suffix.length > 0 ? suffix : BATCH_SR_DEFAULT_SUFFIX;
  const e: string = extOfName(n);
  if (e.length === 0) {
    return false;
  }
  const base: string = n.substring(0, n.length - e.length);
  return base.endsWith(s);
}

/** `photo.jpg` + `.sr` → `photo.sr.jpg`（后缀插在原扩展名**之前**）。
 *  非法输入（无扩展名 / 空名）返回 ''，调用方据此跳过并记失败原因。 */
export function cacheNameOf(name: string, suffix: string): string {
  const n: string = String(name);
  const s: string = suffix.length > 0 ? suffix : BATCH_SR_DEFAULT_SUFFIX;
  const e: string = extOfName(n);
  if (e.length === 0 || n.length <= e.length) {
    return '';
  }
  return n.substring(0, n.length - e.length) + s + e;
}

/** 筛选判定结果。 */
export const BSR_SCAN_OK: number = 0;          // 需要处理
export const BSR_SCAN_NOT_IMAGE: number = 1;   // 不是图片
export const BSR_SCAN_IS_CACHE: number = 2;    // 本身已是缓存
export const BSR_SCAN_BIG_ENOUGH: number = 3;  // 长边已达门槛，不必超分
export const BSR_SCAN_UNKNOWN_SIZE: number = 4;// 尺寸未知（读不出，通常是损坏）

/**
 * **是否值得超分**：只有"长边 < 门槛"才处理（需求：低于门槛才处理）。
 * 未知尺寸（<=0）单独归类，便于统计里把"读不出尺寸"与"够大跳过"分开。
 */
export function batchScanVerdictOf(name: string, srcEdge: number, cfg: BatchSrConfig): number {
  if (!isImageName(name)) {
    return BSR_SCAN_NOT_IMAGE;
  }
  if (isCacheName(name, cfg.cacheSuffix)) {
    return BSR_SCAN_IS_CACHE;
  }
  const e: number = Number(srcEdge);
  if (!Number.isFinite(e) || e <= 0) {
    return BSR_SCAN_UNKNOWN_SIZE;
  }
  return e < cfg.minEdge ? BSR_SCAN_OK : BSR_SCAN_BIG_ENOUGH;
}

// ---------------------------------------------------------------- 缓存命中

/**
 * **缓存命中判定**：同名缓存已存在，且"参数未变化"才算命中。
 *
 * "参数未变化"用**源文件指纹**表达：源文件大小 + 最后修改时间。
 * 只比名字不够 —— 用户可能替换了同名图片；只比大小也不够 —— 可能改过但等高。
 * 两者都相同即视为同一份输入（与 make 等工具同思路），可安全复用缓存。
 *
 * @param cachedSize   已存在缓存的文件大小（字节）；<=0 视为不存在
 * @param srcSize      源文件大小
 * @param srcMtimeMs   源文件最后修改时间（毫秒）
 * @param stamp        缓存旁记录里存下的指纹（格式见 cacheStampOf）
 */
export function cacheHitOf(cachedSize: number, srcSize: number, srcMtimeMs: number,
  stamp: string): boolean {
  if (!(Number(cachedSize) > 0)) {
    return false;                 // 缓存不存在 / 空文件
  }
  const s: string = String(stamp);
  if (s.length === 0) {
    return false;                 // 没有指纹记录：无法证明参数未变，宁可重做
  }
  return s === cacheStampOf(srcSize, srcMtimeMs);
}

/** 源文件指纹：`大小@毫秒`。纯字符串，便于写进旁注文件或文件名。 */
export function cacheStampOf(srcSize: number, srcMtimeMs: number): string {
  const sz: number = Number(srcSize) > 0 ? Math.round(Number(srcSize)) : 0;
  const mt: number = Number(srcMtimeMs) > 0 ? Math.round(Number(srcMtimeMs)) : 0;
  return sz + '@' + mt;
}

// ---------------------------------------------------------------- 容量与淘汰

/** 一条缓存记录（容量统计与淘汰都用它）。 */
export interface BatchCacheEntry {
  /** 缓存文件完整路径（或 uri），作为唯一键。 */
  key: string;
  /** 文件大小（字节）。 */
  bytes: number;
  /** 生成 / 最后访问时间（毫秒）。淘汰按它**从旧到新**。 */
  atMs: number;
}

export interface BatchEvictPlan {
  /** 需要删除的缓存键（按"最旧优先"顺序）。 */
  evict: Array<string>;
  /** 淘汰后预计占用（字节）。 */
  remainBytes: number;
  /** 是否仍然超限（极端情况：全删了还超，或单条就比上限大）。 */
  stillOver: boolean;
}

/**
 * **容量淘汰计划**：让总占用降到上限以下。
 *
 * 规则（需求原文）："当新增缓存会超出上限时，按生成或访问时间从旧到新自动释放，
 * 直到占用低于上限"。
 *
 * 实现要点：
 *  · 入参 `entries` 是**当前已有**的缓存；`incomingBytes` 是即将写入的新缓存。
 *  · 先按 `atMs` **升序**（旧 → 新）排序，再从头删，直到 `总占用 + 新增 <= 上限`。
 *  · **只删到"低于上限"为止**，不多删一张（避免每次写入都把缓存清空）。
 *  · `protectKey`：正在读/正在写的这一条不删（否则刚生成就被自己删掉）。
 *  · 若删光仍超限（单文件就比上限大），返回 `stillOver=true`，由调用方决定
 *    是放弃写入还是允许这一张超额落盘（默认放弃，保证"低于上限"这条硬约束）。
 */
export function batchEvictPlanOf(entries: Array<BatchCacheEntry>, incomingBytes: number,
  capBytes: number, protectKey: string): BatchEvictPlan {
  const cap: number = Number(capBytes) > 0 ? Number(capBytes) : BATCH_SR_CACHE_CAP_BYTES;
  const add: number = Number(incomingBytes) > 0 ? Math.round(Number(incomingBytes)) : 0;
  // 拷贝后排序：不改调用方数组
  const sorted: Array<BatchCacheEntry> = [];
  let total: number = 0;
  for (let i: number = 0; i < entries.length; i++) {
    const e: BatchCacheEntry = entries[i];
    const b: number = Number(e.bytes) > 0 ? Math.round(Number(e.bytes)) : 0;
    total += b;
    sorted.push({ key: e.key, bytes: b, atMs: Number(e.atMs) || 0 });
  }
  sorted.sort((a: BatchCacheEntry, b: BatchCacheEntry) => a.atMs - b.atMs);

  const evict: Array<string> = [];
  let remain: number = total;
  for (let i: number = 0; i < sorted.length; i++) {
    if (remain + add <= cap) {
      break;                       // 已经装得下，停手（不多删）
    }
    const e: BatchCacheEntry = sorted[i];
    if (e.key === protectKey) {
      continue;                    // 保护的这条跳过（不删自己）
    }
    evict.push(e.key);
    remain -= e.bytes;
  }
  return {
    evict: evict,
    remainBytes: remain,
    stillOver: remain + add > cap
  };
}

/** 一组条目按 atMs 从旧到新排序（访问时间更新时也用同一比较）。 */
export function sortCacheOldestFirst(entries: Array<BatchCacheEntry>): Array<BatchCacheEntry> {
  const out: Array<BatchCacheEntry> = entries.slice();
  out.sort((a: BatchCacheEntry, b: BatchCacheEntry) => a.atMs - b.atMs);
  return out;
}

// ---------------------------------------------------------------- 结果记录

export const BSR_OK: number = 0;
export const BSR_SKIP_HIT: number = 1;      // 缓存命中，跳过
export const BSR_SKIP_BIG: number = 2;      // 已达门槛
export const BSR_FAIL_DECODE: number = 3;   // 解码失败（损坏）
export const BSR_FAIL_PERM: number = 4;     // 无权限
export const BSR_FAIL_MODEL: number = 5;    // 模型 / 服务失败
export const BSR_FAIL_TIMEOUT: number = 6;  // 超时
export const BSR_FAIL_WRITE: number = 7;    // 缓存写入失败
export const BSR_FAIL_CAP: number = 8;      // 被容量上限拒绝

/** 一条处理结果。 */
export interface BatchItemResult {
  name: string;
  status: number;
  /** 失败 / 跳过原因（成功为空串）。 */
  reason: string;
}

/** 整批汇总（成功 / 跳过 / 失败 三类计数 + 明细）。 */
export interface BatchSummary {
  ok: number;
  skipped: number;
  failed: number;
  items: Array<BatchItemResult>;
}

/** 状态 → 中文原因（唯一真值源，界面与日志共用，避免两处说法不一致）。 */
export function batchStatusTextOf(status: number): string {
  if (status === BSR_OK) {
    return '已超分';
  }
  if (status === BSR_SKIP_HIT) {
    return '缓存命中，跳过';
  }
  if (status === BSR_SKIP_BIG) {
    return '已达门槛，无需超分';
  }
  if (status === BSR_FAIL_DECODE) {
    return '解码失败（文件可能损坏）';
  }
  if (status === BSR_FAIL_PERM) {
    return '无权限访问';
  }
  if (status === BSR_FAIL_MODEL) {
    return '超分服务失败';
  }
  if (status === BSR_FAIL_TIMEOUT) {
    return '处理超时';
  }
  if (status === BSR_FAIL_WRITE) {
    return '缓存写入失败';
  }
  if (status === BSR_FAIL_CAP) {
    return '超出缓存上限，已放弃写入';
  }
  return '未知状态';
}

/** 把一条结果并入汇总（**唯一累加点**，保证三类计数与明细永远一致）。 */
export function batchSummaryAdd(sum: BatchSummary, r: BatchItemResult): void {
  sum.items.push(r);
  if (r.status === BSR_OK) {
    sum.ok++;
    return;
  }
  if (r.status === BSR_SKIP_HIT || r.status === BSR_SKIP_BIG) {
    sum.skipped++;
    return;
  }
  sum.failed++;
}

export function batchSummaryNew(): BatchSummary {
  return { ok: 0, skipped: 0, failed: 0, items: [] };
}

/** 汇总成一行文案（状态栏 / 日志用）。 */
export function batchSummaryTextOf(sum: BatchSummary): string {
  return '超分 ' + sum.ok + ' 张 · 跳过 ' + sum.skipped + ' 张 · 失败 ' + sum.failed + ' 张';
}
