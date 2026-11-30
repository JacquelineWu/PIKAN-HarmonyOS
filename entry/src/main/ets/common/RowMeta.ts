/**
 * common/RowMeta.ts —— 第一百一十八轮：左栏「日期列」的唯一真值源
 *
 * 用户要求：目录与档案的日期都必须显示**最后修改时间**，不能是别的时间。
 *
 * 关键事实（SDK 明确写着）：`@ohos.file.fs` 的 `Stat.mtime` /
 * 「value is the number of **seconds** elapsed since 00:00:00 on January 1, 1970」——
 * 是**秒**，不是毫秒。而旧代码 `new Date(mtime)` 直接把它当毫秒用，
 * 于是列表里显示的其实是 1970 年前后的错误日期（这正是「日期不对」的根因）。
 *
 * 本模块的职责：
 *   · 把「秒」统一换算成毫秒再格式化（`mtime >= 1e12` 视为已经是毫秒，兼容历史数据）；
 *   · 非法值（≤0 / NaN / Infinity）一律显示 '--'，不抛异常、不显示 1970；
 *   · 输出固定 'YY-MM-DD HH:mm'，与列表列宽估算（AC_DATE_SAMPLE）严格同格式。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器。
 */

/** 大于这个数就认为入参已经是毫秒（秒级时间戳在 5138 年前都到不了 1e12）。 */
const MTIME_MS_THRESHOLD: number = 1e12;

/** 把 stat 的时间戳统一成毫秒。非法值返回 0（调用方据此显示 '--'）。 */
export function mtimeMsOf(mtime: number): number {
  if (!(mtime > 0) || mtime === Infinity) {
    return 0;
  }
  return mtime >= MTIME_MS_THRESHOLD ? Math.floor(mtime) : Math.floor(mtime * 1000);
}

/** 两位补零。 */
function pad2(v: number): string {
  return v < 10 ? '0' + v : '' + v;
}

/** 最后修改时间 → 'YY-MM-DD HH:mm'（列表日期列的唯一格式）。
 *  ≤0 / NaN / Infinity → '--'（未知时间不伪造日期）。 */
export function metaDateTextOf(mtime: number): string {
  const ms: number = mtimeMsOf(mtime);
  if (ms <= 0) {
    return '--';
  }
  const d: Date = new Date(ms);
  const y: number = d.getFullYear();
  if (!(y > 1971)) {
    // 仍是 1970 级别的脏数据：宁可显示 '--'，也不给用户一个假日期。
    return '--';
  }
  return pad2(y % 100) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/** 该行是否真的有可显示的修改时间（供「日期列是否给占位符」之类的判断复用）。 */
export function metaDateKnownOf(mtime: number): boolean {
  return mtimeMsOf(mtime) > 0;
}
