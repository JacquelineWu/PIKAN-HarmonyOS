/**
 * common/TreeNav.ts —— 第一百二十轮：左栏「目录树」选中 / 打开 / 键盘 / 条目操作的唯一真值源
 *
 * 用户规则（R120）：
 *   ① 鼠标：左键**单击仅选中并高亮**，不开目录；**双击才打开**；
 *   ② 键盘：↑ / ↓ 仅移动高亮，**不开目录**；**回车打开**当前高亮项；
 *      选中与打开互不触发，鼠标与键盘在同一意图下行为一致；
 *   ③ 复制 / 剪切 / 删除：快捷键与右键菜单两条入口，结果一致；
 *      菜单项可用状态与当前选中项匹配（未选中 → 相关项不可用）。
 *
 * 职责划分：
 *   · 本文件只做纯判定：选中项怎么移动、双击 / 回车是否可打开、每个动作在什么条件下可用、
 *     状态栏文案；
 *   · 真正的 openFolder / pasteboard / unlink 一律留在 Index（唯一碰 SDK 的地方）。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

/** 行种类（与 ArchiveRow 的 ROW_*、FileContextMenu 的 FC_KIND_* 数值一致）。 */
export const TN_KIND_IMAGE: number = 0;
export const TN_KIND_UP: number = 1;
export const TN_KIND_FOLDER: number = 2;
export const TN_KIND_OTHER: number = 3;
export const TN_KIND_TEXT: number = 4;

/** 未选中任何项。 */
export const TN_NONE: number = -1;

/** 三个条目动作（与右键菜单的动作码同值，Index 只用一套分发）。 */
export const TN_ACT_COPY: string = 'fcCopy';
export const TN_ACT_CUT: string = 'fcCut';
export const TN_ACT_DELETE: string = 'fcDelete';

/** 行是否可以被选中（目录 / 上级 / 图片 / 文本 / 其它都是真实项目；
 *  '..' 伪行在本项目已删除，这里仍按「不是项目」处理未知值）。 */
export function tnSelectableOf(kind: number): boolean {
  return kind === TN_KIND_FOLDER || kind === TN_KIND_UP || kind === TN_KIND_IMAGE ||
    kind === TN_KIND_TEXT || kind === TN_KIND_OTHER;
}

/** 该行是否「可打开」：目录 / 上级 / 图片 / 文本 / 其它都能打开（打开方式由 Index 决定）。 */
export function tnOpenableOf(kind: number): boolean {
  return tnSelectableOf(kind);
}

/** 该行是否是目录（含「上级目录」）—— 打开 = 进入目录，而不是预览文件。 */
export function tnIsDirOf(kind: number): boolean {
  return kind === TN_KIND_FOLDER || kind === TN_KIND_UP;
}

/** ↑ / ↓ 之后的新选中下标。
 *  · delta 只认 ±1（其它值原样返回 sel，调用方不会误移动）；
 *  · 越界夹到首 / 尾（不循环，和系统文件管理器一致）；
 *  · 原来没有选中（-1）时：↓ 落到第一项，↑ 落到最后一项 —— 键盘一按就有反馈；
 *  · count <= 0 一律返回 TN_NONE，绝不给越界下标。 */
export function tnMoveOf(sel: number, delta: number, count: number): number {
  if (!(count > 0)) {
    return TN_NONE;
  }
  const last: number = count - 1;
  const cur: number = sel >= 0 && sel <= last ? sel : TN_NONE;
  if (delta === 0) {
    return cur === TN_NONE ? TN_NONE : cur;
  }
  const step: number = delta > 0 ? 1 : -1;
  if (cur === TN_NONE) {
    return step > 0 ? 0 : last;
  }
  const next: number = cur + step;
  if (next < 0) {
    return 0;
  }
  if (next > last) {
    return last;
  }
  return next;
}

/** ↑ / ↓ 之后的新选中下标 —— **首尾循环版**（第二百零七轮）。
 *
 *  与 tnMoveOf 的唯一区别：越界时**回卷到另一端**，而不是夹在首 / 尾。
 *    · 在第一项按 ↑ → 最后一项；
 *    · 在最后一项按 ↓ → 第一项。
 *  为什么单独加一个函数而不改 tnMoveOf：
 *    · tnMoveOf 的「夹到首尾不回卷」是**目录树**的既定语义（与系统文件管理器一致），
 *      不能因为档案列表改了需求就跟着变；
 *    · 两个函数各自职责单一，调用方按需选，互不影响。
 *  边界：count <= 0（空列表）返回 TN_NONE；count === 1 时两项都是同一个下标。
 */
export function tnMoveWrapOf(sel: number, delta: number, count: number): number {
  if (!(count > 0)) {
    return TN_NONE;
  }
  const last: number = count - 1;
  const cur: number = sel >= 0 && sel <= last ? sel : TN_NONE;
  if (delta === 0) {
    return cur === TN_NONE ? TN_NONE : cur;
  }
  const step: number = delta > 0 ? 1 : -1;
  if (cur === TN_NONE) {
    // 未选中时的落点与 tnMoveOf 一致：↓ 到第一项，↑ 到最后一项。
    return step > 0 ? 0 : last;
  }
  // 关键：用取模实现循环，正负都能正确回卷（负余数再加 count 归一）。
  return ((cur + step) % count + count) % count;
}

/** 删除 / 刷新之后，选中下标该怎么落：
 *  · 列表空了 → TN_NONE；
 *  · 删的是最后一项 → 落到新的最后一项（不越界）；
 *  · 其余保持原下标（等于「选中下一项」的直觉）。 */
export function tnSelAfterRemoveOf(sel: number, countAfter: number): number {
  if (!(countAfter > 0)) {
    return TN_NONE;
  }
  if (sel < 0) {
    return TN_NONE;
  }
  return sel > countAfter - 1 ? countAfter - 1 : sel;
}

/** 动作是否可用：必须有选中项、且选中行是真实项目。
 *  · 「打开」对目录 / 文件都可用；
 *  · 复制 / 剪切 / 删除针对项目本身，未选中一律不可用（菜单项据此灰显，点击也不执行）。 */
export function tnActionEnabledOf(hasSel: boolean, kind: number): boolean {
  return hasSel === true && tnSelectableOf(kind);
}

/** 键盘动作映射：把「按了什么」翻译成语义动作，Index 只按语义分发。
 *  入参是裸布尔 / 数值，避免 common 层 import ArkUI 的 KeyCode 枚举。 */
export function tnKeyActOf(isUp: boolean, isDown: boolean, isEnter: boolean,
  isDelete: boolean, isCtrlC: boolean, isCtrlX: boolean): string {
  if (isEnter) {
    return 'open';
  }
  if (isDelete) {
    return 'delete';
  }
  if (isCtrlC) {
    return 'copy';
  }
  if (isCtrlX) {
    return 'cut';
  }
  if (isUp) {
    return 'up';
  }
  if (isDown) {
    return 'down';
  }
  return '';
}

/** 选中反馈文案：说清「只是选中」，并提示怎么打开。 */
export function tnSelectStatusOf(name: string): string {
  const n: string = name.length > 0 ? name : '--';
  return '已选中「' + n + '」（回车 / 双击打开）';
}

/** 打开前的守卫：没有选中项 / 不可打开时给明确提示，不静默。 */
export function tnOpenHintOf(hasSel: boolean, kind: number): string {
  if (!hasSel) {
    return '先用 ↑ / ↓ 选中一项，再按回车打开';
  }
  if (!tnOpenableOf(kind)) {
    return '该项不可打开';
  }
  return '';
}

/** 三个动作的状态栏文案（成功 / 失败都给准确反馈）。 */
export function tnActionStatusOf(act: string, name: string, ok: boolean): string {
  const n: string = name.length > 0 ? name : '--';
  if (act === TN_ACT_COPY) {
    return ok ? '已复制「' + n + '」路径到剪贴板' : '复制失败（剪贴板不可用）';
  }
  if (act === TN_ACT_CUT) {
    return ok ? '已剪切「' + n + '」路径到剪贴板（粘贴后生效）' : '剪切失败（剪贴板不可用）';
  }
  if (act === TN_ACT_DELETE) {
    return ok ? '已删除「' + n + '」' : '删除「' + n + '」失败（只读授权或被系统拒绝）';
  }
  return '';
}

/** 删除确认框文案：删是不可逆动作，必须二次确认。 */
export function tnDeleteAskOf(name: string): string {
  const n: string = name.length > 0 ? name : '--';
  return '确定删除「' + n + '」？此操作不可撤销。';
}

// ------------------------------------------------------------------
// 第一百二十二轮：↑ / ↓ 移动高亮时的「即时预览」判据
// ------------------------------------------------------------------

/** 无需预览（目录 / 上级 / 不支持预览 / 清单态里没有翻页序号的图片）。 */
export const TN_PREVIEW_NONE: string = '';
/** 预览图片：走 select(idx) —— 与点选、翻页同一套加载链。 */
export const TN_PREVIEW_IMAGE: string = 'image';
/** 预览文本 / 源码：走 openTextFile（独立预览链，绝不进图片翻页序列）。 */
export const TN_PREVIEW_TEXT: string = 'text';

/** 高亮移到某行时该不该**立刻自动预览**，以及走哪条预览链：
 *  · 文本行 → 'text'（有内容就立即显示，不必等双击 / 回车）；
 *  · 图片行**且在翻页序列内**（itemIndex 合法）→ 'image'；
 *  · 目录 / 上级目录 / 不支持预览 / 恢复态纯清单里 itemIndex=-1 的图片 → ''。
 *  纯判据：不看 UI、不看模式，普通窗口与全屏走同一条结论。 */
export function tnAutoPreviewOf(kind: number, hasItem: boolean): string {
  if (kind === TN_KIND_TEXT) {
    return TN_PREVIEW_TEXT;
  }
  if (kind === TN_KIND_IMAGE && hasItem === true) {
    return TN_PREVIEW_IMAGE;
  }
  return TN_PREVIEW_NONE;
}
