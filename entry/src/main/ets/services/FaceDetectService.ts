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
/** 送检图片长边上限（官方建议 ≤ 2048；这里取 1024，够识别、又快）。 */
export const FACE_INPUT_MAX_EDGE: number = 1024;
/** 单次检测超时：超过就放弃（宁可这次不画框，也不让界面等待）。 */
const FACE_DETECT_TIMEOUT_MS: number = 4000;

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
   * @param src 预览当前显示的那张图（内部会复制成 RGBA_8888 小图，**不修改也不释放 src**）
   */
  async detect(src: image.PixelMap): Promise<FaceDetectResult> {
    const empty: FaceDetectResult = { ok: false, width: 0, height: 0, rects: [], probs: [] };
    const ready: boolean = await this.ensureReady();
    if (!ready) {
      return empty;
    }
    const info: image.ImageInfo | undefined = await this.infoOf(src);
    if (info === undefined) {
      return empty;
    }
    const small: image.PixelMap | undefined = await this.toRgbaSmall(src, info);
    if (small === undefined) {
      return empty;
    }
    const sInfo: image.ImageInfo | undefined = await this.infoOf(small);
    const out: FaceDetectResult = {
      ok: false,
      width: sInfo !== undefined ? sInfo.size.width : info.size.width,
      height: sInfo !== undefined ? sInfo.size.height : info.size.height,
      rects: [],
      probs: []
    };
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
      hilog.info(DOMAIN, TAG, 'face detect: %{public}d faces in %{public}dx%{public}d',
        out.rects.length, out.width, out.height);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'face detect failed: %{public}s', JSON.stringify(err));
      out.ok = false;
    } finally {
      // 小图是我们自己创建的，必须释放；src 归缓存所有，绝不能在这里 release。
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

  /** 把任意 PixelMap 转成「RGBA_8888 + 长边 ≤ FACE_INPUT_MAX_EDGE」的小图。
   *
   *  `detect()` 只接受 RGBA_8888，而预览用的 PixelMap 可能是 NV12 / BGRA 等（系统解码
   *  常见）。这里用「读像素 → 按目标尺寸与目标格式重建」两步完成格式统一 + 降采样：
   *   · `readPixelsToBuffer()` 拿到源像素（其格式与排列由 ImageInfo 给出）；
   *   · `image.createPixelMapFromPixels(buffer, { size, srcPixelFormat, pixelFormat })`
   *     按目标尺寸重采样并转成 RGBA_8888。
   *  失败返回 undefined（调用方跳过本次检测，画面不受影响）。 */
  private async toRgbaSmall(src: image.PixelMap,
    info: image.ImageInfo): Promise<image.PixelMap | undefined> {
    const w: number = info.size.width;
    const h: number = info.size.height;
    if (!(w > 0) || !(h > 0)) {
      return undefined;
    }
    const long: number = w > h ? w : h;
    const k: number = long > FACE_INPUT_MAX_EDGE ? (FACE_INPUT_MAX_EDGE / long) : 1;
    const tw: number = Math.max(1, Math.round(w * k));
    const th: number = Math.max(1, Math.round(h * k));
    try {
      // readPixelsToBuffer 需要一个「够大」的 ArrayBuffer（大小 = 每像素字节 × 行 × 高）。
      const buf: ArrayBuffer = new ArrayBuffer(src.getPixelBytesNumber());
      await src.readPixelsToBuffer(buf);
      const pixels: ArrayBuffer = buf;
      const opts: image.InitializationOptions = {
        size: { width: tw, height: th },
        srcPixelFormat: info.pixelFormat,
        pixelFormat: image.PixelMapFormat.RGBA_8888,
        editable: false
      };
      // API 26 推荐用 FromPixels（异常处理更好）；老版本自动回退到 createPixelMap。
      let out: image.PixelMap | undefined = undefined;
      try {
        out = image.createPixelMapFromPixelsSync(pixels, opts);
      } catch (e1) {
        out = await image.createPixelMap(pixels, opts);
      }
      return out;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face input convert failed: %{public}s',
        JSON.stringify(e as BusinessError));
      return undefined;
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
