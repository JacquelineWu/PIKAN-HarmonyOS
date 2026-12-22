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
  /** 第三百一十七轮（R317）：可选「按住超过 longPressMs 触发长按」。
   *  · `longPressMs <= 0`（默认 0）→ 不启用长按，行为与既有按钮逐字一致：
   *    `onClick` 一律调 `onAction(act)`（既有「返回 / 选择」零回归）；
   *  · `longPressMs > 0` → 按下开始计时，到点触发一次 `onLongPress()` 并置
   *    `longFired`；抬起 / 点击时若 `longFired` 为真只清标志、**绝不再调短按**
   *    （用户要求「长按触发后不要同时执行短按切换」）；未到点则松开走短按。 */
  @Prop longPressMs: number = 0;
  /** 第三百一十八轮（R318）：激活态（active=true）时的**黄底黑字**配色。
   *  · 空串（默认）→ 沿用 R308 的原有激活色（#40507a 底 / #ffffff 字）—— 既有按钮零回归；
   *  · 传值 → 激活态用传入的底色 / 字色（书签按钮传 BM_ON_BG / BM_ON_FG = 黄底黑字；
   *    未激活态仍是原有默认样式 #2a2f3a 底 / #e8ecf4 字，**不受影响**）。 */
  @Prop activeBg: string = '';
  @Prop activeFg: string = '';
  onAction: (act: string) => void = (act: string): void => {
  };
  onLongPress: () => void = (): void => {
  };
  /** R317：按下计时定时器句柄（-1 = 未按住）。 */
  private pressTimer: number = -1;
  /** R317：本次按压是否已触发长按（触发后抬起不再走短按）。 */
  private longFired: boolean = false;
  /** R317：按下时刻（ms）。 */
  private pressAt: number = 0;

  aboutToDisappear(): void {
    this.clearPressTimer();
  }

  /** 清掉按住定时器（释放 / 离开页面都调）。 */
  private clearPressTimer(): void {
    if (this.pressTimer !== -1) {
      clearTimeout(this.pressTimer);
      this.pressTimer = -1;
    }
  }

  /** 按下：开始计时（仅启用长按的按钮）。
   *  计时到点后再用 `Date.now() - pressAt > longPressMs` 复核一次：
   *  「按住**超过** 1 秒」才长按（恰好 1000ms 仍算短按），与
   *  common/Bookmark.ts 的 bmPressKindOf 同口径；若到点那一刻还差 1ms
   *  （定时器提前触发），补一个短延时重试，绝不提前判成长按。 */
  private onPressBegin(): void {
    if (this.longPressMs <= 0) {
      return;
    }
    this.clearPressTimer();
    this.longFired = false;
    this.pressAt = Date.now();
    this.armLongPressTimer();
  }

  /** R317：安排「到点复核」定时器（按住未松手期间）。
   *  · 到点时已超过阈值（>`longPressMs`）→ 置 longFired 并触发 onLongPress；
   *  · 恰好等于阈值（差 1ms 提前）→ 再等 50ms 复核，直到严格超过才算长按。 */
  private armLongPressTimer(): void {
    const remain: number = this.longPressMs - (Date.now() - this.pressAt);
    const wait: number = remain > 0 ? remain + 50 : 50;
    this.pressTimer = setTimeout(() => {
      this.pressTimer = -1;
      if (this.longPressMs <= 0) {
        return;
      }
      if (Date.now() - this.pressAt > this.longPressMs) {
        this.longFired = true;
        this.onLongPress();
        return;
      }
      this.armLongPressTimer();
    }, wait);
  }

  /** 松开：只清定时器，**不**在这里判短按（短按统一走 onClick，避免双击式重复）。 */
  private onPressEnd(): void {
    this.clearPressTimer();
  }

  /** 点击（= 短按，仅在「已启用长按且本次按压未触发长按」时生效）。
   *  返回 true 表示本次 click 已被处理（长按消费掉），false = 交给原 `onAction`。 */
  private longPressConsumedClick(): boolean {
    if (this.longPressMs <= 0) {
      return false;
    }
    if (this.longFired) {
      this.longFired = false;
      return true;   // 长按已触发：这次抬起绝不再执行短按切换
    }
    return false;
  }

  build() {
    Button() {
      Column() {
        if (this.label.length > 0) {
          // R308 文字态：四个汉字（返回上层 / 选择目录）按 sideToolLabelWidthOf 加宽，
          //  宽度 100% + textAlign(Start) + 左右留白 ⇒ 文字在按钮内靠左、不贴边、两态同款；
          //  Column 的 alignItems(Center) 对 width('100%') 的 Text 无影响，图案态仍居中。
          Text(this.label)
            .fontSize(12)
            // R319：activeFg 非空（书签=黑字）时**已设定优先**——长按设定成功那一刻
            //  active 立刻变真，按钮立即切黑字（不等鼠标松开，down 不再压过 active）；
            //  未设定时才看按下反馈 / 默认字色；其余沿用原表达式逐字不变。
            .fontColor(this.activeFg.length > 0
              ? (this.active ? this.activeFg : (this.down && !this.longFired ? '#ffffff' : '#e8ecf4'))
              : (this.down || this.active ? '#ffffff' : '#e8ecf4'))
            .textAlign(TextAlign.Start)
            .width('100%')
            .maxLines(1)
            .padding({ left: ST_LABEL_TEXT_PAD_VP, right: ST_LABEL_TEXT_PAD_VP })
        } else {
          Text(this.glyph)
            .fontSize(this.sub.length > 0 ? 13 : 16)
            .fontColor(this.activeFg.length > 0
              ? (this.active ? this.activeFg : (this.down && !this.longFired ? '#ffffff' : '#e8ecf4'))
              : (this.down || this.active ? '#ffffff' : '#e8ecf4'))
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
    // R319：activeBg 非空（书签=黄底）时**已设定优先**——长按设定成功那一刻 active
    //  立刻变真，按钮立即切黄底（不等鼠标松开）；取消书签（active 变假）后也不再
    //  维持按下蓝底（!longFired 守卫），立刻回默认样式。其余沿用原表达式逐字不变。
    .backgroundColor(this.activeBg.length > 0
      ? (this.active ? this.activeBg : (this.down && !this.longFired ? '#40507a' : '#2a2f3a'))
      : (this.down || this.active ? '#40507a' : '#2a2f3a'))
    .borderRadius(6)
    .margin(3)
    .accessibilityText(this.desc.length > 0 ? this.desc : (this.label.length > 0 ? this.label : this.glyph))
    .accessibilityLevel('yes')
    .onMouse((event: MouseEvent) => {
      this.down = event.action === MouseAction.Press;
      // R317：仅启用长按的按钮才起 / 停计时；既有按钮 longPressMs=0 走原路零回归。
      if (this.longPressMs > 0) {
        if (event.action === MouseAction.Press) {
          this.onPressBegin();
        } else if (event.action === MouseAction.Release) {
          this.onPressEnd();
        }
      }
    })
    .onClick(() => {
      // R317：长按已触发过 → 本次抬起被消费，绝不再执行短按切换。
      if (this.longPressConsumedClick()) {
        return;
      }
      this.fireAction();
    })
  }

  /** R317：短按真正落到 `onAction(act)` 的唯一出口。
   *  独立成方法是为了让「长按已消费本次点击」的短路与「既有按钮的 onClick」互不干扰；
   *  既有按钮（longPressMs=0）恒走这里，等价于原来的 `onAction(this.act)`。 */
  private fireAction(): void {
    this.onAction(this.act);
  }
}
