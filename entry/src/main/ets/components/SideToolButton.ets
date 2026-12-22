/**
 * components/SideToolButton.ets —— 左侧档案栏上方工具按钮专用组件
 *
 *  用户要求（R78）：按钮统一改为**仅显示清晰的图案标识，不显示任何文字标签**，
 *  同时保留各自功能、点击区域与位置，并让「按下 / 未按下」状态反馈清晰可辨。
 *  （R307 起：`label` 非空的两个按钮按新需求改显示文字，见下方 R307 段。）
 *
 *  第一百一十九轮（R119）：按钮改为**固定 1:1 正方形**（side × side），
 *  不再用 layoutWeight 均分整条栏 —— 栏宽怎么变都不拉伸、不压扁、不变形；
 *  并把原来的单个「排列」拆成三个排序按钮（主图案 = 字段，副图案 = 方向箭头）。
 *
 *  第三百零七轮（R307）：新增可选 `label` 文字标签。
 *   · label 非空 → 按钮显示文字（R308 起为「返回上层」「选择目录」），图案 / 副图案整块不渲染；
 *   · label 空串 → 与 R78/R119 完全一致的原纯图案按钮，几何 / 配色 / 按下反馈逐字不变；
 *   · 正方形边长 / margin / borderRadius / 点击区域**两态共用**，工具行布局零位移。
 *
 *  第三百零八轮（R308）：文案加长为四汉字，文字态按钮按文案长度自适应加宽
 *  （sideToolLabelWidthOf），文字在按钮内靠左、`textAlign(TextAlign.Start)`；
 *  高度 / margin / 圆角 / 配色 / 按下反馈 / 点击区域两态共用，工具行 42vp 零位移。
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
import { sideToolLabelWidthOf, ST_LABEL_TEXT_PAD_VP } from '../common/SideToolLabel';

@Component
export struct SideToolButton {
  /** 主图案（字段 / 箭头 / 几何符号）；R307 起 label 非空时图案整块不渲染。 */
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
  /** 第三百零七轮：文字标签（非空时按钮显示文字，不再画图案）。
   *  默认空串 = 原纯图案按钮，零回归。 */
  @Prop label: string = '';
  onAction: (act: string) => void = (act: string): void => {
  };

  build() {
    Button() {
      Column() {
        if (this.label.length > 0) {
          // R308 文字态：四个汉字（返回上层 / 选择目录）按 sideToolLabelWidthOf 加宽，
          //  宽度 100% + textAlign(Start) + 左右留白 ⇒ 文字在按钮内靠左、不贴边、两态同款；
          //  Column 的 alignItems(Center) 对 width('100%') 的 Text 无影响，图案态仍居中。
          Text(this.label)
            .fontSize(12)
            .fontColor(this.down || this.active ? '#ffffff' : '#e8ecf4')
            .textAlign(TextAlign.Start)
            .width('100%')
            .maxLines(1)
            .padding({ left: ST_LABEL_TEXT_PAD_VP, right: ST_LABEL_TEXT_PAD_VP })
        } else {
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
      }
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .type(ButtonType.Normal)
    .width(this.side)
    .height(this.side)
    // R308：文字态按文案长度加宽（4 汉字 → 60vp），图案态返回 0 = 完全不加宽。
    //  只动宽度下限，height(side) / margin(3) / borderRadius(6) / 点击反馈逐字不变。
    .constraintSize({ minWidth: sideToolLabelWidthOf(this.label) })
    .padding(0)
    .backgroundColor(this.down || this.active ? '#40507a' : '#2a2f3a')
    .borderRadius(6)
    .margin(3)
    .accessibilityText(this.desc.length > 0 ? this.desc : (this.label.length > 0 ? this.label : this.glyph))
    .accessibilityLevel('yes')
    .onMouse((event: MouseEvent) => {
      this.down = event.action === MouseAction.Press;
    })
    .onClick(() => this.onAction(this.act))
  }
}
