/**
 * components/SidebarView.ets —— 左侧档案列表栏（R40：Index.ets 拆分 Phase 3 迁出）
 *
 *  从 pages/Index.ets 的 build() **原样迁出**（UI 描述逐行等价）：
 *    · 工具行（第七十八轮起三个纯图案按钮）→ 空态 / LazyForEach 档案列表
 *    （ArchiveRow 行 + 悬停缩略图）
 *  第一百零二/一百零三轮：顶部「来源 + 档案张数」标题行整块移除，三按钮即左栏第一行。
 *  第一百零四轮：列表首行的「..」往上层伪行也一并移除，往上层走「←」按钮 / 键盘退格。
 *  第一百零五轮：往上层按钮的图案由「⇧」换成「←」（同一字体 / 同一字号 / 同一颜色，
 *  与排序的 ↑ / ↓ 属于同一套箭头语言），位置、尺寸、交互一字未改。
 *  第七十八轮：dirHint 提示条随「APP 内上层xxx」提醒一并移除；缩进按钮按下时
 *  左栏切紧凑显示，只留档案名 / 目录名，隐藏全部非名称信息，栏宽按可见内容自适应。
 *  状态仍归 pages/Index.ets（Phase 3 约定）：本组件只收 @Prop 快照 + 回调上抛，
 *  不持有任何业务状态；scroller / dataSource 是共享对象引用，由 Index 创建。
 *  依赖方向：pages/Index.ets → 本组件 → components/ArchiveRow + model/，无环。
 */

import { ArchiveRow, ROW_IMAGE, ROW_FOLDER, ROW_OTHER } from './ArchiveRow';
// 第七十八轮：左栏三个按钮改「仅图案标识」专用组件；ToolButton.ets 仍供顶栏「全屏」
// 与 Ctrl+D 诊断层「内容量 TTL」使用，本组件不再引入它 ⇒ 顶栏 / 诊断层零回归。
import { SideToolButton } from './SideToolButton';
import { GalleryDataSource, ImageItem } from '../model/GalleryData';
// 第五十九轮：往上层后反色标记的行级命中判定（名字严格相等 + 目录类行）。
import { upReturnInvertOf } from '../common/UpReturn';
// 第一百一十九轮：三个排序按钮的状态 / 图案 / 读屏文案的唯一真值源。
import { SF_NAME, SF_DATE, SF_SIZE, sortGlyphOf, sortArrowOf, sortDescOf } from '../common/SortFields';
// 第七十二轮：档案列表右键菜单的纯函数真值源（命中判定 / 放大镜抑制）。
// 第七十三轮真机修复：R72 的 bindContextMenu(ResponseType.RightClick) 依赖系统右键手势，
// 2in1 真机实测「右键完全没反应」；改由 ListItem.onMouse 的右键 Press 直接上抛窗口坐标，
// 菜单改画成 Index 里的应用内条件浮层（与 R72 详情面板同一套机制，零系统手势依赖）。
// 只在真实档案 / 文件夹行上绑定，空白区与「..」伪行零菜单。
import { fcHitOf, fcStopPropagationOf } from '../common/FileContextMenu';
// 第一百二十三轮：单击 / 双击的时间窗判定（放在列表层：行会被 LazyForEach 重建，行内状态存不住）。
import { RowClickPlan, rowClickPlanOf } from '../common/RowClick';

/** 第七十七轮：收起态宽度不再是固定 224vp，改由 Index 侧 acLayoutOf 按容器尺寸
 *  动态下传（@Prop collapsedW）；展开宽 / 三列宽同样全部 adaptive，零预设固定宽度。 */
/** 第二百三十轮：行标识的"空"值。
 *  rowClickPlanOf 用 >= 0 判有效，所以"空"必须是一个负数 —— 这里统一指定，
 *  而不是依赖哈希自然产生负数（那正是之前的 bug）。 */
const ROW_TOKEN_NONE: number = -1;

/** List 行间距（第十三轮：两行缝压到 1vp）；原 Index.ets 同值迁入。 */
const LIST_ROW_GAP_VP: number = 1;

/** 第二百一十二轮：把行 uri 映射成一个稳定的整数，只用于「两次点击是否同一行」的比较。
 *  纯哈希、零依赖、同 uri 必得同值；不参与任何索引换算。 */
function uriHashOf(u: string): number {
  if (u.length === 0) {
    return ROW_TOKEN_NONE;
  }
  // ★★★ 第二百三十轮：**必须无符号化**。
  //  原来 `| 0` 得到的是 32 位**有符号**整数，约 48.3% 的 uri 会算出负数
  //  （实测：screenshot_xxx.jpg = -1831698345），
  //  而 rowClickPlanOf 用 `!(idx >= 0)` 判"非法下标"，负哈希于是被当成脏值、
  //  状态直接丢弃 ⇒ 每次点击都被视为"第一次" ⇒ **永远判不出双击**。
  //  实机症状正是"有些目录双击进不去"（取决于该 uri 哈希的正负，约一半中招）。
  //  改成 `>>> 0` 映射到 [0, 2^32)，并再夹到安全整数范围内。
  let h: number = 0;
  for (let i: number = 0; i < u.length; i++) {
    h = ((h * 31) + u.charCodeAt(i)) | 0;
  }
  return h >>> 0;
}


/** 第二百四十七轮：点击序列调试（**默认关**）。
 *  它每次点击都会把状态栏覆盖成 `CLK[...]`，把真正有用的超分诊断串顶掉 ——
 *  用户截图左下角只剩 CLK，完全看不出超分走到哪一步。查双击判定时改 true 即可。 */
const ROW_CLICK_DEBUG: boolean = false;

@Component
export struct SidebarView {
  // ---- Index 下传的状态快照（@Prop：父侧 @State 变化即同步重渲染）----
  // 第八十三轮：目录名已移到最顶部标题栏，本节不再接收 source（避免两处重复显示）。
  /** 图片张数。第一百零二轮起抬头不再显示「N 张」，此值仅作状态快照保留
   *  （父侧仍下传；删它要连带改 Index 的调用与既有契约，属无收益改动）。 */
  @Prop itemCount: number = 0;
  /** 第一百一十九轮：当前按哪一列排序（SF_NAME / SF_DATE / SF_SIZE）。 */
  @Prop sortField: number = SF_NAME;
  /** 三个字段**各自**的排序方向：点某一列只改它自己，另外两个原样保留。 */
  @Prop nameAsc: boolean = true;
  @Prop dateAsc: boolean = true;
  @Prop sizeAsc: boolean = true;
  /** 第七十八轮：「APP 内上层xxx」提醒整体移除 —— 左栏不再接收 / 渲染 dirHint 提示条。
   *  Index 侧仍保留 @State dirHint 供右侧预览空态判空，属另一界面区域，行为不变。 */
  @Prop rowCount: number = 0;
  @Prop resumeHint: string = '';
  @Prop cur: number = -1;
  /** 第二百零九轮：当前预览图的 uri —— 图片行的选中/高亮判定用它，
   *  不依赖任何下标映射（排序 / 重排 / 倒序都不会错）。 */
  @Prop curUri: string = '';
  /** 第一百二十轮：目录树当前选中行（单击 / ↑↓ 只移动它，不打开）。 */
  @Prop selRow: number = -1;
  /** 第五十九轮：Index 下传的「返回前所在子目录名」；空串表示没有行反色。
   *  与 cur / selected 完全独立，不参与常规选中与目录切换。 */
  @Prop upReturnName: string = '';
  @Prop listCollapsed: boolean = false;
  /** 第七十七轮：三个动态宽度全部由 Index 的 acLayoutOf 下传，无预设固定值。 */
  @Prop listW: number = 0;
  @Prop collapsedW: number = 0;
  @Prop colSizeW: number = 0;
  @Prop colDateW: number = 0;
  /** 第六十四轮：与 Index 的 rows 同下标的目录内容量文案（非目录行为空串）。
   *  @Prop 数组每次整份换新引用；读它的方法同时读 dirCountVersion 建立 V1 依赖。 */
  @Prop dirCountLabels: Array<string> = [];
  @Prop dirCountVersion: number = 0;
  // ---- 共享对象引用（非状态：scroller 供翻页滚动判定，dataSource 供 LazyForEach）----
  scroller: Scroller = new Scroller();
  dataSource: GalleryDataSource = new GalleryDataSource();
  // ---- 回调上抛（闭包在 Index 侧定义，读的永远是 Index 的最新状态）----
  restoreReadonly: () => boolean = (): boolean => false;
  onRowTap: (uri: string) => void = (uri: string): void => {
  };
  onDblTap: (uri: string) => void = (uri: string): void => {
  };
  onAction: (act: string) => void = (act: string): void => {
  };
  onScrollIndex: (first: number, last: number) => void = (first: number, last: number): void => {
  };
  /** 第七十三轮：右键 Press 命中档案行 → 上抛 (rows 下标, 窗口 X, 窗口 Y)。
   *  x/y 取 MouseEvent.displayX/displayY（SDK 15+ 的窗口坐标系，单位 vp），
   *  缺失时退回相对组件的 x/y，由 Index 侧 fcMenuPosOf 再裁剪，绝不让 NaN 进浮层。
   *  Index 侧仍会用 fcHitOf 复核一次，菜单项与全部行为都由 Index 收口。 */
  onContextMenu: (idx: number, x: number, y: number) => void =
    (idx: number, x: number, y: number): void => {
    };

  /** 第一百二十三轮：上一次点击的行号与时刻 —— 只在这里判单击 / 双击。 */
  private lastClickIdx: number = -1;
  /** 第二百二十九轮：点击仲裁诊断（临时）。 */
  /** 第二百三十轮：最近几次点击的序列（诊断用）。 */
  private clickLog: Array<string> = [];
  onDbg: (t: string) => void = (t: string): void => {
  };
  private lastClickMs: number = 0;

  /** 行的点击仲裁（唯一入口）：
   *  · 同一行 320ms 内的第二次点击 → 双击（onDblTap：目录进入 / 图片进全屏）；
   *  · 其余 → 单击（onRowTap：选中 + 可预览就立即预览）。
   *  状态放在本组件（列表层）而不是行内：单击会触发预览 → 列表重建行组件，
   *  行内字段会被清零，双击就永远凑不齐第二次。 */
  private rowClickedOf(uri: string): void {
    // 第二百一十二轮：入参从"行下标"改为"行 uri"（见 ArchiveRow.onTap 的说明）。
    // 本地仍用一个"行身份"整数喂给双击判定：用 uri 的稳定哈希代替下标，
    // 只用于「两次点击是不是同一行」的比较，不参与任何索引换算。
    const token: number = uriHashOf(uri);
    // 第二百三十轮：**先取旧值再判定**（R229 把 prev 写成了"下次要记的"，恒为 diff，无信息量）。
    const prevIdx: number = this.lastClickIdx;
    const prevMs: number = this.lastClickMs;
    const nowMs: number = Date.now();
    const plan: RowClickPlan = rowClickPlanOf(prevIdx, prevMs, token, nowMs);
    this.lastClickIdx = plan.nextIdx;
    this.lastClickMs = plan.nextMs;
    // 累积记录最近几次点击（角标只显示最后一串，需要把序列摊开才看得出"第二击有没有到"）
    const dt: number = prevMs > 0 ? (nowMs - prevMs) : -1;
    const tag: string = plan.dbl ? 'DBL'
      : ('SGL' + (prevIdx === token ? '=same' : '≠') + 'dt' + dt);
    this.clickLog.push(tag);
    if (this.clickLog.length > 4) {
      this.clickLog.shift();
    }
    // 第二百四十七轮：**点击调试默认关闭**。
    //  它每次点击都把状态栏覆盖成 `CLK[...]`，把真正有用的超分诊断串
    //  （`SR plan=... / AUTO-REFRESH ...`）顶掉了 —— 用户截图左下角只能看到 CLK，
    //  完全判断不了超分走到哪一步。保留开关便于将来查双击判定，但默认不打扰。
    if (ROW_CLICK_DEBUG) {
      this.onDbg('CLK[' + this.clickLog.join(' ') + ']');
    }
    if (plan.dbl) {
      this.onDblTap(uri);
      return;
    }
    this.onRowTap(uri);
  }

  /** 第六十四轮：取某一行的内容量文案。读两个 @Prop 建立 V1 依赖，
   *  统计落地换数组 / 版本号 +1 时可见行随之重算；非目录行返回空串。 */
  private dirCountLabelOf(idx: number): string {
    const v: number = this.dirCountVersion;
    const labels: Array<string> = this.dirCountLabels;
    if (v < 0 || idx < 0 || idx >= labels.length) {
      return '';
    }
    return labels[idx];
  }

  /** 第七十二轮：把原有的 ArchiveRow 构造原样收进 @Builder，让「带菜单 / 不带菜单」
   *  两条 ListItem 分支共用同一份构造代码 —— 行内属性、hover、点击、双击逐字不变。
   *  绝不在 ArchiveRow 里塞菜单：行组件只负责画与既有交互，零回归最稳。 */
  /** 第二百零八轮：「这一行是不是当前选中/高亮的行」的**唯一判断**。
   *  selected 与 highlighted 都调它，从根本上杜绝「两行同时高亮」。
   *  判据优先用 itemIndex（图片在 items 里的真实下标）比 cur；
   *  非图片行（目录/文本，itemIndex=-1）退回 idx 比 selRow。 */
  private isSelectedRow(item: ImageItem, idx: number): boolean {
    const k: number = item.kind ?? ROW_IMAGE;
    if (k === ROW_IMAGE) {
      // ★★★ 第二百零九轮：图片行改用 **uri 直接比对当前图**。
      //  实机「按档案名倒序后，上下左右方向与滚轮的高亮方向全反了，
      //        但预览图本身是正确的」：
      //  说明 cur 走对了，只有「哪一行显示成选中」判错。
      //  旧判据 `item.itemIndex === cur` 依赖 itemIndex 与 items 下标严格一致 ——
      //  而 itemIndex 是排序时按数组位置编的，任何一种排序/重排路径只要漏一次，
      //  高亮就会落到偏移的行上；正序时偏移不易察觉，倒序时看起来就是"方向反了"。
      //  uri 是**不随排序变化**的稳定标识，直接与当前图的 uri 比对，
      //  从根上不再依赖下标映射，任何排序方向都不会错。
      return this.curUri !== '' && item.uri === this.curUri;
    }
    // 非图片行（目录 / 文本）仍按行下标做高亮（键盘在列表里移动用）。
    return idx === this.selRow;
  }

  @Builder
  archiveRowOf(item: ImageItem, idx: number) {
    ArchiveRow({
      uri: item.uri,
      name: item.name,
      bytes: item.size,
      mtime: item.mtime ?? 0,
      kind: item.kind ?? ROW_IMAGE,
      idx: idx,
      // ★★★ 第二百零八轮：**selected 与 highlighted 必须是同一个判断**。
      //
      //  实机「用鼠标点选 02，会同时高亮 02 和 03」：
      //  原来这里是两个**不同下标体系**的独立判断 ——
      //      selected    : (item.itemIndex ?? idx) === this.cur    // items 下标 vs cur
      //      highlighted : idx === this.selRow                     // rows 下标 vs selRow
      //  而 ArchiveRow 里 `if (highlighted || selected) 蓝底`，
      //  只要任意时刻两者落在**不同两行**，屏幕上就会出现两行高亮。
      //  （目录态若含子文件夹，rows 下标与 items 下标天然错开一格，
      //    selRow 与 cur 的换算只要有一条路径不同步，就立刻表现为"两行都亮"。）
      //
      //  现在统一：**只保留一个判断**，highlighted 直接跟随 selected。
      //  selRow 仍保留（键盘/滚动定位要用），但**不再参与样式判定**。
      selected: this.isSelectedRow(item, idx),
      highlighted: this.isSelectedRow(item, idx),
      // 第五十九轮：只对「返回前所在子目录」那一行反色，其余行默认样式不变。
      inverted: upReturnInvertOf(item.name, this.upReturnName,
        item.kind ?? ROW_IMAGE, ROW_FOLDER, ROW_OTHER),
      countText: this.dirCountLabelOf(idx),
      collapsed: this.listCollapsed,
      // 第七十七轮：三列宽按内容 / 容器动态伸缩，逐行共用同一套值。
      colSizeW: this.colSizeW,
      colDateW: this.colDateW,
      // 第七十九轮：名称完整优先 —— 放不下时整列改多行换行，不用 Ellipsis 截断。
      // 第一百一十轮：改为「宽度不足 → 隐藏大小 / 日期两列」，名称严格单行截断。
            thumbDisabled: this.restoreReadonly(),
      // 第一百二十三轮：行只上报「被点了」，单击 / 双击由 rowClickedOf 仲裁。
      onTap: (u: string) => {
        this.rowClickedOf(u);
      }
    })
  }

  build() {
    Column() {
      // 第一百零三轮：原「N 张」抬头整块（文字 + 内边距 + 第一百零二轮留下的同高占位）
      // 已按要求**整块移除**。现在左栏第一行就是三个图案按钮，上方不再有任何空带；
      // 折起 / 展开两态都一样（原本紧凑态也只剩这段内边距）。
      // 只动这一处：按钮行、空态、列表的自身样式与顺序一字未改。

      // 第七十八轮：三个按钮统一改为「仅图案标识、零文字标签」。
      //  · 排序：'↑' / '↓' 随 sortAsc 切换，方向本身即状态；降序再叠加 active 高亮底色。
      //  · 往上层：'←' 左向箭头（= 退回上一层；与排序的 ↑ / ↓ 同字体同字号，线条风格一致）；
      //    选择文件夹：'▣' 清晰几何 / 文件夹格图案。
      //  · SideToolButton 逐字沿用旧 ToolButton 的 height(30) / padding / margin /
      //    layoutWeight(1) 三等分 / borderRadius，点击区域大小与位置完全不变；
      //    功能仍由 act → doAction('sort' / 'up' / 'folder') 收口，恒亮恒可点。
      //  · 按下 / 未按下：组件内 down 瞬时高亮 + active 持续高亮两态反馈。
      // 第一百一十九轮：工具栏改为「5 个固定正方形按钮 + 居中」。
      //  · 每个按钮 side × side（默认 30），**不参与 layoutWeight 均分** ——
      //    栏拉宽 / 拖窄都不会把按钮拉成长条或压扁，永远是 1:1；
      //  · 外层横向 Scroll：栏宽够时 Row 撑满并居中（justifyContent.Center），
      //    拖到比 5×36 还窄时改为可横向滚动 —— 按钮仍然不变形、也点得到；
      //  · 高度固定 42（30 按钮 + 上下 margin 6 + 底部 padding 6），列表不会被顶着跳动。
      Scroll() {
        Row() {
          // 三个排序按钮：主图案 = 字段（名 / 日 / 大），副图案 = 该字段当前方向（↑ / ↓）。
          // active 高亮 = 「当前正在按这一列排序」；方向由副图案直接读出来。
          SideToolButton({ glyph: sortGlyphOf(SF_NAME), sub: sortArrowOf(this.nameAsc),
            act: 'sortName', active: this.sortField === SF_NAME,
            desc: sortDescOf({ field: this.sortField, nameAsc: this.nameAsc,
              dateAsc: this.dateAsc, sizeAsc: this.sizeAsc }, SF_NAME),
            onAction: this.onAction })
          SideToolButton({ glyph: sortGlyphOf(SF_DATE), sub: sortArrowOf(this.dateAsc),
            act: 'sortDate', active: this.sortField === SF_DATE,
            desc: sortDescOf({ field: this.sortField, nameAsc: this.nameAsc,
              dateAsc: this.dateAsc, sizeAsc: this.sizeAsc }, SF_DATE),
            onAction: this.onAction })
          SideToolButton({ glyph: sortGlyphOf(SF_SIZE), sub: sortArrowOf(this.sizeAsc),
            act: 'sortSize', active: this.sortField === SF_SIZE,
            desc: sortDescOf({ field: this.sortField, nameAsc: this.nameAsc,
              dateAsc: this.dateAsc, sizeAsc: this.sizeAsc }, SF_SIZE),
            onAction: this.onAction })
          // 「往上层」恒亮恒可点（2026-11-11：不要 grey out、不能禁用）。
          // canGoUp 只用于状态栏 / 诊断串 / browseUp 行为判据，不传进按钮。
          SideToolButton({ glyph: '←', act: 'up', onAction: this.onAction })
          SideToolButton({ glyph: '▣', act: 'folder', onAction: this.onAction })
        }
        .constraintSize({ minWidth: '100%' })
        .justifyContent(FlexAlign.Center)
        .alignItems(VerticalAlign.Center)
        .padding({ left: 6, right: 6, bottom: 6 })
        .border({ width: { bottom: 1 }, color: '#2a2f3a' })
      }
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .width('100%')
      .height(42)
      .align(Alignment.Center)

      // 第七十八轮：「APP 内上层xxx」提醒及其关联的左栏 dirHint 提示条整体移除，
      //  该文案 / 提示内容在左栏不再出现；下方仍是原来的空态 / LazyForEach 档案列表。

      // ⚠️ 判空态用 rowCount（左栏实际行数），不能用 itemCount（只算图片）：
      // 「人像」这类全是子文件夹、零图片的目录 itemCount=0 但 rows 有内容，
      // 旧版会整块换成「还没有图片」空态，目录表一行都不显示。
      if (this.rowCount === 0) {
        Column() {
          Text('还没有图片')
            .fontSize(13)
            .fontColor('#7f88a3')
            .margin({ bottom: 6 })
          // 第七十八轮：紧凑态隐藏恢复提示 / 操作指引等所有非名称辅助标签，
          //  只保留上方那一行空态占位；展开时逐字恢复原来的完整辅助文案。
          if (!this.listCollapsed) {
            if (this.resumeHint.length > 0) {
              Text(this.resumeHint)
                .fontSize(11)
                .fontColor('#7f88a3')
                .textAlign(TextAlign.Center)
                .margin({ bottom: 6 })
            }
            Text('点左栏「选择文件夹」浏览目录')
              .fontSize(11)
              .fontColor('#5a6272')
              .textAlign(TextAlign.Center)
          }
        }
        .width('100%')
        .layoutWeight(1)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        // LazyForEach + cachedCount：只为「屏幕上这几行 + 少量缓存」创建节点。
        // 用 ForEach 的话会为数组中每一项都建组件，几百张图就是几百个 ListItem，
        // 内存与节点数随图片数线性增长 —— 这是图片一多就崩的原因之一。
        List({ scroller: this.scroller, space: LIST_ROW_GAP_VP }) {
          LazyForEach(this.dataSource, (item: ImageItem, idx: number) => {
            // 第七十三轮：右键菜单**只由命中档案行的 .onMouse 右键 Press 触发**。
            //  · R72 用 bindContextMenu(ResponseType.RightClick) 依赖系统右键手势，
            //    2in1 真机实测「右键完全没反应」；本轮整条系统手势依赖移除，
            //    改走项目里已有多轮真机证据的 MouseEvent 通道（放大镜 toggle 同款）。
            //  · 「..」往上层是导航伪行、列表下方空白 / 空态 / 标题 / 按钮都不是
            //    命中 ListItem，根本没有 .onMouse 绑定 ⇒ 右键绝不弹菜单（用户硬要求）。
            //  · 命中行右键 Press 先上抛窗口坐标，再 stopPropagation 阻断冒泡到根
            //    .onMouse，避免顺带翻转放大镜；预览区 / 空白区右键 toggle 逐字保留。
            //  · 两条分支共用 archiveRowOf()，行内一切属性 / 交互零差异。
            // ★★★ 第二百一十一轮：**builder 必须返回唯一一个根节点**。
            //
            //  实机「按名字倒序时，点最上面的 10，诊断却是 row=8 / name=02」——
            //  row 从 0 变成 n-1，是**精确镜像**。
            //  根因：原来这里是 if / else 各自 new 一个 ListItem()：
            //      if (fcHitOf(...)) { ListItem() {...} } else { ListItem() {...} }
            //  LazyForEach 的 item builder 要求**返回唯一节点**；分支产生两个不同的
            //  节点实例后，复用/重建时 idx 与 item 会按分支位置错配，
            //  于是「第 0 行」拿到了「最后一行」的下标 —— 镜像就是这么来的。
            //
            //  现在合并成**一个** ListItem，右键能力改为在同一个节点上按条件短路：
            //  非命中行（目录 / 文本）进 onMouse 后立即返回，不弹菜单，行为与原先一致。
            ListItem() {
              this.archiveRowOf(item, idx);
            }
            .onMouse((event: MouseEvent) => {
              if (!fcHitOf(item.kind ?? ROW_IMAGE)) {
                return;                    // 非命中行：与原来"没有 onMouse"等价
              }
              if (fcStopPropagationOf(event.action === MouseAction.Press,
                event.button === MouseButton.Right, true)) {
                const dx: number = Number(event.displayX ?? event.x);
                const dy: number = Number(event.displayY ?? event.y);
                this.onContextMenu(idx, dx, dy);
                event.stopPropagation();
              }
            })
          }, (item: ImageItem) => item.uri)
        }
        .layoutWeight(1)
        .width('100%')
        .scrollBar(BarState.Auto)
        // 第五十九轮：名称文字紧贴列表最左边缘 —— 去掉 List 左内边距，右侧留白保留。
        .padding({ right: 8 })
        .cachedCount(6)
        // 第十三轮：记录左栏可见范围，供点选 / 翻页的滚动判定使用。
        // 只读数值、不驱动 UI，故直接写普通字段（不进状态系统）。
        .onScrollIndex((first: number, last: number, center: number) => {
          this.onScrollIndex(first, last);
        })
      }

      // 11-10 起按用户要求取消左下角 4 行 × 2 列共 8 个视图控制按钮。
      // 缩放 / 旋转 / 镜像 / 复位能力仍由键盘与鼠标提供（见 README 快捷键表）。
    }
    .width(this.listCollapsed ? this.collapsedW : this.listW)
    .height('100%')
    .backgroundColor('#161a21')
  }
}
