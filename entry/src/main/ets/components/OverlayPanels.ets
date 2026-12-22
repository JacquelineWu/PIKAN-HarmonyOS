/**
 * components/OverlayPanels.ets —— 两个纯展示浮层（2026-12-17 分组优化 Phase 2）
 *
 *  从 pages/Index.ets 的 build() 浮层**原样迁出**，沿 R40 SidebarView 的既有模式：
 *  状态仍归 Index（@State 快照用 @Prop 下传），关闭动作回调上抛，组件不持有业务状态。
 *  zIndex / position / 尺寸 / 配色逐字不变；依赖方向 pages/Index.ets → 本组件 → common/*。
 */
import { FcDetailField } from '../common/FileContextMenu';
import { PmExifField, PM_EXIF_EMPTY, pmExifEmptyOf } from '../common/PictureMenu';

@Component
export struct ContextDetailPanel {
  @Prop title: string = '';
  @Prop fields: Array<FcDetailField> = [];
  onClose: () => void = () => {};

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column()
        .width('100%')
        .height('100%')
        .backgroundColor('#99000000')
        .onClick(() => {
          this.onClose();
        })
      Column() {
        Text(this.title)
          .fontSize(15)
          .fontWeight(FontWeight.Bold)
          .fontColor('#e8ecf4')
          .width('100%')
          .margin({ bottom: 12 })
        ForEach(this.fields, (f: FcDetailField) => {
          Row() {
            Text(f.label)
              .fontSize(12)
              .fontColor('#8b95a8')
              .width(84)
            Text(f.value)
              .fontSize(12)
              .fontColor('#dfe5ef')
              .layoutWeight(1)
              .maxLines(2)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .padding({ top: 5, bottom: 5 })
        }, (f: FcDetailField) => f.label)
        Button('关闭')
          .type(ButtonType.Normal)
          .fontSize(12)
          .fontColor('#e8ecf4')
          .backgroundColor('#2a2f3a')
          .borderRadius(6)
          .height(30)
          .width('100%')
          .margin({ top: 14 })
          .onClick(() => {
            this.onClose();
          })
      }
      .width(460)
      .padding(20)
      .backgroundColor('#1c212a')
      .border({ width: 1, color: '#3a4150' })
      .borderRadius(10)
    }
    .width('100%')
    .height('100%')
    .position({ x: 0, y: 0 })
    .zIndex(20)
  }
}

@Component
export struct ExifPanel {
  @Prop title: string = '';
  @Prop fields: Array<PmExifField> = [];
  onClose: () => void = () => {};

  build() {
    // ★★★ 第二百九十九轮：**固定在预览框左下角**的白字黑底信息卡。
    //  · 不再有全屏半透明遮罩：整层铺满只是为了用 justifyContent / alignItems 把卡片
    //    压到左下角；HitTestMode.Transparent 让滚轮 / 拖拽 / 右键 / 放大镜全部穿透。
    //  · 白字 + 纯黑底（不是深色半透明）⇒ 亮图 / 暗图都不会吃掉对比度；
    //  · 挂在预览区 Stack 的**直接子项**（非 translate(tx,ty) 的内容层），
    //    所以拖动图片时卡片位置恒定；字段由 Index.setViewMeta → syncExifPanelOf 实时同步。
    Column() {
      Column() {
        Text(this.title)
          .fontSize(15)
          .fontWeight(FontWeight.Bold)
          .fontColor('#ffffff')
          .width('100%')
          .margin({ bottom: 12 })
        if (pmExifEmptyOf(this.fields.length)) {
          Text(PM_EXIF_EMPTY)
            .fontSize(12)
            .fontColor('#ffffff')
            .width('100%')
        } else {
          // ★ 第三百零二轮：key 必须带 value —— EXIF 的 8 个标签是固定集合，
          //  不同相片往往只有 value 不同；若仍以 f.label 为 key，ForEach 会复用
          //  同 key 的行组件，滚轮切图后资料框仍显示上一张的数值（不重建）。
          //  带上 value 后「同标签不同值」必换 key ⇒ 行重建，字段随图实时刷新。
          ForEach(this.fields, (f: PmExifField) => {
            Row() {
              Text(f.label)
                .fontSize(12)
                .fontColor('#d0d0d0')
                .width(84)
              Text(f.value)
                .fontSize(12)
                .fontColor('#ffffff')
                .layoutWeight(1)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .width('100%')
            .padding({ top: 5, bottom: 5 })
          }, (f: PmExifField) => f.label + '#' + f.value)
        }
        Button('关闭')
          .type(ButtonType.Normal)
          .fontSize(12)
          .fontColor('#ffffff')
          .backgroundColor('#2a2f3a')
          .borderRadius(6)
          .height(30)
          .width('100%')
          .margin({ top: 14 })
          .onClick(() => {
            this.onClose();
          })
      }
      .width(460)
      .padding(20)
      .backgroundColor('#000000')
      .border({ width: 1, color: '#3a4150' })
      .borderRadius(10)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.End)
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 12, bottom: 12 })
    .hitTestBehavior(HitTestMode.Transparent)
    .zIndex(22)
  }
}

