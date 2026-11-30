/**
 * common/PreviewFit.ts —— 预览「适配方式」的几何真值源（第一百三十轮 R130）
 *
 *  用户口径（逐条对应，UI 只消费结果，不再自己算）：
 *    · **按比例适配**：完整显示、保持比例 ⇒ 等比缩放到「正好装进」可用框，双轴留白。
 *    · **适配宽度**  ：按**容器宽度**缩放 ⇒ 单页时宽 = 画布宽；并排时两页**合计**宽 = 画布宽
 *                      （不改变并排形态），高度按比例溢出，上下**等量**裁切。
 *    · **适配高度**  ：按**容器高度**缩放 ⇒ 高度 = 画布高，宽度按比例溢出，左右**等量**裁切。
 *
 *  为什么并排也用「整幅画布」做容器（而不是每一页各占一半）：
 *    并排预览的可用容器就是预览区，用户要的是「整组铺满容器」。两页各自按容器宽铺满会
 *    直接变成「半幅 → 两倍宽 → 溢出两倍」，等于把另一页挤掉；合计宽铺满才是「按容器宽
 *    缩放」的原意，且和单页完全同一个判据（`spreadFitOf` 的 Width 分支就是它）。
 *
 *  「等量裁切」由**居中对齐**保证：溢出的那一轴由容器居中裁掉，左右 / 上下各一半。
 *  本模块只给出尺寸与对齐方式，不碰任何布局属性 ⇒ 零 SDK / 零 IO / 零异步 / 零 throw。
 */

import {
  PM_FIT_WIDTH, PM_FIT_HEIGHT, PM_FIT_CONTAIN, pmFitOf,
  PM_MENU_W, PM_MENU_PAD_V, PM_MENU_TITLE_H, PM_MENU_ITEM_H, PM_MENU_EDGE_V
} from './PictureMenu.ts';

/** 居中对齐（两种铺满模式都用它 → 裁切量天然等量）。 */
export const PF_ALIGN_CENTER: number = 0;
/** 铺满后溢出，容器必须裁切（视觉上就是「等量裁切」）。 */
export const PF_CLIP_ON: number = 1;

/** 单页 / 单张预览的渲染框。长度单位与入参一致（vp）。 */
export interface PaneBox {
  /** 渲染框宽（可能 > 容器宽：适配宽度时两页并排的每一页） */
  w: number;
  /** 渲染框高（可能 > 容器高：适配宽度时） */
  h: number;
  /** 对齐方式：恒居中 */
  align: number;
  /** 是否需要容器裁切 */
  clip: number;
  /** 等比缩放因子（框尺寸 = 原图显示尺寸 × s）；0 = 尺寸未知。 */
  s: number;
}

/** 并排两页的渲染框。 */
export interface SpreadBox {
  wL: number;
  wR: number;
  h: number;
  /** 两页合计宽 */
  totalW: number;
  align: number;
  clip: number;
  /** 两页共用的等比缩放因子；0 = 尺寸未知。 */
  s: number;
}

/** 脏值归一：非法尺寸一律当 0，绝不把 NaN / 负数交给布局。 */
function safeLen(v: number): number {
  return (v > 0) ? v : 0;
}

/** 比例归一：非法 / 非正一律 0（= 未知），交给下面的估算分支。 */
function safeAr(v: number): number {
  return (v > 0) ? v : 0;
}

/** 一页的比例估算（与 SpreadFit 同口径）：一缺补另一页，两缺按 1:1。
 *  绝不返回 0 —— 否则页面会被压成一条线。 */
function pairArOf(arL: number, arR: number): Array<number> {
  let aL: number = safeAr(arL);
  let aR: number = safeAr(arR);
  if (!(aL > 0) && !(aR > 0)) {
    aL = 1;
    aR = 1;
  } else if (!(aL > 0)) {
    aL = aR;
  } else if (!(aR > 0)) {
    aR = aL;
  }
  return [aL, aR];
}

/** 未知尺寸 / 脏输入时的退路：框就是容器、居中、不放大（s = 0 表示「按容器算」）。 */
function fallbackPane(tw: number, th: number): PaneBox {
  return { w: Math.max(1, safeLen(tw)), h: Math.max(1, safeLen(th)),
    align: PF_ALIGN_CENTER, clip: PF_CLIP_ON, s: 0 };
}

/** 单页渲染框 —— **唯一的一条等比缩放公式**。
 *
 *  三种适配方式的差别只有「目标边是哪一条」，缩放因子永远是同一个式子：
 *    · 按比例   ：s = min(容器宽 / 原图宽,  容器高 / 原图高)   → 整图装进容器
 *    · 适配宽度 ：s =       容器宽 / 原图宽                    → 宽正好 = 容器宽
 *    · 适配高度 ：s =       容器高 / 原图高                    → 高正好 = 容器高
 *  框尺寸一律 `w = 原图宽 × s`、`h = 原图高 × s` ⇒ **宽高永远同源、严格等比**，
 *  绝不会出现「高度按目标算了、宽度却用了父级建议值」这种非等比拉伸。
 *  宽高比 ar 与 width/height 同源（调用方传 `宽 / 高`），因此两条式子等价。
 *
 *  @param fit  PM_FIT_CONTAIN / PM_FIT_WIDTH / PM_FIT_HEIGHT（脏值回落 CONTAIN）
 *  @param tw   容器宽（= 画布宽）
 *  @param th   容器高（= 画布高）
 *  @param ar   这一页的显示宽高比（宽 / 高，已按旋转折算；≤0 = 未知）
 */
export function paneBoxOf(fit: number, tw: number, th: number, ar: number): PaneBox {
  const boxW: number = safeLen(tw);
  const boxH: number = safeLen(th);
  const f: number = pmFitOf(fit);
  const a: number = safeAr(ar);
  if (!(boxW > 0) || !(boxH > 0) || !(a > 0)) {
    return fallbackPane(boxW, boxH);
  }
  let s: number = 0;
  if (f === PM_FIT_WIDTH) {
    s = boxW / a;                 // 目标边 = 容器宽
  } else if (f === PM_FIT_HEIGHT) {
    s = boxH;                     // 目标边 = 容器高（ar = w/h ⇒ 宽度 = 高 × ar）
  } else {
    s = Math.min(boxW / a, boxH);
  }
  if (!(s > 0) || !Number.isFinite(s)) {
    return fallbackPane(boxW, boxH);
  }
  return { w: Math.max(1, s * a), h: Math.max(1, s), align: PF_ALIGN_CENTER,
    clip: PF_CLIP_ON, s: s };
}

/** 并排两页渲染框 —— 与单页同一套公式，只是「容器」由两页共同瓜分：
 *
 *    · 按比例   ：h = min(容器高, 容器宽 / (arL + arR))，两页各自 w = h × ar（整组完整）
 *    · 适配宽度 ：h = 容器宽 / (arL + arR) ⇒ wL + wR **正好** = 容器宽（按容器宽缩放）
 *    · 适配高度 ：h = 容器高              ⇒ 两页各按自身比例放大，合计宽可溢出
 *
 *  两页共用同一个 h（同一个 s）⇒ 永远等高、各自等比，不会一高一矮、不会被拉伸。
 *  @param arL 左页显示宽高比；@param arR 右页显示宽高比（≤0 = 未知，按另一页估）
 */
export function spreadBoxOf(fit: number, tw: number, th: number,
  arL: number, arR: number): SpreadBox {
  const boxW: number = safeLen(tw);
  const boxH: number = safeLen(th);
  const f: number = pmFitOf(fit);
  const pair: Array<number> = pairArOf(arL, arR);
  const aL: number = pair[0];
  const aR: number = pair[1];
  if (!(boxW > 0) || !(boxH > 0)) {
    return { wL: 1, wR: 1, h: 1, totalW: 2, align: PF_ALIGN_CENTER, clip: PF_CLIP_ON, s: 0 };
  }
  let s: number = 0;
  if (f === PM_FIT_WIDTH) {
    s = boxW / (aL + aR);          // 合计宽 = 容器宽
  } else if (f === PM_FIT_HEIGHT) {
    s = boxH;                      // 高 = 容器高
  } else {
    s = Math.min(boxH, boxW / (aL + aR));
  }
  if (!(s > 0) || !Number.isFinite(s)) {
    return { wL: 1, wR: 1, h: 1, totalW: 2, align: PF_ALIGN_CENTER, clip: PF_CLIP_ON, s: 0 };
  }
  const wL: number = Math.max(1, s * aL);
  const wR: number = Math.max(1, s * aR);
  return { wL: wL, wR: wR, h: Math.max(1, s), totalW: wL + wR,
    align: PF_ALIGN_CENTER, clip: PF_CLIP_ON, s: s };
}

/** 图片的**可见绘制框**（= 框与容器的交集），供解码档位 / 放大镜使用。
 *
 *  为什么需要它：适配宽度时框高可远超画布（例如 3000vp），若按框算解码档位会把
 *  一张 4000px 宽的图解成上万像素 —— 内存与耗时都白白浪费，而屏幕上看得见的
 *  只有容器那一块。取交集后按「看得见的最大像素」算档位，与渲染结果一致。
 *  @param frame 该页框（paneBoxOf 结果）
 *  @param tw/th 容器尺寸
 */
export function fitPaintWOf(frameW: number, tw: number): number {
  const w: number = safeLen(frameW);
  const c: number = safeLen(tw);
  if (!(w > 0) || !(c > 0)) {
    return w;
  }
  return w < c ? w : c;
}

export function fitPaintHOf(frameH: number, th: number): number {
  const h: number = safeLen(frameH);
  const c: number = safeLen(th);
  if (!(h > 0) || !(c > 0)) {
    return h;
  }
  return h < c ? h : c;
}

/** 适配方式的**容器语义**（状态栏 / 无障碍文案用，避免 UI 里写死字符串）。 */
export function fitContainerHintOf(fit: number): string {
  const f: number = pmFitOf(fit);
  if (f === PM_FIT_WIDTH) {
    return '按容器宽度缩放 · 顶部与底部等量裁切';
  }
  if (f === PM_FIT_HEIGHT) {
    return '按容器高度缩放 · 左侧与右侧等量裁切';
  }
  return '保持比例完整显示 · 不留裁切';
}

/** 状态栏一句话：`预览适配：适配宽度 · 上下等量裁切 · R130`。
 *  并排时补一句「两页同步」，让「三种模式在并排下同样生效」变成可见事实。 */
export function fitStatusOf(fit: number, spread: boolean, tag: string): string {
  const tail: string = tag.length > 0 ? ' · ' + tag : '';
  const f: number = pmFitOf(fit);
  const where: string = spread ? '（并排两页同步）' : '';
  if (f === PM_FIT_WIDTH) {
    return '预览适配：适配宽度 · 按容器宽度缩放，上下等量裁切' + where + tail;
  }
  if (f === PM_FIT_HEIGHT) {
    return '预览适配：适配高度 · 按容器高度缩放，左右等量裁切' + where + tail;
  }
  return '预览适配：按比例适配 · 完整显示、不裁切' + where + tail;
}

/** 下拉菜单的选项文案（用户指定顺序：适配宽度 / 适配高度 / 按比例适配）。 */
export const FIT_DD_ORDER: Array<number> = [PM_FIT_WIDTH, PM_FIT_HEIGHT, PM_FIT_CONTAIN];
export const FIT_DD_COUNT: number = 3;

/** 下拉浮层左上角坐标。 */
export interface FitDdPos {
  x: number;
  y: number;
}

/** 下拉菜单一行。 */
export interface FitDdOption {
  fit: number;
  key: string;
  label: string;
  checked: boolean;
}

/** 下拉菜单选项（唯一数据源，UI 直接 ForEach）。 */
export function fitDdOptionsOf(fit: number): Array<FitDdOption> {
  const cur: number = pmFitOf(fit);
  const out: Array<FitDdOption> = [];
  for (let i: number = 0; i < FIT_DD_ORDER.length; i++) {
    const f: number = FIT_DD_ORDER[i];
    out.push({ fit: f, key: 'fitdd_' + f, label: fitDdLabelOf(f), checked: cur === f });
  }
  return out;
}

/** 下拉菜单文案（不带序号，用户原话就是这三个词）。 */
export function fitDdLabelOf(fit: number): string {
  const f: number = pmFitOf(fit);
  if (f === PM_FIT_WIDTH) {
    return '适配宽度';
  }
  if (f === PM_FIT_HEIGHT) {
    return '适配高度';
  }
  return '按比例适配';
}

/** 下拉菜单行高（vp）：比开关行略矮，三行一起露出时不显笨重；仍 ≥40 便于点中。 */
export const FIT_DD_ROW_H: number = 40;
/** 下拉菜单宽（vp）。 */
export const FIT_DD_W: number = 132;
/** 菜单项右端箭头（▾ / ✓）与文字之间的间距（vp）。 */
export const FIT_DD_CHEVRON_GAP: number = 6;
/** 下拉菜单左右内边距（vp）。 */
export const FIT_DD_PAD_H: number = 10;

/** 下拉浮层相对「预览适配方式」那一行**顶部**的偏移（vp，正 = 更靠下）。
 *  负值让下拉与那一行顶部平齐，视觉上就像从该行「长出来」。 */
export const FIT_DD_TOP_OFFSET: number = -4;
/** 下拉与相片菜单之间的间隙（vp）：放右侧时向右让这么多，翻到左侧时反向。 */
export const FIT_DD_GAP: number = 6;

/** 下拉浮层的左上角坐标（相对相片菜单所在 Stack）。
 *
 *  默认贴菜单右侧、与触发那一行顶部对齐；右侧放不下就翻到菜单左侧；
 *  左边也放不下（极窄窗口）就压回菜单左上角 —— 永远不出视口。
 *  全部用固定常量做偏移，不依赖布局测量，因此**开关一次下拉不会跳动**。
 *
 *  @param menuX 相片菜单左上角 x（vp，相对根 Stack）
 *  @param menuY 相片菜单左上角 y
 *  @param menuW 相片菜单宽
 *  @param rowIdx 触发行在菜单里的下标（0 = 第一行）
 *  @param rootW 根 Stack 宽（≤0 视为未知，不做右翻）
 */
export function fitDdPosOf(menuX: number, menuY: number, menuW: number, rowIdx: number,
  rootW: number): FitDdPos {
  const x0: number = menuX === menuX ? menuX : 0;
  const y0: number = menuY === menuY ? menuY : 0;
  const w: number = menuW > 0 ? menuW : PM_MENU_W;
  const idx: number = (rowIdx > 0) ? rowIdx : 0;
  const y: number = y0 + PM_MENU_PAD_V + PM_MENU_TITLE_H + idx * PM_MENU_ITEM_H + FIT_DD_TOP_OFFSET;
  const rw: number = rootW === rootW ? rootW : 0;
  let x: number = x0 + w + FIT_DD_GAP;
  if (rw > 0 && x + FIT_DD_W > rw - PM_MENU_EDGE_V) {
    x = x0 - FIT_DD_W - FIT_DD_GAP;           // 右侧放不下 → 翻到左侧
  }
  if (x < PM_MENU_EDGE_V) {
    x = x0 < PM_MENU_EDGE_V ? PM_MENU_EDGE_V : x0;   // 两侧都放不下 → 压回菜单左上角
  }
  return { x: x, y: y };
}
