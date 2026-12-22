/**
 * 浏览时长统计异常修复回归 —— R309，2026-12-21
 *
 *   node --experimental-strip-types tests/gaze-stats.test.mjs
 *
 * 症状（真机截图）：99 条记录「累计 27819 小时 26 分」，单条「总浏览 10221 小时 13 分」，
 * 而全部记录都产生在 12:23–13:19 这一小时内 —— 统计值比实际浏览时长放大了几个数量级。
 *
 * 根因（三重叠加）：
 *   ① gazeSaveSync 用 store.save（合并语义）：把「磁盘全库」与「内存全库」按 id 累加，
 *      每保存一次全库累计就再加一遍 ⇒ 主要放大器；
 *   ② browseClockPauseFor 把 clockPause 增量写库，gazeSettleAndSave 又把 session 累计写库
 *      ⇒ 同一段停留双计，且一次暂停触发两次保存；
 *   ③ 没有任何「物理上界」兜底，脏值可以一路涨到几千小时。
 *
 * 修复：覆盖写 + 单出口写库 + clampDwellOf 夹取（读盘 / 合并 / 累加全入口）+ statsOf 稳健。
 *
 * 本文件只做「纯函数 + 文件语义 + 源码静态契约」，不跑真机（验证要点见文末输出）。
 */
import {
  readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, renameSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin, dirname as pathDirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const src = (rel) => readFileSync(pathJoin(__dirname, '..', rel), 'utf8');

const G = await import('../entry/src/main/ets/common/GazeLibrary.ts');
const {
  clampDwellOf, validDwellOf, GAZE_DWELL_MAX_MS, GAZE_TICK_CAP_MS,
  GAZE_SESSION_CAP_MS, GAZE_LIB_DIR, GAZE_LIB_FILE,
  normalizeRecord, parseLibrary, serializeLibrary, mergeLibraries,
  addRecord, statsOf, formatDwell, formatGazeTime, formatClock,
  statsLineOf, recordLineOf, buildBrowseStatsOf, browseStatLineOf,
  GS_BY_TIME
} = G;

const IDX = src('entry/src/main/ets/pages/Index.ets');
const STORE = src('entry/src/main/ets/services/GazeLibraryStore.ts');

let pass = 0;
let fail = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    pass++;
    console.log(`  PASS  ${label}  ->  ${JSON.stringify(actual)}`);
  } else {
    fail++;
    console.error(`  FAIL  ${label}  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const HOUR = 3600000;
/** 截图里第一条的「总浏览 10221 小时 13 分」换算成 ms。 */
const SCREEN_BAD_MS = 10221 * HOUR + 13 * 60000;
/** 截图时间窗：12:32 建记录、13:19 最后更新，跨度 47 分钟。 */
const T0 = 1766286720000;
const T1 = T0 + 47 * 60000;

console.log('\n--- ① 单位换算 / 展示口径（确认格式化本身没错，错的是值）---');
{
  check('ms → 秒 → 分 → 小时：10221 小时 13 分 = 36,796,380,000 ms',
    SCREEN_BAD_MS === 36796380000 && formatDwell(SCREEN_BAD_MS) === '10221 小时 13 分', true);
  check('正常值格式化逐字正确（18 秒 / 1 分 05 秒 / 2 小时 05 分）',
    formatDwell(18000) === '18 秒' && formatDwell(65000) === '1 分 05 秒' &&
    formatDwell(2 * HOUR + 5 * 60000) === '2 小时 05 分' && formatClock(18000) === '18 秒', true);
  check('空数据 / 非法时长格式化：0 秒，不出现 NaN / undefined',
    formatDwell(0) === '0 秒' && formatDwell(NaN) === '0 秒' &&
    formatDwell(-1) === '0 秒' && formatDwell(Infinity) === '0 秒', true);
  check('异常时间值格式化：破折号，不出 NaN-NaN',
    formatGazeTime(0) === '—' && formatGazeTime(NaN) === '—' &&
    formatGazeTime(1e16) === '—' && formatGazeTime(-1) === '—' &&
    /^\d\d-\d\d \d\d:\d\d$/.test(formatGazeTime(T1)) === true, true);
}

console.log('\n--- ② 根因复现：合并式写盘把 5 秒放大成几十倍 ---');
{
  // 旧版：内存是「全库」，save 时 mergeLibraries(disk, mem) 按 id 累加 dwellMs。
  const mem = [];
  addRecord(mem, 'file://a/1.jpg', 5000, T0);   // 实际只看了 5 秒
  // 时间戳设成物理自洽（10 分钟内看了 5 秒），避免被新的夹取逻辑当成脏值。
  mem[0].createdAt = T0;
  mem[0].updatedAt = T0 + 600000;
  let disk = [];
  for (let i = 0; i < 12; i++) {
    disk = mergeLibraries(disk, mem);            // 每次保存 = 磁盘 + 内存全库
  }
  const oldTotal = statsOf(disk).totalMs;
  check('旧版 12 次合并保存后 5 秒被放大到 1 分（每存一次全库再加一遍）',
    oldTotal === 60000, true);
  check('旧版放大倍数随保存次数线性增长（保存次数越多离谱）',
    oldTotal === 5000 * 12 && formatDwell(oldTotal) === '1 分', true);

  // 新版：覆盖写，磁盘恒等于内存快照。
  const mem2 = [];
  addRecord(mem2, 'file://a/1.jpg', 5000, T0);
  mem2[0].createdAt = T0;
  mem2[0].updatedAt = T0 + 600000;
  let disk2 = [];
  for (let i = 0; i < 12; i++) {
    disk2 = parseLibrary(serializeLibrary(mem2, T0 + i * 1000), T0);  // overwrite 语义
  }
  check('新版 12 次覆盖写后仍是 5 秒，零放大（夹取也不误伤合法值）',
    statsOf(disk2).totalMs === 5000 && formatDwell(statsOf(disk2).totalMs) === '5 秒', true);
}

console.log('\n--- ③ 端到端：一小时内的真实浏览，统计必须等于实际停留总时长 ---');
{
  const root = mkdtempSync(pathJoin(tmpdir(), 'pikan-gaze-stats-'));
  const libDir = pathJoin(root, GAZE_LIB_DIR);
  const file = pathJoin(libDir, GAZE_LIB_FILE);
  mkdirSync(libDir, { recursive: true });
  const load = () => (existsSync(file) ? parseLibrary(readFileSync(file, 'utf8'), Date.now()) : []);
  const overwrite = (records) => {
    const tmp = file + '.tmp';
    writeFileSync(tmp, serializeLibrary(records, Date.now()), 'utf8');
    renameSync(tmp, file);
  };

  // 8 张图，每张停留 10 秒、共 80 次结算（模拟切图 / 暂停 / 面板打开），
  // 每次结算后写盘一次、并模拟「以磁盘为准刷新内存」。
  let mem = load();
  let now = T0;
  let expected = 0;
  for (let i = 0; i < 80; i++) {
    const uri = 'file://a/' + (i % 8) + '.jpg';
    addRecord(mem, uri, 10000, now);
    expected += 10000;
    overwrite(mem);          // 新版唯一写盘方式
    mem = load();            // openGazePanel 的「以磁盘为准刷新」
    now += 10000;            // 墙钟与停留同步推进（物理自洽：10 秒看 10 秒）
  }
  const final = load();
  const st = statsOf(final);
  check('80 次「停留 10 秒 → 覆盖写 → 读回」后总计 = 800 秒（13 分 20 秒）',
    st.count === 8 && st.totalMs === expected && expected === 800000 &&
    formatDwell(st.totalMs) === '13 分 20 秒', true);
  check('单条记录 = 10 次 × 10 秒 = 1 分 40 秒，展示行一致',
    final[0].dwellMs === 100000 &&
    browseStatLineOf(final[0]).indexOf('总浏览 1 分 40 秒') > 0, true);
  check('面板摘要按总浏览时长降序且总时长合理',
    buildBrowseStatsOf(final, '').summary === '共 8 张图片 · 总浏览 13 分 20 秒' &&
    buildBrowseStatsOf(final, '').lines.length === 8, true);

  // 历史脏文件：把截图那条写进磁盘，读回时必须被夹回合理范围。
  writeFileSync(file, serializeLibrary([
    { id: 'gz:file://a/bad.jpg', name: 'bad.jpg', path: 'file://a/bad.jpg',
      dwellMs: SCREEN_BAD_MS, createdAt: T0, updatedAt: T1, views: 3 }
  ], T1), 'utf8');
  const cleaned = load();
  const cap = 47 * 60000 + GAZE_TICK_CAP_MS;  // 跨度 47 分 + 一次心跳容差
  check('历史脏值 10221 小时 13 分 → 夹到 47 分 03 秒（记录存在跨度）',
    cleaned.length === 1 && cleaned[0].dwellMs === cap &&
    formatDwell(cleaned[0].dwellMs) === '47 分 03 秒', true);
  check('清洗后面板摘要不再出现几千小时',
    buildBrowseStatsOf(cleaned, '').summary === '共 1 张图片 · 总浏览 47 分 03 秒', true);

  rmSync(root, { recursive: true, force: true });
}

console.log('\n--- ④ clampDwellOf 边界：空数据 / 异常时间 / 超大值 ---');
{
  const span = T1 - T0;
  check('空数据 / 非法类型一律 0',
    clampDwellOf(0, T0, T1) === 0 && clampDwellOf(-1, T0, T1) === 0 &&
    clampDwellOf(NaN, T0, T1) === 0 && clampDwellOf(Infinity, T0, T1) === 0 &&
    clampDwellOf('bad', T0, T1) === 0 && clampDwellOf(undefined, T0, T1) === 0, true);
  check('正常值原样（不受跨度上界影响）',
    clampDwellOf(5000, T0, T1) === 5000 && clampDwellOf(18000, T0, T1) === 18000, true);
  check('超大值夹到「跨度 + 一次心跳容差」',
    clampDwellOf(SCREEN_BAD_MS, T0, T1) === span + GAZE_TICK_CAP_MS, true);
  check('时间戳也脏（createdAt=0 / NaN / 倒挂）→ 只用绝对上限 24h',
    clampDwellOf(SCREEN_BAD_MS, 0, T1) === GAZE_DWELL_MAX_MS &&
    clampDwellOf(SCREEN_BAD_MS, NaN, T1) === GAZE_DWELL_MAX_MS &&
    clampDwellOf(SCREEN_BAD_MS, T1, T0) === GAZE_DWELL_MAX_MS &&
    GAZE_DWELL_MAX_MS === 24 * HOUR, true);
  check('跨度极大时绝对上限仍生效（不会超过 24 小时）',
    clampDwellOf(SCREEN_BAD_MS, 1, 1e12) === GAZE_DWELL_MAX_MS, true);
  check('容差只有一次心跳上限，不把脏值抬成 1 小时',
    GAZE_TICK_CAP_MS === 3000 && GAZE_SESSION_CAP_MS === HOUR &&
    clampDwellOf(SCREEN_BAD_MS, T0, T1) < HOUR, true);
}

console.log('\n--- ⑤ 归一化 / 统计 / 展示的空数据与脏值兜底 ---');
{
  check('normalizeRecord 清洗脏 dwellMs，保留 id / 名称 / 时间',
    (() => {
      const r = normalizeRecord({ id: 'gz:x', name: 'x.jpg', path: 'x',
        dwellMs: SCREEN_BAD_MS, createdAt: T0, updatedAt: T1, views: 2 }, T1);
      return r !== undefined && r.dwellMs === 47 * 60000 + GAZE_TICK_CAP_MS &&
        r.id === 'gz:x' && r.name === 'x.jpg' && r.updatedAt === T1;
    })(), true);
  check('normalizeRecord：非对象 / 无 id 无 path → undefined；缺时间 → now',
    normalizeRecord(null, T1) === undefined && normalizeRecord('x', T1) === undefined &&
    normalizeRecord({}, T1) === undefined && normalizeRecord({ id: 'gz:x' }, T1).updatedAt === T1, true);
  check('statsOf 只累加有限正数，忽略 NaN / Infinity / 负数 / 字符串',
    (() => {
      const st = statsOf([
        { id: 'a', name: 'a', path: 'a', dwellMs: 5000, createdAt: T0, updatedAt: T0, views: 1 },
        { id: 'b', name: 'b', path: 'b', dwellMs: NaN, createdAt: T0, updatedAt: Infinity, views: 1 },
        { id: 'c', name: 'c', path: 'c', dwellMs: -1, createdAt: T0, updatedAt: T1, views: 1 },
        { id: 'd', name: 'd', path: 'd', dwellMs: 3000, createdAt: T0, updatedAt: T1, views: 1 }
      ]);
      return st.count === 4 && st.totalMs === 8000 && st.lastAt === T1;
    })(), true);
  check('空库：摘要「暂无…」、面板无行、时长 0 秒',
    statsOf([]).count === 0 && statsOf([]).totalMs === 0 && statsOf([]).lastAt === 0 &&
    statsLineOf(statsOf([])) === '暂无图案停留记录' &&
    buildBrowseStatsOf([], '').summary === '暂无浏览时长记录' &&
    buildBrowseStatsOf([], '').lines.length === 0 &&
    formatDwell(statsOf([]).totalMs) === '0 秒', true);
  check('全脏记录（dwellMs=0）：展示 0 秒 + 时间破折号，不崩',
    (() => {
      const r = { id: 'gz:z', name: 'z.jpg', path: 'z', dwellMs: 0,
        createdAt: 0, updatedAt: 0, views: 0 };
      return recordLineOf(r).indexOf('0 秒 · —') > 0 &&
        browseStatLineOf(r).indexOf('总浏览 0 秒 · —') > 0;
    })(), true);
}

console.log('\n--- ⑥ 源码静态契约：防止回退到「合并写 + 双写」 ---');
{
  check('gazeSaveSync 用 overwrite（覆盖），不再调 save(this.gazeRecords)',
    /private gazeSaveSync\(\): void \{[\s\S]{0,900}?this\.gazeStore\.overwrite\(this\.gazeRecords\)/.test(IDX) &&
    IDX.includes('this.gazeStore.save(this.gazeRecords)') === false, true);
  check('browseClockPauseFor 只 commit 不写库（无 gazeApplyDwell）',
    (() => {
      const m = IDX.match(/private browseClockPauseFor\([\s\S]{0,900}?\n  \}/);
      return m !== null && m[0].includes('clockCommit(this.browseClock)') &&
        m[0].includes('gazeApplyDwell') === false;
    })(), true);
  check('gazeSettleAndSave 仍是唯一写库出口（gazeApplyDwell 只在定义处与它出现）',
    (IDX.match(/gazeApplyDwell\(/g) || []).length <= 3 &&
    /private gazeSettleAndSave\(\): void \{[\s\S]{0,500}?this\.gazeApplyDwell\(uri, ms, true\)/.test(IDX), true);
  check('store 的 save（合并）/ overwrite（覆盖）两种语义都保留，未改公共 API',
    STORE.includes('save(records: Array<GazeRecord>): GazeStoreResult') &&
    STORE.includes('overwrite(records: Array<GazeRecord>): GazeStoreResult') &&
    STORE.includes('mergeLibraries(disk.records, records)'), true);
  check('clampDwellOf 是纯函数真值源，读盘 / 合并 / 累加三个入口都调用它',
    (() => {
      const s = src('entry/src/main/ets/common/GazeLibrary.ts');
      return s.includes('export function clampDwellOf(') &&
        (s.match(/clampDwellOf\(/g) || []).length >= 5;
    })(), true);
  check('statsOf 有脏值过滤，formatGazeTime 有 Date 范围上界',
    src('entry/src/main/ets/common/GazeLibrary.ts').includes('Number.isFinite(d) && d > 0') &&
    src('entry/src/main/ets/common/GazeLibrary.ts').includes('ms > 8640000000000000'), true);
}

console.log('\n--- 修复后真机验证要点 ---');
console.log('  1) 点「清空全部」清掉历史脏数据，或直接覆盖安装后打开统计面板；');
console.log('  2) 停留某张图约 18 秒 → 关闭/切图 → 打开面板：该行应显示「总浏览 18 秒」量级，');
console.log('     摘要「共 N 条 · 累计 X 分 Y 秒」，不得出现「小时」以上的量级；');
console.log('  3) 反复开关面板 / 切图 / 切后台 10 次以上，累计只按实际停留增长，不因保存次数翻倍；');
console.log('  4) 冷启动后打开面板，数值与退出前一致（覆盖写 + 读盘夹取，磁盘即内存快照）；');
console.log('  5) 空库显示「暂无浏览时长记录」；把 dwellMs 改成负数/超大值/把 updatedAt 改成 NaN，');
console.log('     面板不崩、显示 0 秒 / 破折号 / 被夹到合理跨度。');

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'}  ${pass} passed, ${fail} failed`);
if (fail > 0) { process.exitCode = 1; }
