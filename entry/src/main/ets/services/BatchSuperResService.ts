/**
 * services/BatchSuperResService.ts — 第二百六十三轮：**目录批量超分（纯内存缓存版）**
 *
 * 需求（重读原文，纠正前几轮的理解偏差）：
 *   · 自动扫描同一目录中的图片，按可配置门槛筛出需要超分的并执行；
 *   · **把超分结果缓存起来，避免重复处理**（缓存总上限 2GB，超限从旧到新释放）；
 *   · 覆盖扫描 / 筛选 / 缓存写入与命中 / 容量统计 / 旧缓存释放 / 异常处理。
 *
 * ⚠️ 前几轮我把"缓存"实现成了"在用户目录里生成 *.sr.jpg 文件"，这是**理解错误**：
 *   · 用户从未要求在真实档案目录写文件；
 *   · 相册只有 READ_IMAGEVIDEO 权限，写用户目录必然失败
 *     —— 实机表现就是"全部缓存写入失败"。
 *   正确形态：**缓存 = 进程内的 PixelMap 池**，与应用既有的 `Index.srCache`
 *   同一套容量统计与 LRU 淘汰，完全不碰磁盘、不在用户目录留任何痕迹。
 *
 * 因此本服务现在：
 *   · 不编码（不 packing 成 jpg/png）；
 *   · 不写文件（无 openSync/writeSync）；
 *   · 产出的 PixelMap 通过 `useSink()` 交给调用方的内存缓存，由它持有与淘汰。
 */

import image from '@ohos.multimedia.image';
import fs from '@ohos.file.fs';
import hilog from '@ohos.hilog';
import { BusinessError } from '@ohos.base';
import { SuperResolutionService, SuperResOutcome, superResErrorHintOf } from './SuperResolutionService';
import colorSpaceManager from '@ohos.graphics.colorSpaceManager';
import {
  BatchSrConfig, BatchItemResult, BatchSummary,
  BATCH_SR_CACHE_CAP_BYTES, batchSrConfigOf, batchScanVerdictOf,
  batchSummaryNew, batchSummaryAdd, batchSummaryTextOf, batchStatusTextOf,
  BSR_OK, BSR_SKIP_HIT, BSR_SKIP_BIG, BSR_FAIL_DECODE, BSR_FAIL_PERM,
  BSR_FAIL_MODEL, BSR_FAIL_TIMEOUT, BSR_FAIL_CAP,
  BSR_SCAN_OK, BSR_SCAN_NOT_IMAGE, BSR_SCAN_IS_CACHE, BSR_SCAN_BIG_ENOUGH,
  BSR_SCAN_UNKNOWN_SIZE
} from '../common/BatchSuperRes';

const DOMAIN: number = 0x0001;
const TAG: string = 'BatchSr';

/** 批量解码的目标长边（与界面单张路径同量级）。 */
const BATCH_SR_DECODE_EDGE: number = 2048;
/** 单文件硬上限：解码 + 推理 + 任何一步挂住都不超过这个时间。 */
const BATCH_SR_FILE_HARD_MS: number = 20000;

/** 一个目录的批量处理结果。 */
export interface BatchDirOutcome {
  status: BatchSummary;
  /** 本次成功放进缓存的张数。 */
  cachedCount: number;
  /** 缓存被拒（单张超预算 / 淘汰后仍放不下）的张数。 */
  capRejected: number;
}

/** 给 Promise 套上限：超时返回 fallback，绝不无限等待。 */
function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve: (v: T) => void): void => {
    let done: boolean = false;
    const timer: number = setTimeout(() => {
      if (done) {
        return;
      }
      done = true;
      resolve(fallback);
    }, ms > 0 ? ms : 1);
    p.then((v: T) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      resolve(v);
    }).catch(() => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      resolve(fallback);
    });
  });
}

/** 文件路径 → 与界面一致的 uri 形态（缓存键要和单张路径对得上）。 */
function uriOfPath(p: string): string {
  // 界面里 items[].uri 就是文件绝对路径（fileUri / 裸路径都按原样存），
  // 这里保持同形，才能让"批量算过的"被单张路径直接命中。
  return p;
}

/** 取文件大小；失败返回 -1。 */
function sizeOf(path: string): number {
  try {
    const st: fs.Stat = fs.statSync(path);
    return Number(st.size) || 0;
  } catch (e) {
    return -1;
  }
}

/**
 * 批量超分服务。**不碰磁盘**，产物全部走内存缓存。
 */
export class BatchSuperResService {
  /** 超分服务（由调用方注入界面那份单例，避免重复 create analyzer）。 */
  private sr: SuperResolutionService | undefined = undefined;
  /** 产物接收器：`(uri, px) => 是否收下`。收下即所有权转移给调用方。 */
  private sink: ((uri: string, px: image.PixelMap) => boolean) | undefined = undefined;
  /** 解码器（由调用方注入界面同一条 decodePx 链）。 */
  private decoder: ((path: string, edge: number) => Promise<image.PixelMap | undefined>) | undefined =
    undefined;
  /** 已缓存的 uri 判定（避免重复超分）：由调用方查它自己的缓存池。 */
  private hasCached: ((uri: string) => boolean) | undefined = undefined;

  /** 注入已初始化的超分服务（推荐：传界面上那份单例）。 */
  useSrService(svc: SuperResolutionService): void {
    this.sr = svc;
  }

  /** 注入产物接收器（写入内存缓存）。返回 false = 未接收（调用方负责已释放）。 */
  useSink(fn: (uri: string, px: image.PixelMap) => boolean): void {
    this.sink = fn;
  }

  /** 注入解码器（与界面同源，保证喂给模型的输入一致）。 */
  useDecoder(fn: (path: string, edge: number) => Promise<image.PixelMap | undefined>): void {
    this.decoder = fn;
  }

  /** 注入"这张是否已有缓存"判定（用于跳过重复处理）。 */
  useHasCached(fn: (uri: string) => boolean): void {
    this.hasCached = fn;
  }

  private srOf(): SuperResolutionService {
    if (this.sr === undefined) {
      this.sr = new SuperResolutionService();
    }
    return this.sr;
  }

  /**
   * 扫描 + 处理一个目录（不递归）。
   *
   * @param dirPath  目录的**文件系统路径**
   * @param names    该目录的文件名列表（由调用方用 fs.listFileSync 取得并传入，
   *                 本服务不再自己 list —— 避免又一次跨进程 IO 悬挂）
   * @param rawCfg   部分配置，未给的走默认
   */
  async runDir(dirPath: string, names: Array<string>,
    rawCfg: Partial<BatchSrConfig> | undefined): Promise<BatchDirOutcome> {
    const cfg: BatchSrConfig = batchSrConfigOf(rawCfg);
    const sum: BatchSummary = batchSummaryNew();
    let cachedCount: number = 0;
    let capRejected: number = 0;

    // ① 开工前探测能力（有上限，挂住也当场出结论）
    const srSvc: SuperResolutionService = this.srOf();
    const ready: boolean = await withTimeout<boolean>(srSvc.ensureReady(), 15000, false);
    if (!ready) {
      const why: string = superResErrorHintOf(
        srSvc.initErrorReason().length > 0 ? srSvc.initErrorReason() : 'error:1018700001');
      hilog.warn(DOMAIN, TAG, 'sr unavailable, skip batch: %{public}s', why);
      for (let i2: number = 0; i2 < names.length; i2++) {
        const n2: string = names[i2];
        const v2: number = batchScanVerdictOf(n2, 1, cfg);
        if (v2 !== BSR_SCAN_OK && v2 !== BSR_SCAN_UNKNOWN_SIZE) {
          continue;
        }
        batchSummaryAdd(sum, { name: n2, status: BSR_FAIL_MODEL, reason: why });
      }
      return { status: sum, cachedCount: 0, capRejected: 0 };
    }

    // ② 逐个处理
    const sorted: Array<string> = names.slice();
    sorted.sort();
    for (let i: number = 0; i < sorted.length; i++) {
      const name: string = sorted[i];
      const pre: number = batchScanVerdictOf(name, 1, cfg);
      if (pre === BSR_SCAN_NOT_IMAGE || pre === BSR_SCAN_IS_CACHE) {
        continue;                        // 非图片 / 不是源图：静默跳过
      }
      const srcPath: string = dirPath + '/' + name;
      const uri: string = uriOfPath(srcPath);
      const srcBytes: number = sizeOf(srcPath);
      if (srcBytes < 0) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_PERM, reason: batchStatusTextOf(BSR_FAIL_PERM)
        });
        continue;
      }

      // 缓存命中：调用方的内存池里已有这张 → 跳过
      if (this.hasCached !== undefined && this.hasCached(uri)) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_SKIP_HIT, reason: batchStatusTextOf(BSR_SKIP_HIT)
        });
        continue;
      }

      // 读尺寸判断门槛
      let srcEdge: number = 0;
      try {
        const is: image.ImageSource = image.createImageSource(srcPath);
        const info: image.ImageInfo = await withTimeout<image.ImageInfo>(
          is.getImageInfo(), 5000, { size: { width: 0, height: 0 } } as image.ImageInfo);
        srcEdge = Math.max(Number(info.size.width) || 0, Number(info.size.height) || 0);
        try {
          is.release();
        } catch (e) {
          hilog.warn(DOMAIN, TAG, 'src release skipped');
        }
      } catch (e) {
        const err: BusinessError = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'getImageInfo failed %{public}s code=%{public}d',
          name, err !== undefined ? (err.code | 0) : -1);
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_DECODE, reason: batchStatusTextOf(BSR_FAIL_DECODE)
        });
        continue;
      }

      const verdict: number = batchScanVerdictOf(name, srcEdge, cfg);
      if (verdict === BSR_SCAN_UNKNOWN_SIZE) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_DECODE, reason: batchStatusTextOf(BSR_FAIL_DECODE)
        });
        continue;
      }
      if (verdict === BSR_SCAN_BIG_ENOUGH) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_SKIP_BIG, reason: batchStatusTextOf(BSR_SKIP_BIG)
        });
        continue;
      }
      if (verdict !== BSR_SCAN_OK) {
        continue;
      }

      // 执行超分（产物交给内存缓存，不编码、不落盘）
      const t0: number = Date.now();
      const out: SuperResOutcome = await withTimeout<SuperResOutcome>(
        this.enhanceFile(srcPath, cfg.perFileTimeoutMs),
        BATCH_SR_FILE_HARD_MS,
        { pixelMap: undefined, reason: 'hard-timeout', elapsedMs: BATCH_SR_FILE_HARD_MS });
      if (out.pixelMap === undefined) {
        const status: number = (out.reason === 'timeout' || out.reason === 'hard-timeout')
          ? BSR_FAIL_TIMEOUT : BSR_FAIL_MODEL;
        const why: string = out.reason.length > 0
          ? superResErrorHintOf(out.reason)
          : batchStatusTextOf(status);
        batchSummaryAdd(sum, { name: name, status: status, reason: why });
        hilog.info(DOMAIN, TAG, 'sr fail %{public}s reason=%{public}s cost=%{public}dms',
          name, out.reason, out.elapsedMs);
        continue;
      }

      if (this.sink !== undefined) {
        const taken: boolean = this.sink(uri, out.pixelMap);
        if (!taken) {
          try {
            out.pixelMap.release();
          } catch (e) {
            hilog.warn(DOMAIN, TAG, 'product release skipped');
          }
          capRejected++;
          batchSummaryAdd(sum, {
            name: name, status: BSR_FAIL_CAP, reason: batchStatusTextOf(BSR_FAIL_CAP)
          });
          continue;
        }
      } else {
        try {
          out.pixelMap.release();
        } catch (e) {
          hilog.warn(DOMAIN, TAG, 'product release skipped');
        }
      }
      cachedCount++;
      batchSummaryAdd(sum, { name: name, status: BSR_OK, reason: '' });
      hilog.info(DOMAIN, TAG, 'sr ok %{public}s cost=%{public}dms', name, Date.now() - t0);
    }

    hilog.info(DOMAIN, TAG, 'batch done %{public}s: %{public}s cached=%{public}d',
      dirPath, batchSummaryTextOf(sum), cachedCount);
    return { status: sum, cachedCount: cachedCount, capRejected: capRejected };
  }

  /** 解码 → 超分。**只在这里碰模型**，异常全部收敛成 SuperResOutcome。 */
  private async enhanceFile(path: string, timeoutMs: number): Promise<SuperResOutcome> {
    let px: image.PixelMap | undefined = undefined;
    // ① 优先用调用方注入的"界面同款"解码器
    if (this.decoder !== undefined) {
      try {
        px = await withTimeout<image.PixelMap | undefined>(
          this.decoder(path, BATCH_SR_DECODE_EDGE), 8000, undefined);
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'injected decoder threw');
        px = undefined;
      }
      if (px === undefined) {
        return { pixelMap: undefined, reason: 'decode', elapsedMs: 0 };
      }
      const o1: SuperResOutcome = await this.srOf().enhance(px, timeoutMs);
      this.releasePx(px);
      return o1;
    }
    // ② 没有注入时退回内置解码（补齐 HDR / 色彩空间，与界面口径一致）
    let src: image.ImageSource | undefined = undefined;
    try {
      src = image.createImageSource(path);
      const opts: image.DecodingOptions = {
        desiredSize: { width: BATCH_SR_DECODE_EDGE, height: BATCH_SR_DECODE_EDGE },
        desiredDynamicRange: image.DecodingDynamicRange.AUTO
      };
      try {
        const info: image.ImageInfo = await withTimeout<image.ImageInfo>(
          src.getImageInfo(), 5000, { size: { width: 0, height: 0 } } as image.ImageInfo);
        if (info.isHdr === true) {
          opts.desiredDynamicRange = image.DecodingDynamicRange.HDR;
        }
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'hdr probe skipped');
      }
      try {
        opts.desiredColorSpace =
          colorSpaceManager.create(colorSpaceManager.ColorSpace.SRGB);
      } catch (e) {
        hilog.warn(DOMAIN, TAG, 'colorspace create skipped');
      }
      px = await withTimeout<image.PixelMap | undefined>(
        src.createPixelMap(opts), 8000, undefined);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'decode failed code=%{public}d', err !== undefined ? (err.code | 0) : -1);
      this.releaseSrc(src);
      return { pixelMap: undefined, reason: 'decode', elapsedMs: 0 };
    }
    this.releaseSrc(src);
    if (px === undefined) {
      return { pixelMap: undefined, reason: 'decode', elapsedMs: 0 };
    }
    const out: SuperResOutcome = await this.srOf().enhance(px, timeoutMs);
    this.releasePx(px);
    return out;
  }

  private releaseSrc(s: image.ImageSource | undefined): void {
    if (s === undefined) {
      return;
    }
    try {
      s.release();
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'src release skipped');
    }
  }

  private releasePx(p: image.PixelMap | undefined): void {
    if (p === undefined) {
      return;
    }
    try {
      p.release();
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'px release skipped');
    }
  }
}
