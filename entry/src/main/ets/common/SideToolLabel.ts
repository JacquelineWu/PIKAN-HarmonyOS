/**
 * common/SideToolLabel.ts —— 左栏工具行「文字态」按钮的唯一几何真值源（R308）
 *
 *  第三百零八轮（R308）：两个按钮文案由「返回 / 选择」改为「返回上层 / 选择目录」，
 *  四个汉字放不进 R119 的 30vp 正方形 ⇒ 文字态按钮按文案长度自适应加宽，
 *  高度 / margin / 圆角 / 配色 / 点击反馈全部沿用，工具行 42vp 高度不变。
 *  文字与按钮组一律**靠左对齐**（见 SideToolButton.ets / SidebarView.ets）。
 *
 *  图案态（label 空串）完全不读本模块：宽度函数返回 0 = 不加宽，
 *  SideToolButton 的几何逐字沿用 R78 / R119，零回归。
 *
 *  为什么单独成模块：宽度口径必须只有一个，两个按钮才能严格同宽；
 *  纯函数也方便静态契约直接跨文件读值，而不是去猜 UI 里的魔法数字。
 */

/** 文字态字号（vp），与 SideToolButton 的 Text(this.label) 同源。 */
export const ST_LABEL_FONT_VP: number = 12;
/** 文字在按钮内的左右留白（vp）：不贴边，两个按钮视觉一致。 */
export const ST_LABEL_TEXT_PAD_VP: number = 6;

/**
 * 文字态按钮最小宽度（vp）：按中文全角字宽 = 字号逐字累加，再加左右留白。
 *  「返回上层」/「选择目录」四个汉字 → 4 * 12 + 2 * 6 = 60；
 *  两个汉字 → 36；空串 → 0（图案态走 side，不加宽）。
 *  配合 Button 的 constraintSize({ minWidth }) 使用，width(this.side) 字面串保持不变。
 */
export function sideToolLabelWidthOf(label: string): number {
  if (label.length === 0) {
    return 0;
  }
  return label.length * ST_LABEL_FONT_VP + 2 * ST_LABEL_TEXT_PAD_VP;
}
