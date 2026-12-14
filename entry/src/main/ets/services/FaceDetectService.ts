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
import {
  FaceTile, RawFaceRect, faceTileRegionsOf, faceRectFromTile, dedupeFaceIndices
} from '../common/FaceBox';
import { fileIo } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN: number = 0x1E01;
const TAG: string = 'PikanFace';

/** 初始化失败后的冷却时间：这段时间内不再尝试（服务可能临时不可用）。
 *  第一百五十五轮：60s → 15s。实机排查时 60s 太长，一次 init 失败会让后面一分钟
 *  所有检测都直接 step=init 返回，看起来像「根本没跑」。 */
const FACE_INIT_COOLDOWN_MS: number = 15000;
/** 送检图片长边**起始**尺寸：官方约束要求输入成像质量 720p 以上
 *  （224 < 高 < 15210，100 < 宽 < 10000），太小的人脸直接被判无效 ⇒ 返回 0 张。
 *  实测 768×1024 这种「刚好等于 1024」的输入会漏检，因此从 1280 起步。 */
export const FACE_INPUT_EDGE: number = 1280;
/** 送检长边阶梯：起点检不到就**放大再试**（不是缩小）—— 漏检的主因是脸太小。 */
export const FACE_INPUT_EDGES: Array<number> = [1280, 1920, 2560];

/** 第一百五十八轮：整图阶梯全失败后的**分区二次检测**网格（3×3 重叠切片）。
 *  模型对小脸不敏感，整图 0 张时切块放大再检，小脸的相对尺寸变大，检出率明显提升。 */
export const FACE_TILE_COLS: number = 3;
/** 分区检测的送检长边（块本身较小，放大到 1280 足够）。 */
const FACE_TILE_EDGE: number = 1280;
/** 单次检测超时：超过就放弃（宁可这次不画框，也不让界面等待）。 */
const FACE_DETECT_TIMEOUT_MS: number = 6000;

/** 送检图转换结果（含失败步骤，实机诊断用）。 */
interface FaceConvResult {
  px: image.PixelMap | undefined;
  step: string;
}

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
  /** 失败发生在哪一步（pack / decode / resize / aspect / none），用于实机排查。 */
  failStep: string;
  /** 模型原始返回的人脸数（过滤前）。 */
  rawCount: number;
  /** 原始结果里的最高置信度（0 = 无）。 */
  maxProb: number;
  /** 第一个原始框（像素，检测图坐标系），格式 `l,t WxH`；无则 `-`。 */
  firstRect: string;
}

export class FaceDetectService {
  /** 初始化中的那次 Promise：并发调用共享同一次 init()，不会拉起多个实例。 */
  private initing: Promise<boolean> | undefined = undefined;
  private ready: boolean = false;
  /** 能力不可用（初始化失败）的冷却截止时刻；0 = 从没失败过。 */
  private unavailableUntil: number = 0;
  /** 是否至少成功初始化过一次（用于 release 判定）。 */
  private inited: boolean = false;
  /** 第一百五十九轮：送检图已落盘过一次就不再写（避免每次切图都产生 IO）。 */
  private probeDumped: boolean = false;
  /** 第一百六十一轮：送检图是否写成功 / 沙箱路径（供 UI 导出）。 */
  private probeWrote: boolean = false;
  private probePath: string = '';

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
  /** 人脸检测主入口。
   *
   *  第一百六十八轮：`src` 可能已经被缓存释放（实机 `step=srcInfo`、诊断行 `raw=0 in=0x0`），
   *  所以再给一条**兜底来源** `uri`：src 失效时直接从文件重新解码一张专用检测图。
   *  这条路径完全绕开「预览 PixelMap 的生命周期」，是最稳的取图方式。
   *
   *  @param src 预览层当前显示的 PixelMap（可能已失效，仅作快速路径）
   *  @param uri 这张图的 file uri（src 失效时用它重新解码）
   */
  async detect(src: image.PixelMap | undefined, uri: string = ''): Promise<FaceDetectResult> {
    const empty: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [], inputW: 0, inputH: 0,
      srcFormat: -1, converted: false, failStep: 'none',
      rawCount: 0, maxProb: 0, firstRect: '-'
    };
    // 第一百五十五轮：每个提前返回都打上**具体 step**，再也不会出现「step=none 猜不出」。
    const ready: boolean = await this.ensureReady();
    if (!ready) {
      empty.failStep = 'init';
      hilog.warn(DOMAIN, TAG, 'face detect skipped: init unavailable');
      return empty;
    }
    // 顺手记录源图信息，便于对比「源图 vs 送检图」。
    let info: image.ImageInfo | undefined = (src !== undefined) ? await this.infoOf(src) : undefined;
    if (info === undefined) {
      // ★ 快速路径失败 → 从文件重新解码一张（不依赖预览层）
      if (uri.length > 0) {
        const fromFile: image.PixelMap | undefined = await this.decodeFromUri(uri);
        if (fromFile !== undefined) {
          const fi: image.ImageInfo | undefined = await this.infoOf(fromFile);
          if (fi !== undefined && fi.size.width > 0 && fi.size.height > 0) {
            hilog.info(DOMAIN, TAG, 'face detect: decoded from uri (src was unusable)');
            try {
              return await this.detectOnClone(fromFile, fi);
            } finally {
              try {
                await fromFile.release();
              } catch (e) {
                // 忽略
              }
            }
          }
          try {
            await fromFile.release();
          } catch (e) {
            // 忽略
          }
        }
      }
      empty.failStep = 'srcInfo';
      hilog.warn(DOMAIN, TAG, 'face detect skipped: getImageInfo failed');
      return empty;
    }
    if (!(info.size.width > 0) || !(info.size.height > 0)) {
      empty.failStep = 'srcSize ' + info.size.width + 'x' + info.size.height;
      hilog.warn(DOMAIN, TAG, 'face detect skipped: bad source size');
      return empty;
    }
    hilog.info(DOMAIN, TAG, 'face detect begin: src=%{public}dx%{public}d fmt=%{public}d',
      info.size.width, info.size.height, Number(info.pixelFormat));
    // ★★★ 第二百七十五轮：**核验传入的 px 是不是「这张 uri 的图」**。
    //
    //  实机证据：`cache[04] cur=3 in=826x1280 img=2562x3410` —— `04` 的缓存里
    //  是一张 826x1280（比例 0.645）的检测结果，而 04 原图是 2562x3410（0.751）。
    //  这说明**当初给 04 检测时，喂进去的 src 是上一张图的像素**：
    //  `detect()` 里只要 `info !== undefined` 就直接用 `src`、完全不核 `uri`，
    //  于是"张冠李戴"的检测结果被写进 04 的缓存，回卷命中就画错框。
    //  这里加一道**廉价核验**：拿 uri 对应文件的宽高比和 src 的比一下。
    //  不符 → 丢弃 src，改走 uri 重新解码（decodeFromUri 那条路）。
    if (uri.length > 0) {
      const okSrc: boolean = await this.srcMatchesUri(src, info, uri);
      if (!okSrc) {
        hilog.warn(DOMAIN, TAG, 'face detect: src does NOT match uri (aspect), re-decode from file');
        const fromFile2: image.PixelMap | undefined = await this.decodeFromUri(uri);
        if (fromFile2 !== undefined) {
          const fInfo: image.ImageInfo | undefined = await this.infoOf(fromFile2);
          if (fInfo !== undefined && fInfo.size.width > 0 && fInfo.size.height > 0) {
            try {
              return await this.detectOnClone(fromFile2, fInfo);
            } finally {
              try {
                await fromFile2.release();
              } catch (e) {
                // 忽略
              }
            }
          }
          try {
            await fromFile2.release();
          } catch (e) {
            // 忽略
          }
        }
        // 解码失败：还是用 src 跑（至少能出个结果），但记录日志
      }
    }
    // 第一百五十七轮：先把图**克隆一份**，之后只用副本 —— 源图随时可能被缓存释放。
    const work: image.PixelMap | undefined = await this.cloneForDetect(src, info);
    if (work === undefined) {
      empty.failStep = 'clone';
      hilog.warn(DOMAIN, TAG, 'face detect skipped: clone failed (src released?)');
      return empty;
    }
    try {
      return await this.detectOnClone(work, info);
    } finally {
      try {
        await work.release();
      } catch (e) {
        // 忽略
      }
    }
  }

  /** 第二百七十五轮：**src 的宽高比是否与 uri 对应文件一致**（挡住张冠李戴的检测）。
   *  只看比例（廉价，不需要解码整图）：比例差 >2% 就认为不是同一张。
   *  uri 读不到信息时返回 true（不拦，交给后续流程）。 */
  private async srcMatchesUri(src: image.PixelMap | undefined,
    info: image.ImageInfo | undefined, uri: string): Promise<boolean> {
    if (src === undefined || info === undefined || info.size === undefined) {
      return true;
    }
    const w: number = Number(info.size.width) || 0;
    const h: number = Number(info.size.height) || 0;
    if (!(w > 0) || !(h > 0)) {
      return true;
    }
    let fw: number = 0;
    let fh: number = 0;
    let probe: image.ImageSource | undefined = undefined;
    try {
      probe = image.createImageSource(uri);
      const fi: image.ImageInfo | undefined = await this.infoOf2(probe);
      if (fi !== undefined && fi.size !== undefined) {
        fw = Number(fi.size.width) || 0;
        fh = Number(fi.size.height) || 0;
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face src verify: createImageSource failed');
    } finally {
      if (probe !== undefined) {
        try {
          await probe.release();
        } catch (e) {
          // 忽略
        }
      }
    }
    if (!(fw > 0) || !(fh > 0)) {
      return true;          // 拿不到文件信息：放行（不制造误判）
    }
    const aS: number = w / h;
    const aF: number = fw / fh;
    if (Math.abs(aS - aF) / aF > 0.02) {
      hilog.warn(DOMAIN, TAG, 'face src aspect ' + aS.toFixed(3) + ' vs uri ' + aF.toFixed(3));
      return false;
    }
    return true;
  }

  /** 在**副本**上跑阶梯检测（副本由调用方负责释放）。 */
  private async detectOnClone(work: image.PixelMap,
    info: image.ImageInfo): Promise<FaceDetectResult> {
    const empty: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [], inputW: 0, inputH: 0,
      srcFormat: -1, converted: false, failStep: 'none',
      rawCount: 0, maxProb: 0, firstRect: '-'
    };
    // ⚠️ 第一百八十四轮：**info 与 PixelMap 的实际尺寸可能不一致**。
    //  实机 `in=1691x1989`（原图 960x1280）：cloneForDetect 走 decodeClone 后，
    //  克隆图的真实尺寸是 1691x1989，而 info 仍是源图的 960x1280。
    //  用错误的尺寸算缩放比 ⇒ 送检图比例/尺寸全错 ⇒ 模型检不到。
    //  这里以**克隆图自己的 getImageInfo 为准**，重建一份 info。
    let real: image.ImageInfo = info;
    try {
      const wi: image.ImageInfo = await work.getImageInfo();
      if (wi !== undefined && wi.size !== undefined && wi.size.width > 0 && wi.size.height > 0) {
        real = wi;
        if (wi.size.width !== info.size.width || wi.size.height !== info.size.height) {
          hilog.warn(DOMAIN, TAG, 'face: clone size ' + wi.size.width + 'x' + wi.size.height +
            ' != srcInfo ' + info.size.width + 'x' + info.size.height + ' (use clone)');
        }
      }
    } catch (e) {
      // 取不到就沿用传入的 info
    }
    const srcLong: number = Math.max(real.size.width, real.size.height);
    let last: FaceDetectResult = empty;
    let tried: number = 0;
    for (let i: number = 0; i < FACE_INPUT_EDGES.length; i++) {
      const edge: number = FACE_INPUT_EDGES[i];
      // ⚠️ 第一百四十八轮：**不再因为「原图比这一档小」就跳过放大**。
      //  实机截图 `in=960x1280 n=0`（R147 包）：原图长边 1280，第一档正好等于原图，
      //  旧逻辑在 i>0 时因 srcLong <= 上一档 直接 break ⇒ 只送检一次就收工，
      //  小脸永远没机会被放大后再试。现在「检不到就往上插值放大再试」，
      //  小脸在大图里更容易过模型的最小尺寸门槛。
      const r: FaceDetectResult = await this.detectAtEdge(work, real, edge);
      last = r;
      tried++;
      if (r.ok && r.rects.length > 0) {
        return r;
      }
    }
    if (tried === 0) {
      last.failStep = 'noEdge';
    }
    if (tried > 1) {
      hilog.info(DOMAIN, TAG, 'face detect: tried %{public}d edges, still none', tried);
    }
    // 阶梯全失败 → 最后再试一次「原尺寸直送」（不缩不扩）。大图里人脸占比更大，
    // 有些设备上这条路反而能出结果（实机 R151 的 1924×2560 缩放大图就曾是 0 张）。
    const raw: FaceConvResult = await this.trySameSize(work, real);
    if (raw.px !== undefined) {
      const r: FaceDetectResult = await this.detectWith(raw.px, real, FACE_INPUT_EDGES[0]);
      if (r.rects.length > 0) {
        return r;
      }
      last = r;
    } else {
      last.failStep = raw.step;
    }
    // 第一百五十八轮：整图怎么都检不到 → **分区切片**再试一次。
    //  实机日志（R157）显示 960/1439/1919x2560 三档全 0 张，说明模型对整幅大图里的
    //  小脸无感；切成 3×3 重叠块、每块单独放大送检，再把框映射回整图坐标。
    const tiled: FaceDetectResult = await this.detectByTiles(work, real);
    if (tiled.rects.length > 0) {
      return tiled;
    }
    if (tiled.ok) {
      last = tiled;
    }
    return last;
  }

  /** 分区切片检测：3×3 重叠块 → 每块放大送检 → 框映射回整图 → IoU 去重。
   *
   *  · 只取正方形块（模型对长宽比敏感，方形块最稳），块从原图上**裁切**再放大；
   *  · 每块都只在「整图坐标系」下产出 rect（tile.x/y + 块内 rect），最后统一去重；
   *  · 任一块出错不影响其它块；全部失败返回 ok=false。
   */
  private async detectByTiles(work: image.PixelMap,
    info: image.ImageInfo): Promise<FaceDetectResult> {
    const out: FaceDetectResult = {
      ok: false, width: info.size.width, height: info.size.height,
      rects: [], probs: [], inputW: info.size.width, inputH: info.size.height,
      srcFormat: Number(info.pixelFormat), converted: false, failStep: 'tile-none',
      rawCount: 0, maxProb: 0, firstRect: '-'
    };
    const tiles: Array<FaceTile> = faceTileRegionsOf(info.size.width, info.size.height, FACE_TILE_COLS);
    if (tiles.length <= 1) {
      return out;
    }
    // 整张图只重编码一次，所有块共用（每块单独 pack 会慢 3 倍以上）。
    let jpeg: ArrayBuffer | undefined = undefined;
    let packer: image.ImagePacker | undefined = undefined;
    try {
      packer = image.createImagePacker();
      jpeg = await packer.packToData(work, { format: 'image/jpeg', quality: 92 });
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face tiles: pack failed');
      return out;
    } finally {
      if (packer !== undefined) {
        try {
          await packer.release();
        } catch (e) {
          // 忽略
        }
      }
    }
    const allRects: Array<RawFaceRect> = [];
    const allProbs: Array<number> = [];
    let anyOk: boolean = false;
    for (let i: number = 0; i < tiles.length; i++) {
      const t: FaceTile = tiles[i];
      const tilePx: image.PixelMap | undefined =
        await this.cropTileFromJpeg(jpeg, t, FACE_TILE_EDGE);
      if (i === 0 && tilePx !== undefined) {
        try {
          const ti: image.ImageInfo = await tilePx.getImageInfo();
          hilog.info(DOMAIN, TAG, 'face tile[0] region=' + Math.round(t.x) + ',' +
            Math.round(t.y) + ' ' + Math.round(t.w) + 'x' + Math.round(t.h) +
            ' out=' + ti.size.width + 'x' + ti.size.height);
        } catch (e) {
          // 忽略
        }
      }
      if (tilePx === undefined) {
        continue;
      }
      try {
        const r: FaceDetectResult = await this.detectWith(tilePx, info, FACE_TILE_EDGE);
        if (r.ok) {
          anyOk = true;
        }
        // 块内 rect 属于「块送检图」坐标系 ⇒ 先缩放到块的原像素尺寸，再加块偏移。
        const kx: number = t.w / Math.max(1, r.width);
        const ky: number = t.h / Math.max(1, r.height);
        for (let j = 0; j < r.rects.length; j++) {
          const rr: RawFaceRect = {
            left: r.rects[j].left * kx,
            top: r.rects[j].top * ky,
            width: r.rects[j].width * kx,
            height: r.rects[j].height * ky
          };
          allRects.push(faceRectFromTile(t, rr));
          allProbs.push(r.probs[j]);
        }
      } finally {
        // detectWith 已经释放了 tilePx（它把 px 的 release 放在 finally 里）
      }
    }
    out.ok = anyOk;
    out.failStep = anyOk ? 'tiles' : 'tile-none';
    if (allRects.length === 0) {
      hilog.info(DOMAIN, TAG, 'face tiles: ' + tiles.length + ' tiles, still none');
      return out;
    }
    const keep: Array<number> = dedupeFaceIndices(allRects, allProbs, 0.45);
    for (let i = 0; i < keep.length; i++) {
      out.rects.push({
        left: allRects[keep[i]].left, top: allRects[keep[i]].top,
        width: allRects[keep[i]].width, height: allRects[keep[i]].height
      } as faceDetector.FaceRectangle);
      out.probs.push(allProbs[keep[i]]);
    }
    out.rawCount = allRects.length;
    out.maxProb = out.probs.length > 0 ? out.probs[0] : 0;
    hilog.info(DOMAIN, TAG, 'face tiles: ' + tiles.length + ' tiles, raw=' +
      allRects.length + ' kept=' + out.rects.length);
    return out;
  }

  /** 从原图裁出一个方形块并缩放到 targetEdge 长边（RGBA_8888）。失败返回 undefined。
   *
   *  `PixelMap` 没有裁剪接口，所以走「重编码 → ImageSource.desiredRegion + desiredSize」：
   *  先把整张图 pack 成 JPEG（一次），再对每个块用 desiredRegion 裁切并缩放。
   *  为避免每块都重新 pack，`detectByTiles` 只 pack 一次，把 jpeg 传进来。
   */
  private async cropTileFromJpeg(jpeg: ArrayBuffer, t: FaceTile,
    targetEdge: number): Promise<image.PixelMap | undefined> {
    let srcImg: image.ImageSource | undefined = undefined;
    try {
      const k: number = targetEdge / Math.max(1, Math.max(t.w, t.h));
      const tw: number = Math.max(1, Math.round(t.w * k));
      const th: number = Math.max(1, Math.round(t.h * k));
      srcImg = image.createImageSource(jpeg);
      const px: image.PixelMap | undefined = await srcImg.createPixelMap({
        desiredRegion: {
          size: { width: Math.round(t.w), height: Math.round(t.h) },
          x: Math.round(t.x), y: Math.round(t.y)
        } as image.Region,
        desiredSize: { width: tw, height: th },
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
        editable: false
      });
      return px;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face crop tile failed: ' + JSON.stringify(e as BusinessError));
      return undefined;
    } finally {
      if (srcImg !== undefined) {
        try {
          await srcImg.release();
        } catch (e) {
          // 忽略
        }
      }
    }
  }

  /** 单档检测：把 src 转成「RGBA_8888 + 长边 = edge」后送检。 */
  private async detectAtEdge(src: image.PixelMap, info: image.ImageInfo,
    edge: number): Promise<FaceDetectResult> {
    const out: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [],
      inputW: 0, inputH: 0, srcFormat: Number(info.pixelFormat), converted: false,
      failStep: 'none', rawCount: 0, maxProb: 0, firstRect: '-'
    };
    const conv: FaceConvResult = await this.toRgbaSmall2(src, info, edge);
    out.failStep = conv.step;
    const small: image.PixelMap | undefined = conv.px;
    if (small === undefined) {
      hilog.warn(DOMAIN, TAG, 'face input FAILED at step: %{public}s', conv.step);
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

  /** 第二百七十五轮：ImageSource 的尺寸信息（只读头，不解像素，很便宜）。 */
  private async infoOf2(src: image.ImageSource): Promise<image.ImageInfo | undefined> {
    try {
      return await src.getImageInfo();
    } catch (e) {
      return undefined;
    }
  }

  /** 转换结果 + 失败步骤（实机诊断用）。 */
  private async toRgbaSmall2(src: image.PixelMap, info: image.ImageInfo,
    targetEdge: number): Promise<FaceConvResult> {
    const w0: number = info.size.width;
    const h0: number = info.size.height;
    if (!(w0 > 0) || !(h0 > 0)) {
      return { px: undefined, step: 'size0' };
    }
    const long: number = w0 > h0 ? w0 : h0;
    const want: number = (targetEdge > 0 && Number.isFinite(targetEdge)) ? targetEdge : long;
    const rawK: number = want / long;
    const k: number = Math.min(rawK > 0 ? rawK : 1, 4);
    const tw: number = Math.max(1, Math.round(w0 * k));
    const th: number = Math.max(1, Math.round(h0 * k));
    // 第一百七十六轮：**宽高比自检**。实机出现 `in=147x1989`（原 960x1280，比例被毁），
    //  说明 info 的宽或高本身不可信（HEIC/朝向下 getImageInfo 可能给出异常宽）。
    //  这里做一道兜底：源图宽高比与「常识范围」严重不符时直接判定转换失败，
    //  交给上层 trySameSize（原尺寸直送）或分区切片，而不是把畸形图喂给模型。
    const aspect: number = w0 / h0;
    if (!(aspect > 0.05 && aspect < 20)) {
      hilog.warn(DOMAIN, TAG, 'face convert: absurd src aspect w0=' + w0 + ' h0=' + h0);
      return { px: undefined, step: 'badAspect ' + w0 + 'x' + h0 };
    }
    if (tw < 32 || th < 32) {
      hilog.warn(DOMAIN, TAG, 'face convert: degenerate target ' + tw + 'x' + th);
      return { px: undefined, step: 'badTarget ' + tw + 'x' + th };
    }

    // ---------- 路径 A：直接对源 PixelMap 做 scale（快，不需要 pack） ----------
    const a: FaceConvResult = await this.tryScaleOnly(src, info, k, tw, th);
    if (a.px !== undefined) {
      return a;
    }
    // ---------- 路径 B：重编码 JPEG 后用 desiredSize 精确重建 ----------
    return this.tryPackResize(src, info, k, tw, th, a.step);
  }

  /** 路径 A（第一百七十六轮起只是空壳）：不再用 `PixelMap.scale(k,k)`。
   *
   *  实机出现 `in=147x1989`（源 960x1280，宽高比被彻底破坏）：
   *  scale 的参数语义在部分实现上是「相对自身像素比」，当副本的实际像素尺寸与
   *  `info.size` 不一致时会得到完全错误的宽高比 —— 而且 `getImageInfo()` 校验还会通过。
   *  统一改走 `tryPackResize`：用 ImageSource 的 **desiredSize（绝对像素）** 重建，
   *  没有比例歧义，且能校验最终尺寸。
   */
  private async tryScaleOnly(src: image.PixelMap, info: image.ImageInfo,
    k: number, tw: number, th: number): Promise<FaceConvResult> {
    return { px: undefined, step: 'skipScale' };
  }

  /** 路径 C：**原尺寸转 RGBA 直送**（不缩不扩）。
   *  实机 R151：1924×2560 送检仍 r=0 —— 说明模型对「大分辨率 + 缩放到 2560」这条路不买账，
   *  或大图里人脸占比太小。直接把原图解成 RGBA（尺寸不变）送检，是最后一条、也是最保守的路：
   *  模型拿到的是「它自己最习惯的 1:1 像素比例」。 */
  private async trySameSize(src: image.PixelMap, info: image.ImageInfo): Promise<FaceConvResult> {
    let copy: image.PixelMap | undefined = undefined;
    try {
      // ⚠️ 第一百六十二轮：同样必须真正读像素（见 cloneForDetect 的注释）。
      copy = await this.cloneForDetect(src, info);
      if (copy === undefined) {
        return { px: undefined, step: 'sameA' };
      }
      const ci: image.ImageInfo = await copy.getImageInfo();
      if (ci.size.width === info.size.width && ci.size.height === info.size.height) {
        return { px: copy, step: 'sameSize' };
      }
      try {
        await copy.release();
      } catch (e) {
        // 忽略
      }
      return { px: undefined, step: 'sameMismatch' };
    } catch (e) {
      return { px: undefined, step: 'sameErr' };
    }
  }

  /** 第一百五十六轮：**送检图内容自检** —— 判断这张图是不是「尺寸对但像素乱」。
   *
   *  实机在 w=1290 h=1716（比例正确）下仍 r=0、p=0.00，说明模型看到的不是一张正常照片。
   *  常见成因：预览用的 PixelMap 已经按 EXIF 旋转过，但 `ImageInfo.size` 还是原图尺寸；
   *  按错误尺寸重建后像素会被斜切 / 拉伸 —— 尺寸数字看着对，内容却是垃圾。
   *
   *  自检办法（9 点采样）：在 3×3 网格取像素，统计
   *    · 全透明（alpha=0）比例
   *    · 纯黑 / 纯白比例
   *    · 采样方差（全 0 = 纯色 ⇒ 必然是坏图）
   *  返回一句话结论，写进诊断行（`chk=`）。成本极低（9 次 readPixels，几十微秒）。
   */
  private async inspectPixels(px: image.PixelMap, w: number, h: number): Promise<string> {
    try {
      let zeros: number = 0;
      let sum: number = 0;
      let sum2: number = 0;
      let n: number = 0;
      const opts: image.PositionArea = {
        pixels: new ArrayBuffer(4),
        offset: 0,
        stride: 4,
        region: { size: { width: 1, height: 1 }, x: 0, y: 0 }
      };
      for (let gy: number = 1; gy <= 3; gy++) {
        for (let gx: number = 1; gx <= 3; gx++) {
          const x: number = Math.min(w - 1, Math.round(w * gx / 4));
          const y: number = Math.min(h - 1, Math.round(h * gy / 4));
          opts.region = { size: { width: 1, height: 1 }, x: x, y: y };
          await px.readPixels(opts);
          const u8: Uint8Array = new Uint8Array(opts.pixels);
          const v: number = (u8[0] + u8[1] + u8[2]) / 3;
          if (u8[3] === 0) {
            zeros++;
          }
          sum += v;
          sum2 += v * v;
          n++;
        }
      }
      if (n === 0) {
        return 'noSample';
      }
      const mean: number = sum / n;
      const varc: number = Math.max(0, sum2 / n - mean * mean);
      if (zeros === n) {
        return 'allTransparent';
      }
      if (varc < 1) {
        return 'flat' + Math.round(mean);
      }
      if (zeros > 0) {
        return 'alpha' + zeros + '/' + n;
      }
      return 'ok m' + Math.round(mean);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      return 'chkErr' + (err.code !== undefined ? err.code : '');
    }
  }

  /** 第一百五十七轮：**给调用方传进来的图做一份独立副本**，让检测与缓存生命周期解耦。
   *
   *  实机 HiLog 铁证：
   *    `C02B61/PixelMapNapi E empty native pixelmap`
   *    `A01E01/PikanFace W face detect skipped: getImageInfo failed`
   *    `FACEDBG res ok=0 n=0 raw=0 p=0.00 box=- in=0x0 step=srcInfo`
   *  —— 传进来的 PixelMap 已经被缓存淘汰 / 切图释放，成了「空的 native 对象」，
   *  于是 getImageInfo 直接失败，检测一次都没跑。
   *
   *  做法：立刻（同步阶段）用 createPixelMap 复制一份，之后所有耗时操作都只用副本。
   *  副本由本服务负责释放；源 PixelMap 我们**永不 release**（归缓存所有）。
   *  `getPixelBytesNumber` 在空对象上会返回 0 或抛错 —— 用 try 兜住，失败返回 undefined。
   */
  private async cloneForDetect(src: image.PixelMap,
    info: image.ImageInfo): Promise<image.PixelMap | undefined> {
    // ⚠️⚠️ 第一百六十二轮：**这里曾经是本次排查最大的错误来源**。
    //
    //  旧写法：
    //      image.createPixelMap(new ArrayBuffer(bytes), { size, srcPixelFormat, RGBA })
    //  它只是「按给定字节建一张图」，**根本不会去读源图像的像素** ——
    //  而 `new ArrayBuffer(n)` 是一片全 0 的缓冲 ⇒ 得到一张**全黑 / 全透明**的图。
    //  于是模型看到的一直是纯色图，无论整图、放大三档还是 9 块切片，答案永远是 0 张。
    //  实机证据（导出 face_probe.png 后统计）：1005x1341，min=max=0，colors=1。
    //
    //  现在改成「先把源图像素真正读出来，再据此建图」：
    //    ① readPixelsToBuffer(buf) 读出源图的原始字节；
    //    ② 用同一份 buf 建一张 RGBA_8888 的可编辑副本。
    //  源图若是 YUV / 带 HDR 增益，第 ① 步可能失败 —— 那就退回到
    //  「packToData(JPEG) → createImageSource → createPixelMap」这条纯解码链路，
    //  那条路是系统编解码器自己在搬像素，不依赖我们对 buffer 的解释。
    let buf: ArrayBuffer | undefined = undefined;
    try {
      const bytes: number = src.getPixelBytesNumber();
      if (bytes > 0) {
        buf = new ArrayBuffer(bytes);
        await src.readPixelsToBuffer(buf);
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face clone readPixels failed, fallback to pack');
      buf = undefined;
    }
    if (buf !== undefined) {
      try {
        const copy: image.PixelMap = await image.createPixelMap(buf, {
          size: { width: info.size.width, height: info.size.height },
          srcPixelFormat: info.pixelFormat,
          pixelFormat: image.PixelMapFormat.RGBA_8888,
          editable: true
        });
        if (copy !== undefined) {
          const ci: image.ImageInfo = await copy.getImageInfo();
          if (ci.size.width > 0 && ci.size.height > 0 &&
            await this.notBlank(copy)) {
            return copy;
          }
          try {
            await copy.release();
          } catch (e) {
            // 忽略
          }
        }
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'face clone from buffer failed, fallback to pack');
      }
    }
    // 兜底：重编码 → 解码（系统编解码器负责搬像素，最可靠）
    return this.decodeClone(src);
  }

  /** 第一百六十八轮：**直接从文件 uri 解码一张检测图**（完全绕开预览 PixelMap 的生命周期）。
   *
   *  实机 R167 截图出现 `step=srcInfo`：传进来的 PixelMap 已失效。
   *  与其去追「谁 release 了它」，不如换一条独立的路 —— 用 ImageSource 从文件重新解码。
   *  这条路的成本是一次文件读取 + 一次解码，比整条检测链的时延小得多。
   */
  private async decodeFromUri(uri: string): Promise<image.PixelMap | undefined> {
    let srcImg: image.ImageSource | undefined = undefined;
    try {
      const f: fileIo.File = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
      try {
        srcImg = image.createImageSource(f.fd);
        if (srcImg === undefined) {
          return undefined;
        }
        // 只要求 RGBA，尺寸交给后续缩放（这里不限制，保留原始信息）
        const px: image.PixelMap | undefined = await srcImg.createPixelMap({
          desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
          editable: false
        });
        return px;
      } finally {
        fileIo.closeSync(f);
      }
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face decodeFromUri failed: ' + JSON.stringify(e as BusinessError));
      return undefined;
    } finally {
      if (srcImg !== undefined) {
        try {
          await srcImg.release();
        } catch (e) {
          // 忽略
        }
      }
    }
  }

  /** 兜底克隆：packToData(JPEG) → createImageSource → createPixelMap（原尺寸 RGBA）。 */
  private async decodeClone(src: image.PixelMap): Promise<image.PixelMap | undefined> {
    let packer: image.ImagePacker | undefined = undefined;
    let srcImg: image.ImageSource | undefined = undefined;
    try {
      packer = image.createImagePacker();
      const jpeg: ArrayBuffer = await packer.packToData(src, { format: 'image/jpeg', quality: 95 });
      srcImg = image.createImageSource(jpeg);
      const px: image.PixelMap | undefined = await srcImg.createPixelMap({
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
        editable: true
      });
      if (px === undefined) {
        return undefined;
      }
      if (await this.notBlank(px)) {
        return px;
      }
      try {
        await px.release();
      } catch (e) {
        // 忽略
      }
      return undefined;
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face decodeClone failed: ' + JSON.stringify(e as BusinessError));
      return undefined;
    } finally {
      if (srcImg !== undefined) {
        try {
          await srcImg.release();
        } catch (e) {
          // 忽略
        }
      }
      if (packer !== undefined) {
        try {
          await packer.release();
        } catch (e) {
          // 忽略
        }
      }
    }
  }

  /** 图像是不是「全透明 / 纯色」的空图（9 点采样）。用于挡住历史上那个全 0 缓冲区的坑。 */
  private async notBlank(px: image.PixelMap): Promise<boolean> {
    try {
      const info: image.ImageInfo = await px.getImageInfo();
      const chk: string = await this.inspectPixels(px, info.size.width, info.size.height);
      if (chk.indexOf('allTransparent') >= 0) {
        return false;
      }
      if (chk.indexOf('flat') === 0) {
        // flatNN：整片纯色。正常照片 9 点采样几乎不可能方差 < 1。
        return false;
      }
      return true;
    } catch (e) {
      return true;                            // 采样失败不阻断（宁可放行）
    }
  }

  /** 第一百六十一轮：把送检图存到**应用自己的 cacheDir**（零权限、绝不失败）。
   *
   *  上一轮用相册写入接口，但 module.json5 里没有声明
   *  `ohos.permission.WRITE_IMAGEVIDEO` ⇒ createAsset 必失败，相册里自然找不到。
   *  这里改回纯沙箱写入：不需要任何权限，一定能写成功。
   *
   *  导出方式（不依赖 hdc）：界面「文件」菜单里有「导出送检图」，会把这张 PNG
   *  复制到用户选的目录 —— 详见 Index.ets 的 exportProbe()。
   *
   *  同时把路径写进 hilog，实在不行还能从日志里看到文件名。
   */
  /** 重置「已落盘」标记，让下一次检测重新导出（供「导出人脸检测图」菜单先刷新再导出）。 */
  resetProbe(): void {
    this.probeDumped = false;
    this.probeWrote = false;
    this.probePath = '';
  }

  private async dumpProbe(px: image.PixelMap, tag: string): Promise<void> {
    if (this.probeDumped) {
      return;
    }
    this.probeDumped = true;
    let packer: image.ImagePacker | undefined = undefined;
    try {
      packer = image.createImagePacker();
      const png: ArrayBuffer = await packer.packToData(px, { format: 'image/png', quality: 100 });
      const dir: string = getContext(this as Object).cacheDir;
      this.probePath = dir + '/face_probe.png';
      const f: fileIo.File = fileIo.openSync(this.probePath, fileIo.OpenMode.CREATE |
        fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC);
      try {
        fileIo.writeSync(f.fd, png);
      } finally {
        fileIo.closeSync(f);
      }
      this.probeWrote = true;
      hilog.info(DOMAIN, TAG, 'face probe written: ' + tag + ' -> ' + this.probePath);
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'face probe write failed: ' + JSON.stringify(e as BusinessError));
    } finally {
      if (packer !== undefined) {
        try {
          await packer.release();
        } catch (e) {
          // 忽略
        }
      }
    }
  }

  /** 送检图是否已经写出来（供 UI 判断是否显示「导出送检图」入口）。 */
  probeReady(): boolean {
    return this.probeWrote;
  }

  /** 送检图在沙箱内的绝对路径（未写出时为空串）。 */
  probeFilePath(): string {
    return this.probeWrote ? this.probePath : '';
  }

  /** 对「已准备好的送检图」执行一次 detect（不负责转换）。 */
  private async detectWith(px: image.PixelMap, info: image.ImageInfo,
    edge: number): Promise<FaceDetectResult> {
    const out: FaceDetectResult = {
      ok: false, width: 0, height: 0, rects: [], probs: [],
      inputW: 0, inputH: 0, srcFormat: Number(info.pixelFormat), converted: true,
      failStep: 'none', rawCount: 0, maxProb: 0, firstRect: '-'
    };
    const pi: image.ImageInfo | undefined = await this.infoOf(px);
    out.width = pi !== undefined ? pi.size.width : info.size.width;
    out.height = pi !== undefined ? pi.size.height : info.size.height;
    out.inputW = out.width;
    out.inputH = out.height;
    // 送检前先给像素内容做一次自检（9 点采样）——
    // 第一百五十九轮：把结论写进日志（之前只在 failStep 里，被后续覆盖掉了）。
    await this.dumpProbe(px, out.width + 'x' + out.height);
    const chk: string = await this.inspectPixels(px, out.width, out.height);
    hilog.info(DOMAIN, TAG, 'face inspect ' + out.width + 'x' + out.height + ': ' + chk);
    out.failStep = chk;
    try {
      const visionInfo: faceDetector.VisionInfo = { pixelMap: px };
      const faces: Array<faceDetector.Face> =
        await this.withTimeout(faceDetector.detect(visionInfo), FACE_DETECT_TIMEOUT_MS);
      // 第一百五十三轮：把**模型原始输出**也记下来（数量 + 最高概率 + 首个框尺寸），
      //  用于区分「模型真没检到」与「检到了但被后续过滤/换算丢掉」。
      let maxProb: number = 0;
      let firstRect: string = '-';
      for (let i = 0; i < faces.length; i++) {
        const f: faceDetector.Face = faces[i];
        if (f === undefined || f === null || f.rect === undefined) {
          continue;
        }
        out.rects.push(f.rect);
        out.probs.push(f.probability);
        if (f.probability > maxProb) {
          maxProb = f.probability;
        }
        if (firstRect === '-') {
          firstRect = Math.round(f.rect.left) + ',' + Math.round(f.rect.top) +
            ' ' + Math.round(f.rect.width) + 'x' + Math.round(f.rect.height);
        }
      }
      out.ok = true;
      out.failStep = 'detect ' + out.failStep;
      out.rawCount = out.rects.length;
      out.maxProb = maxProb;
      out.firstRect = firstRect;
      // 第一百五十八轮：浮点格式符在 hilog 上打出来是坏的（日志里出现过 `maxP=}f`），
      // 改成字符串直接拼，保证实机日志可读。
      hilog.info(DOMAIN, TAG, 'face detect: raw=' + out.rects.length +
        ' maxP=' + maxProb.toFixed(3) + ' first=' + firstRect +
        ' in=' + out.width + 'x' + out.height);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'face detect failed: %{public}s', JSON.stringify(err));
      out.failStep = 'detectErr ' + (err.code !== undefined ? err.code : '?');
    } finally {
      try {
        await px.release();
      } catch (e) {
        // 忽略
      }
    }
    return out;
  }

  /** 路径 B：packToData(JPEG) → createImageSource → createPixelMap(desiredSize)。 */
  private async tryPackResize(src: image.PixelMap, info: image.ImageInfo,
    k: number, tw: number, th: number, prevStep: string): Promise<FaceConvResult> {
    let packer: image.ImagePacker | undefined = undefined;
    let source: image.ImageSource | undefined = undefined;
    try {
      packer = image.createImagePacker();
      const jpeg: ArrayBuffer = await packer.packToData(src, {
        format: 'image/jpeg', quality: 95
      });
      source = image.createImageSource(jpeg);
      const resized: image.PixelMap | undefined = await source.createPixelMap({
        desiredSize: { width: tw, height: th },
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888,
        editable: false
      });
      if (resized === undefined) {
        return { px: undefined, step: 'decB undefined (' + prevStep + ')' };
      }
      const ri: image.ImageInfo = await resized.getImageInfo();
      if (ri.size.width === tw && ri.size.height === th) {
        return { px: resized, step: 'packed' };
      }
      hilog.warn(DOMAIN, TAG, 'face resize ignored: got %{public}dx%{public}d want %{public}dx%{public}d',
        ri.size.width, ri.size.height, tw, th);
      try {
        await resized.release();
      } catch (e) {
        // 忽略
      }
      return { px: undefined, step: 'sizeMismatch ' + ri.size.width + 'x' + ri.size.height };
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'face pack failed: %{public}s', JSON.stringify(err));
      return { px: undefined, step: 'packErr ' + (err.code !== undefined ? err.code : '?') };
    } finally {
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
