/**
 * 左栏目录计数扫描「快且稳定跑完」回归 —— 2026-12-22 R314。
 *
 *   node --experimental-strip-types tests/dir-count-scan.test.mjs
 *
 * 覆盖：候选裁剪 / 并发 worker / 领取与完成 / 幂等结算 / 公平轮转 / 超时重试时刻 ·
 *      并发 vs 串行耗时对照 · 端到端离散事件模拟（旧实现中途停止 vs 新实现稳定扫完）·
 *      计数准确性（空目录 / 嵌套不递归 / 超时失败下一心跳重试）·
 *      Index 源码契约（加法式接线 / 不打断在途批次 / 既有 R64·R311·R313 链逐字保留）。
 */

import { readFileSync } from 'node:fs';
import {
  DCS_CAND_MAX, DCS_PARALLEL, DCS_BATCH_MAX, DCS_CLAIM_END,
  dcsCandOf, dcsWorkerCountOf, dcsClaimOf, dcsDoneOf, dcsSettledOf,
  dcsSettleOf, dcsRotateOf, dcsNextCursorOf, dcsPickOf, dcsRetryAtOf,
  dcsParallelCostOf, dcsSerialCostOf
} from '../entry/src/main/ets/common/DirCountScan.ts';
import {
  DC_PENDING, DC_OK, DC_EMPTY, DC_FAIL, DC_TTL_DEFAULT_MS, DC_SCAN_PER_TICK,
  DC_SCAN_TIMEOUT_MS, DC_TICK_CAP_MS, DC_IDLE_MS, DC_AUTO_SCAN_MAX_MS,
  DC_INPUT_MARK_MIN_MS,
  dcNeedRescanOf, dcCountOf, dcStateOf, dcLabelOf, dcExpiredOf,
  dcIdleOf, dcAutoScanDueOf, dcScanGateOpenOf
} from '../entry/src/main/ets/common/DirCount.ts';

let passed = 0;
let failed = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}  ->  ${JSON.stringify(actual)}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const IDX = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const DCS = readFileSync(new URL('../entry/src/main/ets/common/DirCountScan.ts', import.meta.url), 'utf8');
const DCS_CODE = stripComments(DCS);
const TTL = DC_TTL_DEFAULT_MS;
const TICK = DC_TICK_CAP_MS;

console.log('--- ① 常量 / 候选裁剪 / worker 与领取 ---');
{
  check('R314 三个调度常量：候选上限 4 / 并发 worker 2 / 预算与 R64 同源 8',
    DCS_CAND_MAX === 4 && DCS_PARALLEL === 2 && DCS_BATCH_MAX === 8 &&
    DCS_BATCH_MAX === DC_SCAN_PER_TICK && DC_SCAN_PER_TICK === 8 &&
    DC_SCAN_TIMEOUT_MS === 4000 && DCS_CLAIM_END === -1, true);
  check('候选裁剪只留前 3 个写法，且不改入参',
    dcsCandOf(['raw', 'dec', 'path', 'uri', 'real', 'hier'], DCS_CAND_MAX).join('|') === 'raw|dec|path|uri' &&
    dcsCandOf(['raw', 'dec', 'path', 'uri'], 2).join('|') === 'raw|dec', true);
  check('cap 脏值 / 空表 / 越界一律回默认上限或空表',
    dcsCandOf(['a', 'b', 'c', 'd', 'e'], 0).length === 4 &&
    dcsCandOf(['a', 'b', 'c', 'd', 'e'], NaN).length === 4 &&
    dcsCandOf(['a', 'b', 'c', 'd', 'e'], -5).length === 4 &&
    dcsCandOf([], 3).length === 0 &&
    dcsCandOf(['a', 'b'], 999).length === 2, true);
  check('worker 数 = min(目标数, 并发上限)，空批次为 0',
    dcsWorkerCountOf(8, DCS_PARALLEL) === 2 && dcsWorkerCountOf(1, DCS_PARALLEL) === 1 &&
    dcsWorkerCountOf(0, DCS_PARALLEL) === 0 && dcsWorkerCountOf(8, 0) === 2, true);
  check('共享游标领取：依次 0..2，领完返回 -1',
    [dcsClaimOf(0, 3), dcsClaimOf(1, 3), dcsClaimOf(2, 3), dcsClaimOf(3, 3)].join(',') === '0,1,2,-1' &&
    dcsClaimOf(-3, 3) === 0 && dcsClaimOf(0, 0) === -1, true);
  check('整批完成判据：done >= total 且 total > 0',
    dcsDoneOf(3, 3) && !dcsDoneOf(2, 3) && !dcsDoneOf(3, 0) && dcsDoneOf(9, 3), true);
}

console.log('--- ② 幂等结算 / 公平轮转 / 超时重试时刻 ---');
{
  let l = [];
  l = dcsSettleOf(l, 'p');
  const l2 = dcsSettleOf(l, 'p');
  check('幂等结算：同一 uri 只登记一次，重复登记返回原引用',
    l.length === 1 && l2 === l && dcsSettledOf(l, 'p') && !dcsSettledOf(l, 'q'), true);
  check('重复登记不产生第二个条目，新 uri 正常追加',
    dcsSettleOf(l, 'q').length === 2 && dcsSettleOf(l, 'q')[1] === 'q' &&
    dcsSettleOf(l, '').length === 1, true);
  check('轮转：cursor=2 从 c 起，且入参不被改动',
    dcsRotateOf(['a', 'b', 'c', 'd'], 2).join('') === 'cdab' &&
    dcsRotateOf(['a', 'b', 'c', 'd'], 6).join('') === 'cdab' &&
    dcsRotateOf([], 3).length === 0, true);
  check('游标推进按待扫规模取模，空表回 0',
    dcsNextCursorOf(3, 4) === 3 && dcsNextCursorOf(4, 4) === 0 &&
    dcsNextCursorOf(11, 4) === 3 && dcsNextCursorOf(9, 0) === 0, true);
  check('dcsPickOf 按游标轮转取预算个（复核优先在 Index 里另行补齐）',
    dcsPickOf(['a', 'b', 'c', 'd'], 2, 0).join('') === 'ab' &&
    dcsPickOf(['a', 'b', 'c', 'd'], 2, 2).join('') === 'cd' &&
    dcsPickOf(['a', 'b', 'c', 'd'], 8, 1).length === 4 &&
    dcsPickOf(['a', 'b', 'c', 'd'], 0, 0).length === 4, true);
  const at = dcsRetryAtOf(1000000, TTL, TICK);
  check('超时失败 at：下一心跳恰好过期，不会把「失败」挂满 5 分钟 TTL',
    at > 0 && !dcExpiredOf(at, 1000000, TTL) &&
    dcExpiredOf(at, 1000000 + TICK, TTL) &&
    dcsRetryAtOf(0, TTL, TICK) === 0 && dcsRetryAtOf(1000000, 0, TICK) === 0, true);
  check('FAIL 态按该 at 在下一心跳重扫，而权威 OK 值不受影响',
    dcNeedRescanOf({ state: DC_FAIL, count: 0, images: 0, at: at }, 1000000 + TICK, TTL) === true &&
    dcNeedRescanOf({ state: DC_OK, count: 4, images: 3, at: 1000000 }, 1000000 + TICK, TTL) === false, true);
}

console.log('--- ③ 并发候选 vs 串行候选耗时（Σ → max）---');
{
  // 一个目录 6 种 URI 写法在 NAS 上的典型耗时（ms），前 4 种为新实现并发发起的写法
  const costs = [400, 900, 1500, 800, 1200, 700];
  const serialOld = dcsSerialCostOf(costs);
  const parallelNew = dcsParallelCostOf(costs.slice(0, DCS_CAND_MAX));
  check('旧实现单目录耗时 = 串行累加 5500ms，超过 4s watchdog',
    serialOld === 5500 && serialOld > DC_SCAN_TIMEOUT_MS, true);
  check('新实现单目录耗时 = 最慢候选 1500ms，远低于 watchdog',
    parallelNew === 1500 && parallelNew < DC_SCAN_TIMEOUT_MS &&
    parallelNew < serialOld / 3, true);
  check('耗时函数对空表 / 脏值稳健',
    dcsParallelCostOf([]) === 0 && dcsSerialCostOf([]) === 0 &&
    dcsParallelCostOf([NaN, -1, 800]) === 800, true);
}

console.log('--- ④ 端到端离散事件模拟：旧实现中途停止 vs 新实现稳定扫完 ---');
{
  const N = 20;
  const CAND_COSTS = [400, 900, 1500, 800, 1200, 700];
  const WATCHDOG = DC_SCAN_TIMEOUT_MS;
  const HEARTBEAT = TICK;
  const EXPECT = 4;   // 每个目录真实可见条目数（空目录另设）

  function simulate(mode) {
    const isNew = mode === 'new';
    const cands = isNew ? DCS_CAND_MAX : 6;
    const budget = isNew ? DC_SCAN_PER_TICK : 2;
    const workers = isNew ? DCS_PARALLEL : 1;
    const cache = new Map();       // uri -> DirCountEntry
    const events = [];
    let token = 0, busy = false, cursor = 0, listCalls = 0, interrupts = 0;
    let elapsed = 0;
    const push = (e) => { events.push(e); };
    for (let k = 0; k < 80; k++) { push({ t: k * HEARTBEAT, type: 'tick' }); }
    // 回前台 / 自动重扫 / mtime 变化：每 6 秒一次 invalidateDirCounts()
    for (let k = 1; k <= 20; k++) { push({ t: k * 6000 + 100, type: 'invalidate' }); }
    events.sort((a, b) => a.t - b.t);

    function needs(uri, t) {
      const e = cache.get(uri);
      return e === undefined || dcNeedRescanOf(e, t, TTL);
    }
    function pick(need, t) {
      if (isNew) {
        const out = dcsPickOf(need, budget, cursor);
        cursor = dcsNextCursorOf(cursor + out.length, need.length);
        return out;
      }
      return need.slice(0, budget);   // 旧实现永远从 rows 头部重选
    }
    function runTick(t) {
      if (busy) { return; }
      const need = [];
      for (let i = 0; i < N; i++) {
        const u = 'dir/' + i;
        if (needs(u, t)) { need.push(u); }
      }
      const targets = pick(need, t);
      if (targets.length === 0) { return; }
      const myToken = ++token;
      busy = true;
      const batch = { next: 0, done: 0, settled: [], token: myToken, targets: targets };
      function launch(at) {
        const idx = dcsClaimOf(batch.next, targets.length);
        if (idx === DCS_CLAIM_END) { return; }
        batch.next = idx + 1;
        const uri = targets[idx];
        const cost = isNew ? dcsParallelCostOf(CAND_COSTS.slice(0, cands))
          : dcsSerialCostOf(CAND_COSTS.slice(0, cands));
        listCalls += cands;
        const timedOut = cost > WATCHDOG;
        push({ t: at + Math.min(cost, WATCHDOG), type: 'done', batch: batch,
          uri: uri, timedOut: timedOut, at: at });
      }
      for (let w = 0; w < workers; w++) { launch(t); }
    }
    function onDone(e, t) {
      const b = e.batch;
      if (b.token !== token) { return; }   // 代际号被推进：迟到的整批结果作废
      if (dcsSettledOf(b.settled, e.uri)) { return; }
      b.settled = dcsSettleOf(b.settled, e.uri);
      const count = e.uri === 'dir/7' ? 0 : EXPECT;  // dir/7 是空目录
      const entry = e.timedOut
        ? { state: DC_FAIL, count: 0, images: 0,
            at: isNew ? dcsRetryAtOf(t, TTL, HEARTBEAT) : t }
        : { state: dcStateOf(count, true), count: count, images: count, at: t };
      cache.set(e.uri, entry);
      b.done++;
      if (e.timedOut && !isNew) {
        // 旧 watchdog：推进代际号 + 放闸 + 整批剩余目标作废
        token++;
        busy = false;
        interrupts++;
        return;
      }
      if (dcsDoneOf(b.done, targetsOf(b))) {
        busy = false;
        return;
      }
      launchNext(b, t);
    }
    function targetsOf(b) { return b.targets.length; }
    function launchNext(b, t) {
      const idx = dcsClaimOf(b.next, b.targets.length);
      if (idx === DCS_CLAIM_END) { return; }
      b.next = idx + 1;
      const uri = b.targets[idx];
      const cost = isNew ? dcsParallelCostOf(CAND_COSTS.slice(0, cands))
        : dcsSerialCostOf(CAND_COSTS.slice(0, cands));
      listCalls += cands;
      const timedOut = cost > WATCHDOG;
      push({ t: t + Math.min(cost, WATCHDOG), type: 'done', batch: b,
        uri: uri, timedOut: timedOut, at: t });
    }
    while (events.length > 0) {
      events.sort((a, b) => a.t - b.t);
      const e = events.shift();
      elapsed = Math.max(elapsed, e.t);
      if (e.type === 'tick') { runTick(e.t); }
      else if (e.type === 'invalidate' && !isNew) {
        // 旧 invalidateDirCounts 无条件推进代际号并放闸
        token++;
        busy = false;
        interrupts++;
      } else if (e.type === 'done') { onDone(e, e.t); }
    }
    let ok = 0, empty = 0, fail = 0, pending = 0;
    for (let i = 0; i < N; i++) {
      const e = cache.get('dir/' + i);
      if (e === undefined) { pending++; }
      else if (e.state === DC_OK) { ok++; }
      else if (e.state === DC_EMPTY) { empty++; }
      else { fail++; }
    }
    return { ok: ok, empty: empty, fail: fail, pending: pending,
      interrupts: interrupts, listCalls: listCalls, lastSettle: elapsed,
      labels: [dcLabelOf(DC_OK, EXPECT), dcLabelOf(DC_EMPTY, 0), dcLabelOf(DC_FAIL, 0)] };
  }

  const oldR = simulate('old');
  const newR = simulate('new');
  console.log('     旧实现：', JSON.stringify(oldR));
  console.log('     新实现：', JSON.stringify(newR));
  check('旧实现：watchdog + invalidate 反复打断，整层拿不到任何权威数字（中途停止复现）',
    oldR.interrupts > 0 && oldR.ok === 0 && oldR.empty === 0 &&
    oldR.fail > 0 && oldR.listCalls > newR.listCalls, true);
  check('旧实现每次打断只落地 1 个超时目录，批次剩余目标全被作废',
    oldR.listCalls === oldR.interrupts * CAND_COSTS.length, true);
  check('新实现：零打断、20 个目录全部落地，扫描流程稳定完成',
    newR.interrupts === 0 && newR.pending === 0 && newR.fail === 0 &&
    newR.ok === N - 1 && newR.empty === 1, true);
  check('计数准确：空目录「空」、普通目录「4 项」、嵌套不递归（子目录只算 1 项）',
    newR.labels[0] === '4 项' && newR.labels[1] === '空' &&
    dcCountOf(['子目录', 'a.jpg', 'b.txt', '.hidden', '..', ''], true, 4000) === 3 &&
    dcStateOf(0, true) === DC_EMPTY, true);
  check('新实现单目录 listFile 次数降到 4（旧 6），且总耗时显著缩短',
    newR.listCalls < oldR.listCalls &&
    dcsParallelCostOf(CAND_COSTS.slice(0, DCS_CAND_MAX)) < dcsSerialCostOf(CAND_COSTS), true);
  check('旧实现因串行候选恒超时（5500ms > 4000ms），新实现不超时',
    dcsSerialCostOf(CAND_COSTS) > DC_SCAN_TIMEOUT_MS &&
    dcsParallelCostOf(CAND_COSTS.slice(0, DCS_CAND_MAX)) < DC_SCAN_TIMEOUT_MS, true);

  // 模拟一个「某目录挂住」的场景：新实现超时后下一心跳重试，且批次不中断
  const at = dcsRetryAtOf(1000000, TTL, HEARTBEAT);
  const failEntry = { state: DC_FAIL, count: 0, images: 0, at: at };
  check('挂住目录超时后：展示「失败」但下一心跳即重试，其余目标继续推进',
    dcLabelOf(DC_FAIL, 0) === '失败' &&
    dcNeedRescanOf(failEntry, 1000000 + HEARTBEAT, TTL) === true &&
    dcsDoneOf(2, 8) === false && dcsClaimOf(2, 8) === 2, true);
}

console.log('--- ⑤ R316 自动扫描不被鼠标移动饿死（静默 + 强制放行两级）---');
{
  // ① 纯函数：静默达标立刻扫；否则看距上次扫描时长
  check('dcAutoScanDueOf：静默达标立刻到期，不等强制节拍',
    dcAutoScanDueOf(true, 0, 1000000, DC_AUTO_SCAN_MAX_MS) === true &&
    dcAutoScanDueOf(true, 999999, 1000000, DC_AUTO_SCAN_MAX_MS) === true, true);
  check('dcAutoScanDueOf：不空闲 → 未到忍耐上限不放行，到点强制放行',
    dcAutoScanDueOf(false, 1000000, 1000000 + DC_AUTO_SCAN_MAX_MS - 1, DC_AUTO_SCAN_MAX_MS) === false &&
    dcAutoScanDueOf(false, 1000000, 1000000 + DC_AUTO_SCAN_MAX_MS, DC_AUTO_SCAN_MAX_MS) === true, true);
  check('dcAutoScanDueOf：从未扫过 / 时间脏值 → 到期（宁可扫一次也不锁死）',
    dcAutoScanDueOf(false, 0, 1000000, DC_AUTO_SCAN_MAX_MS) === true &&
    dcAutoScanDueOf(false, 2000000, 1000000, DC_AUTO_SCAN_MAX_MS) === true &&
    dcAutoScanDueOf(false, 1000000, 0, DC_AUTO_SCAN_MAX_MS) === true &&
    dcAutoScanDueOf(false, 1000000, 1000000, 0) === false, true);
  check('dcScanGateOpenOf：七条非空闲闸门任一不满足一律关（与 dcAppIdleOf 同源）',
    dcScanGateOpenOf(false, false, false, false, true, true, true, true) === true &&
    dcScanGateOpenOf(true, false, false, false, true, true, true, true) === false &&
    dcScanGateOpenOf(false, true, false, false, true, true, true, true) === false &&
    dcScanGateOpenOf(false, false, true, false, true, true, true, true) === false &&
    dcScanGateOpenOf(false, false, false, true, true, true, true, true) === false &&
    dcScanGateOpenOf(false, false, false, false, false, true, true, true) === false &&
    dcScanGateOpenOf(false, false, false, false, true, false, true, true) === false &&
    dcScanGateOpenOf(false, false, false, false, true, true, false, true) === false &&
    dcScanGateOpenOf(false, false, false, false, true, true, true, false) === false, true);
  check('R316 常量：强制放行上限 4s，输入打点节流 500ms，两者都比心跳周期（≤3s）可感知',
    DC_AUTO_SCAN_MAX_MS === 4000 && DC_INPUT_MARK_MIN_MS === 500 &&
    DC_INPUT_MARK_MIN_MS < DC_IDLE_MS && DC_SCAN_PER_TICK === 8, true);

  // ② 端到端模拟：鼠标每 200ms 移动一次（markUserActive 节流后仍不断刷新），60 秒内必须扫起来
  const HEARTBEAT = TICK;
  function runSim(withFix) {
    let lastInputAt = 1000;
    let lastScanAt = 0;
    let scans = 0;
    let now = 1000;
    for (let t = 0; t < 60000; t += 100) {
      now += 100;
      if (t % 200 === 0) {
        // 旧实现：每次 Move 都刷新；新实现：按 DC_INPUT_MARK_MIN_MS 节流
        if (!withFix || lastInputAt <= 0 || now - lastInputAt >= DC_INPUT_MARK_MIN_MS) {
          lastInputAt = now;
        }
      }
      if (t % HEARTBEAT === 0) {
        const idle = dcIdleOf(lastInputAt, now, DC_IDLE_MS);
        const gate = dcScanGateOpenOf(false, false, false, false, true, true, true, true);
        if (!gate) { continue; }
        const due = withFix
          ? dcAutoScanDueOf(idle, lastScanAt, now, DC_AUTO_SCAN_MAX_MS)
          : idle;                      // 旧实现：唯一放行条件 = 静默达标
        if (due) {
          scans++;
          lastScanAt = now;
        }
      }
    }
    return scans;
  }
  check('旧实现：鼠标一直在动 ⇒ 60 秒内 0 次放行（实机「没有自动扫描」的复现）',
    runSim(false) === 0, true);
  check('新实现：同样鼠标一直在动 ⇒ 自动扫描照常放行（≥ 10 次 / 60 秒）',
    runSim(true) >= 10, true);
}

console.log('--- ⑥ Index 源码契约（加法式接线 / 不打断在途批次 / 既有链保留）---');
{
  check('R314 真值源接入：import + 候选裁剪 + 并发发起 + 成功标志判空目录',
    IDX.includes("from '../common/DirCountScan'") &&
    IDX.includes('dcsCandOf(dirCandidates(uri), DCS_CAND_MAX)') &&
    /fs\.listFile\(candidates\[i\],\s*\{ recursion: false, listNum: 0 \}\)/.test(IDX) &&
    IDX.includes('await probes[i]') && IDX.includes('okFlags[i]') &&
    IDX.includes('mergeExploreNames(groups)') &&
    IDX.includes('dcStateOf(total, ok)'), true);
  check('有限并发批次：worker 数 / 共享游标 / 完成判据 / 幂等结算全部接线',
    IDX.includes('dcsWorkerCountOf(targets.length, DCS_PARALLEL)') &&
    IDX.includes('dcsClaimOf(this.dirCountBatchNext, targets.length)') &&
    IDX.includes('dcsDoneOf(this.dirCountBatchDone, targets.length)') &&
    IDX.includes('dcsSettledOf(this.dirCountBatchSettled, uri)') &&
    IDX.includes('dcsSettleOf(this.dirCountBatchSettled, uri)') &&
    (IDX.match(/this\.settleDirCountTarget\(/g) || []).length === 3, true);
  const batchCode = IDX.slice(IDX.indexOf('private runDirCountBatch'),
    IDX.indexOf('private settleDirCountTarget'));
  check('watchdog 超时只判当前目录并继续批次，绝不推进代际号 / 放闸作废整批',
    batchCode.includes('this.settleDirCountTarget(targets, token, uri, fail)') &&
    batchCode.includes('continue batch') &&
    !batchCode.includes('this.dirCountScanToken++') &&
    !batchCode.includes('this.dirCountScanBusy = false') &&
    !batchCode.includes('this.settleDirCount(uri, fail)'), true);
  check('finishDirCountTarget：只有整批完成才放闸，否则继续领取下一个',
    /private finishDirCountTarget[\s\S]{0,600}this\.runDirCountBatch\(targets, token, 0\)/.test(IDX) &&
    /private finishDirCountTarget[\s\S]{0,600}this\.dirCountScanBusy = false;/.test(IDX), true);
  const invCode = IDX.slice(IDX.indexOf('private invalidateDirCounts'),
    IDX.indexOf('private rebuildDirCountLabels'));
  check('invalidateDirCounts 不再推进代际号 / 放闸（R314 中途停止另一主犯）',
    !invCode.includes('this.dirCountScanToken++') &&
    !invCode.includes('this.dirCountScanBusy = false') &&
    invCode.includes('this.rebuildDirCountLabels();') &&
    invCode.includes('dccResumeOf(disk, now, this.dirCountTtlMs, known)'), true);
  check('公平轮转：pickDirCountTargets 用 dcsPickOf / dcsNextCursorOf，不再从头重选',
    /private pickDirCountTargets[\s\S]{0,1800}dcsPickOf\(need, DC_SCAN_PER_TICK, this\.dirCountCursor\)/.test(IDX) &&
    /private pickDirCountTargets[\s\S]{0,1800}dcsNextCursorOf\(this\.dirCountCursor \+ rotated\.length, need\.length\)/.test(IDX) &&
    /private pickDirCountTargets[\s\S]{0,900}this\.dirCountVerify/.test(IDX), true);
  check('超时 / 异常的 at 走 dcsRetryAtOf（下一心跳即重试，不挂满 TTL）',
    (IDX.match(/dcsRetryAtOf\(Date\.now\(\), this\.dirCountTtlMs, dcRefreshTickOf\(this\.dirCountTtlMs\)\)/g) || []).length === 2, true);
  check('R316 自动扫描两级闸门：七条非空闲闸门 + 静默 / 强制放行节拍 + 心跳 / 失效 / 展示链仍在',
    // R316：旧字面 dcScanActionOf(idleOk, ...) 已被「七条闸门 + 两级放行」取代，
    // 不再要求空闲才扫 —— 但仍逐条断言：七条闸门、静默判定、强制放行节拍、心跳定时器都在。
    IDX.includes('const gateOpen: boolean = dcScanGateOpenOf(this.folderBusy, this.playing,') &&
    IDX.includes('const idle: boolean = dcIdleOf(this.lastInputAt, now, DC_IDLE_MS);') &&
    IDX.includes('const due: boolean = dcAutoScanDueOf(idle, this.lastDirCountScanAt, now,') &&
    IDX.includes('this.lastDirCountScanAt = now;') &&
    /setInterval\(\(\) => \{\s*this\.tickDirCount\(\);/.test(IDX) &&
    (IDX.split('this.invalidateDirCounts();').length - 1) === 4 &&
    (IDX.split('this.rebuildDirCountLabels();').length - 1) === 5 &&
    IDX.includes('this.dataSource.notifyRowChanged(idx);') &&
    IDX.includes('if (token !== this.dirCountScanToken || !this.pageAlive)'), true);
  check('R311 / R313 持久化缓存与对账链不受影响',
    IDX.includes('POS_KEY_DIRCOUNT_CACHE') && IDX.includes('POS_KEY_APP_CACHE') &&
    IDX.includes('dccPlanOf(disk, now, this.dirCountTtlMs, known)') &&
    IDX.includes('dccResumeOf(disk, now, this.dirCountTtlMs, known)') &&
    IDX.includes('this.refreshDirCountDiskFromScan(uri, entry);') &&
    IDX.includes('this.dirCountVerify.splice(vi, 1)'), true);
  check('新真值源零 SDK / 零文件 IO / 零异步 / 零 throw / 零全局可变状态',
    /^\s*import\s/m.test(DCS_CODE) === false &&
    /@ohos\.|\bfs\./.test(DCS_CODE) === false &&
    /\bawait\s|\bthrow\s+/.test(DCS_CODE) === false &&
    /^(let|var)\s/m.test(DCS_CODE) === false &&
    /export function dcsCandOf\(/.test(DCS_CODE) &&
    /export function dcsPickOf\(/.test(DCS_CODE) &&
    /export function dcsRetryAtOf\(/.test(DCS_CODE), true);
}

console.log('\n--- 真机验证要点 ---');
console.log('  ① 进一个含 20 个子目录的父层 → hilog 中「dirCount:」逐条落地，整层在几秒~十几秒内扫完，');
console.log('     不再出现扫到某几个就停住、其余行长期「…」；');
console.log('  ② NAS 目录：单目录 hilog 不再出现 5~6 次串行 listFile FAIL，最多 4 个候选并发；');
console.log('  ③ 扫描途中切后台回前台 / 自动重扫 / 改 TTL → 在途批次不被作废，剩余目录继续落地；');
console.log('  ④ 某个目录真挂住 → 该行显示「失败」且下一心跳自动重试，其余目录照常推进；');
console.log('  ⑤ 数量仍与 openFolder 同口径（空目录「空」、子目录只算 1 项、隐藏点文件不计）；');
console.log('  ⑥ 退出重开 / 回前台仍立即显示「N 项」（R313 长期缓存口径不变）。');

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
