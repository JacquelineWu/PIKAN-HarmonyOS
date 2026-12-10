/**
 * common/SuperResPlan.ts — 第九十九轮：Core Vision Kit 图像超分的「判据层」（纯函数，零 SDK / 零 IO）
 *
 * 官方能力：**Core Vision Kit · 图像超分（imageSuperResolution）**
 *   指南：https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/core-vision-image-super-resolution
 *   声明（本机 SDK 26.0.0 实测，权威来源）：
 *     `@hms.ai.vision.imageSuperResolution.d.ts` → `ImageSRAnalyzer.create()` /
 *     `process(visionBase.Request): Promise<ISPResponse>` / `destroy()`；错误码 `1018700001 服务异常`。
 *
 * 本文件只回答「要不要超分 / 超分到多大 / 产出算不算数」这三件事，
 * 不 import 任何 Kit、不碰 PixelMap、不碰计时器 —— 这样判据可以用 Node 直接回归，
 * 而真正调 kit 的部分全部收在 `services/SuperResolutionService.ts` 里（模块边界清晰）。
 *
 * 为什么需要「判据层」而不是拿到图就跑超分：
 *   ① 超分是重活（NPU/GPU 推理，百毫秒到秒级）。图片本来就跟图框一样大、甚至更大时，
 *      跑一遍只会白白吃电、拖慢切图，最后还被 GPU 缩回去；
 *   ② 倍率过小（如 1.05×）时，双线性放大与超分肉眼无差；
 *   ③ 倍率过大（原图只有几十像素）时，超分只会把压缩噪点也放大成「塑料块」；
 *   ④ 源图已经足够大（> SR_MAX_SRC_EDGE）时，瓶颈不在像素量，而在 GPU 采样。
 *   所以先算一次「图 vs 框」的关系，再决定是否触发 —— 这正是需求里要求的比较逻辑。
 */

/** 低于此倍率不跑超分：系统双线性足够，AI 推理的收益看不见。 */
export const SR_MIN_RATIO: number = 1.15;
/** 高于此倍率不跑：原图太小，超分也会把噪点放大，观感反而更差。 */
export const SR_MAX_RATIO: number = 3.2;
/** 源图长边超过这个值就不跑：像素量已经不是瓶颈（省一次推理）。
 *
 *  第二百一十七轮：2048 → 4096。
 *  审计发现旧值把绝大多数手机照片（长边 3000~4000）直接挡在门外：
 *  在 4K 全屏看细节时，正是最需要超分的场景，却一律 SR_SKIP_SRC_LARGE。
 *  4096 覆盖主流手机原图；再大的（单反 6000+）仍跳过 —— 那些图的像素量
 *  本来就不在图框的瓶颈上，GPU 采样才是。
 *
 *  ⚠️ 配合 SR_MAX_OUT_EDGE = 4096 使用：源图 4000 时目标最多到 4096，
 *     增益有限（约 1.02×），此时会被 SR_MIN_GAIN / SR_MIN_RATIO 自然挡掉，
 *     不会白跑一次推理 —— 逻辑上安全，不必额外加特判。 */
export const SR_MAX_SRC_EDGE: number = 4096;
/** 输出长边上限：显存 / 耗时的硬保护（超分产物是 RGBA，4096 已是 64MB 量级）。 */
// ★★★ 第二百五十一轮：4096 → **5760**（用户决定：宁多占内存也不要插值方块）。
//
//  背景：产物 2674x4096 上仍能看到规则正方形块。两个可能来源 ——
//   ① 我们这层降采样（applyScale / createScaledPixelMap 的插值）；
//   ② 超分模型本身在细节处的 tiling 伪影。
//  把上限提到 5760 后，主流手机原图（长边 ≤3000）× 1.9 倍 ≈ 5700，**绝大多数图不再触发降采样**，
//  也就彻底排除了①。若此后仍见方块，那就只剩模型这一条，需换模型 / 调参，与本层无关。
//
//  代价（明确）：单张 RGBA 产物约 5760×4320×4 ≈ 95MB。
//  当前架构只保留"当前显示的一张"产物（R246 起不写缓存），并排时右页不参与超分，
//  所以峰值就是一张 ≈95MB —— 可接受；若日后要恢复整目录缓存，这个值必须重新评估。
export const SR_MAX_OUT_EDGE: number = 5760;
/** 产出没有「真的多出像素」就不采用（防止服务端返回原尺寸 / 反向缩放）。 */
export const SR_MIN_GAIN: number = 1.05;

/** 一个宽高（刻意不复用 ViewPlan 的 Size2：本模块要保持**零依赖**，
 *  这样 tests 里可以直接 `import` 它做回归，不会被跨文件解析拦住）。 */
export interface SuperResSize {
  w: number;
  h: number;
}

/** 判据结果：输入非法（尺寸为 0 / NaN）。 */
export const SR_SKIP_INVALID: number = 0;
/** 判据结果：图已经够大，不需要超分。 */
export const SR_SKIP_ENOUGH: number = 1;
/** 判据结果：倍率过小，收益不可见。 */
export const SR_SKIP_SMALL_GAIN: number = 2;
/** 判据结果：倍率过大，原图太小。 */
export const SR_SKIP_TOO_TINY: number = 3;
/** 判据结果：源图本身已经够大。 */
export const SR_SKIP_SRC_LARGE: number = 4;
/** 判据结果：**可以超分**。 */
export const SR_RUN: number = 5;

/** 一次判据的完整结论（全部可打印，便于日志核对）。 */
export interface SuperResPlan {
  action: number;
  /** 源图长边（像素）。 */
  srcEdge: number;
  /** 图框所需长边（像素，**不夹源图**，所以能真实反映「差多少」）。 */
  needEdge: number;
  /** 本次超分的目标长边（已夹 SR_MAX_OUT_EDGE）。 */
  targetEdge: number;
  /** needEdge / srcEdge，> 1 表示需要放大。 */
  ratio: number;
}

/**
 * 图框所需的长边（**不含源图上限夹逼**）。
 *
 * 为什么不直接用 `displayEdgeOf()`：那个函数最后会 `min(need, srcLong)`，
 * 结果永远是「源图够不够」的答案本身，用来判「差多少」会恒等于 1。
 * 这里按同一套口径（画布长边 × zoom × headroom，且不低于解码档位 viewEdge）**只算需求**，
 * 让调用方拿它与 srcEdge 相除，得到真实的放大倍率。
 *
 * @param viewEdge 当前解码档位（Index.viewEdge()，画布 × 1.5/2.0）
 * @param canvasW/canvasH 预览画布尺寸（vp）
 * @param zoom 用户缩放倍率（1 = 适应画布）
 * @param headroom 显示余量（与 DISPLAY_HEADROOM 同源，1.05）
 */
export function superResNeedEdgeOf(viewEdge: number, canvasW: number, canvasH: number,
  zoom: number, headroom: number): number {
  const canvasLong: number = Math.max(Number(canvasW) || 0, Number(canvasH) || 0);
  const ve: number = Number(viewEdge) || 0;
  if (canvasLong <= 0) {
    return ve > 0 ? Math.round(ve) : 0;
  }
  const z: number = (Number(zoom) > 0) ? Number(zoom) : 1;
  const h: number = (Number(headroom) > 0) ? Number(headroom) : 1;
  const byZoom: number = Math.ceil(canvasLong * z * h);
  return Math.max(Math.round(ve), byZoom);
}

/**
 * **图片实际在屏幕上的显示长边**（vp × 屏幕密度前的逻辑长边，用于超分判据）。
 *
 * 第二百二十二轮：为什么不再只用 superResNeedEdgeOf。
 *
 *  旧口径 `need = 画布长边 × factor`（全屏 factor=2.0）与**图片实际占多大**无关：
 *  · 竖拍图（如 2000×3000）在横屏全屏下只占中间一条、宽约画布的 40%，
 *    实际显示长边远小于画布长边，却被按"铺满画布"算 need ⇒ **系统性高估**；
 *  · 结果就是这类图总差一点点够不到 SR_MIN_RATIO，被 skip-small-gain 挡掉
 *    （实机 R221 诊断：src=2000x3000 need=3286 ratio=1.095 → 跳过）。
 *
 *  现在按「图片在渲染框里的实际缩放比 fit × 用户 zoom」把源图尺寸折算成显示长边，
 *  再乘显示余量。这样"要不要超分"问的就是真问题：**屏幕上看到的这张，像素够不够**。
 *
 * @param srcW/srcH 源图像素尺寸
 * @param fit       objectFit=Contain 下图片相对渲染框的**vp** 缩放比（Index.fitFactor()）
 * @param density   设备像素密度（display.densityPixels，常见 1.0 / 3.0）
 *                  —— fit 是 vp 比例，源图是物理像素，必须乘它才对得上
 * @param zoom      用户缩放倍率（1 = 适应画布）
 * @param headroom  显示余量（DISPLAY_HEADROOM，1.05）
 */
export function superResDisplayEdgeOf(srcW: number, srcH: number, fit: number,
  zoom: number, density: number, headroom: number): number {
  const w: number = Number(srcW);
  const h: number = Number(srcH);
  const f: number = Number(fit);
  if (!(w > 0) || !(h > 0) || !(f > 0) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return 0;
  }
  const z: number = (Number(zoom) > 0) ? Number(zoom) : 1;
  // 屏幕密度：fit 是 **vp 比例**，而源图是**物理像素**，必须乘 densityPixels 才能对齐。
  // 漏掉它会把需求低估 1/3（density=3 时），横图因此永远算不到该超分的倍率。
  const d: number = (Number(density) > 0) ? Number(density) : 1;
  const hr: number = (Number(headroom) > 0) ? Number(headroom) : 1;
  const shown: number = Math.max(w, h) * f * z * d;
  if (!Number.isFinite(shown) || shown <= 0) {
    return 0;
  }
  return Math.ceil(shown * hr);
}

/**
 * ★★★ 第二百二十七轮：**「这张图本身是否值得超分」**（与当前显示方式无关）。
 *
 * 为什么需要第二个判据：
 *   `superResPlanOf(src, need)` 问的是「屏幕上的这张够不够清晰」——
 *   图片缩小显示时（1080p 屏看 3000+ 长边的照片），它恒定回答"够清晰、不用超分"。
 *   这在物理上没错，但导致：默认视图下几乎没有任何图会被标记或超分。
 *
 *   用户要的语义是「**这张图有超分价值吗**」，用来在列表里提示"可超分"，
 *   由用户点击后再真跑。判断依据只看图片自身：
 *     · 太小（长边 < SR_CAND_MIN_EDGE）→ 放大也是糊的，不值得；
 *     · 已经够大（长边 >= SR_MAX_SRC_EDGE）→ 像素量已不是瓶颈；
 *     · 中间区间 → 可超分。
 *
 * @param srcW/srcH 源图像素尺寸
 * @returns true = 这张图值得超分（可以在列表里打"可超分"标记）
 */
export const SR_CAND_MIN_EDGE: number = 600;

/** 第二百六十四轮：**自动超分的分辨率门槛**（源图长边，像素）。
 *
 *  用户要求：**过不了门槛（长边 ≥ 门槛）的图片，跳过自动超分**。
 *  语义边界要分清：
 *    · SR_CAND_MIN_EDGE（600）是**下限** —— 太小的图超分也没意义；
 *    · 本常量是**上限** —— 已经够清晰的图不必再超分，白耗电。
 *  与 Index 里的 AUTO_SR_MIN_EDGE 必须同值（静态契约会断言）。 */
export const SR_AUTO_GATE_EDGE: number = 2048;

/**
 * 第二百二十八轮：**超分产物该保留到多大**（用于超大产物降采样）。
 *
 * Core Vision Kit 固定按约 1.9× 出图、不提供目标尺寸，所以经常会得到
 * 远超需要的 PixelMap（如 2535x3790 → 4768x7273 ≈ 132MB）。
 * 直接收下会吃爆内存（256MB 预算只能存 2 张），所以超过上限时按比例缩到
 * targetEdge，再释放原产物。
 *
 * @param outW/outH  服务返回的产物尺寸
 * @param targetEdge 期望保留的长边（一般取 plan.targetEdge / SR_MAX_OUT_EDGE）
 * @returns 需要缩放时返回目标尺寸；不需要缩放返回 undefined（调用方直接用原产物）
 */
export function superResDownscaleTargetOf(outW: number, outH: number,
  targetEdge: number): SuperResSize | undefined {
  const w: number = Math.floor(Number(outW) || 0);
  const h: number = Math.floor(Number(outH) || 0);
  const cap: number = Math.floor(Number(targetEdge) || 0);
  if (!(w > 0) || !(h > 0) || !(cap > 0)) {
    return undefined;
  }
  const edge: number = Math.max(w, h);
  if (edge <= cap) {
    return undefined;                 // 已经够小，不折腾
  }
  const k: number = cap / edge;
  const nw: number = Math.max(1, Math.round(w * k));
  const nh: number = Math.max(1, Math.round(h * k));
  return { w: nw, h: nh };
}

/**
 * 第二百三十八轮：**超分完成后「要不要自动 refresh 预览」的判定**（纯函数）。
 *
 * 需求：超分成功生成新结果时，预览档案自动更新为最新内容，无需用户手动操作。
 *
 * 但"每次完成都刷一遍"是错的，会踩三种坑，这里一次收干净：
 *   ① **失败 / 结果未就绪**：px 为空、或长边 <= 0（服务返回了空图 / 被降采样失败）→ 不刷；
 *   ② **重复完成**：同一张图连跑两次（用户连点、冷却后重试）→ 第二次产物若与当前
 *      上屏的**是同一个引用**，说明根本没换图，刷了也是白刷（还会闪一下）；
 *   ③ **不是当前显示的那张**：产物已进缓存，切回去自然会用上，此刻不必动预览
 *      （但标签仍要刷，那是列表层的事，由调用方另行处理）。
 *
 * @param prodUri   刚完成的那张图的 uri
 * @param pxEdge    产物长边（<=0 表示未就绪）
 * @param curUri    当前正在显示的那张图的 uri（空串 = 没有当前图）
 * @param sameObject 产物与当前上屏的产物是**同一个 PixelMap 引用**
 * @returns true = 需要立即刷新预览层
 */
export function srPreviewRefreshOf(prodUri: string, pxEdge: number,
  curUri: string, sameObject: boolean): boolean {
  if (prodUri.length === 0 || !(pxEdge > 0)) {
    return false;                       // ① 未就绪 / 无 uri
  }
  if (prodUri !== curUri) {
    return false;                       // ③ 不是当前张：缓存里等着，别动预览
  }
  if (sameObject) {
    return false;                       // ② 同一份产物：重复完成，无需重画
  }
  return true;
}

export function superResCandidateOf(srcW: number, srcH: number): boolean {
  const w: number = Number(srcW);
  const h: number = Number(srcH);
  if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return false;
  }
  const edge: number = Math.max(w, h);
  // 第二百六十四轮：上界从 SR_MAX_SRC_EDGE(4096) 收紧到**门槛**(2048)。
  //  长边 ≥ 门槛 ⇒ 原图本身已够清晰 ⇒ 不是候选，自动超分直接跳过。
  return edge >= SR_CAND_MIN_EDGE && edge < SR_AUTO_GATE_EDGE;
}

/**
 * 核心判据：这张图要不要超分、超分到多大。
 *
 * 判断顺序（任一不满足即返回，`action` 说明原因，调用方据此决定「跑 / 不跑」）：
 *   1. 尺寸非法 → SR_SKIP_INVALID
 *   2. 源图长边 >= 需求（含 1 像素级容差）→ SR_SKIP_ENOUGH（图比框大，GPU 缩即可）
 *   3. 源图长边 > SR_MAX_SRC_EDGE → SR_SKIP_SRC_LARGE
 *   4. 倍率 < SR_MIN_RATIO → SR_SKIP_SMALL_GAIN
 *   5. 倍率 > SR_MAX_RATIO → SR_SKIP_TOO_TINY
 *   6. 否则 → SR_RUN，targetEdge = min(needEdge, SR_MAX_OUT_EDGE)
 *
 * @param srcW/srcH 源图像素尺寸（decodePx 回来的 PixelMap 的原始宽高）
 * @param needEdge  图框所需长边（一般由 superResNeedEdgeOf 算）
 */
export function superResPlanOf(srcW: number, srcH: number, needEdge: number): SuperResPlan {
  const w: number = Number(srcW);
  const h: number = Number(srcH);
  const need: number = Number(needEdge);
  // 宽高任一不是正数（0 / 负数 / NaN / Infinity）都视为非法：
  // 一张图必然宽高皆 > 0，残缺值说明上游拿错了对象，此时**绝不触发**推理。
  const srcEdge: number = Math.max(w > 0 ? w : 0, h > 0 ? h : 0);
  const none: SuperResPlan = {
    action: SR_SKIP_INVALID, srcEdge: srcEdge, needEdge: 0, targetEdge: 0, ratio: 0
  };
  if (!(w > 0) || !(h > 0) || !(need > 0) || !Number.isFinite(w) ||
    !Number.isFinite(h) || !Number.isFinite(need)) {
    return none;
  }
  const target: number = Math.min(Math.round(need), SR_MAX_OUT_EDGE);
  const base: SuperResPlan = {
    action: SR_SKIP_ENOUGH, srcEdge: srcEdge, needEdge: Math.round(need), targetEdge: target, ratio: 1
  };
  if (srcEdge >= need) {
    return base;                       // ② 图已经够大：GPU 缩小即可，不跑 AI
  }
  // 第二百六十四轮：**门槛优先**（与 superResCandidateOf 同一判据）。
  //  即使 need 比原图大（放大 / 全屏），只要原图长边已达门槛，
  //  也不为"再锐一点"去跑模型 —— 用户明确要求过门槛就跳过。
  if (srcEdge >= SR_AUTO_GATE_EDGE) {
    return { action: SR_SKIP_ENOUGH, srcEdge: srcEdge,
      needEdge: Math.round(need), targetEdge: target, ratio: 1 };
  }
  if (srcEdge > SR_MAX_SRC_EDGE) {
    return { action: SR_SKIP_SRC_LARGE, srcEdge: srcEdge,
      needEdge: Math.round(need), targetEdge: target, ratio: need / srcEdge };
  }
  const ratio: number = need / srcEdge;
  if (ratio < SR_MIN_RATIO) {
    return { action: SR_SKIP_SMALL_GAIN, srcEdge: srcEdge,
      needEdge: Math.round(need), targetEdge: target, ratio: ratio };
  }
  if (ratio > SR_MAX_RATIO) {
    return { action: SR_SKIP_TOO_TINY, srcEdge: srcEdge,
      needEdge: Math.round(need), targetEdge: target, ratio: ratio };
  }
  return { action: SR_RUN, srcEdge: srcEdge,
    needEdge: Math.round(need), targetEdge: target, ratio: ratio };
}

/**
 * 超分产物是否值得采用。
 *
 * 服务端理论上给出 2× 左右的真实像素，但也可能（能力不足 / 降级实现）返回原尺寸甚至更小。
 * 没有真实增益就直接丢掉、继续用原图 —— 「渲染放大」交给 GPU，至少不会更差。
 */
/**
 * ★★★ 第二百四十五轮：**目录预跑用的"固定目标长边"**（与当前缩放无关）。
 *
 * 需求：「进入目录后，目录内所有预览图都应自动触发超分，无需手动点按钮。」
 *
 * 原实现（R24x）里，后台队列用的是 `superResDisplayEdgeOf(...)` —— 它按**当前
 * zoom / fit / 画布尺寸**算"这张此刻需要多少像素"。于是：
 *   · 原图 3935、当前视野只用到 1952 → `plan=skip:enough` → **直接跳过不跑**；
 *   · 用户不动缩放，整目录几乎全被判"够用"，
 *     表现就是"只有第一张（或少数几张）自动超分了"。
 *
 * 目录预跑的正确口径不是"此刻需不需要"，而是"**这张图值不值得为将来准备一份**"：
 * 用固定目标 = min(SR_MAX_OUT_EDGE, ceil(srcEdge × SR_DIR_TARGET_GAIN))，
 * 即"按它自身的 2 倍准备，但不超过产物上限"。
 *   · 源 1000 → 目标 2000（有真实增益，值得跑）；
 *   · 源 2000 → 目标 4000（值得跑）；
 *   · 源 3000 → 目标 4096（被上限截断，仍跑，因为 1:1 看时确实要更多像素）；
 *   · 源 4000+ → 判据自身会因 SR_MIN_RATIO / SR_MAX_SRC_EDGE 挡掉，属预期。
 *
 * @returns 目标长边（>0）；源尺寸非法时返回 0
 */
export const SR_DIR_TARGET_GAIN: number = 2;

export function srDirTargetEdgeOf(srcW: number, srcH: number): number {
  const w: number = Number(srcW);
  const h: number = Number(srcH);
  if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return 0;
  }
  const srcEdge: number = Math.max(w, h);
  const want: number = Math.ceil(srcEdge * SR_DIR_TARGET_GAIN);
  return want > SR_MAX_OUT_EDGE ? SR_MAX_OUT_EDGE : want;
}

export function superResAcceptOf(outW: number, outH: number, srcEdge: number,
  minGain: number = SR_MIN_GAIN, maxOutEdge: number = SR_MAX_OUT_EDGE): boolean {
  const outEdge: number = Math.max(Number(outW) || 0, Number(outH) || 0);
  const src: number = Number(srcEdge) || 0;
  if (!(outEdge > 0) || !(src > 0)) {
    return false;
  }
  // ★★★ 第二百二十八轮：**不再因尺寸超限而拒收**，改为交由 superResTargetEdgeOf 降采样。
  //
  //  R224 曾在这里加"超过 SR_MAX_OUT_EDGE 一律拒收"的闸门，出发点是防 OOM，但
  //  实机证明它砍掉了**几乎所有正常使用场景**：
  //    · Core Vision Kit 固定返回约 **1.9×** 的产物，不提供目标尺寸参数；
  //    · 源图 2535x3790 → 产物 4768x7273（长边 7273），必然超过 4096；
  //    · 只要原图长边 > 4096/1.9 ≈ 2156，就 100% 被拒 —— 手机照片全中。
  //    用户实测：「超分产物不合格（4768x7273），已放弃」。
  //
  //  正确做法：**接受**这份产物（它确实比原图更清晰），但若超过上限，
  //  立刻 `createScaledPixelMap` 缩到 targetEdge（见 superResTargetEdgeOf），
  //  拿到小图后释放大图 —— 内存峰值只多一张临时大图，稳态占用回到 36MB 级。
  //
  //  这里的 maxOutEdge 参数保留但**不再用于拒收**，仅供调用方参考。
  const gain: number = (minGain > 0) ? minGain : SR_MIN_GAIN;
  return outEdge >= src * gain;
}

/**
 * 超分产物在图框里的「等比填充尺寸」（Contain 口径）。
 *
 * 需求里的「自适应填充图框」——超分只改像素密度、不改长宽比，
 * 所以外部框仍按 Contain 算：取两边缩放比的较小值，保证不变形、不裁切。
 * 数值与 ArkUI `ImageFit.Contain` 的算法一致，这里显式算一份是为了可测、可日志核对。
 */
export function superResFillSizeOf(outW: number, outH: number, boxW: number, boxH: number): SuperResSize {
  const w: number = Number(outW) || 0;
  const h: number = Number(outH) || 0;
  const bw: number = Number(boxW) || 0;
  const bh: number = Number(boxH) || 0;
  if (!(w > 0) || !(h > 0) || !(bw > 0) || !(bh > 0)) {
    return { w: 0, h: 0 };
  }
  const k: number = Math.min(bw / w, bh / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** 超分结果的对账 key：同一张图 + 同一目标档位只做一次，避免缩放抖动反复推理。 */
export function superResKeyOf(uri: string, targetEdge: number): string {
  const u: string = (uri === undefined || uri === null) ? '' : String(uri);
  const e: number = Math.round(Number(targetEdge) || 0);
  return u + '@' + e;
}

/** 判据 → 一行可读文案（日志 / 诊断层用，避免各处自己拼字符串）。 */
export function superResReasonOf(action: number): string {
  switch (action) {
    case SR_RUN: return 'run';
    case SR_SKIP_ENOUGH: return 'skip:enough';
    case SR_SKIP_SMALL_GAIN: return 'skip:small-gain';
    case SR_SKIP_TOO_TINY: return 'skip:too-tiny';
    case SR_SKIP_SRC_LARGE: return 'skip:src-large';
    default: return 'skip:invalid';
  }
}
