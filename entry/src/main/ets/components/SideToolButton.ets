/**
 * components/SideToolButton.ets —— 左侧档案栏上方工具按钮的「纯图案」专用组件
 *
 *  用户要求（R78）：按钮统一改为**仅显示清晰的图案标识，不显示任何文字标签**，
 *  同时保留各自功能、点击区域与位置，并让「按下 / 未按下」状态反馈清晰可辨。
 *
 *  第一百一十九轮（R119）：按钮改为**固定 1:1 正方形**（side × side），
 *  不再用 layoutWeight 均分整条栏 —— 栏宽怎么变都不拉伸、不压扁、不变形；
 *  并把原来的单个「排列」拆成三个排序按钮（主图案 = 字段，副图案 = 方向箭头）。
 *
 *  为什么另起一个组件、不改 ToolButton：
 *   · ToolButton.ets 是左栏（旧）、顶栏「全屏」、Ctrl+D 诊断层「内容量 TTL」共用的组件；
 *     改它会把顶栏 / 诊断层一起带偏，超出「范围限定为左侧档案栏」的边界。
 *
 *  几何（与原界面一致，只是不再拉伸）：
 *   type(Normal) / width = height = side（默认 30）/ margin(3) / borderRadius(6) /
 *   常态色 #2a2f3a 底 + #e8ecf4 字；字号 16（单图案）/ 主 13 + 副 9（双行）。
 *
 *  状态反馈（两态，均为纯显示层，绝不改 onAction / 不禁用 / 不 grey out）：
 *   · down（瞬时「按下」）：onMouse 的 Press 置位、其余事件复位 → 高亮底 + 高亮字；
 *   · active（持续「激活」）：由调用方按业务状态下传（当前按哪一列排序）→ 同款高亮底。
 */
@Component
export struct SideToolButton {
  /** 主图案（字段 / 箭头 / 几何符号），绝不接受文字标签。 */
  @Prop glyph: string = '';
  /** 副图案（第二行）：排序按钮放方向箭头 ↑ / ↓；其余按钮留空。 */
  @Prop sub: string = '';
  /** 正方形边长（1:1）。栏宽变化时这个值不变 ⇒ 按钮永不变形。 */
  @Prop side: number = 30;
  @Prop act: string = '';
  /** 持续激活态；false = 常态。 */
  @Prop active: boolean = false;
  /** 瞬时按下态：Press 置位、其余鼠标事件复位。 */
  @State down: boolean = false;
  /** 读屏文案（可选）。 */
  @Prop desc: string = '';
  onAction: (act: string) => void = (act: string): void => {
  };

  build() {
    Button() {
      Column() {
        Text(this.glyph)
          .fontSize(this.sub.length > 0 ? 13 : 16)
          .fontColor(this.down || this.active ? '#ffffff' : '#e8ecf4')
          .textAlign(TextAlign.Center)
        if (this.sub.length > 0) {
          Text(this.sub)
            .fontSize(9)
            .fontColor(this.down || this.active ? '#ffffff' : '#cfd6e4')
            .textAlign(TextAlign.Center)
            .margin({ top: -1 })
        }
      }
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .type(ButtonType.Normal)
    .width(this.side)
    .height(this.side)
    .padding(0)
    .backgroundColor(this.down || this.active ? '#40507a' : '#2a2f3a')
    .borderRadius(6)
    .margin(3)
    .accessibilityText(this.desc.length > 0 ? this.desc : this.glyph)
    .accessibilityLevel('yes')
    .onMouse((event: MouseEvent) => {
      this.down = event.action === MouseAction.Press;
    })
    .onClick(() => this.onAction(this.act))
  }
}
