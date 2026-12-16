/**
 * services/SuperResolutionService.ts — 第九十九轮：Core Vision Kit 图像超分的能力封装
 *
 * 职责边界（**刻意收得很窄**）：
 *   · 只管「把 Core Vision Kit 的 ImageSRAnalyzer 用起来」：懒初始化 / 复用 / 超时 / 释放；
 *   · 不含任何业务判据（要不要超分、超到多大 → `common/SuperResPlan.ts`）；
 *   · 不含任何 UI / 状态（结果交给 Index 决定要不要上屏）；
 *   · **永不抛异常**：初始化失败、服务异常、超时，一律返回 undefined 让调用方降级。
 *
 * 官方能力：Core Vision Kit · 图像超分
 *   指南：https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/core-vision-image-super-resolution
 *   声明：SDK 26.0.0 `@hms.ai.vision.imageSuperResolution.d.ts`
 *     `ImageSRAnalyzer.create(): Promise<ImageSRAnalyzer>`
 *     `process(request: visionBase.Request): Promise<ISPResponse>`（`ISPResponse.pixelMap` 是产物）
 *     `destroy(): Promise<void>`；错误码 `1018700001` = 服务异常。
 *
 * 几个容易踩的点，写在这里免得后人重踩：
 *   ① `ImageSRAnalyzer` 的构造函数是 private，只能 `create()`；`create()` 会拉起模型 / 服务，
 *      属于**重操作**，所以只在真正需要超分时才初始化（懒加载），且全局复用同一个实例。
 *   ② `process()` 的入参 `visionBase.Request` 要用**对象字面量**构造：
 *        const req: visionBase.Request = { inputData: { pixelMap: src } };
 *      ⚠️ 第二百二十三轮更正：**不要 `new visionBase.Request()`**。
 *      SDK 里它是 `declare namespace visionBase { class Request {...} }` —— 纯类型声明，
 *      运行时没有真实构造函数，`new` 会**同步抛异常**（实机表现：`FAIL bad-request cost=0ms`）。
 *      这条以前写反了（原文写"必须类实例、不能传字面量"），害得排查绕了很多轮。
 *   ③ 超分是异步推理，可能几秒不返回。需求要求「处理超时降级」，所以这里用超时竞速：
 *      超时先返回 undefined（画面用原图，绝不卡住），**迟到的结果必须 release**，否则泄漏。
 *   ④ 初始化失败会在 `unavailableUntil` 内直接短路（不再重试），避免每次切图都去拉一次
 *      不存在的服务；冷却结束后允许再试（服务可能只是临时不可用）。
 */

import { image } from '@kit.ImageKit';
import { imageSuperResolution, visionBase } from '@kit.CoreVisionKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { fileIo as fs } from '@kit.CoreFileKit';

const DOMAIN: number = 0x1E01;
const TAG: string = 'PikanSR';

/** 初始化失败后的冷却时间：这段时间内不再尝试（服务可能临时不可用，但不必每张图都试）。 */
const SR_INIT_COOLDOWN_MS: number = 60000;
/** 第二百三十五轮：**推理阶段**服务异常的冷却时间（比初始化失败更长）。
 *
 *  实机 1018700001 = 本机没有超分模型（库在、模型不在）。这种缺失是**持久**的，
 *  不是"服务临时被回收"，重试一万次也不会好。原来每次点都要白等 SR_TIMEOUT_MS，
 *  用户体感就是"点了卡两秒然后告诉你失败"。
 *  这里给 10 分钟冷却：第一次如实报错，之后直接快速失败并复用同一句说明。 */
const SR_SERVICE_FAULT_COOLDOWN_MS: number = 600000;

/** ★★★ 第二百三十九轮：**产物落盘诊断开关**（默认关）。
 *
 *  排查「超分后随机出现正方形黑块」用：打开后每次成功产出一张 PNG 存到应用沙箱，
 *  直接看黑块**在不在产物像素里**：在 → 问题在超分服务（或我们的降采样）；
 *  不在 → 问题在显示层（Image 组件 / 缩放 / 解码）。
 *  取值：'' = 关闭；其它任意串 = 打开（值用作文件名前缀）。
 *  ⚠️ 只用于排查，长期开启会持续占盘（每张 ~10MB PNG）。 */
const SR_DUMP_PRODUCT: string = '';

/** 把 PixelMap 打包成 PNG 写到沙箱（失败只记日志，绝不影响主流程）。 */
export async function dumpProductPngForDiag(px: image.PixelMap, tag: string): Promise<void> {
  if (SR_DUMP_PRODUCT.length === 0 || px === undefined) {
    return;
  }
  try {
    const packer: image.ImagePacker = image.createImagePacker();
    const buf: ArrayBuffer = await packer.packing(px, { format: 'image/png', quality: 100 });
    const dir: string = getContext().filesDir;
    const path: string = dir + '/' + SR_DUMP_PRODUCT + '_' + tag + '_' + Date.now() + '.png';
    const f = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    fs.writeSync(f.fd, buf);
    fs.closeSync(f.fd);
    try {
      packer.release();
    } catch (e) {
      // ignore
    }
    hilog.info(DOMAIN, TAG, 'sr product dumped: %{public}s', path);
  } catch (e) {
    hilog.warn(DOMAIN, TAG, 'sr product dump failed');
  }
}

/** 一次超分调用的结果（把「有没有拿到 / 为什么没拿到」都带出来，便于调用方记日志）。 */
export interface SuperResOutcome {
  /** 成功时的产物；失败 / 超时 / 不可用时为 undefined。 */
  pixelMap: image.PixelMap | undefined;
  /** 失败原因（成功为空串）。 */
  reason: string;
  /** 调用耗时（ms，含排队与初始化）。 */
  elapsedMs: number;
}

/**
 * 第二百三十五轮：**把 Core Vision Kit 的错误码翻译成用户能看懂的中文**。
 *
 * 实机现象：点「可超分」后状态栏只有一句 `超分失败：error:1018700001` ——
 * 对用户来说这等于什么都没说。
 *
 * 该错误码在 SDK 里的定义只有一句 `1018700001 - Service exception`，没有细分原因。
 * 结合本机实际排查（2026-12-09）：
 *   · `/system/lib64/libai_image_super_resolution_innerapi.z.so` **存在**（库有）；
 *   · `/system/etc/ai/ai_engine/` 下**只有 engine.json（4 个云端 URL），没有任何超分模型文件**；
 *   · 于是 create() 能过、process() 推理时找不到模型 ⇒ 抛 1018700001。
 * 也就是说：**通用 OpenHarmony 镜像不带这个模型**，属环境限制而非代码缺陷。
 *
 * 这里按"用户能采取什么行动"分类给文案，而不是复述错误码。
 */
export function superResErrorHintOf(reason: string): string {
  if (reason === 'timeout') {
    return '超分超时（服务无响应），已用原图显示';
  }
  if (reason === 'unavailable') {
    return '超分服务不可用（本机可能未内置超分模型）';
  }
  if (reason === 'empty-result') {
    return '超分服务没有返回图像';
  }
  if (reason === 'no-src') {
    return '没有可处理的图像';
  }
  if (reason === 'bad-request') {
    return '超分请求构造失败';
  }
  if (reason.indexOf('error:1018700001') >= 0) {
    return '超分服务异常（1018700001）· 本机未内置超分模型，该功能在此设备不可用';
  }
  if (reason.indexOf('error:') === 0) {
    return '超分推理失败（' + reason.slice(6) + '）';
  }
  return '超分失败（' + reason + '）';
}

export class SuperResolutionService {
  private analyzer: imageSuperResolution.ImageSRAnalyzer | undefined = undefined;
  /** 初始化中的那次 Promise：并发调用共享同一次 create()，不会拉起重多个实例。 */
  private initing: Promise<boolean> | undefined = undefined;
  /** 能力不可用（初始化失败）的冷却截止时刻；0 = 从没失败过。 */
  private unavailableUntil: number = 0;
  /** 第二百一十九轮：最近一次初始化失败的描述（code + message），供诊断串显示。
   *  空串 = 从没失败过。 */
  private lastInitError: string = '';
  /** ★★★ 第二百九十轮：**推理单飞**（进程级）。
   *  实机症状：超分后的预览仍然出现方块伪影（tile 内容是另一个区域），且位置随机。
   *  根因：`enhance()` 的超时闸门到点就 resolve(undefined)，但底层的
   *        `analyzer.process(req)` **仍在飞**；调用方拿到 timeout 后 300/600ms
   *        就会发起下一次 enhance ⇒ 两路 process 并发跑在一个 ImageSRAnalyzer 上
   *        ⇒ SDK 内部分块 (tile) 缓冲被交叉 ⇒ 输出里出现「别人的一块」。
   *  修：记 procRunning；上一次 process 未真正 settle（resolve/reject）之前，
   *      新的 enhance 先排队等它。等的时候也会遵守调用方的预算。 */
  private procRunning: boolean = false;
  private procWaiters: Array<() => void> = [];

  /** 等上一次 analyzer.process 真正结束（resolve / reject）。 */
  private waitForProcessIdle(): Promise<void> {
    if (!this.procRunning) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve: () => void): void => {
      this.procWaiters.push(resolve);
    });
  }

  /** process 已 settle：放行排队中的下一路 enhance（若有）。 */
  private notifyProcessIdle(): void {
    this.procRunning = false;
    const ws: Array<() => void> = this.procWaiters;
    this.procWaiters = [];
    for (let i: number = 0; i < ws.length; i++) {
      try {
        ws[i]();
      } catch (e) {
        // ignore
      }
    }
  }

  /** 最近一次初始化失败原因（诊断用；成功过则为空串）。 */
  initErrorReason(): string {
    return this.lastInitError;
  }

  /** 是否已经在一次失败冷却里（只读给调用方做日志 / 跳过的快速判断）。 */
  available(): boolean {
    if (Date.now() < this.unavailableUntil) {
      return false;
    }
    return true;
  }

  /** 懒初始化：成功返回 true；任何异常都收敛成 false，并进入冷却。 */
  async ensureReady(): Promise<boolean> {
    if (this.analyzer !== undefined) {
      return true;
    }
    if (!this.available()) {
      return false;
    }
    if (this.initing !== undefined) {
      return this.initing;                 // 并发：等同一次初始化结果
    }
    this.initing = this.doInit();
    const ok: boolean = await this.initing;
    this.initing = undefined;
    return ok;
  }

  private async doInit(): Promise<boolean> {
    try {
      this.analyzer = await imageSuperResolution.ImageSRAnalyzer.create();
      this.unavailableUntil = 0;
      this.lastInitError = '';
      hilog.info(DOMAIN, TAG, 'sr init ok');
      return true;
    } catch (e) {
      const err: BusinessError = e as BusinessError;
      this.analyzer = undefined;
      this.unavailableUntil = Date.now() + SR_INIT_COOLDOWN_MS;
      // 第二百一十九轮：把错误码也留给上层，让诊断串能直接看到「为什么不可用」。
      this.lastInitError = 'init:' + (err !== undefined ? (err.code | 0) : -1) +
        (err !== undefined && err.message !== undefined ? '(' + err.message + ')' : '');
      hilog.warn(DOMAIN, TAG, 'sr init failed code=%{public}d msg=%{public}s',
        err !== undefined ? (err.code | 0) : -1,
        err !== undefined && err.message !== undefined ? err.message : '');
      return false;
    }
  }

  /**
   * 对一张图做超分。
   *
   * @param src 输入像素图（**不转移所有权**：只作为推理输入，调用方继续持有它）
   * @param timeoutMs 超时上限；到点立刻返回 undefined，迟到的产物会被 release
   *
   * 返回的 `pixelMap` 所有权**归调用方**（需要 release）。
   */
  async enhance(src: image.PixelMap | undefined, timeoutMs: number): Promise<SuperResOutcome> {
    const started: number = Date.now();
    const fail = (reason: string): SuperResOutcome => {
      return { pixelMap: undefined, reason: reason, elapsedMs: Date.now() - started };
    };
    if (src === undefined) {
      return fail('no-src');
    }
    if (!(await this.ensureReady())) {
      return fail('unavailable');
    }
    const analyzer: imageSuperResolution.ImageSRAnalyzer | undefined = this.analyzer;
    if (analyzer === undefined) {
      return fail('unavailable');
    }
    const budget: number = (timeoutMs > 0) ? Math.round(timeoutMs) : 1;

    // ★★★ 第二百二十三轮：**用对象字面量构造请求体，不要 `new visionBase.Request()`**。
    //
    //  实机 R222 诊断：`FAIL bad-request cost=0ms` —— 0ms 说明是**同步抛异常**，
    //  连推理都没进。位置就在这一行。
    //
    //  查 SDK 声明（sdk/default/hms/ets/api/@hms.ai.vision.visionBase.d.ts）：
    //      declare namespace visionBase {
    //        class Request { inputData: InputData; scene?: SceneMode; requestId?: string; }
    //      }
    //  这是 `declare namespace` 里的**纯类型声明**，运行时没有真实构造函数，
    //  `new` 一个只有声明的 class 在 ArkTS 里会直接抛错。
    //  （对比 ImageSRAnalyzer：它给的是 `static create()` 工厂，同样说明不该 new。）
    //
    //  Request 的字段全是可选 / 简单赋值，因此用**对象字面量**满足类型即可。
    const req: visionBase.Request = { inputData: { pixelMap: src } };

    // 第二百九十轮：**等上一次 process 真正收口**（哪怕调用方已因超时返回过）。
    //  等待期间也看预算：等超了就快速失败，不让界面干等。
    if (this.procRunning) {
      await this.waitForProcessIdle();
    }
    if (Date.now() - started >= budget) {
      return fail('busy');
    }
    this.procRunning = true;

    return new Promise<SuperResOutcome>((resolve: (v: SuperResOutcome) => void): void => {
      let done: boolean = false;
      const finish = (out: image.PixelMap | undefined, reason: string): void => {
        if (done) {
          // 超时后才回来的产物：这里必须释放，否则每次超时都漏一张大图
          this.releaseQuietly(out);
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve({ pixelMap: out, reason: reason, elapsedMs: Date.now() - started });
      };
      // 超时闸门：到点就认降级，画面立刻用原图渲染，绝不等待推理
      const timer: number = setTimeout((): void => {
        if (done) {
          return;
        }
        done = true;
        hilog.warn(DOMAIN, TAG, 'sr timeout after %{public}dms', budget);
        resolve({ pixelMap: undefined, reason: 'timeout', elapsedMs: Date.now() - started });
      }, budget);

      analyzer.process(req).then((resp: imageSuperResolution.ISPResponse): void => {
        this.notifyProcessIdle();
        const px: image.PixelMap | undefined = resp !== undefined ? resp.pixelMap : undefined;
        finish(px, px === undefined ? 'empty-result' : '');
      }).catch((e: BusinessError): void => {
        this.notifyProcessIdle();
        const code: number = e !== undefined ? (e.code | 0) : -1;
        hilog.warn(DOMAIN, TAG, 'sr process failed code=%{public}d', code);
        // 第二百三十五轮：**服务异常也进冷却**。
        //  原注释认为"服务异常多数是临时的（模型被回收 / 并发受限）"，但实机证明
        //  1018700001 在本机是**模型缺失**这种持久故障：每次点都白等一轮推理再失败。
        //  给一段长冷却，让后续点击快速失败并复用同一句说明，不反复消耗用户等待。
        //  （冷却结束仍会再试一次 —— 万一系统后续补装了模型 / 服务恢复了，功能自动活过来。）
        this.unavailableUntil = Date.now() + SR_SERVICE_FAULT_COOLDOWN_MS;
        this.lastInitError = 'process:' + code;
        finish(undefined, 'error:' + code);
      });
    });
  }

  private releaseQuietly(px: image.PixelMap | undefined): void {
    if (px === undefined) {
      return;
    }
    try {
      px.release();
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'sr release skipped');
    }
  }

  /** 页面销毁时调用：释放推理服务（失败只记日志，不抛）。 */
  async destroy(): Promise<void> {
    const a: imageSuperResolution.ImageSRAnalyzer | undefined = this.analyzer;
    this.analyzer = undefined;
    if (a === undefined) {
      return;
    }
    try {
      await a.destroy();
      hilog.info(DOMAIN, TAG, 'sr destroyed');
    } catch (e) {
      hilog.warn(DOMAIN, TAG, 'sr destroy failed');
    }
  }
}
