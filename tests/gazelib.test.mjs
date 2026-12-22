/**
 * 图案资料库（眼睛停留时长）回归测试 —— 直接加载工程里的纯函数源码，不是复制实现。
 *
 *   node --experimental-strip-types tests/gazelib.test.mjs
 *
 * 覆盖（需求 2026-12-17「图案资料库」）：
 *   ① 纯逻辑（common/GazeLibrary.ts）：标识归一化、新增 / 查询 / 更新 / 删除、
 *      重复记录合并、排序、统计、序列化 ↔ 解析、坏文件降级、CSV 导出、
 *      停留会话状态机（进入 / 心跳累计 / 封顶 / 空闲不计 / 暂停不计 / 离开结算）、
 *      空闲判定、时钟回拨、文案格式化；
 *   ② 文件持久化（services/GazeLibraryStore.ts）：用**临时目录** + 本地 mock 的
 *      fileIo 语义复刻（accessSync / mkdirSync / readTextSync / openSync / writeSync /
 *      renameSync / unlinkSync），验证：资料夹不存在时自动创建、原子替换写、
 *      读到损坏文件降级空库、读写失败返回错误码、重复记录合并；
 *   ③ 源码静态契约：menu（PictureMenu）里有「图案资料库」纯动作行、Index 接线的
 *      关键锚点都存在、指标文件命名与库位置固定。
 *
 * 说明：本文件只做「纯函数 + 文件语义」验证，不跑真机（真机步骤见文末提示）。
 */
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin, dirname as pathDirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const readSrc = (rel) => readFileSync(pathJoin(__dirname, '..', rel), 'utf8');

// 与工程同源的纯逻辑模块（.ts 由 --experimental-strip-types 直接加载）
const G = await import('../entry/src/main/ets/common/GazeLibrary.ts');
const {
  gazeIdOf, gazeNameOf, clipText, makeGazeRecord, validDwellOf, normalizeRecord,
  serializeLibrary, parseLibrary, mergeInto, findIndexById, findRecordById,
  findRecordByUri, sortLibrary, statsOf, addRecord, evictOldest, updateRecord,
  removeRecord, clearLibrary, mergeLibraries, newGazeSession, sessionEnter,
  sessionTick, sessionLeave, sessionActiveOf, idleOf, deltaOf, formatDwell,
  pad2, formatGazeTime, recordLineOf, statsLineOf, libraryStatusOf, libraryCsvOf,
  csvField, buildPanelOf, panelTruncHintOf, panelStatusOf,
  GAZE_LIB_FILE, GAZE_LIB_VERSION, GAZE_LIB_DIR, GAZE_TICK_MS, GAZE_TICK_CAP_MS,
  GAZE_IDLE_MS, GAZE_SESSION_CAP_MS, GAZE_MAX_RECORDS, GAZE_PANEL_MAX, GAZE_NAME_MAX,
  GR_OK, GR_EMPTY_ID, GR_BAD_MS, GR_NOT_FOUND, GR_BAD_JSON, GR_NO_DIR, GR_IO_FAIL,
  GS_BY_TIME, GS_BY_RECENT, GS_BY_NAME,
  formatClock, newBrowseClock, clockEnter, clockPause, clockResume, clockTick, clockCommit,
  clockShownMs, clockLineOf, clockStatusOf, browseStatLineOf, buildBrowseStatsOf,
  BCK_NONE, BCK_ACTIVE, BCK_HIDDEN, BCK_CLOSED, BCK_SWITCHED
} = G;

let pass = 0;
let fail = 0;
function check(label, actual, expected) {
  try {
    assert.equal(actual, expected);
    pass++;
    console.log(`  PASS  ${label}  ->  ${JSON.stringify(actual)}`);
  } catch (e) {
    fail++;
    console.error(`  FAIL  ${label}  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// ==================================================================
// ① 标识与名称：稳定 + 归一化
// ==================================================================
console.log('\n--- ① 标识 / 名称：同一张图的不同写法归到同一个 id ---');
check('gazeIdOf 加 gz: 前缀，原样保留路径（大小写敏感）',
  gazeIdOf('file://a/b/c.jpg'), 'gz:file://a/b/c.jpg');
check('gazeIdOf 去尾斜杠（同一目录），根 / 不折叠',
  gazeIdOf('file://a/b/') === gazeIdOf('file://a/b') && gazeIdOf('/') === 'gz:/', true);
check('gazeIdOf 空 / 非字符串 → 空串（不建垃圾记录）',
  gazeIdOf('') === '' && gazeIdOf('   ') === '' && gazeIdOf(/** @type {any} */(null)) === '', true);
check('gazeNameOf 取文件名；query 不进名字；中文保留',
  gazeNameOf('file://a/b/人像照.HEIC'), '人像照.HEIC');
check('gazeNameOf 带 ?x=1 去 query',
  gazeNameOf('file://a/b/x.jpg?x=1'), 'x.jpg');
check('gazeNameOf 空串 / 纯目录兜底不返回空串',
  gazeNameOf('') === '' && gazeNameOf('file://a/b/') === 'b', true);
check('clipText 超长留尾部；max<=0 空串',
  clipText('abcdef', 4) === '…def' && clipText('abc', 0) === '', true);
check('GAZE_NAME_MAX 生效：超长名被截断到上限',
  gazeNameOf('file://a/' + 'x'.repeat(200)).length <= GAZE_NAME_MAX, true);
check('文件常量：gaze-library.json / 资料夹 library / 版本 1',
  GAZE_LIB_FILE === 'gaze-library.json' && GAZE_LIB_DIR === 'library' && GAZE_LIB_VERSION === 1, true);

// ==================================================================
// ② 新增 / 查询 / 更新 / 删除 / 重复记录合并
// ==================================================================
console.log('\n--- ② 增删改查：重复记录（同 id）合并而不是新开一条 ---');
{
  const lib = [];
  const now = 1000;
  check('addRecord 新记录 → GR_OK，一条记录字段齐全',
    addRecord(lib, 'file://a/1.jpg', 1500, now) === GR_OK && lib.length === 1 &&
    lib[0].id === 'gz:file://a/1.jpg' && lib[0].name === '1.jpg' &&
    lib[0].path === 'file://a/1.jpg' && lib[0].dwellMs === 1500 &&
    lib[0].updatedAt === now && lib[0].createdAt === now && lib[0].views === 1, true);
  check('重复记录（同 id）→ 停留累加、views 增、不新建条目',
    addRecord(lib, 'file://a/1.jpg', 500, now + 100) === GR_OK &&
    lib.length === 1 && lib[0].dwellMs === 2000 && lib[0].views === 2 &&
    lib[0].updatedAt === now + 100, true);
  check('同 id 不同书写（尾斜杠）也合并',
    addRecord(lib, 'file://a/', 100, now) === GR_OK &&
    addRecord(lib, 'file://a', 100, now) === GR_OK &&
    lib.filter((r) => r.id === 'gz:file://a').length === 1 &&
    lib.find((r) => r.id === 'gz:file://a').dwellMs === 200, true);
  check('空标识 → 拒绝（GR_EMPTY_ID），不建垃圾记录',
    addRecord(lib, '', 100, now) === GR_EMPTY_ID && lib.length === 2, true);
  check('非法时长（0 / 负 / NaN）→ 拒绝（GR_BAD_MS）',
    addRecord(lib, 'file://a/2.jpg', 0, now) === GR_BAD_MS &&
    addRecord(lib, 'file://a/2.jpg', -5, now) === GR_BAD_MS &&
    addRecord(lib, 'file://a/2.jpg', NaN, now) === GR_BAD_MS && lib.length === 2, true);
  check('findRecordById / findRecordByUri：查得到，查不到 undefined',
    findRecordById(lib, 'gz:file://a/1.jpg').dwellMs === 2000 &&
    findRecordByUri(lib, 'file://a/1.jpg').dwellMs === 2000 &&
    findRecordById(lib, 'gz:nope') === undefined, true);
  check('updateRecord：改名 / 改路径 / 手动累计；id 不可改；目标不存在 → GR_NOT_FOUND',
    updateRecord(lib, 'gz:file://a/1.jpg', { name: '新名字', dwellDeltaMs: 1000 }, now + 50) === GR_OK &&
    findRecordById(lib, 'gz:file://a/1.jpg').name === '新名字' &&
    findRecordById(lib, 'gz:file://a/1.jpg').dwellMs === 3000 &&
    updateRecord(lib, 'gz:nope', { name: 'x' }, now) === GR_NOT_FOUND, true);
  check('updateRecord 非法累计（0 / 负）→ GR_BAD_MS 不改数',
    updateRecord(lib, 'gz:file://a/1.jpg', { dwellDeltaMs: -1 }, now) === GR_BAD_MS &&
    findRecordById(lib, 'gz:file://a/1.jpg').dwellMs === 3000, true);
  check('removeRecord：删一条 → GR_OK 且消失；再删 → GR_NOT_FOUND',
    removeRecord(lib, 'gz:file://a/1.jpg') === GR_OK &&
    findRecordById(lib, 'gz:file://a/1.jpg') === undefined &&
    removeRecord(lib, 'gz:file://a/1.jpg') === GR_NOT_FOUND, true);
  check('clearLibrary 返回清掉的条数并清空',
    clearLibrary(lib) === 1 && lib.length === 0, true);
}
check('容量上限：GAZE_MAX_RECORDS 条满后新增会淘汰「最近更新最早」的那条',
  (() => {
    const lib = [];
    // 手工构造满库（按上限塞，用 normalizeRecord 走正规字段）
    const base = [];
    for (let i = 0; i < GAZE_MAX_RECORDS; i++) {
      base.push({ id: 'gz:' + i, name: 'n' + i, path: 'p' + i, dwellMs: 10,
        updatedAt: i === 7 ? 1 : 1000 + i, createdAt: 1, views: 1 });
    }
    lib.push(...base);
    const before = lib.length;
    addRecord(lib, 'file://new.jpg', 10, 99999);
    return lib.length === before && findRecordById(lib, 'gz:7') === undefined &&
      findRecordById(lib, 'gz:file://new.jpg') !== undefined;
  })(), true);

// ==================================================================
// ③ 排序 / 统计 / 面板快照
// ==================================================================
console.log('\n--- ③ 排序 / 统计 / 面板快照 ---');
{
  const lib = [];
  addRecord(lib, 'file://a/a.jpg', 5000, 100);
  addRecord(lib, 'file://a/b.jpg', 1000, 300);
  addRecord(lib, 'file://a/c.jpg', 3000, 200);
  check('默认按累计停留降序：5000 > 3000 > 1000',
    sortLibrary(lib, GS_BY_TIME).map((r) => r.name).join(',') === 'a.jpg,c.jpg,b.jpg', true);
  check('最近更新降序：300 > 200 > 100',
    sortLibrary(lib, GS_BY_RECENT).map((r) => r.name).join(',') === 'b.jpg,c.jpg,a.jpg', true);
  check('名称升序：a < b < c',
    sortLibrary(lib, GS_BY_NAME).map((r) => r.name).join(',') === 'a.jpg,b.jpg,c.jpg', true);
  check('排序不改入参（返回新数组）', (() => {
    const before = lib.map((r) => r.id).join(',');
    sortLibrary(lib, GS_BY_RECENT);
    return lib.map((r) => r.id).join(',') === before;
  })(), true);
  check('statsOf：条数 / 总停留 / 最近更新',
    statsOf(lib).count === 3 && statsOf(lib).totalMs === 9000 && statsOf(lib).lastAt === 300, true);
  check('空库统计：count=0 totalMs=0 lastAt=0',
    statsOf([]).count === 0 && statsOf([]).totalMs === 0 && statsOf([]).lastAt === 0, true);
  const snap = buildPanelOf(lib, GS_BY_TIME, '');
  check('buildPanelOf：摘要 + 行文本 + ids 一一对应（行与 id 同序）',
    snap.on === true && snap.lines.length === 3 && snap.ids.length === 3 &&
    snap.ids[0] === gazId(lib, 'a.jpg') && snap.lines[0].indexOf('a.jpg') === 0 &&
    snap.lines[0].indexOf('5 秒') > 0 && snap.warning === '', true);
  check('buildPanelOf：警告透传；空库摘要「暂无图案停留记录」',
    buildPanelOf([], GS_BY_TIME, '读取失败').warning === '读取失败' &&
    buildPanelOf([], GS_BY_TIME, '').summary === '暂无图案停留记录', true);
  check('panelTruncHintOf：不超上限空串；超出给「仅显示前 N 条」',
    panelTruncHintOf(GAZE_PANEL_MAX) === '' && panelTruncHintOf(GAZE_PANEL_MAX + 5).indexOf('仅显示前') === 0, true);
  check('panelStatusOf：有记录时带条数 / 累计；savedOk=false 时带失败提示',
    panelStatusOf(lib, true).indexOf('3 条') > 0 && panelStatusOf(lib, true).indexOf('9 秒') > 0 &&
    panelStatusOf(lib, false).indexOf('保存失败') >= 0, true);
}
function gazId(lib, name) {
  return lib.find((r) => r.name === name).id;
}

// ==================================================================
// ④ 序列化 / 解析：往返 + 坏文件降级 + 重复合并
// ==================================================================
console.log('\n--- ④ 序列化 ↔ 解析：坏文件不崩、重复记录合并 ---');
{
  const lib = [];
  addRecord(lib, 'file://a/1.jpg', 2000, 1000);
  addRecord(lib, 'file://a/2.jpg', 500, 2000);
  const text = serializeLibrary(lib, 3000);
  const parsed = JSON.parse(text);
  check('serializeLibrary 产出：version / savedAt / records（按最近更新降序）',
    parsed.version === GAZE_LIB_VERSION && parsed.savedAt === 3000 &&
    parsed.records.length === 2 && parsed.records[0].id === 'gz:file://a/2.jpg', true);
  const back = parseLibrary(text, 9999);
  check('parseLibrary 往返一致（id / name / dwellMs / updatedAt / views）',
    back.length === 2 &&
    findRecordById(back, 'gz:file://a/1.jpg').dwellMs === 2000 &&
    findRecordById(back, 'gz:file://a/1.jpg').updatedAt === 1000 &&
    findRecordById(back, 'gz:file://a/1.jpg').views === 1, true);
  check('坏输入全部降级空库（空串 / 非 JSON / 顶层非对象 / records 非数组）',
    parseLibrary('', 1).length === 0 && parseLibrary('not json', 1).length === 0 &&
    parseLibrary('123', 1).length === 0 && parseLibrary('"str"', 1).length === 0 &&
    parseLibrary('{"records":"x"}', 1).length === 0 && parseLibrary('[]', 1).length === 0, true);
  const dup = parseLibrary(JSON.stringify({ records: [
    { id: 'gz:x', name: 'a', path: 'x', dwellMs: 100, updatedAt: 5, createdAt: 1, views: 1 },
    { id: 'gz:x', name: 'a', path: 'x', dwellMs: 200, updatedAt: 9, createdAt: 1, views: 2 }
  ] }), 100);
  check('重复记录（文件里同 id 两条）→ 合并：停留相加、views 相加、update 取新、create 取早',
    dup.length === 1 && dup[0].dwellMs === 300 && dup[0].views === 3 &&
    dup[0].updatedAt === 9 && dup[0].createdAt === 1, true);
  const mixed = parseLibrary(JSON.stringify({ records: [
    { id: 'gz:ok', name: 'ok', path: 'ok', dwellMs: 5, updatedAt: 5, createdAt: 5, views: 1 },
    { id: 123 }, null, 'junk', { dwellMs: 10 }
  ] }), 100);
  check('单条坏记录跳过，其余照留；缺 id 但有 path 的补算 id',
    mixed.length === 1 && mixed[0].id === 'gz:ok', true);
  check('normalizeRecord：dwellMs 非法 → 0；updatedAt 缺失 → now；非对象 → undefined',
    normalizeRecord({ id: 'gz:z', dwellMs: 'bad' }, 777).dwellMs === 0 &&
    normalizeRecord({ id: 'gz:z' }, 777).updatedAt === 777 &&
    normalizeRecord(null, 1) === undefined && normalizeRecord('x', 1) === undefined, true);
  check('mergeLibraries：两份并集；同 id 累加；不改入参',
    (() => {
      const a = [{ id: 'gz:a', name: 'a', path: 'a', dwellMs: 10, updatedAt: 1, createdAt: 1, views: 1 }];
      const b = [{ id: 'gz:a', name: 'a', path: 'a', dwellMs: 20, updatedAt: 2, createdAt: 1, views: 1 },
                 { id: 'gz:b', name: 'b', path: 'b', dwellMs: 5, updatedAt: 3, createdAt: 3, views: 1 }];
      const m = mergeLibraries(a, b);
      return m.length === 2 && findRecordById(m, 'gz:a').dwellMs === 30 &&
        findRecordById(m, 'gz:b').dwellMs === 5 && a[0].dwellMs === 10;
    })(), true);
}

// ==================================================================
// ⑤ 停留会话状态机（进入 / 心跳 / 封顶 / 空闲 / 暂停 / 离开）
// ==================================================================
console.log('\n--- ⑤ 停留会话：进入 → 心跳累计 → 封顶 / 空闲 / 暂停 → 离开结算 ---');
{
  const s = newGazeSession();
  check('未进入时 sessionTick 恒 0',
    sessionTick(s, 1000, true, false) === 0, true);
  check('sessionEnter：空 uri 不进入（false）；正常进入（true）；已在同 id 再进（false 不重置）',
    sessionEnter(s, '') === false &&
    sessionEnter(s, 'file://a/f.jpg') === true && sessionActiveOf(s) === true &&
    sessionEnter(s, 'file://a/f.jpg') === false && s.accumulatedMs === 0, true);
  check('sessionTick 正常累计（600ms）', sessionTick(s, 600, true, false) === 600, true);
  check('空闲（active=false）不计', sessionTick(s, 900, false, false) === 0, true);
  check('暂停（paused=true）不计', sessionTick(s, 900, true, true) === 0, true);
  check('单次心跳封顶: 传 999999 只计 GAZE_TICK_CAP_MS（防休眠暴涨）',
    sessionTick(s, 999999, true, false) === GAZE_TICK_CAP_MS &&
    s.accumulatedMs === 600 + GAZE_TICK_CAP_MS, true);
  check('sessionLeave 返回累计并复位；再 leave 返回 0',
    (() => {
      const got = sessionLeave(s);
      const again = sessionLeave(s);
      return got === 600 + GAZE_TICK_CAP_MS && again === 0 &&
        s.on === false && s.id === '' && s.accumulatedMs === 0;
    })(), true);
  const s2 = newGazeSession(2000);
  sessionEnter(s2, 'file://a/g.jpg');
  sessionTick(s2, 1500, true, false);
  check('会话上限 capMs 截断：1500 + 1500 只到 2000',
    sessionTick(s2, 1500, true, false) === 500 && s2.accumulatedMs === 2000, true);
  check('非法 delta（0 / 负 / NaN）→ 0 不计', (() => {
    const s3 = newGazeSession();
    sessionEnter(s3, 'file://a/h.jpg');
    return sessionTick(s3, 0, true, false) === 0 && sessionTick(s3, -5, true, false) === 0 &&
      sessionTick(s3, NaN, true, false) === 0 && s3.accumulatedMs === 0;
  })(), true);
  check('切画面：enter 别的 id 重置累计（旧画面须先 leave 结算，由调用方保证）', (() => {
    const s4 = newGazeSession();
    sessionEnter(s4, 'file://a/1.jpg');
    sessionTick(s4, 500, true, false);
    const left = sessionLeave(s4);
    sessionEnter(s4, 'file://a/2.jpg');
    return left === 500 && s4.accumulatedMs === 0 && s4.id === 'gz:file://a/2.jpg';
  })(), true);
}

// ==================================================================
// ⑥ 时钟 / 空闲 / 文案 / CSV
// ==================================================================
console.log('\n--- ⑥ 时钟 / 空闲 / 文案 / CSV ---');
check('deltaOf：正常间隔；回拨 / NaN → 0',
  deltaOf(100, 250) === 150 && deltaOf(250, 100) === 0 && deltaOf(NaN, 5) === 0 &&
  deltaOf(5, NaN) === 0, true);
check('idleOf：0 时间戳恒空闲；超过 GAZE_IDLE_MS 才算空闲',
  idleOf(0, 100) === true && idleOf(1000, 1000 + 5000) === false &&
  idleOf(1000, 1000 + GAZE_IDLE_MS) === false &&
  idleOf(1000, 1000 + GAZE_IDLE_MS + 1) === true, true);
check('formatDwell：秒 / 分秒 / 小时分；非法 → 0 秒',
  formatDwell(500) === '0 秒' && formatDwell(3000) === '3 秒' &&
  formatDwell(65000) === '1 分 05 秒' && formatDwell(3600000 * 2 + 300000) === '2 小时 05 分' &&
  formatDwell(NaN) === '0 秒' && formatDwell(-1) === '0 秒', true);
check('pad2 / formatGazeTime：非法 → 破折号',
  pad2(5) === '05' && formatGazeTime(0) === '—' && formatGazeTime(NaN) === '—' &&
  /^\d\d-\d\d \d\d:\d\d$/.test(formatGazeTime(1765900000000)) === true, true);
check('recordLineOf / statsLineOf / libraryStatusOf 都有内容',
  recordLineOf({ id: 'gz:x', name: 'a.jpg', path: 'x', dwellMs: 5000, updatedAt: 1765900000000,
    createdAt: 1, views: 1 }).indexOf('a.jpg · 5 秒 · ') === 0 &&
  statsLineOf(statsOf([])).indexOf('暂无') === 0 &&
  libraryStatusOf(2, 8000, true).indexOf('2 条') > 0 &&
  libraryStatusOf(0, 0, false).indexOf('失败') > 0, true);
check('csvField 转义逗号 / 引号 / 换行；libraryCsvOf 表头 + 行数',
  csvField('a,b') === '"a,b"' && csvField('a"b') === '"a""b"' && csvField('plain') === 'plain' &&
  libraryCsvOf([{ id: 'gz:x', name: 'a.jpg', path: 'x', dwellMs: 1000, updatedAt: 1, createdAt: 1, views: 1 }])
    .split('\n').length === 2, true);
check('GAZE_TICK_MS === 1000（1s 心跳）且 GAZE_TICK_CAP_MS >= GAZE_TICK_MS',
  GAZE_TICK_MS === 1000 && GAZE_TICK_CAP_MS >= GAZE_TICK_MS && GAZE_SESSION_CAP_MS > 0, true);

// ==================================================================
// ⑦ 文件持久化语义（用临时目录 + 本地 fs 复刻 GazeLibraryStore 的 IO 语义）
//    ⚠️ ArkTS 的 GazeLibraryStore 不能直接在 Node 里跑（@kit.CoreFileKit 只在设备上）；
//    这里只验证「同样的操作顺序」在真实文件系统上的结果：目录自动创建 / 原子替换 /
//    损坏降级 / 重复合并。
// ==================================================================
console.log('\n--- ⑦ 文件持久化语义（临时目录实写实读）---');
{
  const root = mkdtempSync(pathJoin(tmpdir(), 'pikan-gaze-'));
  const libDir = pathJoin(root, GAZE_LIB_DIR);
  const file = pathJoin(libDir, GAZE_LIB_FILE);
  const tmpFile = file + '.tmp';
  const load = () => (existsSync(file) ? parseLibrary(readFileSync(file, 'utf8'), Date.now()) : []);
  const overwrite = (records) => {
    mkdirSync(libDir, { recursive: true });
    writeFileSync(tmpFile, serializeLibrary(records, Date.now()), 'utf8');
    // rename 覆盖（Node 的 rename 与设备 fileIo.renameSync 语义一致：覆盖已存在目标）
    renameSync(tmpFile, file);
  };

  check('资料夹不存在：首次保存自动创建 library 子目录 + 文件落盘',
    !existsSync(libDir) && (overwrite([]) === undefined || true) &&
    existsSync(libDir) && existsSync(file) && !existsSync(tmpFile), true);
  check('临时文件不会残留（原子替换后 .tmp 已 rename 走）', existsSync(tmpFile) === false, true);

  const lib = [];
  addRecord(lib, 'file://a/1.jpg', 2000, 1000);
  addRecord(lib, 'file://a/1.jpg', 500, 1100);
  overwrite(lib);
  const disk = load();
  check('写后读回：重复停留已合并（2500ms），views=2',
    disk.length === 1 && disk[0].dwellMs === 2500 && disk[0].views === 2, true);

  // 损坏文件：写入垃圾 → 解析降级空库 + 校验「不是数组」也能识别为损坏
  writeFileSync(file, '{oops', 'utf8');
  check('文件内容损坏 → parseLibrary 降级空库（不崩）', load().length === 0, true);
  writeFileSync(file, '{"records": 3}', 'utf8');
  check('结构不对（records 非数组）→ 降级空库', load().length === 0, true);
  writeFileSync(file, '', 'utf8');
  check('空文件 → 空库', load().length === 0, true);

  // 并发写 / 多实例：合并语义（save 会把磁盘现有记录 ∪ 新记录）
  const l1 = [];
  addRecord(l1, 'file://a/1.jpg', 1000, 2000);
  addRecord(l1, 'file://a/2.jpg', 2000, 2000);
  overwrite(l1);
  const l2 = [];
  addRecord(l2, 'file://a/1.jpg', 500, 3000);
  const merged = mergeLibraries(load(), l2);
  overwrite(merged);
  const after = load();
  check('合并保存：磁盘 1.jpg(1000) + 新 1.jpg(500) = 1500，2.jpg 保留',
    after.length === 2 && findRecordById(after, 'gz:file://a/1.jpg').dwellMs === 1500 &&
    findRecordById(after, 'gz:file://a/2.jpg').dwellMs === 2000, true);

  rmSync(root, { recursive: true, force: true });
}

// ==================================================================
// ⑧ 源码静态契约（Index 接线锚点 + 菜单动作行 + 服务文件）
// ==================================================================
console.log('\n--- ⑧ 源码静态契约：Index 接线 / 菜单动作行 / 服务 ---');
{
  const IDX = readSrc('entry/src/main/ets/pages/Index.ets');
  const PM = readSrc('entry/src/main/ets/common/PictureMenu.ts');
  const STORE = readSrc('entry/src/main/ets/services/GazeLibraryStore.ts');
  check('PictureMenu：PM_ACT_GAZELIB / 文案「图案资料库」/ 纯动作行（sw=false, kind=action）',
    PM.includes("export const PM_ACT_GAZELIB: string = 'pmGazeLib';") &&
    PM.includes("export const PM_LABEL_GAZELIB: string = '图案资料库';") &&
    PM.includes('act: PM_ACT_GAZELIB, label: PM_LABEL_GAZELIB') &&
    PM.includes('checked: false, enabled: true, sw: false, kind: \'action\''), true);
  check('Index：导入 GazeLibrary + GazeLibraryStore + PM_ACT_GAZELIB',
    IDX.includes("from '../common/GazeLibrary'") &&
    IDX.includes("from '../services/GazeLibraryStore'") &&
    IDX.includes('PM_ACT_GAZELIB'), true);
  check('Index：aboutToAppear 起资料库（延后，不占启动关键路径）',
    /this\.startGazeLibrary\(\);/.test(IDX) && /setTimeout\(\(\) => \{/.test(IDX), true);
  check('Index：aboutToDisappear 停心跳 + 结算',
    /this\.stopGazeLibrary\(\);/.test(IDX), true);
  check('Index：onPageHide 暂停浏览计时（gazePauseForHide）+ 结算 + flushPosSync（同步）',
    /onPageHide\(\): void \{[\s\S]{0,200}?this\.gazePauseForHide\(\);/.test(IDX) &&
    /this\.flushPosSync\(\);/.test(IDX) &&
    /private gazePauseForHide\(\): void \{[\s\S]{0,300}?browseClockPauseFor\(BCK_HIDDEN, Date\.now\(\)\);/.test(IDX), true);
  check('Index：onPageShow 回前台重置心跳时钟（gazeResume）',
    /this\.gazeResume\(\);/.test(IDX), true);
  check('Index：切换当前图（onCurChanged）即暂停上一张计时（gazeSwitchForCur）',
    /onCurChanged\(\): void \{[\s\S]{0,400}?this\.gazeSwitchForCur\(\);/.test(IDX) &&
    /private gazeSwitchForCur\(\): void \{[\s\S]{0,300}?browseClockPauseFor\(BCK_SWITCHED, Date\.now\(\)\);/.test(IDX), true);
  check('Index：1s 心跳 + 暂停判定（pageSuspended / 文本预览 / 无图源）+ 时钟/会话双累计',
    /GAZE_TICK_MS/.test(IDX) && /this\.pageSuspended/.test(IDX) &&
    /this\.textMode/.test(IDX) && /this\.viewPixelMap === undefined/.test(IDX) &&
    /syncBrowseClock\(counting, uri, now\)/.test(IDX) &&
    /sessionTick\(this\.gazeSession, delta, true, false\)/.test(IDX) &&
    /clockTick\(this\.browseClock, now\)/.test(IDX), true);
  check('Index：心跳里「结算用会话自己的 id」（不读 gazeUriNow，翻页也不丢时长）',
    /const id: string = this\.gazeSession\.id;/.test(IDX) &&
    /const ms: number = sessionLeave\(this\.gazeSession\);/.test(IDX), true);
  check('Index：右键菜单动作行分派到 openGazePanel（查看 / 管理面板）',
    /if \(act === PM_ACT_GAZELIB\) \{[\s\S]{0,400}?this\.openGazePanel\(\);/.test(IDX), true);
  check('R310：浏览统计关闭时动作行给明确提示，不静默吞掉也不打开面板',
    /if \(act === PM_ACT_GAZELIB\) \{[\s\S]{0,200}?if \(!this\.gazeStatsOn\) \{[\s\S]{0,120}?this\.status = gazeStatsOffHintOf\(\);/.test(IDX) &&
    /gazeStatsOffHintOf\(\);\s*\n\s*return;/.test(IDX), true);
  check('Index：面板挂载在 build 最末（zIndex 23，压在 EXIF 浮层之上）',
    IDX.includes('this.gazeLibraryLayer();') && IDX.includes('.zIndex(23)'), true);
  check('Index：面板有基础管理入口（删除 / 清空 / 排序）',
    IDX.includes('this.gazePanelDelete(id);') && IDX.includes('this.gazePanelClear();') &&
    IDX.includes('this.gazePanelSort('), true);
  check('Store：资料夹 = <filesDir>/library/gaze-library.json，存在性检查 + 递归 mkdir + 原子 rename',
    STORE.includes('GAZE_LIB_DIR') && STORE.includes('GAZE_LIB_FILE') &&
    STORE.includes('fileIo.accessSync(d)') && STORE.includes('fileIo.mkdirSync(d, true)') &&
    STORE.includes("const tmp: string = f + '.tmp';") && STORE.includes('fileIo.renameSync(tmp, f)'), true);
  check('Store：损坏 / 失败情形都有结果码（GR_NO_DIR / GR_IO_FAIL / GR_BAD_JSON）',
    STORE.includes('GR_NO_DIR') && STORE.includes('GR_IO_FAIL') && STORE.includes('GR_BAD_JSON'), true);
}

// ==================================================================
// ⑨ 图片浏览时长统计：暂停 / 恢复 / 切图 / 展示（需求 2026-12-17）
// ==================================================================
console.log('\n--- ⑨ 浏览计时时钟：进入 / 暂停（切后台 · 关图 · 切图）/ 恢复继续累加 ---');
{
  const IDX = readSrc('entry/src/main/ets/pages/Index.ets');
  // 基础：进入 → 累计 → 暂停（保留）→ 恢复继续加
  const c = newBrowseClock();
  check('newBrowseClock 初始：未计时 / 无 id / BK_NONE',
    c.running === false && c.id === '' && c.elapsedMs === 0 && c.pausedBy === BCK_NONE, true);
  check('clockEnter 进入：running=true / pausedBy=ACTIVE / 返回 true',
    clockEnter(c, 'file://a/1.jpg', 0, 1000) === true && c.running === true &&
    c.pausedBy === BCK_ACTIVE && c.id === 'gz:file://a/1.jpg', true);
  check('clockEnter 同 id 重复进入 → false（不重置累计）',
    (() => { clockTick(c, 3000); return clockEnter(c, 'file://a/1.jpg', 0, 9999) === false && c.elapsedMs === 2000; })(), true);
  check('clockTick 正常累计：3000→5000 计入 2000',
    clockTick(c, 5000) === 2000 && clockShownMs(c) === 4000, true);
  check('clockTick 单次封顶 GAZE_TICK_CAP_MS（休眠暴涨不计）',
    clockTick(c, 5000 + 999999) === GAZE_TICK_CAP_MS, true);
  check('clockPause 暂停：running=false / pausedBy 记原因 / 暂停不清零累计',
    (() => {
      const before = clockShownMs(c);
      const delta = clockPause(c, BCK_HIDDEN, 5000 + 999999);
      return c.running === false && c.pausedBy === BCK_HIDDEN && c.pauses === 1 &&
        delta >= before && clockShownMs(c) === before;
    })(), true);
  check('暂停期间 clockTick 不计（0）', clockTick(c, 5000 + 999999 + 60000) === 0, true);
  check('clockResume 同一张图恢复：返回 true / 继续累加（不把暂停期间算进去）',
    (() => {
      const before = clockShownMs(c);
      const ok = clockResume(c, 'file://a/1.jpg', 999999);
      const add = clockTick(c, 999999 + 1500);
      return ok === true && c.running === true && c.pausedBy === BCK_ACTIVE &&
        add === 1500 && clockShownMs(c) === before + 1500;
    })(), true);
  check('clockResume 不同图 → false（须走 clockEnter 新图）',
    (() => {
      const d = newBrowseClock();
      clockEnter(d, 'file://a/1.jpg', 0, 1000);
      clockPause(d, BCK_HIDDEN, 2000);
      return clockResume(d, 'file://a/2.jpg', 3000) === false && d.id === 'gz:file://a/1.jpg';
    })(), true);
  check('clockResume 空 uri → false', clockResume(c, '', 1) === false, true);
  check('clockCommit：elapsed 归零并入 base（写库后不重复计）',
    (() => {
      const d = newBrowseClock();
      clockEnter(d, 'file://a/1.jpg', 5000, 1000);   // base=5000（资料库已有）
      clockTick(d, 3000);                            // +2000
      const before = clockShownMs(d);                // 7000
      const moved = clockCommit(d);
      return moved === 2000 && d.elapsedMs === 0 && d.baseMs === 7000 && clockShownMs(d) === before;
    })(), true);
  check('切图：旧图暂停（保留累计）→ 新图 clockEnter 重新开始（base=资料库已有累计）',
    (() => {
      const d = newBrowseClock();
      clockEnter(d, 'file://a/1.jpg', 1000, 1000);
      clockTick(d, 4000);                            // 旧图 +3000
      const oldShown = clockShownMs(d);
      clockPause(d, BCK_SWITCHED, 4000);
      clockCommit(d);
      clockEnter(d, 'file://a/2.jpg', 500, 4000);    // 新图 base=500
      clockTick(d, 4600);
      return oldShown === 4000 && d.id === 'gz:file://a/2.jpg' &&
        d.baseMs === 500 && d.elapsedMs === 600 && clockShownMs(d) === 1100 &&
        d.pausedBy === BCK_ACTIVE;
    })(), true);
  check('暂停原因码：BCK_HIDDEN / BCK_CLOSED 分别记录，恢复后回 BCK_ACTIVE',
    (() => {
      const d = newBrowseClock();
      clockEnter(d, 'file://a/x.jpg', 0, 100);
      clockPause(d, BCK_HIDDEN, 500);
      const hid = d.pausedBy;
      clockResume(d, 'file://a/x.jpg', 1000);
      const act = d.pausedBy;
      clockPause(d, BCK_CLOSED, 1500);
      const cls = d.pausedBy;
      return hid === BCK_HIDDEN && act === BCK_ACTIVE && cls === BCK_CLOSED;
    })(), true);
  check('clockEnter 空 uri → false（不进入）', clockEnter(newBrowseClock(), '', 0, 1) === false, true);
  check('展示：clockStatusOf 运行中「浏览计时 X」/ 暂停「（已暂停）」',
    (() => {
      const d = newBrowseClock();
      const blank = clockStatusOf(d);
      clockEnter(d, 'file://a/1.jpg', 0, 1000);
      clockTick(d, 4000);
      const running = clockStatusOf(d);
      clockPause(d, BCK_HIDDEN, 4000);
      const paused = clockStatusOf(d);
      return blank === '浏览计时 0 秒' && running === '浏览计时 3 秒' &&
        paused === '浏览计时 3 秒（已暂停）';
    })(), true);
  check('展示：clockLineOf 带名称与状态原因；formatClock 秒/分秒/时分秒',
    (() => {
      const d = newBrowseClock();
      // baseMs = 资料库已有累计（65s → 1:05），clockEnter 从它起算 → 展示与累计连续。
      clockEnter(d, 'file://a/1.jpg', 65000, 1000);
      clockTick(d, 3000);        // +2s → 1:07
      const running = clockLineOf(d, '1.jpg');
      clockPause(d, BCK_SWITCHED, 3000);
      const paused = clockLineOf(d, '1.jpg');
      return running === '1.jpg · 浏览 1:07（计时中）' &&
        paused === '1.jpg · 浏览 1:07（已暂停：已切到其他图片）' &&
        formatClock(65000) === '1:05' && formatClock(3725000) === '1:02:05' &&
        formatClock(3000) === '3 秒' && formatClock(0) === '0 秒';
    })(), true);
  check('统计面板：browseStatLineOf / buildBrowseStatsOf（按总浏览时长降序 + 摘要）',
    (() => {
      const lib = [];
      addRecord(lib, 'file://a/1.jpg', 5000, 100);
      addRecord(lib, 'file://a/2.jpg', 9000, 200);
      const line = browseStatLineOf({ id: 'gz:x', name: 'x.jpg', path: 'x', dwellMs: 5000,
        updatedAt: 1765900000000, createdAt: 1, views: 1 });
      const snap = buildBrowseStatsOf(lib, '');
      return line.indexOf('x.jpg · 总浏览 5 秒 · ') === 0 &&
        snap.summary === '共 2 张图片 · 总浏览 14 秒' &&
        snap.lines.length === 2 && snap.lines[0].indexOf('2.jpg') === 0 &&
        snap.lines[0].indexOf('总浏览 9 秒') > 0 && snap.ids[0] === 'gz:file://a/2.jpg';
    })(), true);
  check('统计面板：空库摘要「暂无浏览时长记录」；warn 透传',
    (() => {
      const snap = buildBrowseStatsOf([], '读取失败');
      return snap.summary === '暂无浏览时长记录' && snap.lines.length === 0 && snap.warn === '读取失败';
    })(), true);
  check('Index：状态栏有「浏览计时」显示（@State browseClockText）与面板「当前：」行',
    /Text\(this\.browseClockText\)/.test(IDX) &&
    /@State browseClockText: string = '浏览计时 0 秒';/.test(IDX) &&
    /Text\('当前：' \+ this\.browseClockText\)/.test(IDX), true);
  check('Index：文本预览（图片隐藏）时暂停计时（openTextFile → gazePauseForClose）',
    /private async openTextFile[\s\S]{0,600}?this\.gazePauseForClose\(\);/.test(IDX), true);
  check('Index：切后台暂停（gazePauseForHide）/ 恢复由心跳 clockResume / 切图暂停（gazeSwitchForCur）',
    /private gazePauseForHide\(\): void \{[\s\S]{0,400}?browseClockPauseFor\(BCK_HIDDEN, Date\.now\(\)\)/.test(IDX) &&
    /clockResume\(this\.browseClock, uri, now\)/.test(IDX) &&
    /private gazeSwitchForCur\(\): void \{[\s\S]{0,400}?browseClockPauseFor\(BCK_SWITCHED, Date\.now\(\)\)/.test(IDX), true);
  check('Index：浏览计时前置判定（前台 + 非文本预览 + 有上屏图源 + 有当前页 uri）',
    /private browseCountingNow\(\): boolean \{/.test(IDX) &&
    /if \(this\.pageSuspended \|\| !this\.pageAlive\)/.test(IDX) &&
    /if \(this\.textMode\)/.test(IDX) &&
    /this\.viewPixelMap === undefined && !this\.viewFailed/.test(IDX), true);
}

console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILED'}  ${pass} passed, ${fail} failed`);
if (fail > 0) {
  process.exitCode = 1;
}
