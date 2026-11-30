/**
 * common/RowColor.ts —— 第一百一十八轮：档案列表「条目颜色」的唯一真值源
 *
 * 用户规则（一条一项，互斥）：
 *   ① 目录（含「往上层」）        → **黄色**
 *   ② 支持预览的**文字类**文件    → **蓝色**
 *   ③ 其它**支持预览**的文件      → **灰色**（当前即图片）
 *   ④ **不支持预览**的文件        → **默认色**（列表的常规正文色）
 *
 * 判定条件与优先级（`rowClassOf`）：
 *   · **目录判定优先于文件类型判定**：先看 kind 是不是目录 / 上级目录，是就直接归「目录」，
 *     不再看后缀 —— 所以名为 `notes.txt` 的**目录**仍然是黄色，不会被文字规则抢走；
 *   · 再判「是否支持预览」：文字类（kind=4）→ 蓝色；图片（kind=0）→ 灰色；
 *   · 其余（kind=3 不支持预览）→ 默认色。
 *   四种归类由**同一个 kind 值**一次性决定，天然不会「同一项匹配到多个颜色」。
 *
 * 为什么集中在这里：
 *   颜色原来散落在 `ArchiveRow.labelColor()` 里写死（`#8fb8e8` / `#d8c78a` / `#e2a8cf` …），
 *   改一个色要翻组件；现在所有色值 + 状态变体 + 明暗两套主题都在本文件的调色板里，
 *   组件只按「归类 + 状态」取色，整体调整只改一处。
 *
 * 可读性策略（详见 README 第一百一十八轮）：
 *   · **悬停**：不加任何文字色（悬停只弹缩略图浮层），避免鼠标划过时整行变色闪动；
 *   · **选中**：底色highlight + 同色相**提亮一档**（`*Sel`），既保住类型色身份，又不靠压暗文字；
 *   · **往上层反色**：独立的一对前景 / 底色（与四种类型色互不干扰）；
 *   · **深 / 浅主题**：两套调色板（`ROW_PALETTE_DARK` / `ROW_PALETTE_LIGHT`），
 *     同一色相在深底用亮调、浅底用深调，保证对比度；由 `rowFgOf(..., theme)` 统一取。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

/** 行的四种颜色归类（不是 kind，是「配色分类」的结果）。 */
export const RC_CLASS_DIR: number = 0;      // 目录（含上级目录）→ 黄
export const RC_CLASS_TEXT: number = 1;     // 可预览文字       → 蓝
export const RC_CLASS_PREVIEW: number = 2;  // 其它可预览文件   → 灰
export const RC_CLASS_PLAIN: number = 3;    // 不支持预览       → 默认色

/** 主题：深色（当前唯一在用的主题）/ 浅色（预留，同一色相的深调）。 */
export const RC_THEME_DARK: number = 0;
export const RC_THEME_LIGHT: number = 1;

/** 行 kind 的取值（与 ArchiveRow 的 ROW_*、Index 的行数据一一对应）。
 *  这里只写数值并在注释里标名，避免 common → components 的反向 import 造成模块环。 */
export const RC_KIND_IMAGE: number = 0;   // ROW_IMAGE：可预览的图片
export const RC_KIND_UP: number = 1;      // ROW_UP：往上层（本质是目录）
export const RC_KIND_FOLDER: number = 2;  // ROW_FOLDER：目录
export const RC_KIND_OTHER: number = 3;   // ROW_OTHER：不支持预览
export const RC_KIND_TEXT: number = 4;    // ROW_TEXT：可预览的文字类文件

/** 一套调色板：四种类型的常态 / 选中态 + 往上层反色前景。 */
export interface RowPalette {
  dir: string;
  dirSel: string;
  text: string;
  textSel: string;
  preview: string;
  previewSel: string;
  plain: string;
  plainSel: string;
  inverted: string;
}

/** 深色主题（当前实际使用）：四种色相都取「亮调 + 高一档饱和」，
 *  在 #161a21 / #1e242e / 选中 #1f2730 三种行底上对比度均 ≥ 4.5:1。 */
export const ROW_PALETTE_DARK: RowPalette = {
  dir: '#e6c07b',        // 黄：目录
  dirSel: '#ffe3a8',     // 黄（选中提亮一档）
  text: '#6fb3f2',       // 蓝：可预览文字
  textSel: '#a9d6ff',    // 蓝（选中提亮）
  preview: '#98a2b3',    // 灰：其它可预览文件
  previewSel: '#c6cfdd', // 灰（选中提亮）
  plain: '#d6dbe6',      // 默认：不支持预览
  plainSel: '#ffffff',   // 默认（选中提亮）
  inverted: '#8fb8e8'    // 往上层反色（独立体系）
};

/** 浅色主题（预留）：同一色相改用**深调**，落在 #f5f7fa 上对比度同样 ≥ 4.5:1。
 *  将来接浅色主题只需把 `theme` 传成 RC_THEME_LIGHT，组件不改。 */
export const ROW_PALETTE_LIGHT: RowPalette = {
  dir: '#8a5a00',
  dirSel: '#5f3d00',
  text: '#12559c',
  textSel: '#0a3d73',
  preview: '#55606f',
  previewSel: '#333c48',
  plain: '#2b313c',
  plainSel: '#10141a',
  inverted: '#1d4f86'
};

/** 归类：**目录优先**，其次「是否支持预览 + 是否文字类」，最后一律默认色。
 *  纯数值入参，脏值（NaN / 负数 / 未定义）按「不支持预览」处理（默认色更安全）。 */
export function rowClassOf(kind: number): number {
  // ① 目录判定优先于文件类型判定：上级目录 / 目录直接归「目录」，不再看后缀。
  if (kind === RC_KIND_FOLDER || kind === RC_KIND_UP) {
    return RC_CLASS_DIR;
  }
  // ② 支持预览的文字类 → 蓝。
  if (kind === RC_KIND_TEXT) {
    return RC_CLASS_TEXT;
  }
  // ③ 其它支持预览的文件（图片）→ 灰。
  if (kind === RC_KIND_IMAGE) {
    return RC_CLASS_PREVIEW;
  }
  // ④ 不支持预览（含 ROW_OTHER 与任何未知 kind）→ 默认色。
  return RC_CLASS_PLAIN;
}

/** 取一套调色板（未知主题退回深色，绝不返回 undefined）。 */
export function rowPaletteOf(theme: number): RowPalette {
  return theme === RC_THEME_LIGHT ? ROW_PALETTE_LIGHT : ROW_PALETTE_DARK;
}

/** 名称列最终前景色：类别 → 状态（往上层反色 / 选中）→ 主题，三级依次收口。
 *  · 反色行（「返回前所在子目录」）优先用反色前景，保证与反色底配套；
 *  · 选中态不是「一律白色」，而是同色相提亮一档 —— 类型色身份不丢。 */
export function rowFgOf(kind: number, selected: boolean, inverted: boolean,
  theme: number = RC_THEME_DARK): string {
  const p: RowPalette = rowPaletteOf(theme);
  if (inverted === true) {
    return p.inverted;
  }
  const cls: number = rowClassOf(kind);
  if (cls === RC_CLASS_DIR) {
    return selected === true ? p.dirSel : p.dir;
  }
  if (cls === RC_CLASS_TEXT) {
    return selected === true ? p.textSel : p.text;
  }
  if (cls === RC_CLASS_PREVIEW) {
    return selected === true ? p.previewSel : p.preview;
  }
  return selected === true ? p.plainSel : p.plain;
}

/** 行底色（选中高亮用的那一种）也从这里取，避免组件里再散落色值。 */
export const ROW_BG_SELECTED: string = '#1f2730';
/** 第一百二十轮：目录树「选中项」高亮底色（与 selected 的预览色区分：偏蓝、更亮一档）。
 *  文字色不变 —— 高亮只换底，不动类型色，四类颜色语义仍然可读。 */
export const ROW_BG_HIGHLIGHT: string = '#2c3f5e';

/** 悬停不改文字色：悬停期间与常态**完全同色**，这里显式给出判据供测试/文档引用。 */
export function rowFgOnHoverOf(kind: number, selected: boolean, inverted: boolean,
  theme: number = RC_THEME_DARK): string {
  return rowFgOf(kind, selected, inverted, theme);
}
