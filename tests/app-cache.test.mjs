/**
 * 应用缓存持久化长期存储 / 命中账本 / 100MB 回卷回归 —— 2026-12-21 R312。
 *
 *   node --experimental-strip-types tests/app-cache.test.mjs
 *
 * 覆盖：全可打印编码与脏值 · 行 / 层 / 全文编解码往返 · 占用量核算与有界性 ·
 *      命中账本（跨会话累计 / LRU 提头 / 归一）· 100MB 回卷闭环（含单条超限、
 *      空表、重复回卷稳定）· 端到端「落地 → 落盘 → 重启 → 命中 → 内容变化 → 回卷」·
 *      并发不变性与数据一致性 · Index / IndexSupport 源码契约。
 */

import { readFileSync } from 'node:fs';
import {
  AC_LIMIT_BYTES, AC_MAX_CHARS, AC_SAVE_MAX_CHARS, AC_MAX_ENTRIES, AC_MAX_ROWS,
  AC_MAX_FIELD, AC_HIT_CAP, AC_OK, AC_ROLL,
  acSafeNumOf, acSafeFieldOf, acEscOf, acUnescOf, acRowOf, acEntryOf,
  acEncodeRowOf, acDecodeRowOf, acEncodeEntryOf, acDecodeEntryOf,
  acBytesOf, acEncodeTextOf, acDecodeTextOf, acLedgerOf, acMergeOf,
  acHitOf, acPlanOf, acRolloverOf, acFormatOf, acStatTextOf, acRollHintOf
} from '../entry/src/main/ets/common/AppCache.ts';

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
const SUP = readFileSync(new URL('../entry/src/main/ets/model/IndexSupport.ets', import.meta.url), 'utf8');
const AC = readFileSync(new URL('../entry/src/main/ets/common/AppCache.ts', import.meta.url), 'utf8');
const AC_CODE = stripComments(AC);

const P = 'file://docs/NAS/图片档案/2026';
const Q = 'file://docs/NAS/图片档案/2025';
const NOW = 1766000000000;
function rowOf(i, name) {
  return acRowOf(P + '/' + i + '.heic', name === undefined ? 'DSC_' + i + '.HEIC' : name,
    1024 * (i + 1), NOW + i, 0, i);
}
function rowsOf(n) {
  const out = [];
  for (let i = 0; i < n; i++) { out.push(rowOf(i)); }
  return out;
}
function entryOf(path, label, n, hits) {
  return acEntryOf(path, label, NOW, hits === undefined ? 0 : hits, rowsOf(n));
}

console.log('--- ① 常量 / 转义 / 归一（全可打印、零控制字符、零 SDK）---');
{
  check('100MB 上限与编码上限同源，层数与 R42 一致',
    AC_LIMIT_BYTES === 100 * 1024 * 1024 && AC_MAX_CHARS === AC_LIMIT_BYTES &&
    AC_MAX_ENTRIES === 12 && AC_MAX_ROWS === 4000, true);
  check('双护栏：preferences 实用写入上限更紧，与 100MB 共用回卷真值源',
    AC_SAVE_MAX_CHARS === 256 * 1024 && AC_SAVE_MAX_CHARS < AC_LIMIT_BYTES, true);
  check('计划码与命中饱和上限', AC_OK === 0 && AC_ROLL === 1 && AC_HIT_CAP === 1000000000, true);
  const tricky = '中文 名字;,|#%\n\t/\\😀';
  const esc = acEscOf(tricky);
  check('转义后全可打印 ASCII，分隔符 / 控制字符全部消失',
    /^[\x20-\x7E]*$/.test(esc) && !/[;,|#%\s]/.test(esc.replace(/%[0-9A-F]{2}/g, '')) &&
    esc.indexOf('%') >= 0, true);
  check('转义/反转义严格互逆（含中文、代理对、% 自身）', acUnescOf(esc), tricky);
  check('坏 %XX 序列回空串，绝不抛异常', acUnescOf('%ZZ%'), '');
  check('空串 / 非字符串归空，超长字段收敛',
    acEscOf('') === '' && acSafeFieldOf(undefined, 0) === '' &&
    acSafeFieldOf('x'.repeat(5000), 0).length === AC_MAX_FIELD, true);
  check('数值归一：NaN / Infinity / 负一律 0，cap 封顶',
    acSafeNumOf(NaN, 0) === 0 && acSafeNumOf(Infinity, 0) === 0 &&
    acSafeNumOf(-3, 0) === 0 && acSafeNumOf(9, 5) === 5, true);
  const r = acRowOf('u', 'n', NaN, Infinity, -1, 7);
  check('行归一：未知 size / mtime / itemIndex 回默认，0 保留为 0',
    r.size === -1 && r.mtime === 0 && r.kind === 0 && r.itemIndex === 7 &&
    acRowOf('u', 'n', 0, 0, 0, -1).size === 0 &&
    acRowOf('u', 'n', 0, 0, 0, -1).itemIndex === -1, true);
}

console.log('\n--- ② 行 / 层编解码往返与坏数据跳过 ---');
{
  const r = acRowOf('file://docs/A/a%2Cb.jpg', '中文 名字;带|分隔符', 2048, NOW, 0, 3);
  const line = acEncodeRowOf(r);
  check('行编码字段数 6、无裸分隔符', line.split(',').length === 6 && line.indexOf('|') < 0, true);
  check('行往返逐字段相等', acDecodeRowOf(line), r);
  check('坏行（字段数 / NaN / 空 uri / 空 name / 坏转义）一律 undefined',
    acDecodeRowOf('a,b,1,2,3') === undefined &&
    acDecodeRowOf('a,b,NaN,2,3,4') === undefined &&
    acDecodeRowOf(',b,1,2,3,4') === undefined &&
    acDecodeRowOf('a,,1,2,3,4') === undefined &&
    acDecodeRowOf('%ZZ,b,1,2,3,4') === undefined, true);
  const e = acEntryOf(P, '2026', NOW, 2, [r, rowOf(2)]);
  const eline = acEncodeEntryOf(e);
  const back = acDecodeEntryOf(eline, AC_MAX_ROWS);
  check('层往返：path / label / at / hits / 完整 rows 全相等', back, e);
  check('层编码 head 四字段、rows 用 | 分隔', eline.split('|')[0].split(',').length === 4 &&
    eline.split('|').length === 3, true);
  check('坏层（head 字段数 / 空 path / NaN at）一律 undefined',
    acDecodeEntryOf('p,L,1', 100) === undefined &&
    acDecodeEntryOf(',L,1,2', 100) === undefined &&
    acDecodeEntryOf('p,L,NaN,2', 100) === undefined, true);
  const many = acDecodeEntryOf(acEncodeEntryOf(acEntryOf(P, 'L', 1, 0, rowsOf(30))), 5);
  check('层解码行数封顶，坏行跳过但好行保序', many.rows.length === 5 && many.rows[0].name === 'DSC_0.HEIC', true);
}

console.log('\n--- ③ 全文编解码、占用量核算与有界性 ---');
{
  const es = [entryOf(P, '2026', 3, 2), entryOf(Q, '2025', 2, 1)];
  const txt = acEncodeTextOf({ hits: 7, entries: es }, AC_MAX_CHARS);
  check('占用量 = 落盘文本长度（字符数即可打印 ASCII 字节数）',
    acBytesOf(es, 7), txt.length);
  check('编码文本全可打印、只有一个 # 头', /^[\x20-\x7E]*$/.test(txt) &&
    (txt.split('#').length - 1) === 1, true);
  const back = acDecodeTextOf(txt, AC_MAX_ENTRIES, AC_MAX_ROWS);
  check('全文往返：命中数 / 层数 / 每层 rows 全相等',
    back.hits === 7 && back.entries.length === 2 &&
    back.entries[0].rows.length === 3 && back.entries[1].rows.length === 2 &&
    back.entries[0].rows[1].name === 'DSC_1.HEIC', true);
  check('空表仍保留命中数头（回卷清层后累计命中不丢）',
    acEncodeTextOf({ hits: 9, entries: [] }, AC_MAX_CHARS), '9#');
  check('空表占用 = 头长度', acBytesOf([], 9), 2);
  check('缺 key / 空串 / 无 # / 坏头 / 脏文本一律安全回退',
    acDecodeTextOf('', 12, 4000).hits === 0 &&
    acDecodeTextOf('bad-text', 12, 4000).entries.length === 0 &&
    acDecodeTextOf('NaN#p,L,1,2', 12, 4000).hits === 0 &&
    acDecodeTextOf('7#bad%ZZ,L,1,2', 12, 4000).entries.length === 0, true);
  check('同路径重复保留最后一份',
    acDecodeTextOf('3#' + acEncodeEntryOf(entryOf(P, '旧', 1, 0)) + ';' +
      acEncodeEntryOf(entryOf(P, '新', 2, 5)), 12, 4000).entries[0].label, '新');
  check('编码总长封顶：丢尾部整层，绝不截断出半条记录',
    acEncodeTextOf({ hits: 1, entries: es }, 40) === '1#' &&
    acEncodeTextOf({ hits: 1, entries: es }, 400).length <= 400 &&
    acEncodeTextOf({ hits: 1, entries: es }, 400).split(';').length <= 2, true);
  const over = [];
  for (let i = 0; i < 20; i++) { over.push(acEntryOf('file://docs/L' + i, 'L', 1, 0, rowsOf(1))); }
  check('解码层数封顶且保留队头（最新）',
    acDecodeTextOf(acEncodeTextOf({ hits: 0, entries: over }, AC_MAX_CHARS),
      AC_MAX_ENTRIES, AC_MAX_ROWS).entries[0].path, 'file://docs/L0');
}

console.log('\n--- ④ 命中账本 / LRU 合并 / 归一（跨会话累计）---');
{
  const es = [entryOf(P, '2026', 3, 2), entryOf(Q, '2025', 2, 1)];
  const before = { hits: 7, entries: es };
  const hit = acHitOf(before, Q);
  check('命中：累计 +1、该层 +1、命中层提到队头',
    hit.hits === 8 && hit.entries[0].path === Q && hit.entries[0].hits === 2 &&
    hit.entries[1].path === P, true);
  check('命中不修改入参（纯函数不变性）',
    before.hits === 7 && before.entries[0].path === P && before.entries[1].hits === 1, true);
  const miss = acHitOf(before, 'file://docs/不存在');
  check('账本里没有的层：累计仍 +1，层集合不动',
    miss.hits === 8 && miss.entries.length === 2 && miss.entries[0].path === P, true);
  check('命中数饱和到 AC_HIT_CAP，绝不溢出',
    acHitOf({ hits: AC_HIT_CAP, entries: [] }, P).hits, AC_HIT_CAP);
  const merged = acMergeOf(es, acEntryOf(P, '2026 新', NOW, 9, rowsOf(4)), AC_MAX_ENTRIES);
  check('合并：同 path 覆盖、新层放队头、其余保序',
    merged.length === 2 && merged[0].label === '2026 新' && merged[0].rows.length === 4 &&
    merged[1].path === Q, true);
  const big = [];
  for (let i = 0; i < 20; i++) { big.push(acEntryOf('file://docs/L' + i, 'L', 1, 0, rowsOf(1))); }
  check('合并裁尾到上限（队头最新优先）',
    acMergeOf(big, acEntryOf('NEW', 'N', NOW, 0, rowsOf(1)), AC_MAX_ENTRIES).length === AC_MAX_ENTRIES &&
    acMergeOf(big, acEntryOf('NEW', 'N', NOW, 0, rowsOf(1)), AC_MAX_ENTRIES)[0].path === 'NEW', true);
  const norm = acLedgerOf({ hits: NaN, entries: big });
  check('账本归一：脏命中数回 0、层数封顶、每层行数有界',
    norm.hits === 0 && norm.entries.length === AC_MAX_ENTRIES &&
    norm.entries[0].path === 'file://docs/L0', true);
}

console.log('\n--- ⑤ 100MB 回卷闭环（超限 → 淘汰最旧 → 稳定状态）---');
{
  const es = [entryOf(P, '2026', 3, 2), entryOf(Q, '2025', 2, 1),
    acEntryOf('file://docs/OLD', 'OLD', NOW, 0, rowsOf(2))];
  const bytes = acBytesOf(es, 7);
  check('计划：限制内 OK / 超限 ROLL',
    acPlanOf(es, 7, bytes) === AC_OK && acPlanOf(es, 7, bytes - 1) === AC_ROLL, true);
  const roll = acRolloverOf(es, 7, bytes - 1);
  check('回卷：淘汰队尾最旧层、占用回到限制内、路径可交给内存 LRU 同步裁',
    roll.rolled && roll.evicted === 1 && roll.paths[0] === 'file://docs/OLD' &&
    roll.bytes <= bytes - 1 && roll.entries.length === 2 && roll.entries[0].path === P, true);
  check('回卷后重复检查稳定（不再淘汰），命中账本仍在',
    acRolloverOf(roll.entries, 7, bytes - 1).rolled === false &&
    acPlanOf(roll.entries, 7, bytes - 1) === AC_OK &&
    acEncodeTextOf({ hits: 7, entries: roll.entries }, AC_MAX_CHARS).indexOf('7#') === 0, true);
  const single = acRolloverOf([entryOf(P, 'P', 3, 0)], 7, 10);
  check('单条就超上限 → 一路淘汰到空表（占用 0，确定的稳定状态）',
    single.rolled && single.evicted === 1 && single.entries.length === 0 &&
    single.bytes === acBytesOf([], 7) && single.bytes <= 10, true);
  check('空表回卷不淘汰、无死循环',
    acRolloverOf([], 7, 10).rolled === false && acRolloverOf([], 7, 0).bytes === acBytesOf([], 7), true);
  check('回卷清掉层后累计命中数仍保留（写在文本头）',
    acEncodeTextOf({ hits: 42, entries: [] }, AC_MAX_CHARS), '42#');
  check('回卷诊断文案与状态栏文案',
    acRollHintOf(single).indexOf('缓存回卷') === 0 &&
    acRollHintOf({ rolled: false }).indexOf('限制内') > 0 &&
    acStatTextOf(7, bytes, AC_LIMIT_BYTES).indexOf('缓存命中 7 次 · 占用 ') === 0 &&
    acStatTextOf(7, bytes, AC_LIMIT_BYTES).indexOf(' / 100 MB') > 0, true);
  check('占用量格式化：B / KB / MB 三档',
    acFormatOf(900) === '900 B' && acFormatOf(2048) === '2 KB' &&
    acFormatOf(AC_LIMIT_BYTES) === '100 MB', true);
  const bulky = [];
  for (let i = 0; i < 12; i++) {
    bulky.push(acEntryOf('file://docs/B' + i, 'B', NOW, 0, rowsOf(200)));
  }
  const bbytes = acBytesOf(bulky, 3);
  const br = acRolloverOf(bulky, 3, AC_SAVE_MAX_CHARS);
  const btext = acEncodeTextOf({ hits: 3, entries: br.entries }, AC_SAVE_MAX_CHARS);
  check('写入护栏：大账本超过 256KB → 淘汰最旧层回到限制内',
    bbytes > AC_SAVE_MAX_CHARS && br.rolled && br.bytes <= AC_SAVE_MAX_CHARS, true);
  check('写入护栏回卷后编码绝不丢层：占用量 = 落盘文本长度（无内存/磁盘漂移）',
    btext.length === br.bytes &&
    acDecodeTextOf(btext, AC_MAX_ENTRIES, AC_MAX_ROWS).entries.length === br.entries.length, true);
}

console.log('\n--- ⑥ 端到端：落地 → 落盘 → 重启 → 命中 → 内容变化 → 回卷 → 正常运行 ---');
{
  // 模拟 Index 侧的两个收口：cacheDirRows → recordAppCache；findDirRowsCache → noteAppCacheHit。
  let disk = '';                       // preferences 里的独立 key
  let ledger = { hits: 0, entries: [] };
  let memLru = [];                     // R42 dirRowsCache（与账本同序）
  let listCalls = 0;                   // 真实 fs.listFile 次数

  function save() {
    disk = acEncodeTextOf(ledger, AC_SAVE_MAX_CHARS);
  }
  function reboot() {
    listCalls = 0;
    ledger = acDecodeTextOf(disk, AC_MAX_ENTRIES, AC_MAX_ROWS);
    // 与 Index.restoreAppCache 同口径：解码后先做一次脏数据自愈回卷，再回填内存 LRU。
    const heal = acRolloverOf(ledger.entries, ledger.hits, AC_SAVE_MAX_CHARS);
    ledger = { hits: ledger.hits, entries: heal.entries };
    memLru = ledger.entries.map(e => ({ path: e.path, label: e.label, rows: e.rows }));
    if (heal.rolled) { save(); }
  }
  function record(path, label, rows) {
    // 同路径先按 sameDirPath 口径去重（这里用精确串，Index 侧用模糊匹配，语义同构）。
    const kept = ledger.entries.filter(e => e.path !== path);
    const old = ledger.entries.find(e => e.path === path);
    ledger = { hits: ledger.hits,
      entries: acMergeOf(kept, acEntryOf(path, label, NOW, old === undefined ? 0 : old.hits, rows),
        AC_MAX_ENTRIES) };
    memLru = ledger.entries.map(e => ({ path: e.path, label: e.label, rows: e.rows }));
    rollIfNeeded();
    save();
  }
  function hit(path) {
    if (!memLru.some(e => e.path === path)) { listCalls++; return false; }  // 未命中才真实列举
    ledger = acHitOf(ledger, path);
    memLru = ledger.entries.map(e => ({ path: e.path, label: e.label, rows: e.rows }));
    save();
    return true;
  }
  function rollIfNeeded() {
    const lim = AC_SAVE_MAX_CHARS < AC_LIMIT_BYTES ? AC_SAVE_MAX_CHARS : AC_LIMIT_BYTES;
    if (acPlanOf(ledger.entries, ledger.hits, lim) !== AC_ROLL) { return; }
    const roll = acRolloverOf(ledger.entries, ledger.hits, lim);
    ledger = { hits: ledger.hits, entries: roll.entries };
    const paths = roll.paths;
    memLru = memLru.filter(e => !paths.includes(e.path));
    save();
  }

  // ① 首次真实列举三层 → 落盘
  record(P, '2026', rowsOf(3));
  record(Q, '2025', rowsOf(2));
  record('file://docs/OLD', 'OLD', rowsOf(2));
  check('落地三层，编码文本全可打印且占用与账本一致',
    ledger.entries.length === 3 && /^[\x20-\x7E]*$/.test(disk) &&
    acBytesOf(ledger.entries, ledger.hits) === disk.length, true);

  // ② 退出重开
  reboot();
  check('重启后正确恢复：三层 rows 与命中账本都在，零额外 listFile',
    memLru.length === 3 && memLru[0].path === 'file://docs/OLD' && memLru[0].rows.length === 2 &&
    ledger.hits === 0 && listCalls === 0, true);
  reboot();
  check('恢复链二次调用不清空缓存（幂等，只读名单态补恢复同链）',
    memLru.length === 3 && ledger.hits === 0 && listCalls === 0, true);
  check('重启后命中缓存：零真实列举，累计命中 +1',
    hit(P) && listCalls === 0 && ledger.hits === 1, true);
  save(); reboot();
  check('再重启命中次数仍为 1（跨会话累计可恢复）', ledger.hits === 1 && hit(Q) && ledger.hits === 2, true);

  // ③ 新增 / 删除（同路径重新落地，保留该层原命中数）
  const oldHits = ledger.entries.find(e => e.path === P).hits;
  record(P, '2026', rowsOf(4));
  check('内容变化落地：rows 更新、队头最新、该层命中数不丢',
    ledger.entries[0].path === P && ledger.entries[0].rows.length === 4 &&
    ledger.entries[0].hits === oldHits && acBytesOf(ledger.entries, ledger.hits) === disk.length, true);
  save(); reboot();
  check('变化后重启仍恢复新 rows、零列举', memLru[0].rows.length === 4 && listCalls === 0, true);

  // ④ 并发：连续快速命中 / 落地交替，累计与视图始终一致
  for (let i = 0; i < 30; i++) { hit(i % 2 === 0 ? P : Q); }
  check('并发式连续命中：累计数精确、账本与内存 LRU 同序同集合',
    ledger.hits === 32 && ledger.entries.length === memLru.length &&
    ledger.entries.every((e, i) => e.path === memLru[i].path), true);

  // ⑤ 人为把上限压到当前占用以下，模拟「占用超过限制」触发自动回卷
  const before = acBytesOf(ledger.entries, ledger.hits);
  const tight = Math.floor(before / 2);
  const roll = acRolloverOf(ledger.entries, ledger.hits, tight);
  ledger = { hits: ledger.hits, entries: roll.entries };
  memLru = memLru.filter(e => !roll.paths.includes(e.path));
  save();
  check('超限自动回卷：淘汰最旧层、占用回到限制内、两份视图一致',
    roll.rolled && roll.bytes <= tight && ledger.entries.length === memLru.length &&
    acPlanOf(ledger.entries, ledger.hits, tight) === AC_OK, true);
  check('回卷后再回卷保持稳定，且累计命中数不回退',
    acRolloverOf(ledger.entries, ledger.hits, tight).rolled === false && ledger.hits === 32, true);
  reboot();
  check('回卷落盘后重启：仍稳定、命中数 32、无重复列举',
    acPlanOf(ledger.entries, ledger.hits, tight) === AC_OK && ledger.hits === 32 && listCalls === 0, true);

  // ⑥ 一致性兜底：坏 key / 脏文本 ⇒ 空缓存，应用退化为真实列举，功能不受损
  disk = 'garbage#%%%,NaN,0';
  reboot();
  check('脏数据回退空缓存：未命中才真实列举（应用正常运行）',
    memLru.length === 0 && ledger.hits === 0 && hit(P) === false && listCalls === 1, true);
}

console.log('\n--- ⑦ 真实 100MB 上限触发（大目录护栏）---');
{
  // 每层 4000 行 × 1024 中文名（URI 编码膨胀约 9 倍/字），单层约 36MB。
  const long = '星'.repeat(1000);
  function huge(i) {
    const rows = [];
    for (let k = 0; k < 4000; k++) {
      rows.push(acRowOf('file://docs/H' + i + '/' + k, long, 1024, NOW, 0, k));
    }
    return acEntryOf('file://docs/H' + i, 'H' + i, NOW, 0, rows);
  }
  const es = [huge(0), huge(1), huge(2)];
  const bytes = acBytesOf(es, 0);
  check('三层大目录确实超过 100MB，判据给出 ROLL',
    bytes > AC_LIMIT_BYTES && acPlanOf(es, 0, AC_LIMIT_BYTES) === AC_ROLL, true);
  const roll = acRolloverOf(es, 0, AC_LIMIT_BYTES);
  check('自动回卷后占用 ≤ 100MB 且再次检查稳定',
    roll.rolled && roll.bytes <= AC_LIMIT_BYTES &&
    acPlanOf(roll.entries, 0, AC_LIMIT_BYTES) === AC_OK &&
    acRolloverOf(roll.entries, 0, AC_LIMIT_BYTES).rolled === false, true);
  check('编码文本永不超过理论上限（preferences value 有界）',
    acEncodeTextOf({ hits: 0, entries: es }, AC_MAX_CHARS).length <= AC_MAX_CHARS, true);
  check('100MB 需求阈值与 256KB 写入护栏共用同一套回卷真值源',
    AC_SAVE_MAX_CHARS < AC_LIMIT_BYTES &&
    acPlanOf(es, 0, AC_SAVE_MAX_CHARS) === AC_ROLL &&
    acRolloverOf(es, 0, AC_SAVE_MAX_CHARS).bytes <= AC_SAVE_MAX_CHARS, true);
}

console.log('\n--- ⑧ Index / IndexSupport 源码契约（防回退到「不持久化 / 不回卷」）---');
{
  check('独立 key 定义与 import',
    SUP.includes("export const POS_KEY_APP_CACHE: string = 'lastAppCache';") &&
    IDX.includes('POS_KEY_APP_CACHE,') &&
    IDX.includes("} from '../common/AppCache';"), true);
  check('独立 try 读回，失败只 warn 不破坏既有恢复链',
    /const rawAppCache = await p\.get\(POS_KEY_APP_CACHE, ''\);/.test(IDX) &&
    /this\.savedAppCacheRaw = '';\s*\n\s*hilog\.warn\(DOMAIN, TAG, 'read app cache failed/.test(IDX), true);
  check('restoreUpCache 在所有分支（含空缓存 early return）先恢复应用缓存',
    /private restoreUpCache\(base: string\): number \{[\s\S]{0,900}this\.restoreAppCache\(\);/.test(IDX) &&
    /private restoreAppCache\([\s\S]{0,1600}acDecodeTextOf\(/.test(IDX) &&
    /private restoreAppCache\([\s\S]{0,2600}this\.dirRowsCache = out;/.test(IDX), true);
  check('恢复幂等：restoreUpCache 二次调用不洗掉已恢复账本',
    /private restoreAppCache\([\s\S]{0,600}this\.savedAppCacheRaw\.length === 0/.test(IDX) &&
    /private restoreAppCache\([\s\S]{0,900}this\.syncAppCacheStat\(\);/.test(IDX) &&
    (IDX.match(/this\.restoreUpCache\(/g) || []).length === 2, true);
  check('双护栏接线：100MB 阈值 + 实用写入上限共用真值源',
    IDX.includes('AC_SAVE_MAX_CHARS') && AC.includes('AC_SAVE_MAX_CHARS') &&
    /private rollAppCacheIfNeeded[\s\S]{0,600}AC_SAVE_MAX_CHARS < AC_LIMIT_BYTES/.test(IDX) &&
    /private encodeAppCacheForSave[\s\S]{0,300}AC_SAVE_MAX_CHARS/.test(IDX) &&
    /private restoreAppCache[\s\S]{0,1600}AC_SAVE_MAX_CHARS/.test(IDX), true);
  check('4 处写盘点同批写第四个 key（异步 2 / 同步 2，共用 upCacheDirty）',
    (IDX.match(/await store\.put\(POS_KEY_APP_CACHE, this\.encodeAppCacheForSave\(\)\);/g) || []).length === 2 &&
    (IDX.match(/store\.putSync\(POS_KEY_APP_CACHE, this\.encodeAppCacheForSave\(\)\);/g) || []).length === 2, true);
  check('真实列举零 IO 落地账本（cacheDirRows → recordAppCache）',
    /private cacheDirRows[\s\S]{0,1500}this\.recordAppCache\(base, label, rows\);/.test(IDX) &&
    /private recordAppCache[\s\S]{0,1400}acMergeOf\(/.test(IDX) &&
    /private recordAppCache[\s\S]{0,1400}this\.upCacheDirty = true;/.test(IDX), true);
  check('命中即记账（findDirRowsCache → noteAppCacheHit），账本与 LRU 同序',
    /this\.dirRowsCache\.unshift\(e\);[\s\S]{0,240}this\.noteAppCacheHit\(e\);/.test(IDX) &&
    /private noteAppCacheHit[\s\S]{0,900}acHitOf\(/.test(IDX), true);
  check('100MB 回卷护栏：判据 + 淘汰 + 两份视图同步裁',
    /private rollAppCacheIfNeeded[\s\S]{0,600}acPlanOf\(/.test(IDX) &&
    /private rollAppCacheIfNeeded[\s\S]{0,900}acRolloverOf\(/.test(IDX) &&
    /private rollAppCacheIfNeeded[\s\S]{0,2200}this\.dirRowsCache = out;/.test(IDX) &&
    /private rollAppCacheIfNeeded[\s\S]{0,2200}this\.appCacheDisk = roll\.entries;/.test(IDX), true);
  check('状态栏显示命中次数与当前占用量（Text 与文案真值源）',
    IDX.includes('Text(this.appCacheStat)') &&
    /private syncAppCacheStat[\s\S]{0,400}acStatTextOf\(/.test(IDX) &&
    /\.flexShrink\(0\)/.test(IDX), true);
  check('R42 / R310 / R311 关键链路逐字保留（零回归）',
    IDX.includes('private dirRowsCache: Array<DirRowsCacheEntry> = [];') &&
    IDX.includes('private cacheDirRows(base: string, label: string, rows: Array<ImageItem>): void {') &&
    IDX.includes("Text('预载 ' + this.cacheCount + ' 张')") &&
    (IDX.match(/await store\.put\(POS_KEY_UPCACHE_META, this\.encodeDirMetaForSave\(\)\);/g) || []).length === 2 &&
    (IDX.match(/await store\.put\(POS_KEY_DIRCOUNT_CACHE, this\.encodeDirCountForSave\(\)\);/g) || []).length === 2, true);
  check('新真值源零 SDK / 零文件 IO / 零异步 / 零 throw / 零全局可变状态',
    /@ohos\.|\bfs\./.test(AC_CODE) === false &&
    /\bawait\s|\bthrow\s+/.test(AC_CODE) === false &&
    /^(let|var)\s/m.test(AC_CODE) === false &&
    /export function acRolloverOf\(/.test(AC_CODE) &&
    /export function acEncodeTextOf\(/.test(AC_CODE) &&
    /export function acDecodeTextOf\(/.test(AC_CODE), true);
}

console.log('\n--- 真机验证要点 ---');
console.log('  ① 覆盖装后进一个目录再退出重开 → 状态栏「缓存命中 N 次」不是 0 起步、进目录秒开；');
console.log('  ② 状态栏「占用 X / 100 MB」随列举层数增长，且退出重开后数字与退出前一致；');
console.log('  ③ 连续进出同一目录 → 命中次数只增不减，后台 hilog 无重复 listFile 洪泛；');
console.log('  ④ 用超大目录把占用顶过 100MB（或极端脏 key）→ hilog 出现「缓存回卷」，');
console.log('     占用回到 100MB 内、左右栏与翻页仍正常（退化为真实列举，不崩不白屏）；');
console.log('  ⑤ 回卷后退出重开 → 命中次数不回退、占用保持限制内、缓存仍能秒开；');
console.log('  ⑥ 删掉该 key 或写入脏文本 → 空缓存安全回退，R42 内存 LRU 照常工作。');

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
