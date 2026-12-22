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
 *
 *  第一百三十二轮：相片菜单里的下拉菜单（drop down）及其三个选项已按用户要求**整块移除**，
 *  本文件随之删掉 `fitDdOptionsOf` / `fitDdLabelOf` / `fitDdPosOf` / `FitDdOption` / `FitDdPos`
 *  与全部 `FIT_DD_*` 常量。适配几何（paneBoxOf / spreadBoxOf / fitPaintWOf / fitPaintHOf /
 *  fitStatusOf / fitContainerHintOf）与 `fitMode` 状态**一字未动**，预览行为零变化。
 */

import { PM_FIT_WIDTH, PM_FIT_HEIGHT, PM_FIT_CONTAIN, pmFitOf } from './PictureMenu.ts';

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

/** 两页是否都属于「直身构图」（竖图 / 方图）：宽 ≤ 高即视为直身。
 *
 *  用户口径（R134）：并排两侧都是直身构图时，预览框**不得留空** —— 两张各自等比放大到
 *  「合计宽铺满容器」，上下可等量裁切；不再是「统一高度 + 左右留白」。
 *  任一侧是横图时保持 R130/R131 的原有行为（零回归）。
 *  ≤0（尺寸未知）不算直身：宁可保持原有行为，也不要因为「还没探到尺寸」就突然裁切。 */
export function portraitPairOf(arL: number, arR: number): boolean {
  const aL: number = safeAr(arL);
  const aR: number = safeAr(arR);
  if (!(aL > 0) || !(aR > 0)) {
    return false;
  }
  return aL <= 1 && aR <= 1;
}

/** 对称铺满的两种落点（仅用于诊断 / 状态文案，UI 不需要分支）。 */
export const PF_FILL_BY_WIDTH: number = 0;   // 宽铺满 → 上下各裁同样多
export const PF_FILL_BY_HEIGHT: number = 1;  // 高铺满 → 左右各裁同样多

/** 对称铺满的结果：两页各自要显示的尺寸（可作为「每页显示区域」）。 */
export interface FillBox {
  wL: number;
  wR: number;
  h: number;
  /** 铺满方向判定：PF_FILL_BY_WIDTH / PF_FILL_BY_HEIGHT */
  by: number;
}

/**
 * 第一百三十五轮：**对称铺满（cover）** —— 两页使用一致的展示区域，等比放大到
 * 「刚好盖满」容器，两个方向都不留白；溢出的那一轴由居中裁切、两侧各一半。
 *
 *  规则（与用户的四句要求逐条对应）：
 *   · 两页共用同一个 s ⇒ **一致的展示区域**（同一高度 + 同一条等比规则），绝不变形；
 *   · 若「宽铺满」后高度不够（合计宽 = 容器宽 ⇒ h 只占容器高一部分），也就是**上下留白** →
 *     **铺满高度**，宽度按比例超出，**左右各裁掉相同宽度**；
 *   · 若「高铺满」后宽度不够（h = 容器高 ⇒ 合计宽 < 容器宽），也就是**左右留白** →
 *     **铺满宽度**，高度按比例超出，**上下各裁掉相同高度**；
 *   · 两个方向不会同时留白（等比 + 取 max 缩放即可证明），因此最终**必定无留白、完整铺满**。
 *
 *  实现上就是 `s = max(容器高, 容器宽 / (arL + arR))`：哪一个方向「顶不住」就取哪一个，
 *  取大者后另一轴必然溢出 → 裁切；裁切由居中对齐平分 ⇒ **始终居中对称**。
 */
export function fillBoxOf(tw: number, th: number, arL: number, arR: number): FillBox {
  const boxW: number = safeLen(tw);
  const boxH: number = safeLen(th);
  const pair: Array<number> = pairArOf(arL, arR);
  const aL: number = pair[0];
  const aR: number = pair[1];
  if (!(boxW > 0) || !(boxH > 0)) {
    return { wL: 1, wR: 1, h: 1, by: PF_FILL_BY_WIDTH };
  }
  const sByWidth: number = boxW / (aL + aR);
  const sByHeight: number = boxH;
  // 高铺满放得下宽度（合计宽 ≤ 容器宽）⇒ 左右会留白 ⇒ 铺满宽度，上下裁。
  // 否则宽铺满后高度不足（上下留白）⇒ 铺满高度，左右裁。
  const by: number = (sByHeight * (aL + aR) <= boxW + 1e-9) ? PF_FILL_BY_WIDTH : PF_FILL_BY_HEIGHT;
  const s: number = sByHeight * (aL + aR) <= boxW + 1e-9 ? sByWidth : sByHeight;
  return {
    wL: Math.max(1, s * aL),
    wR: Math.max(1, s * aR),
    h: Math.max(1, s),
    by: by
  };
}

/** 并排两页渲染框 —— 与单页同一套公式，只是「容器」由两页共同瓜分：
 *
 *    · 按比例   ：h = min(容器高, 容器宽 / (arL + arR))，两页各自 w = h × ar（整组完整）
 *    · 适配宽度 ：h = 容器宽 / (arL + arR) ⇒ wL + wR **正好** = 容器宽（按容器宽缩放）
 *    · 适配高度 ：h = 容器高              ⇒ 两页各按自身比例放大，合计宽可溢出
 *
 *  两页共用同一个 h（同一个 s）⇒ 永远等高、各自等比，不会一高一矮、不会被拉伸。
 *
 *  第一百三十五轮追加：**两侧都是直身构图（ar ≤ 1）时，按比例模式改走「对称铺满」**：
 *    · 左右会留白 ⇒ 铺满宽度，上下各裁同样多；
 *    · 上下会留白 ⇒ 铺满高度，左右各裁同样多；
 *  两页共用同一个 s ⇒ 一致的展示区域、等比不变形；两个方向都不再留白（见 fillBoxOf）。
 *  任一侧是横图（ar > 1）或尺寸未知 ⇒ 完全沿用原有公式，行为零变化。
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
  // 第一百三十五轮：两侧都是直身构图 ⇒ 按比例模式改走**对称铺满（cover）**：
  //   哪个方向留白就铺满哪个方向，溢出的那一轴由居中裁切、两侧各一半；
  //   最终两页都无留白、完整铺满，且始终等比、等高（同一个 s）。规则见 fillBoxOf。
  const portraitPair: boolean = portraitPairOf(aL, aR);
  if (portraitPair) {
    const filled: FillBox = fillBoxOf(boxW, boxH, aL, aR);
    return { wL: filled.wL, wR: filled.wR, h: filled.h, totalW: filled.wL + filled.wR,
      align: PF_ALIGN_CENTER, clip: PF_CLIP_ON, s: Math.max(filled.wL / aL, filled.h) };
  }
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

/** 状态栏一句话：`预览适配：适配宽度 · 上下等量裁切。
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

// ==================================================================
// 第二百九十三轮：拖拽平移的**边界**（适配高度 / 适配宽度溢出时可见被裁部分）
// ==================================================================

/** 可平移的最大位移（vp）：图像边缘刚好贴到画布边缘的位置。 */
export interface PanLimit {
  /** 横向最大位移（≥0） */
  x: number;
  /** 纵向最大位移（≥0） */
  y: number;
}

/**
 * 预览内容允许平移的最大位移。
 *
 *  视觉内容尺寸 = 框 × zoom（内层 Image 以自身中心等比缩放）：
 *    · 适配高度：框高 = 画布高，zoom=1 → 纵向 0；框宽 > 画布宽 → 横向可拖到边缘；
 *    · 适配宽度：框宽 = 画布宽，zoom=1 → 横向 0；框高 > 画布高 → 纵向可拖到边缘；
 *    · 按比例 / 没溢出：两者都是 0（整图可见，没有隐藏部分）。
 *  脏值（NaN / ≤0）一律按 0 处理，绝不产生负位移上限。
 */
export function panLimitOf(frameW: number, frameH: number, contW: number, contH: number,
  zoom: number): PanLimit {
  const fw: number = safeLen(frameW);
  const fh: number = safeLen(frameH);
  const cw: number = safeLen(contW);
  const ch: number = safeLen(contH);
  const zRaw: number = Number(zoom);
  const z: number = (Number.isFinite(zRaw) && zRaw > 0) ? zRaw : 1;
  const w: number = fw * z;
  const h: number = fh * z;
  const x: number = (cw > 0 && w > cw) ? (w - cw) / 2 : 0;
  const y: number = (ch > 0 && h > ch) ? (h - ch) / 2 : 0;
  return { x: x, y: y };
}

/** 把平移量夹进边界（NaN → 0）。 */
export function panClampOf(tx: number, ty: number, lim: PanLimit): PanLimit {
  const limX: number = (lim !== undefined && safeLen(lim.x) > 0) ? lim.x : 0;
  const limY: number = (lim !== undefined && safeLen(lim.y) > 0) ? lim.y : 0;
  let x: number = Number(tx);
  let y: number = Number(ty);
  if (!Number.isFinite(x)) {
    x = 0;
  }
  if (!Number.isFinite(y)) {
    y = 0;
  }
  if (x > limX) {
    x = limX;
  } else if (x < -limX) {
    x = -limX;
  }
  if (y > limY) {
    y = limY;
  } else if (y < -limY) {
    y = -limY;
  }
  return { x: x, y: y };
}

// ==================================================================
// 第一百三十六轮：档案名标签在**可见绘制区**里的落点（并排 / 单张共用）
// ==================================================================

/** 标签落点（相对页框左上角，vp）。 */
export interface LabelSpot {
  /** 横向起点 */
  x: number;
  /** 纵向起点 */
  y: number;
  /** 可用宽度上限（≥1，绝不产生 0 / 负宽度） */
  w: number;
}

/** 单帧最少要有的可见高度（vp）：低于它就整条不画（由调用方用 labelFitsOf 判定）。 */
export const LABEL_MIN_VISIBLE_H: number = 12;

/**
 * 计算标签放在哪里，才能保证「始终落在可见范围内」。
 *
 *  坐标基准 = **页框左上角**（与图片、放大镜同源）。但页框可能比容器大
 *  （适配宽度 / 适配高度 / 对称铺满都会有一轴溢出），溢出部分被容器居中裁掉：
 *
 *    · 溢出轴：可绘制区中心与页框中心重合 ⇒ 可见区从 `max(0, (框−容器)/2)` 开始，
 *      宽（或高）= `min(框, 容器)`；
 *    · 未溢出轴：可见区就是整段 `[0, 框]`。
 *
 *  标签因此锚在**可见区的左上角**再内缩，而不是锚在页框左上角 —— 后者在
 *  「页框横向溢出」时会被裁掉一截（并排时右页尤其明显），「页框不够高」时标签
 *  又会贴到可见区之外（缩小到很小时看起来「消失」）。
 *
 *  @param frameW/frameH  该页框尺寸（paneBoxOf / fillBoxOf 的结果，可能大于容器）
 *  @param contW/contH    容器尺寸（预览区实际可见区域）
 *  @param inset          左上内缩（0.5mm 口径）
 *  @param rightGap       右侧留白（不横跨整张图）
 *  @param maxLabelW      标签宽度上限（按字号 × 字数估算；≤0 表示不限制）
 *  @param originX/originY 第二百九十九轮：**坐标原点**（页框左上角在画布中的固定位置）。
 *      默认 0 = 相对页框左上角（历史口径不变）；名条改挂预览区固定层后传页框在画布中的
 *      左上角，于是返回值直接是画布坐标 —— 只跟窗口 / 适配尺寸走，**不读 tx / ty**，
 *      拖动图片时标签位置恒定（"固定在图片左上角，不随拖动改变"）。
 */
export function labelSpotOf(frameW: number, frameH: number, contW: number, contH: number,
  inset: number, rightGap: number, maxLabelW: number,
  originX: number = 0, originY: number = 0): LabelSpot {
  const fw: number = safeLen(frameW);
  const fh: number = safeLen(frameH);
  const cw: number = safeLen(contW);
  const ch: number = safeLen(contH);
  const pad: number = (inset > 0 && Number.isFinite(inset)) ? inset : 0;
  const gap: number = (rightGap > 0 && Number.isFinite(rightGap)) ? rightGap : 0;
  // 可见区（相对页框左上角）：溢出轴居中裁切。
  const visX: number = (cw > 0 && fw > cw) ? (fw - cw) / 2 : 0;
  const visY: number = (ch > 0 && fh > ch) ? (fh - ch) / 2 : 0;
  const visW: number = (cw > 0) ? Math.min(fw, cw) : fw;
  const visH: number = (ch > 0) ? Math.min(fh, ch) : fh;
  const avail: number = visW - pad * 2 - gap;
  let w: number = avail > 1 ? avail : 1;
  const cap: number = (maxLabelW > 0 && Number.isFinite(maxLabelW)) ? maxLabelW : 0;
  if (cap > 0 && cap < w) {
    w = cap > 1 ? cap : 1;
  }
  const ox: number = Number.isFinite(originX) ? originX : 0;
  const oy: number = Number.isFinite(originY) ? originY : 0;
  return { x: visX + pad + ox, y: visY + pad + oy, w: w };
}

/** 这条标签在当前可见区里还剩多少高度可用（不足 LABEL_MIN_VISIBLE_H 就该整条不画）。 */
export function labelVisibleHOf(frameH: number, contH: number, y: number): number {
  const fh: number = safeLen(frameH);
  const ch: number = safeLen(contH);
  const visH: number = (ch > 0) ? Math.min(fh, ch) : fh;
  const top: number = (y > 0) ? y : 0;
  const rest: number = visH - top;
  return rest > 0 ? rest : 0;
}

/** 是否有足够可见高度画标签（避免「只剩一条边」或彻底看不见）。 */
export function labelFitsOf(frameH: number, contH: number, y: number): boolean {
  return labelVisibleHOf(frameH, contH, y) >= LABEL_MIN_VISIBLE_H;
}
