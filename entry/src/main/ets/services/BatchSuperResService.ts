/**
 * services/BatchSuperResService.ts — 第二百五十五轮：**目录批量超分 + 2GB 缓存管理**
 *
 * 需求：
 *   · 自动扫描同一目录中的图片（**不递归**），按可配置门槛筛选（低于门槛才处理）；
 *   · 执行超分，结果**写入缓存**（同目录、独立后缀 `.sr`，绝不覆盖原图）；
 *   · **缓存命中**判断，避免重复处理；
 *   · 缓存总大小上限 **2GB**，超限时按"生成/访问时间从旧到新"释放，直到低于上限；
 *   · 完整记录成功 / 跳过 / 失败及原因；损坏或无权限的文件**继续处理其它**。
 *
 * 分层：
 *   · 规则（门槛 / 命名 / 命中 / 淘汰 / 计数）全在 common/BatchSuperRes.ts，纯函数可测；
 *   · 本文件只做 IO 与模型调用（fs / image / SuperResolutionService）。
 *
 * 设计约束（延续项目既有教训）：
 *   · **单文件失败绝不中断整批**：每个文件独立 try/catch，失败只记一条结果；
 *   · **不覆盖原图**：缓存名由 cacheNameOf 生成，且写入前再校验一次必须以 suffix 结尾；
 *   · **先腾空间再落盘**：写入前按 batchEvictPlanOf 淘汰，避免写到一半撑爆；
 *   · **旁注指纹**：每份缓存旁边写 `<缓存名>.json`（大小@毫秒），
 *     命中判断靠它而不是猜"名字一样就是同一份输入"。
 */

import fs from '@ohos.file.fs';
import image from '@ohos.multimedia.image';
import hilog from '@ohos.hilog';
import { BusinessError } from '@ohos.base';
import util from '@ohos.util';
import { SuperResolutionService, SuperResOutcome, superResErrorHintOf } from './SuperResolutionService';
import {
  BatchSrConfig, BatchCacheEntry, BatchItemResult, BatchSummary,
  BATCH_SR_CACHE_CAP_BYTES, batchSrConfigOf, batchScanVerdictOf, cacheNameOf,
  cacheStampOf, cacheHitOf, batchEvictPlanOf, batchSummaryNew, batchSummaryAdd,
  batchSummaryTextOf, batchStatusTextOf,
  BSR_OK, BSR_SKIP_HIT, BSR_SKIP_BIG, BSR_FAIL_DECODE, BSR_FAIL_PERM,
  BSR_FAIL_MODEL, BSR_FAIL_TIMEOUT, BSR_FAIL_WRITE, BSR_FAIL_CAP,
  BSR_SCAN_OK, BSR_SCAN_NOT_IMAGE, BSR_SCAN_IS_CACHE, BSR_SCAN_BIG_ENOUGH,
  BSR_SCAN_UNKNOWN_SIZE
} from '../common/BatchSuperRes';

const DOMAIN: number = 0x0001;
const TAG: string = 'BatchSr';
/** 第二百五十七轮：批量解码的目标长边。
 *  与界面单张路径的解码档位同量级（1440~2048），既够模型吃、又不爆内存。
 *  超分后按 2× 左右出图，长边约 2800~4000，对缓存来说足够。 */
const BATCH_SR_DECODE_EDGE: number = 2048;

/** 一条已存在缓存的运行时信息（容量统计 / 淘汰用）。 */
interface CacheOnDisk {
  path: string;
  name: string;
  bytes: number;
  atMs: number;
}

/** 一个目录的批量处理结果（除汇总外，附带容量信息）。 */
export interface BatchDirOutcome {
  status: BatchSummary;
  /** 处理完成后缓存目录的总占用（字节）。 */
  cacheBytes: number;
  /** 本次淘汰释放的缓存数量与字节数。 */
  evictedCount: number;
  evictedBytes: number;
  /** 是否在上限处放弃了某些写入。 */
  capRejected: number;
}

/** 取文件大小；失败返回 -1（用于区分"不存在"与"没权限"）。 */
function sizeOf(path: string): number {
  try {
    const st: fs.Stat = fs.statSync(path);
    return Number(st.size) || 0;
  } catch (e) {
    return -1;
  }
}

/** 取最后修改时间（毫秒）；失败返回 0。 */
function mtimeOf(path: string): number {
  try {
    const st: fs.Stat = fs.statSync(path);
    return Number(st.mtime) * 1000 || 0;
  } catch (e) {
    return 0;
  }
}

/** 旁注文件路径：`photo.sr.jpg` → `photo.sr.jpg.json`（与被描述文件同名，便于一起删除）。 */
function stampPathOf(cachePath: string): string {
  return cachePath + '.json';
}

function readTextOr(path: string): string {
  try {
    const f = fs.openSync(path, fs.OpenMode.READ_ONLY);
    const buf: ArrayBuffer = new ArrayBuffer(128);
    const n: number = fs.readSync(f.fd, buf);
    fs.closeSync(f.fd);
    if (n <= 0) {
      return '';
    }
    // 只读到第一行（指纹很小，128 字节足够）
    const dec = util.TextDecoder.create('utf-8');
    const s: string = dec.decodeToString(new Uint8Array(buf.slice(0, n)));
    const nl: number = s.indexOf('\n');
    return (nl >= 0 ? s.substring(0, nl) : s).trim();
  } catch (e) {
    return '';
  }
}

function writeTextTo(path: string, text: string): boolean {
  try {
    const f = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    fs.writeSync(f.fd, text);
    fs.closeSync(f.fd);
    return true;
  } catch (e) {
    return false;
  }
}

function deleteQuietly(path: string): boolean {
  try {
    fs.unlinkSync(path);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 批量超分服务。**无状态**（除共享的模型服务），可被反复调用。
 *
 * 典型用法：
 *   const svc = new BatchSuperResService();
 *   const out = await svc.runDir(dirPath, { minEdge: 2048 });
 */
export class BatchSuperResService {
  private sr: SuperResolutionService = new SuperResolutionService();

  /**
   * 扫描 + 处理一个目录。
   *
   * @param dirPath 目录的**文件系统路径**（不是 uri）。调用方负责把它转换好。
   * @param rawCfg  部分配置，未给的项走默认（见 BATCH_SR_DEFAULTS）
   */
  async runDir(dirPath: string, rawCfg: Partial<BatchSrConfig> | undefined): Promise<BatchDirOutcome> {
    const cfg: BatchSrConfig = batchSrConfigOf(rawCfg);
    const sum: BatchSummary = batchSummaryNew();
    let evictedCount: number = 0;
    let evictedBytes: number = 0;
    let capRejected: number = 0;

    // ① 扫描目录（不递归：只读一层）
    let names: Array<string> = [];
    try {
      names = fs.listFileSync(dirPath);
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      hilog.warn(DOMAIN, TAG, 'list dir failed code=%{public}d', err !== undefined ? (err.code | 0) : -1);
      // 整个目录读不了：仍返回结构化结果（失败计入一条），不抛异常
      batchSummaryAdd(sum, {
        name: dirPath, status: BSR_FAIL_PERM, reason: batchStatusTextOf(BSR_FAIL_PERM)
      });
      return { status: sum, cacheBytes: 0, evictedCount: 0, evictedBytes: 0, capRejected: 0 };
    }

    // ② 现有缓存清单（容量统计 + 命中判断 + 淘汰候选）
    const cacheList: Array<CacheOnDisk> = this.scanCaches(dirPath, names, cfg);
    let cacheTotal: number = 0;
    for (let i: number = 0; i < cacheList.length; i++) {
      cacheTotal += cacheList[i].bytes;
    }

    // ②.5 **开工前先探测能力**（第二百五十九轮）。
    //
    //  实机教训：本机 `/system/etc/ai/ai_engine/` 只有 engine.json，
    //  没有任何超分模型 —— 每张图都要等 8s 超时才落一个失败，
    //  5 张就是 40 秒，用户以为程序卡死。
    //  这里先做一次 ensureReady()：不可用就**立刻**给结论，
    //  每张图记一条"服务不可用"（保持逐张可追溯），整个过程不到 1 秒。
    const ready: boolean = await this.sr.ensureReady();
    if (!ready) {
      const why: string = superResErrorHintOf(
        this.sr.initErrorReason().length > 0
          ? this.sr.initErrorReason()
          : 'error:1018700001');
      hilog.warn(DOMAIN, TAG, 'sr unavailable, skip whole batch: %{public}s', why);
      for (let i2: number = 0; i2 < names.length; i2++) {
        const n2: string = names[i2];
        // 只对"确实是候选图"的记录失败；非图片 / 已是缓存 / 够大的不刷屏
        if (batchScanVerdictOf(n2, 1, cfg) !== BSR_SCAN_OK &&
          batchScanVerdictOf(n2, 1, cfg) !== BSR_SCAN_UNKNOWN_SIZE) {
          continue;
        }
        batchSummaryAdd(sum, { name: n2, status: BSR_FAIL_MODEL, reason: why });
      }
      return {
        status: sum, cacheBytes: cacheTotal,
        evictedCount: 0, evictedBytes: 0, capRejected: 0
      };
    }

    // ③ 逐个处理源图
    names.sort();                       // 稳定顺序，结果可复现
    for (let i: number = 0; i < names.length; i++) {
      const name: string = names[i];
      // 先按"名字 + 是否缓存"做零 IO 的初筛
      const pre: number = batchScanVerdictOf(name, 1, cfg);   // srcEdge 先给 1，只为拿到名字级判定
      if (pre === BSR_SCAN_NOT_IMAGE) {
        continue;                       // 非图片：完全不记录（目录里常有非图片文件，不该刷屏）
      }
      if (pre === BSR_SCAN_IS_CACHE) {
        continue;                       // 自己生成的缓存：不当作源图
      }

      const srcPath: string = dirPath + '/' + name;
      const srcBytes: number = sizeOf(srcPath);
      if (srcBytes < 0) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_PERM, reason: batchStatusTextOf(BSR_FAIL_PERM)
        });
        continue;                       // **继续处理其它图片**
      }
      const srcMtime: number = mtimeOf(srcPath);

      // 读源图尺寸（只读图片头，不解整图）
      let srcEdge: number = 0;
      let srcW: number = 0;
      let srcH: number = 0;
      try {
        const is: image.ImageSource = image.createImageSource(srcPath);
        const info: image.ImageInfo = await is.getImageInfo();
        srcW = info.size !== undefined ? (Number(info.size.width) || 0) : 0;
        srcH = info.size !== undefined ? (Number(info.size.height) || 0) : 0;
        srcEdge = Math.max(srcW, srcH);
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

      // 正式筛选：低于门槛才处理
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

      // 缓存命中：名字对 + 指纹一致（参数未变）→ 跳过
      const cacheName: string = cacheNameOf(name, cfg.cacheSuffix);
      if (cacheName.length === 0) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_WRITE, reason: '无法生成缓存文件名'
        });
        continue;
      }
      const cachePath: string = dirPath + '/' + cacheName;
      const cachedBytes: number = sizeOf(cachePath);
      if (cachedBytes > 0) {
        const stamp: string = readTextOr(stampPathOf(cachePath));
        if (cacheHitOf(cachedBytes, srcBytes, srcMtime, stamp)) {
          // 命中：刷新"访问时间"（旁注文件 mtime 就当访问时间用），供 LRU 参考
          writeTextTo(stampPathOf(cachePath), stamp);
          batchSummaryAdd(sum, {
            name: name, status: BSR_SKIP_HIT, reason: batchStatusTextOf(BSR_SKIP_HIT)
          });
          continue;
        }
      }

      // 执行超分
      const t0: number = Date.now();
      const out: SuperResOutcome = await this.enhanceFile(srcPath, cfg.perFileTimeoutMs);
      if (out.pixelMap === undefined) {
        const status: number = out.reason === 'timeout' ? BSR_FAIL_TIMEOUT : BSR_FAIL_MODEL;
        // 第二百五十七轮：**把真实原因带进报告**。
        //  原来只写一句笼统的"超分服务失败"，用户不知道是模型缺失、
        //  超时、还是输入太大 —— 排查时只能干瞪眼。现在拼上原样 reason。
        // 第二百五十九轮：**用项目已有的翻译函数**，不再自己拼 `(error:xxx)`。
        //  superResErrorHintOf 已经把 1018700001 翻成
        //  "超分服务异常（1018700001）· 本机未内置超分模型，该功能在此设备不可用"，
        //  这种话用户看得懂；`超分失败(error:1018700001)` 只有工程师看得懂。
        const why: string = out.reason.length > 0
          ? superResErrorHintOf(out.reason)
          : batchStatusTextOf(status);
        batchSummaryAdd(sum, { name: name, status: status, reason: why });
        hilog.info(DOMAIN, TAG, 'sr fail %{public}s reason=%{public}s cost=%{public}dms',
          name, out.reason, out.elapsedMs);
        continue;
      }

      // 编码成字节（先编码再算容量，才能准确腾空间）
      let buf: ArrayBuffer | undefined = undefined;
      try {
        const packer: image.ImagePacker = image.createImagePacker();
        buf = await packer.packing(out.pixelMap, { format: cfg.outFormat, quality: 95 });
        try {
          packer.release();
        } catch (e) {
          hilog.warn(DOMAIN, TAG, 'packer release skipped');
        }
      } catch (e) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_WRITE, reason: '缓存编码失败'
        });
        this.releasePx(out.pixelMap);
        continue;
      }
      this.releasePx(out.pixelMap);
      if (buf === undefined || buf.byteLength <= 0) {
        batchSummaryAdd(sum, { name: name, status: BSR_FAIL_WRITE, reason: '缓存编码为空' });
        continue;
      }

      // **容量闸门**：写入前先腾空间（2GB 上限 + 从旧到新释放）
      const entries: Array<BatchCacheEntry> = this.toEntries(cacheList);
      const plan = batchEvictPlanOf(entries, buf.byteLength, BATCH_SR_CACHE_CAP_BYTES, cachePath);
      for (let k: number = 0; k < plan.evict.length; k++) {
        const victim: string = plan.evict[k];
        const vBytes: number = sizeOf(victim);
        if (deleteQuietly(victim)) {
          deleteQuietly(stampPathOf(victim));
          if (vBytes > 0) {
            evictedBytes += vBytes;
            cacheTotal -= vBytes;
          }
          evictedCount++;
          // 从运行时清单里摘掉，避免后续重复统计
          for (let m: number = 0; m < cacheList.length; m++) {
            if (cacheList[m].path === victim) {
              cacheList.splice(m, 1);
              break;
            }
          }
        }
      }
      if (plan.stillOver) {
        // 腾完还装不下（单文件就比上限大）→ 放弃写入，保证"低于上限"这条硬约束
        capRejected++;
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_CAP, reason: batchStatusTextOf(BSR_FAIL_CAP)
        });
        hilog.warn(DOMAIN, TAG, 'cap rejected %{public}s need=%{public}d', name, buf.byteLength);
        continue;
      }

      // 写缓存（**独立后缀，绝不覆盖原图**；写前再校验一次）
      if (cachePath === srcPath || cacheName.indexOf(cfg.cacheSuffix) < 0) {
        batchSummaryAdd(sum, {
          name: name, status: BSR_FAIL_WRITE, reason: '缓存名非法（拒绝覆盖原图）'
        });
        continue;
      }
      let wrote: boolean = false;
      try {
        const f = fs.openSync(cachePath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
        fs.writeSync(f.fd, buf);
        fs.closeSync(f.fd);
        wrote = true;
      } catch (e) {
        const err: BusinessError = e as BusinessError;
        hilog.warn(DOMAIN, TAG, 'write cache failed %{public}s code=%{public}d',
          cacheName, err !== undefined ? (err.code | 0) : -1);
      }
      if (!wrote) {
        batchSummaryAdd(sum, { name: name, status: BSR_FAIL_WRITE, reason: batchStatusTextOf(BSR_FAIL_WRITE) });
        continue;
      }
      // 旁注指纹（命中判断的依据）
      const stamp: string = cacheStampOf(srcBytes, srcMtime);
      writeTextTo(stampPathOf(cachePath), stamp);

      // 计入运行时清单（后续淘汰候选）
      const written: number = sizeOf(cachePath);
      if (written > 0) {
        cacheList.push({ path: cachePath, name: cacheName, bytes: written, atMs: Date.now() });
        cacheTotal += written;
      }
      batchSummaryAdd(sum, { name: name, status: BSR_OK, reason: '' });
      hilog.info(DOMAIN, TAG, 'sr ok %{public}s -> %{public}s cost=%{public}dms',
        name, cacheName, Date.now() - t0);
    }

    hilog.info(DOMAIN, TAG, 'batch done %{public}s: %{public}s cache=%{public}d evicted=%{public}d',
      dirPath, batchSummaryTextOf(sum), cacheTotal, evictedCount);
    return {
      status: sum,
      cacheBytes: cacheTotal,
      evictedCount: evictedCount,
      evictedBytes: evictedBytes,
      capRejected: capRejected
    };
  }

  /** 扫描目录里已有的缓存文件（名字带 suffix 且是图片）。 */
  private scanCaches(dirPath: string, names: Array<string>, cfg: BatchSrConfig): Array<CacheOnDisk> {
    const out: Array<CacheOnDisk> = [];
    for (let i: number = 0; i < names.length; i++) {
      const name: string = names[i];
      const v: number = batchScanVerdictOf(name, 1, cfg);
      if (v !== BSR_SCAN_IS_CACHE) {
        continue;
      }
      const p: string = dirPath + '/' + name;
      const b: number = sizeOf(p);
      if (b <= 0) {
        continue;
      }
      // 访问时间取旁注文件（命中时会被刷新）的 mtime；没有旁注就退回缓存自身 mtime
      const sp: string = stampPathOf(p);
      const at: number = sizeOf(sp) >= 0 ? mtimeOf(sp) : mtimeOf(p);
      out.push({ path: p, name: name, bytes: b, atMs: at > 0 ? at : mtimeOf(p) });
    }
    return out;
  }

  private toEntries(list: Array<CacheOnDisk>): Array<BatchCacheEntry> {
    const out: Array<BatchCacheEntry> = [];
    for (let i: number = 0; i < list.length; i++) {
      out.push({ key: list[i].path, bytes: list[i].bytes, atMs: list[i].atMs });
    }
    return out;
  }

  /** 解码 → 超分。**只在这里碰模型**，异常全部收敛成 SuperResOutcome。 */
  private async enhanceFile(path: string, timeoutMs: number): Promise<SuperResOutcome> {
    let src: image.ImageSource | undefined = undefined;
    let px: image.PixelMap | undefined = undefined;
    try {
      src = image.createImageSource(path);
      // ★★★ 第二百五十七轮：**必须解码到显示档位，不能喂原图全尺寸**。
      //
      //  实机症状：进入目录后批量 5 张全部失败，而同一张在界面上单张超分成功。
      //  根因就在这里 —— 单张路径用 decodePx(uri, viewEdge) 解码到**显示档位**
      //  （如 1440 长边），而这里 `createPixelMap()` 不带参数，解的是**原图全尺寸**
      //  （4000×6000 ≈ 96MB RGBA）。把这个尺寸喂给 Core Vision Kit：
      //    · 输入缓冲远超模型预期 → 直接失败；
      //    · 即使不失败，推理耗时会从 ~1s 涨到十几秒。
      //  改用**目标解码尺寸**：长边取 BATCH_SR_DECODE_EDGE，超分后仍是 2× 左右，
      //  产物够大且内存可控，与单张路径的输入量级保持一致。
      const opts: image.DecodingOptions = {
        desiredSize: {
          width: BATCH_SR_DECODE_EDGE,
          height: BATCH_SR_DECODE_EDGE
        }
      };
      px = await src.createPixelMap(opts);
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
    const out: SuperResOutcome = await this.sr.enhance(px, timeoutMs);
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
