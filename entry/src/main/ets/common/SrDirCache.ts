/**
 * common/SrDirCache.ts — 第二百四十二轮：**目录级超分缓存的判定规则（纯函数）**
 *
 * 需求：
 *   · 进入 / 浏览目录时，自动识别其中所有可超分图片，逐张生成并缓存；
 *   · 再次访问同一张 → 优先用缓存；
 *   · 离开该目录 / 切换目录上下文 → **清掉该目录对应的缓存**，避免残留占用；
 *   · 处理生成失败、重复触发、并发访问；
 *   · 明确缓存命中 / 失效 / 清理规则。
 *
 * 本模块只做判定，零 SDK / 零 IO / 零全局状态，方便静态契约测试直接跑。
 */

/** 目录标识：用于把缓存条目归属到某个目录。
 *  空串 = 无目录上下文（图片列表态 / 恢复单张态），此时不做目录级清理。 */
export const SR_DIR_NONE: string = '';

/** 带斜杠的父目录（去掉尾斜杠后取最后一个 '/' 之前的部分）。 */
function parentOfDir(dir: string): string {
  let d: string = dir;
  while (d.length > 1 && (d.charAt(d.length - 1) === '/' || d.charAt(d.length - 1) === '\\')) {
    d = d.substring(0, d.length - 1);
  }
  let cut: number = -1;
  for (let i: number = d.length - 1; i >= 0; i--) {
    const c: string = d.charAt(i);
    if (c === '/' || c === '\\') {
      cut = i;
      break;
    }
  }
  if (cut < 0) {
    return SR_DIR_NONE;
  }
  if (cut === 0) {
    return d.charAt(0);              // 卷根 '/' 或 'C:'
  }
  return d.substring(0, cut);
}

/**
 * 目录切换时，**要不要清掉当前目录的缓存**。
 *
 * 规则（也是"失效"的定义）：
 *   · 新旧目录相同 → 不清（同目录重扫 / 保位刷新，缓存继续有效）；
 *   · 旧目录为空（本来就没有目录上下文）→ 不清（没有归属可清）；
 *   · 新目录为空（退回图片列表态 / 恢复单张）→ **清**（上下文已经离开目录）；
 *   · 其它（A 目录 → B 目录）→ **清 A 的**（只清旧的，B 的另算）；
 *   · 新目录是旧目录的**父目录或子目录** → 仍然清（层级变化属于"离开"，
 *     避免一次上/下移就让整批产物继续挂着 —— 这也是用户明确要求的行为）。
 *
 * @returns true = 清掉 oldDir 名下的缓存
 */
export function srDirEvictOf(oldDir: string, newDir: string): boolean {
  if (oldDir.length === 0) {
    return false;                    // 没有旧上下文，无物可清
  }
  if (oldDir === newDir) {
    return false;                    // 同一目录：保留（重扫 / 刷新）
  }
  return true;                       // 换目录 / 退回列表 / 上下移动都算离开
}

/**
 * 某个缓存条目是否属于该目录（清理时的筛选判据）。
 * 归属在做 srCachePut 时写入，比较用**全等**（同一目录的 uri 前缀必然一致）。
 */
export function srCacheBelongsTo(entryDir: string, dir: string): boolean {
  if (dir.length === 0) {
    return false;                    // 无目录上下文 → 不做目录级清理
  }
  return entryDir === dir;
}

/** 预跑队列里的一条是否还需要处理（去重 / 已缓存 / 已判否 都跳过）。 */
export function srQueueWantedOf(uri: string, cached: boolean, skipped: boolean,
  inFlight: boolean): boolean {
  if (uri.length === 0) {
    return false;
  }
  if (cached) {
    return false;                    // ① 缓存命中：不重复生成
  }
  if (skipped) {
    return false;                    // ② 判据已否决 / 上次失败：不反复重试
  }
  if (inFlight) {
    return false;                    // ③ 并发：这张正在跑，别插队
  }
  return true;
}

/** 预跑队列该不该启动（三个前置条件缺一不可）。 */
export function srQueueStartableOf(srMode: boolean, ioAllowed: boolean,
  alreadyStarted: boolean, pendingCount: number): boolean {
  if (!srMode || !ioAllowed || alreadyStarted) {
    return false;
  }
  return pendingCount > 0;
}

/** 当前目录里自动预跑的**上限**。
 *
 *  第二百四十三轮：用户明确要求「全部自动跑」⇒ 改为 **0 = 不限制**（整目录都跑）。
 *  保留这个常量而不是删掉，有两个原因：
 *    · 想恢复"只跑前 N 张"时，把数字改回去即可，不用再改三处调用点；
 *    · 调用点统一用 srAutoRunLimitOf() 取值，0 与正数的语义集中在一处，不各写各的。
 *
 *  ⚠️ 不限量时的成本是真金白银的：每张 1~3 秒 NPU + 最多 36MB 缓存。
 *     所以 pumpSrQueue 的「逐张让出主线程」和 srCachePut 的 LRU(256MB) 必须保留 ——
 *     前者保证不卡 UI，后者保证内存不会无限涨（超预算的旧产物按 LRU 淘汰）。
 */
export const SR_DIR_AUTORUN_MAX: number = 0;

/** 把「0 = 不限」翻译成可比较的计数上限（Infinity）。 */
export function srAutoRunLimitOf(): number {
  return SR_DIR_AUTORUN_MAX > 0 ? SR_DIR_AUTORUN_MAX : Number.POSITIVE_INFINITY;
}

/**
 * 生成失败的处理：**记入 skip 集合，不重试**。
 *   · 服务不可用（模型缺失 / 初始化失败）→ 已经没有重试价值；
 *   · 单张解码失败 → 重试也是同样结果；
 *   · 超时 → 可能是偶发，但队列里反复重试会无限占用，交给用户手动点击重跑。
 *  返回 true 表示"应该记入 skip，别再排它"。
 */
export function srShouldSkipAfterFail(reason: string): boolean {
  if (reason.length === 0) {
    return false;                    // 成功
  }
  if (reason === 'timeout') {
    return true;                     // 队列内不重试，用户可手动重点
  }
  return true;                       // 其余失败一律记 skip
}
