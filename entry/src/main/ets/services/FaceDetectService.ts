/**
 * services/FaceDetectService.ts —— 第一百三十七轮（R137）Core Vision Kit 人脸检测封装
 *
 * 职责边界（和 SuperResolutionService 同一套克制风格）：
 *   · 只管「把 faceDetector 用起来」：懒初始化 / 复用 / 超时 / 降级；
 *   · 不含任何几何换算（→ `common/FaceBox.ts`）、不含任何 UI / 状态（→ Index）；
 *   · **永不抛异常**：初始化失败、服务异常、超时，一律返回 ok=false 让调用方跳过。
 *
 * 官方能力：Core Vision Kit · 人脸检测
 *   SDK 26.0.0 `@hms.ai.face.faceDetector.d.ts`：
 *     init(): Promise<boolean> / detect(VisionInfo): Promise<Array<Face>> / release(): Promise<void>
 *     `VisionInfo.pixelMap` **必须是 RGBA_8888 的 PixelMap**（其余格式直接 401）；
 *     `Face.rect` = { left, top, width, height }（像素，来自**送检的那张图**的尺寸）；
 *     `Face.probability` ∈ [0,1]；错误码 200 超时 / 401 参数 / 1008800001~2 服务异常。
 *
 * 几个容易踩的点：
 *   ① `detect` 不接受「半透明 / 其它 RGBA 变体」—— 预览用的 PixelMap 可能是
 *      RGBA_8888 也可能不是（HEIC 走系统解码时常是 NV12/其它），送检前必须统一转一张
 *      `readPixelsToBuffer` 更稳的做法是 `createPixelMap(…, { desiredPixelFormat: RGBA_8888 })`；
 *      这里用 `image.createImageSource(buffer)` 再解码成 RGBA_8888 的小图，**顺便缩到
 *      长边 ≤ 1024**（官方建议），既满足格式要求又不会把 8K 原图整张喂给模型。
 *   ② 缩图后 rect 是**小图坐标** —— 由调用方按「小图 → 显示朝向」的比例还原（见 FaceBox）。
 *   ③ 会拉起模型，属重操作：懒初始化 + 全局复用；失败后冷却 60s 不再重试。
 *   ④ 超时先返回 ok=false（画面不等待），迟到的结果直接丢弃。
 */

import { image } from '@kit.ImageKit';
import { faceDetector } from '@kit.CoreVisionKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x1E01;
const TAG: string = 'PikanFace';

/** 初始化失败后的冷却时间：这段时间内不再尝试（服务可能临时不可用）。 */
const FACE_INIT_COOLDOWN_MS: number = 60000;
/** 送检图片长边**起始**尺寸：官方约束要求输入成像质量 720p 以上
 *  （224 < 高 < 15210，100 < 宽 < 10000），太小的人脸直接被判无效 ⇒ 返回 0 张。
 *  实测 768×1024 这种「刚好等于 1024」的输入会漏检，因此从 1280 起步。 */
export const FACE_INPUT_EDGE: number = 1280;
/** 送检长边阶梯：起点检不到就**放大再试**（不是缩小）—— 漏检的主因是脸太小。 */
export const FACE_INPUT_EDGES: Array<number> = [1280, 1920, 2560];

/** 单次检测超时：超过就放弃（宁可这次不画框，也不让界面等待）。 */
const FACE_DETECT_TIMEOUT_MS: number = 6000;

/** 一张图的人脸检测结果。 */
export interface FaceDetectResult {
  /** 是否成功跑完检测（false = 服务不可用 / 超时 / 异常）。 */
  ok: boolean;
  /** 检测输入图的像素宽 / 高（rect 的坐标系 = 这个尺寸）。 */
  width: number;
  height: number;
  /** 原始矩形（像素，检测输入图坐标系）。 */
  rects: Array<faceDetector.FaceRectangle>;
  /** 与 rects 一一对应的置信度。 */
  probs: Array<number>;
  /** 本次检测的真实输入规格（送检图尺寸 / 源格式 / 是否走了格式转换），用于实机排查。 */
  inputW: number;
  inputH: number;
  srcFormat: number;
  converted: boolean;
}

export class FaceDetectService {
  /** 初始化中的那次 Promise：并发调用共享同一次 init()，不会拉起多个实例。 */
  private initing: Promise<boolean> | undefined = undefined;
  private ready: boolean = false;
  /** 能力不可用（初始化失败）的冷却截止时刻；0 = 从没失败过。 */
  private unavailableUntil: number = 0;
  /** 是否至少成功初始化过一次（用于 release 判定）。 */
  private inited: boolean = false;

  /** 是否已经在一次失败冷却里。 */
  available(): boolean {
    return Date.now() >= this.unavailableUntil;
  }

  /** 懒初始化；并发共享同一次调用。永不抛异常。 */
  private async ensureReady(): Promise<boolean> {
    if (this.ready) {
      return true;
    }
    if (!this.available()) {
      return false;
    }
    if (this.initing !== undefined) {
      return this.initing;
    }
    const p: Promise<boolean> = this.initOnce();
    this.initing = p;
    const ok: boolean = await p;
    this.initing = undefined;
    return ok;
  }

  private async initOnce(): Promise<boolean> {
    try {
      const ok: boolean = await faceDetector.init();
      if (ok === true) {
        this.ready = true;
        this.inited = true;
        hilog.info(DOMAIN, TAG, 'face detector init ok');
        return true;
      }
      hilog.warn(DOMAIN, TAG, 'face detector init returned false');
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'face detector init failed: %{public}s', JSON.stringify(err));
    }
    this.ready = false;
    this.unavailableUntil = Date.now() + FACE_INIT_COOLDOWN_MS;
    return false;
  }

  /**
   * 对一张已解码的 PixelMap 跑人脸检测。
   *
   *  **阶梯重试**：按 `FACE_INPUT_EDGES`（1280 → 1920 → 2560）依次送检，第一个检出结果的
   *  立即返回。原因：官方约束要求输入成像质量 720p 以上、且人脸占画面要够大；实测把小图
   *  缩到 1024 会直接返回 0 张（诊断行 `r=0`），放大后再送检才检得出。
   *  · 只放大不缩小；原图本来就比某档小就按原尺寸送（不插值放大）；
   *  · 任何一档出错只换下一档，全部失败才返回 ok=false；
   *  · 每档用完立刻 release 自己建的那张图（源 PixelMap 归缓存所有，绝不 release）。
   *
   * @param src 预览当前显示的那张图
   */
  async detect(src: image.PixelMap): Promise<FaceDetectResult> {
    const empty: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [], inputW: 0, inputH: 0,
      srcFormat: -1, converted: false
    };
    const ready: boolean = await this.ensureReady();
    if (!ready) {
      return empty;
    }
    const info: image.ImageInfo | undefined = await this.infoOf(src);
    if (info === undefined) {
      return empty;
    }
    const srcLong: number = Math.max(info.size.width, info.size.height);
    let last: FaceDetectResult = empty;
    let tried: number = 0;
    for (let i: number = 0; i < FACE_INPUT_EDGES.length; i++) {
      const edge: number = FACE_INPUT_EDGES[i];
      // ⚠️ 第一百四十八轮：**不再因为「原图比这一档小」就跳过放大**。
      //  实机截图 `in=960x1280 n=0`（R147 包）：原图长边 1280，第一档正好等于原图，
      //  旧逻辑在 i>0 时因 srcLong <= 上一档 直接 break ⇒ 只送检一次就收工，
      //  小脸永远没机会被放大后再试。现在「检不到就往上插值放大再试」，
      //  小脸在大图里更容易过模型的最小尺寸门槛。
      const r: FaceDetectResult = await this.detectAtEdge(src, info, edge);
      last = r;
      tried++;
      if (r.ok && r.rects.length > 0) {
        return r;
      }
    }
    if (tried > 1) {
      hilog.info(DOMAIN, TAG, 'face detect: tried %{public}d edges, still none', tried);
    }
    return last;
  }

  /** 单档检测：把 src 转成「RGBA_8888 + 长边 = edge」后送检。 */
  private async detectAtEdge(src: image.PixelMap, info: image.ImageInfo,
    edge: number): Promise<FaceDetectResult> {
    const out: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [],
      inputW: 0, inputH: 0, srcFormat: Number(info.pixelFormat), converted: false
    };
    const small: image.PixelMap | undefined = await this.toRgbaSmall(src, info, edge);
    if (small === undefined) {
      return out;
    }
    const sInfo: image.ImageInfo | undefined = await this.infoOf(small);
    out.width = sInfo !== undefined ? sInfo.size.width : info.size.width;
    out.height = sInfo !== undefined ? sInfo.size.height : info.size.height;
    out.inputW = out.width;
    out.inputH = out.height;
    out.converted = out.width !== info.size.width || out.height !== info.size.height;
    try {
      const visionInfo: faceDetector.VisionInfo = { pixelMap: small };
      const faces: Array<faceDetector.Face> =
        await this.withTimeout(faceDetector.detect(visionInfo), FACE_DETECT_TIMEOUT_MS);
      for (let i = 0; i < faces.length; i++) {
        const f: faceDetector.Face = faces[i];
        if (f === undefined || f === null || f.rect === undefined) {
          continue;
        }
        out.rects.push(f.rect);
        out.probs.push(f.probability);
      }
      out.ok = true;
      hilog.info(DOMAIN, TAG,
        'face detect: %{public}d faces in %{public}dx%{public}d (edge=%{public}d src=%{public}dx%{public}d)',
        out.rects.length, out.width, out.height, edge, info.size.width, info.size.height);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'face detect failed @%{public}d: %{public}s',
        edge, JSON.stringify(err));
      out.ok = false;
    } finally {
      try {
        await small.release();
      } catch (e) {
        // 释放失败不影响结果
      }
    }
    return out;
  }

  private async infoOf(px: image.PixelMap): Promise<image.ImageInfo | undefined> {
    try {
      return await px.getImageInfo();
    } catch (e) {
      return undefined;
    }
  }

  /** 把任意 PixelMap 转成「RGBA_8888 + 长边 = targetEdge」的送检图。
   *
   *  ⚠️ 第一百四十六轮：**必须两步走，不能把 desiredSize 一步交给 createPixelMap**。
   *
   *  实机诊断行给过铁证：`in=1419x1419`（一张 3:4 竖图被转成了**正方形**）。
   *  原因是 `createImageSource(jpeg).createPixelMap({ desiredSize })` 在部分来源
   *  （带 EXIF 旋转 / 带 HDR 增益图 / 某些 HEIC 转码路径）上会把「显示朝向」与
   *  「存储朝向」混在一起取缩放，结果两轴各按各的算 —— 竖图被拉成正方形，
   *  人脸被横向拉宽，模型必然检出 0 张。
   *
   *  现在分两步，几何完全由我们自己算：
   *    ① 解码到 **原生尺寸**（只要求 RGBA_8888，不给 desiredSize）→ 拿到真实 w×h；
   *    ② 按 `k = min(1, targetEdge / max(w,h))` 自己算 tw×th（**等比例**），
   *       用 `PixelMap.scale(k, k)` 缩放 —— 这一个 API 只做等比缩放，不解释 EXIF，
   *       不会再出现「两轴算法不一致」。
   *  另外新增 `toSquare-ish` 防护：只要宽高比与源图偏差超过 2%，就整档判失败
   *  （宁可换下一档 / 报错，也绝不把变形图交给模型）。
   */
  private async toRgbaSmall(src: image.PixelMap, info: image.ImageInfo,
    targetEdge: number): Promise<image.PixelMap | undefined> {
    const w0: number = info.size.width;
    const h0: number = info.size.height;
    if (!(w0 > 0) || !(h0 > 0)) {
      return undefined;
    }
    let packer: image.ImagePacker | undefined = undefined;
    let source: image.ImageSource | undefined = undefined;
    let full: image.PixelMap | undefined = undefined;
    try {
      // ① 重编码成 JPEG：格式 / stride / 色彩一次归一（避开 YUV / HDR 增益图）
      packer = image.createImagePacker();
      const jpeg: ArrayBuffer = await packer.packToData(src, { format: 'image/jpeg', quality: 95 });
      source = image.createImageSource(jpeg);
      // ② 解到**原生尺寸**，只统一像素格式，不给 desiredSize
      full = await source.createPixelMap({
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
        editable: false
      });
      const fi: image.ImageInfo | undefined = await this.infoOf(full);
      if (fi === undefined) {
        return undefined;
      }
      const w: number = fi.size.width;
      const h: number = fi.size.height;
      if (!(w > 0) || !(h > 0)) {
        return undefined;
      }
      const long: number = w > h ? w : h;
      const want: number = (targetEdge > 0 && Number.isFinite(targetEdge)) ? targetEdge : long;
      // ⚠️ 第一百四十八轮：允许**插值放大**（k > 1）。
      //  原来 `long > want ? want/long : 1` 意味着「原图比目标档小就保持原尺寸」，
      //  于是 960×1280 的图在 1920/2560 档位下根本没被放大，阶梯形同虚设。
      //  人脸检测对小脸很敏感，插值放大后更容易过最小尺寸门槛（代价是慢一点）。
      //  上限保护：最大放大 4×，避免把 200px 的图硬撑到 2560。
      const rawK: number = want / long;
      const k: number = Math.min(rawK > 0 ? rawK : 1, 4);
      let out: image.PixelMap = full;
      // ③ 目标尺寸与源图不同 → **重新创建**一张目标尺寸的 PixelMap（不依赖 scale 的原地语义）。
      //  ⚠️ 第一百五十轮：`PixelMap.scale()` 是**原地**操作、且对 editable=false 的图可能
      //  静默无效 —— 实机 R149 包里 in= 仍停在 962×1280 就是证据。这里改成
      //  「用目标尺寸重新解码一次」：JPEG 已在内存里，desiredSize 给出精确的 tw×th，
      //  ImageSource 会按比例缩放（宽高由我们算好、与源图同比例 ⇒ 不会变形）。
      if (Math.abs(k - 1) > 0.001) {
        const tw: number = Math.max(1, Math.round(w * k));
        const th: number = Math.max(1, Math.round(h * k));
        const resized: image.PixelMap | undefined = await source.createPixelMap({
          desiredSize: { width: tw, height: th },
          desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
          editable: false
        });
        if (resized !== undefined) {
          try {
            const ri: image.ImageInfo = await resized.getImageInfo();
            // 只接受「尺寸确实变成 tw×th」的结果，否则保留原尺寸（不接受静默失败）
            if (ri.size.width === tw && ri.size.height === th) {
              try {
                await full.release();
              } catch (e) {
                // 忽略
              }
              out = resized;
            } else {
              hilog.warn(DOMAIN, TAG, 'face resize ignored: got %{public}dx%{public}d want %{public}dx%{public}d',
                ri.size.width, ri.size.height, tw, th);
              try {
                await resized.release();
              } catch (e) {
                // 忽略
              }
            }
          } catch (e) {
            try {
              await resized.release();
            } catch (e2) {
              // 忽略
            }
          }
        }
      }

      // ④ 变形防护：宽高比与源图偏差 > 2% ⇒ 这档作废（宁可无框，也不给模型一张变形的图）
      const srcAr: number = w0 / h0;
      const outAr: number = out.getImageInfoSync().size.width /
        out.getImageInfoSync().size.height;
      const dev: number = Math.abs(outAr - srcAr) / srcAr;
      if (dev > 0.02) {
        hilog.warn(DOMAIN, TAG, 'face input aspect distorted: %{public}f vs %{public}f',
          outAr, srcAr);
        try {
          await out.release();
        } catch (e) {
          // 忽略
        }
        return undefined;
      }
      // 所有权交给调用方（detectAtEdge 会 release）。
      // 如果 out 与 full 是同一张（未重采样），把 full 置空避免 finally 重复释放；
      // 如果 out 是新图，full 仍由 finally 释放（这里不动）。
      if (out === full) {
        full = undefined;
      }
      return out;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face input re-encode failed: %{public}s',
        JSON.stringify(e as BusinessError));
      return undefined;
    } finally {
      try {
        if (full !== undefined) {
          await full.release();
        }
      } catch (e) {
        // 忽略
      }
      try {
        if (source !== undefined) {
          await source.release();
        }
      } catch (e) {
        // 忽略
      }
      try {
        if (packer !== undefined) {
          await packer.release();
        }
      } catch (e) {
        // 忽略
      }
    }
  }

  /** 超时竞速：到点先返回（拒绝），迟到的结果丢弃。 */
  private withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve: (v: T) => void, reject: (e: Error) => void) => {
      let done: boolean = false;
      const timer: number = setTimeout(() => {
        if (done) {
          return;
        }
        done = true;
        reject(new Error('face detect timeout'));
      }, ms);
      p.then((v: T) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve(v);
      }).catch((e: Error) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  /** 释放底层服务（页面销毁时调用）。永不抛异常。 */
  async release(): Promise<void> {
    if (!this.inited) {
      return;
    }
    this.inited = false;
    this.ready = false;
    try {
      await faceDetector.release();
      hilog.info(DOMAIN, TAG, 'face detector released');
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face detector release failed: %{public}s',
        JSON.stringify(e as BusinessError));
    }
  }
}

/** 全局唯一实例：与超分同一种用法（懒加载 + 复用）。 */
export const faceDetectService: FaceDetectService = new FaceDetectService();
