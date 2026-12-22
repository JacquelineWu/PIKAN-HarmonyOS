/**
 * common/Bookmark.ts —— 左栏「书签1」按钮的纯逻辑真值源（R317）
 *
 *  需求（用户原话）：
 *   · 「选择」按钮右侧新增功能按钮「书签1」；
 *   · 区分**短按**（未超过 1 秒）与**长按**（按住超过 1 秒）：
 *       - 短按：若已设置书签1 → 切换到该书签目录；未设置 → 不跳转；
 *       - 长按：若书签1未设置 或 当前目录与已保存目录不同 → 把当前目录设为书签1；
 *               若 当前目录与已保存目录相同 → 取消书签1；
 *       - 长按触发后**不要**同时执行短按切换；
 *       - 目录比较以**目录路径**为准（不是目录名 / 不是行下标 / 不是显示文案）。
 *
 *  本模块只做决策，全部纯函数（零 SDK / 零 IO / 零定时器 / 零全局可变状态）：
 *    · `bmPressKindOf` / `bmClickKindOf` —— 按住时长 → 短按 / 长按（含阈值边界、
 *      长按已触发后绝不再走短按）；
 *    · `bmLongActionResultOf` / `bmShortActionResultOf` —— 两种按法的结果决策；
 *    · `bmDescOf` / `bmLongStatusOf` / `bmShortStatusOf` —— 读屏与状态栏文案。
 *
 *  目录比较**不另写一套口径**：直接复用工程既有的 `sameDirPath`（`DirName.ts`：
 *  realPathOf → 抹平 `file://`/`%XX`/尾斜杠/NAS 挂载形态 → canonicalLevelKeyOf），
 *  用户明确要求「目录比较以目录路径为准」，与全工程其它「同一层目录」判定同源。
 *
 *  边界口径（写死以防回归）：
 *   · 阈值 `BM_LONG_PRESS_MS = 1000`：`heldMs > 1000` 才算长按（用户原话「按住超过 1 秒」）；
 *     恰好 1000ms 视为短按，避免「刚好 1 秒」在两态之间抖动。
 *   · 一次按压只会产生一个动作：长按触发时调用方置 `longFired=true`，抬起时
 *     `bmClickKindOf` 仍返回长按 ⇒ 绝不再执行短按切换。
 *   · 「当前目录」为空（图片列表态 / 未选目录）→ 长按 NOOP、短按 NONE：不报错、不抛。
 *   · 脏时长（NaN / 负数 / 非数字）按短按处理，绝不误触发「取消书签」这种破坏性动作。
 */
import { sameDirPath } from './DirName.ts';

/** 长按阈值（ms）：按住**超过**这个时长才算长按。 */
export const BM_LONG_PRESS_MS: number = 1000;

/** 按法两态。数字常量而非 enum：ArkTS 对纯数值常量最稳，便于 hilog 打印。 */
export const BM_PRESS_SHORT: number = 0;
export const BM_PRESS_LONG: number = 1;

/** 长按结果三态。 */
export const BM_LONG_SET: number = 0;       // 设为书签1（原来未设置 或 目录不同）
export const BM_LONG_CLEAR: number = 1;     // 取消书签1（当前目录 = 已保存目录）
export const BM_LONG_NOOP: number = 2;      // 无当前目录上下文，什么都不做

/** 短按结果两态。 */
export const BM_SHORT_GO: number = 0;       // 跳到书签目录
export const BM_SHORT_NONE: number = 1;     // 未设置书签 → 不跳转

/** 按住时长 → 按法。`heldMs > BM_LONG_PRESS_MS` 才长按（用户：超过 1 秒）；
 *  脏值（NaN / 负数 / 非数字）按短按处理，绝不误触发「取消书签」这种破坏性动作。 */
export function bmPressKindOf(heldMs: number): number {
  if (typeof heldMs !== 'number' || !isFinite(heldMs)) {
    return BM_PRESS_SHORT;
  }
  return heldMs > BM_LONG_PRESS_MS ? BM_PRESS_LONG : BM_PRESS_SHORT;
}

/** 一次按压结束（抬起 / click）时判定：按下期间已经长按触发过 → 绝不再走短按。
 *  `longFired` 由调用方在长按定时器触发时置位；这样「按住 1.2 秒再松手」只算长按。 */
export function bmClickKindOf(heldMs: number, longFired: boolean): number {
  if (longFired) {
    return BM_PRESS_LONG;
  }
  return bmPressKindOf(heldMs);
}

/** 目录路径是否相同（用户要求：**以目录路径为准**）。
 *  复用工程既有 `sameDirPath`：两侧都归一后比较；任一侧为空 → 判 false，
 *  绝不把「两个空」当成「同一个」。 */
export function bmSameDirOf(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' ||
    a.length === 0 || b.length === 0) {
    return false;
  }
  return sameDirPath(a, b);
}

/** 长按的结果决策（纯函数）：
 *  · 无当前目录上下文（curr 空）→ NOOP；
 *  · 书签未设置 → SET；
 *  · 已设置且与当前目录不同 → SET；
 *  · 已设置且与当前目录相同 → CLEAR。 */
export function bmLongActionResultOf(bookmark: string, curr: string): number {
  if (typeof curr !== 'string' || curr.length === 0) {
    return BM_LONG_NOOP;
  }
  if (typeof bookmark !== 'string' || bookmark.length === 0) {
    return BM_LONG_SET;
  }
  return bmSameDirOf(bookmark, curr) ? BM_LONG_CLEAR : BM_LONG_SET;
}

/** 短按的结果决策（纯函数）：
 *  · 书签未设置（空串）→ NONE（不跳转）；
 *  · 已设置 → GO（跳到该书签目录）。 */
export function bmShortActionResultOf(bookmark: string): number {
  const has: boolean = typeof bookmark === 'string' && bookmark.length > 0;
  return has ? BM_SHORT_GO : BM_SHORT_NONE;
}

/** 是否「已设置书签1」（给 UI 的 active 态 / 读屏用；空串 = 未设置）。 */
export function bmSetOf(bookmark: string): boolean {
  return typeof bookmark === 'string' && bookmark.length > 0;
}

/** 读屏文案：按钮文字始终是「书签1」，这里只描述「已 / 未设置」与两种按法行为。
 *  不接收当前目录参数 —— 当前目录（browseBase）不是 @State，传进来也不会自动刷新；
 *  文案只依赖 `bookmark1On`（由 bookmark1Path 驱动）这一 @State，才能稳定更新。 */
export function bmDescOf(bookmark: string): string {
  if (!bmSetOf(bookmark)) {
    return '书签1（未设置）：短按不跳转，长按把当前目录设为书签1';
  }
  return '书签1（已设置）：短按切换，长按把当前目录设为书签1 / 取消书签1';
}

/** 长按结果 → 状态栏提示文案（纯字符串拼接，零 IO）。 */
export function bmLongStatusOf(act: number, bookmark: string): string {
  if (act === BM_LONG_SET) {
    return '已设为书签1：' + (bookmark.length > 0 ? bookmark : '当前目录');
  }
  if (act === BM_LONG_CLEAR) {
    return '已取消书签1';
  }
  return '书签1：当前没有目录';
}

/** 短按结果 → 状态栏提示文案（纯字符串拼接，零 IO）。 */
export function bmShortStatusOf(act: number, bookmark: string): string {
  if (act === BM_SHORT_GO) {
    return '切换到书签1：' + bookmark;
  }
  return '书签1 未设置（长按把当前目录设为书签1）';
}
