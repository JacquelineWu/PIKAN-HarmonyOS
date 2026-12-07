/**
 * common/RowClick.ts —— 第一百二十一轮：左栏档案行的「单击 / 双击」判定唯一真值源
 *
 * 为什么不再用 TapGesture({ count: 2 })：
 *   行上同时挂了 `.onClick`（单击选中）与 `.gesture(TapGesture(count: 2))`（双击打开），
 *   两者在手势竞技场里互抢 —— 2in1 真机上内置 click 先成功，双击手势几乎永远轮不到，
 *   表现就是「双击打不开目录」。
 *   本文件把「双击」改成**按时间窗自己判**：每次 onClick 都算一次，
 *   两次点击落在同一行且间隔 ≤ ROW_DOUBLE_CLICK_MS 就是双击 —— 不依赖任何手势识别。
 *
 * 语义（与系统文件管理器一致）：
 *   第 1 次点击 → 选中（onTap）；
 *   第 2 次点击（同一行、时间窗内）→ 打开（onDblTap），并把状态清零，
 *   所以三连击不会「打开两次」，打开新目录后残留状态也不会误判下一行。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

/** 双击判定的时间窗（毫秒）。320ms 与 R109 分隔条双击阈值同源，手感一致。 */
export const ROW_DOUBLE_CLICK_MS: number = 320;

/** 一次点击判定后的结果：这次算不算双击 + 下一次判定要记住的「上一次点击」。 */
export interface RowClickPlan {
  /** true = 本次点击构成双击（调用方应走「打开」）。 */
  dbl: boolean;
  /** 下一次判定用的「上一次点击行号」；-1 = 没有（本次已消费或入参不合法）。 */
  nextIdx: number;
  /** 下一次判定用的「上一次点击时刻」；0 = 没有。 */
  nextMs: number;
}

/** 单击 / 双击的唯一判定。
 *
 *  ⚠️ 第二百三十轮：`idx` 在这里只是「行标识」，**不是数组下标**。
 *  它历史上曾是行下标，所以留下了 `idx >= 0` 的合法性检查；
 *  但 R212 起调用方传的是 `uriHashOf(uri)`，而那个哈希原先用 `| 0` 取有符号 32 位，
 *  **约 48% 的 uri 会得到负数** ⇒ 被这里判为脏值 ⇒ 状态永不记录 ⇒ 双击永不成立。
 *  实机症状：「有些目录双击打不开」（与哈希正负相关）。
 *  修法两头一起做：① 哈希改 `>>> 0` 保证非负；② 这里明确注释契约，
 *  避免以后有人再传负数（或改回下标）时重犯。
 *
 *  · idx < 0（调用方约定的"无"值）或 now 非有限正数：不记录；
 *  · 同一行 + 时间差在 (0, ROW_DOUBLE_CLICK_MS] 内 → 双击，并**清零**；
 *  · 其余（换行 / 超时 / 第一次点击）→ 单击，记录本次点击。 */
export function rowClickPlanOf(prevIdx: number, prevMs: number,
  idx: number, now: number): RowClickPlan {
  const badIdx: boolean = !(idx >= 0);
  const badNow: boolean = !(now > 0) || now === Infinity;
  if (badIdx || badNow) {
    return { dbl: false, nextIdx: -1, nextMs: 0 };
  }
  const sameRow: boolean = prevIdx === idx;
  const dt: number = now - prevMs;
  const inWindow: boolean = prevMs > 0 && dt >= 0 && dt <= ROW_DOUBLE_CLICK_MS;
  if (sameRow && inWindow) {
    // 双击成立：立刻清零，三连击退化为「单击 + 双击」，不会连续打开两次。
    return { dbl: true, nextIdx: -1, nextMs: 0 };
  }
  return { dbl: false, nextIdx: idx, nextMs: now };
}
