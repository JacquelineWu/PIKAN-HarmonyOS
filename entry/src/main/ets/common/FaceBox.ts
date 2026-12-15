/**
 * common/FaceBox.ts —— 人脸检测框的几何真值源（第一百三十七轮 R137）
 *
 *  用户口径（逐条对应）：
 *    ① 对检测到的**每一张人脸**取边界框 → 转换到预览图显示坐标系 → 用**正方形**框圈出；
 *    ② 多人脸同时标注（一个不漏、互不合并）；
 *    ③ 检测框长宽不一致时，以**人脸中心**为不动点扩展成长边正方形（保持居中）；
 *    ④ 预览内容更新（切图 / 旋转 / 镜像 / 缩放 / 窗口尺寸）时同步刷新；
 *    ⑤ 无人脸 → 不画任何边框。
 *
 *  坐标系约定（与 Index 的 Transform 分层一致）：
 *    · 检测坐标：**显示朝向**的像素尺寸（宽 dispW、高 dispH，已按 EXIF 与旋转折算）；
 *    · 框坐标：相对该页**框左上角**的 vp（与图片层同一原点；页框可能大于容器，由容器居中裁切）；
 *    · 缩放 / 镜像**不在这里做** —— 交给图片层的 `.scale()` 让框跟着图一起变，
 *      这样框与像素天然对齐，不会因为两个公式不一致而偏一两个像素。
 *
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器，可 Node 直接回归。
 */

/** 一个已换算好的人脸框（vp，相对页框左上角）。正方形：side 就是边长。 */
export interface FaceBox {
  /** 稳定 key（ForEach 用）。 */
  key: string;
  /** 左上角 x */
  x: number;
  /** 左上角 y */
  y: number;
  /** 边长（正方形） */
  side: number;
}

/** 检测层的原始矩形（像素，来自 Core Vision Kit 的 `Face.rect`）。 */
export interface RawFaceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 合法数值（非 NaN、有限、≥ 0）；脏值一律 0。 */
function safeNum(v: number): number {
  if (v === v && v !== undefined && v !== null && Number.isFinite(v)) {
    return v > 0 ? v : 0;
  }
  return 0;
}

/** 置信度阈值：低于它不画（漏检比误检好）。 */
export const FACE_MIN_PROBABILITY: number = 0.5;

/** 最小可见边长（vp）：小于它不画，避免缩到极小时出现一个噪点框。 */
export const FACE_MIN_SIDE_VP: number = 6;

/**
 * 单个检测框 → 正方形框（**像素坐标**，以检测框中心为不动点）。
 *
 *  · side = max(width, height) ⇒ 长宽不一致时向两侧对称扩展，人脸仍在正中；
 *  · 扩展后可能超出图像边界 —— 这里**不夹界**：夹界会把框推偏，违反「保持人脸居中」；
 *    越界部分由页框 / 容器 clip 自然裁掉，视觉上仍是居中的正方形。
 */
export function squareFaceOf(rect: RawFaceRect): RawFaceRect {
  const w: number = safeNum(rect.width);
  const h: number = safeNum(rect.height);
  const left: number = safeNum(rect.left);
  const top: number = safeNum(rect.top);
  const side: number = w > h ? w : h;
  const cx: number = left + w / 2;
  const cy: number = top + h / 2;
  return { left: cx - side / 2, top: cy - side / 2, width: side, height: side };
}

/** 检测层像素坐标 → 页框内 vp。scale = 页框边长 / 检测图像素边长。 */
export function faceBoxVpOf(sq: RawFaceRect, scale: number): { x: number, y: number, side: number } {
  const k: number = (scale > 0 && Number.isFinite(scale)) ? scale : 0;
  return {
    x: safeNum(sq.left) * k,
    y: safeNum(sq.top) * k,
    side: safeNum(sq.width) * k
  };
}

/** 第二百六十六轮：**带居中的换算**（Contain 适配的完整映射）。
 *
 *  图片以 Contain 方式放在页框里：等比缩放到"能完整放下"，剩余空间**两侧均分**。
 *  所以像素坐标 → 页框坐标必须做 `偏移 + 缩放`，只缩放会整体偏到左上。
 *
 *  @param offsetX/offsetY 图片绘制区相对页框左上角的偏移（vp）
 *  @param scale           等比缩放比
 */
export function faceBoxVpInPaneOf(sq: RawFaceRect, scale: number,
  offsetX: number, offsetY: number): { x: number, y: number, side: number } {
  const k: number = (scale > 0 && Number.isFinite(scale)) ? scale : 0;
  const ox: number = Number.isFinite(offsetX) ? offsetX : 0;
  const oy: number = Number.isFinite(offsetY) ? offsetY : 0;
  return {
    x: ox + safeNum(sq.left) * k,
    y: oy + safeNum(sq.top) * k,
    side: safeNum(sq.width) * k
  };
}

/** 第二百六十六轮：**Contain 适配的精确映射参数**。
 *
 *  返回等比缩放比与居中偏移。
 *
 *  ⚠️ 这里原先是 `scale = (sx + sy) / 2` —— "两轴取平均更稳"这个假设是**错的**：
 *  它只在"页框与检测图严格等比"时成立，而实际页框总有一轴留白
 *  （竖图左右留白、横图上下留白），两轴比例必然不同。
 *  取平均会让框**整体放大 + 向左上偏移**，正是"同一张图第二次显示就错位"的表象。
 *  正确做法是 Contain 的 `min(sx, sy)`，并补上居中偏移。
 */
export function containFitOf(dispW: number, dispH: number,
  frameW: number, frameH: number): { scale: number, offsetX: number, offsetY: number } {
  const dw: number = safeNum(dispW);
  const dh: number = safeNum(dispH);
  const fw: number = safeNum(frameW);
  const fh: number = safeNum(frameH);
  if (!(dw > 0) || !(dh > 0) || !(fw > 0) || !(fh > 0)) {
    return { scale: 0, offsetX: 0, offsetY: 0 };
  }
  const sx: number = fw / dw;
  const sy: number = fh / dh;
  const scale: number = Math.min(sx, sy);
  const drawW: number = dw * scale;
  const drawH: number = dh * scale;
  return {
    scale: scale,
    offsetX: (fw - drawW) / 2,      // 水平居中：两侧留白均分
    offsetY: (fh - drawH) / 2       // 垂直居中
  };
}

/**
 * 一批检测结果 → 可直接绘制的正方形框数组。
 *
 * @param rects     检测层矩形（像素，显示朝向）
 * @param probs     与 rects 一一对应的置信度（下标越界时按「通过」处理）
 * @param dispW/H   检测层像素尺寸（显示朝向）
 * @param frameW/H  该页框的 vp 尺寸
 * @returns 正方形框数组；**空数组 = 无人脸 ⇒ 调用方不画任何边框**。
 *
 * 过滤（只在「明显不该画」时剔除）：
 *   ① 宽 / 高非正 ⇒ 丢弃（坏数据不进 UI）；
 *   ② 置信度 < FACE_MIN_PROBABILITY ⇒ 丢弃；
 *   ③ 换算后边长 < FACE_MIN_SIDE_VP ⇒ 丢弃（缩到极小时的噪点框）。
 */
export function faceBoxesOf(rects: Array<RawFaceRect>, probs: Array<number>,
  dispW: number, dispH: number, frameW: number, frameH: number): Array<FaceBox> {
  const out: Array<FaceBox> = [];
  const dw: number = safeNum(dispW);
  const dh: number = safeNum(dispH);
  const fw: number = safeNum(frameW);
  const fh: number = safeNum(frameH);
  if (!(dw > 0) || !(dh > 0) || !(fw > 0) || !(fh > 0) || rects === undefined || rects === null) {
    return out;
  }
  // ★★★ 第二百六十六轮：**Contain 精确映射**（等比缩放 + 居中偏移）。
  //  旧实现 `(sx + sy) / 2` 且无偏移 —— 页框只要有一轴留白，框就会放大并偏移，
  //  表现为"同一张图第二次显示绿框跑到别处"。
  const fit: { scale: number, offsetX: number, offsetY: number } =
    containFitOf(dw, dh, fw, fh);
  const scale: number = fit.scale;
  if (!(scale > 0)) {
    return out;
  }
  for (let i = 0; i < rects.length; i++) {
    const r: RawFaceRect = rects[i];
    if (r === undefined || r === null) {
      continue;
    }
    const w: number = safeNum(r.width);
    const h: number = safeNum(r.height);
    if (!(w > 0) || !(h > 0)) {
      continue;
    }
    const p: number = (probs !== undefined && probs !== null && i < probs.length)
      ? probs[i] : 1;
    if (p === p && p < FACE_MIN_PROBABILITY) {
      continue;
    }
    const vp = faceBoxVpInPaneOf(squareFaceOf(r), scale, fit.offsetX, fit.offsetY);
    if (!(vp.side >= FACE_MIN_SIDE_VP)) {
      continue;
    }
    // ★★★ 第二百八十轮：**key 必须带上坐标 / 尺寸**。
    //
    //  原来 key 恒为 `'face_' + i`（同一个下标永远同一个 key）。
    //  ArkUI 的 ForEach 按 key 复用节点 —— key 没变时**不会**用新坐标重建该行：
    //    · 上一张的框节点（face_0，x=353）留在原地；
    //    · 新一张算出的框（同样 key face_0，不同坐标）被 ForEach 忽略；
    //  ⇒ 屏幕上画的永远是**上一张**的框（R276~R279 量到的偏移就是这个）。
    //  位置/尺寸一变，key 就变，ForEach 才会真正重建这一行。
    out.push({ key: 'face_' + i + '_' + Math.round(vp.x) + '_' + Math.round(vp.y) +
      '_' + Math.round(vp.side), x: vp.x, y: vp.y, side: vp.side });
  }
  return out;
}

/** 一次检测的**完整结果**（可缓存）：原始矩形 + 置信度 + 检测图与显示朝向尺寸。
 *
 *  第一百三十九轮：缓存必须存「原始像素矩形」而不是「已经换算成 vp 的框」——
 *  后者绑定的是检测那一刻的页框尺寸，窗口 / 适配方式一变就对不上（旧实现会让框
 *  位置漂移，重排时还会把旧基准混进来）。原始矩形与显示朝向一起存，随时按当前页框
 *  重新换算，永远与图片显示尺寸一致，而且**不需要重新推理**。
 */
export interface FaceScan {
  /** 检测输入图（显示朝向）的像素宽 / 高。 */
  width: number;
  height: number;
  /** 原始矩形（像素，检测输入图坐标系）。 */
  rects: Array<RawFaceRect>;
  /** 与 rects 一一对应的置信度。 */
  probs: Array<number>;
  /** 第二百轮：这份结果**由哪条检测路径产出**（诊断用）。
   *  整图阶梯走 'edge'，原尺寸直送走 'same'，分区切片走 'tile'。
   *  「第一圈不错、一圈之后错」时，靠它判断前后两次是否走了不同路径
   *  （切片对小脸更敏感，但块边界会把框拉偏）。 */
  step?: string;
  /** 第二百七十三轮：**这份结果是哪张图产出的**（发起检测时的 uri）。
   *  仅用于诊断对照（缓存条目到底是谁的结果），不改任何判定行为。 */
  fromUri?: string;
}

/** 预览内容是否变了（决定要不要重新检测 / 重新换算）。
 *  只有「换了图 / 换了朝向 / 换了页框尺寸」才需要动；纯缩放走图片层 scale，不必重算。 */
export function faceRescanOf(oldUri: string, newUri: string,
  oldDispW: number, oldDispH: number, newDispW: number, newDispH: number): boolean {
  if (oldUri !== newUri) {
    return true;
  }
  const ow: number = safeNum(oldDispW);
  const oh: number = safeNum(oldDispH);
  const nw: number = safeNum(newDispW);
  const nh: number = safeNum(newDispH);
  return ow !== nw || oh !== nh;
}

/** 状态栏 / 诊断用的一句话（0 张时明确说「无人脸」，避免用户以为功能没跑）。 */
export function faceStatusOf(count: number, ok: boolean): string {
  if (!ok) {
    return '人脸检测：不可用（已跳过）';
  }
  if (!(count > 0)) {
    return '人脸检测：未检测到人脸';
  }
  return '人脸检测：检测到 ' + count + ' 张人脸';
}

/** 一条框边（相对页框左上角的 vp 矩形）。用 4 条实心细条拼出正方形边框，
 *  比 `border` 更可靠：`border` 画在组件**边框内侧**、宽度非整数时可能被压成 0 像素；
 *  实心条没有这个风险，且亮 / 暗底都能看见。 */
export interface FaceEdge {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 正方形框 → 4 条边（上 / 下 / 左 / 右）。thickness = 边框粗细（vp，≥1）。 */
export function faceEdgesOf(box: FaceBox, thickness: number): Array<FaceEdge> {
  const t: number = (thickness > 0 && Number.isFinite(thickness)) ? thickness : 2;
  const x: number = box.x;
  const y: number = box.y;
  const s: number = box.side > 0 ? box.side : 1;
  const k: string = box.key;
  return [
    { key: k + '_t', x: x, y: y, w: s, h: t },
    { key: k + '_b', x: x, y: y + s - t, w: s, h: t },
    { key: k + '_l', x: x, y: y, w: t, h: s },
    { key: k + '_r', x: x + s - t, y: y, w: t, h: s }
  ];
}

/** 边框最小可见粗细：≥2vp 才在 1vp=1px 的屏幕上稳定看得见。 */
export const FACE_EDGE_MIN_VP: number = 2;

/** 分区切片：一块在原图中的位置与尺寸（像素，检测图坐标系）。 */
export interface FaceTile {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 把整幅图切成 n×n 个**互相重叠**的块（重叠 25%）。
 *
 *  为什么需要：models 对小脸不敏感。整图送检时人脸只占几千像素，
 *  模型常常直接判 0 张；切成块后每块再放大，脸在块里的相对尺寸变大，检出率明显上升。
 *  重叠是为了避免人脸刚好被切在缝上。
 *
 *  @param w/h   原图（检测图）像素尺寸
 *  @param cols  横向块数（1 = 不切）
 *  @returns 块列表；cols<=1 时返回整图一块。
 */
export function faceTileRegionsOf(w: number, h: number, cols: number): Array<FaceTile> {
  const out: Array<FaceTile> = [];
  const n: number = (cols >= 1 && Number.isFinite(cols)) ? Math.floor(cols) : 1;
  const W: number = (w > 0 && Number.isFinite(w)) ? w : 0;
  const H: number = (h > 0 && Number.isFinite(h)) ? h : 0;
  if (!(W > 0) || !(H > 0)) {
    return out;
  }
  if (n <= 1) {
    out.push({ x: 0, y: 0, w: W, h: H });
    return out;
  }
  const overlap: number = 0.25;
  const tw: number = W / (n - (n - 1) * overlap);
  const step: number = tw * (1 - overlap);
  for (let r: number = 0; r < n; r++) {
    for (let c: number = 0; c < n; c++) {
      let x: number = c * step;
      let y: number = r * step;
      if (x + tw > W) {
        x = Math.max(0, W - tw);
      }
      if (y + tw > H) {
        y = Math.max(0, H - tw);
      }
      out.push({ x: x, y: y, w: tw, h: tw });
    }
  }
  return out;
}

/** 把「块内检测框」映射回整图坐标。
 *  tile = 该块在原图中的位置；rect = 模型在该块送检图上给出的框（相对块）。
 *  返回整图坐标系下的矩形（仍然可能超出图的边界，由调用方决定是否过滤）。 */
export function faceRectFromTile(tile: FaceTile, rect: RawFaceRect): RawFaceRect {
  return {
    left: tile.x + rect.left,
    top: tile.y + rect.top,
    width: rect.width,
    height: rect.height
  };
}

/** 去重：两个框的 IoU 超过阈值就认为是同一张脸。 */
export function faceIouOf(a: RawFaceRect, b: RawFaceRect): number {
  const ax2: number = a.left + a.width;
  const ay2: number = a.top + a.height;
  const bx2: number = b.left + b.width;
  const by2: number = b.top + b.height;
  const ix: number = Math.max(0, Math.min(ax2, bx2) - Math.max(a.left, b.left));
  const iy: number = Math.max(0, Math.min(ay2, by2) - Math.max(a.top, b.top));
  const inter: number = ix * iy;
  const ua: number = a.width * a.height;
  const ub: number = b.width * b.height;
  const uni: number = ua + ub - inter;
  return uni > 0 ? inter / uni : 0;
}

/** 按 IoU 去重（保留面积更大 / 置信度更高的那个）。返回去重后的下标列表。 */
export function dedupeFaceIndices(rects: Array<RawFaceRect>,
  probs: Array<number>, iouThreshold: number): Array<number> {
  const keep: Array<number> = [];
  const t: number = (iouThreshold > 0 && iouThreshold < 1) ? iouThreshold : 0.45;
  for (let i: number = 0; i < rects.length; i++) {
    let dup: boolean = false;
    for (let k: number = 0; k < keep.length; k++) {
      const j: number = keep[k];
      if (faceIouOf(rects[i], rects[j]) > t) {
        // 保留置信度更高的那个（相等时保留面积更大的）
        const pi: number = (probs !== undefined && i < probs.length) ? probs[i] : 0;
        const pj: number = (probs !== undefined && j < probs.length) ? probs[j] : 0;
        const ai: number = rects[i].width * rects[i].height;
        const aj: number = rects[j].width * rects[j].height;
        if (pi > pj || (pi === pj && ai > aj)) {
          keep[k] = i;
        }
        dup = true;
        break;
      }
    }
    if (!dup) {
      keep.push(i);
    }
  }
  return keep;
}
