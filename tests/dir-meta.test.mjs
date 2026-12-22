/**
 * 缓存目录「日期 / 大小」元数据与更新检测回归 —— 2026-12-21 R310。
 *
 *   node --experimental-strip-types tests/dir-meta.test.mjs
 *
 * 覆盖：编解码往返（中文 / 特殊字符）· 脏值容错 · 按名查 size/mtime ·
 *      更新检测 · 每次进入目录的缓存检查结论 · 端到端重启恢复 · Index 源码契约。
 */

import { readFileSync } from 'node:fs';
import {
  DM_SIZE_UNKNOWN, DM_MTIME_UNKNOWN, DM_MAX_ENTRIES, DM_MAX_CHARS, DM_MAX_NAMES,
  DM_CACHE_NONE, DM_CACHE_FRESH, DM_CACHE_STALE,
  encodeDirMetaText, decodeDirMetaText, dirMetaSizeOf, dirMetaMtimeOf,
  dirMetaFromRows, dirMetaMergeOf, dirMetaChangedOf, dirCacheStateOf, dirCacheHintOf
} from '../entry/src/main/ets/common/DirMetaCache.ts';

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

const IDX = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const SUP = readFileSync(new URL('../entry/src/main/ets/model/IndexSupport.ets', import.meta.url), 'utf8');

const P = '/storage/userExternal/NAS/图片档案/Collection';
const ROWS = [
  { name: '2026 合集', size: 4096, mtime: 1766000000000 },
  { name: 'a,b;c|d.jpg', size: 123456789, mtime: 1766000123000 },
  { name: '中文目录', size: -1, mtime: 0 },
];

console.log('--- ① 编解码往返：日期 / 大小逐条精确还原 ---');
{
  const entry = dirMetaFromRows(P, ROWS);
  check('dirMetaFromRows 三数组同长且同下标',
    entry.names.length === 3 && entry.sizes.length === 3 && entry.mtimes.length === 3, true);
  const text = encodeDirMetaText([entry], DM_MAX_CHARS);
  check('编码文本全可打印（无控制字符，preferences 安全）',
    /^[\x20-\x7E]+$/.test(text), true);
  const out = decodeDirMetaText(text, DM_MAX_ENTRIES);
  check('往返层数一致', out.length, 1);
  check('路径 / 名字（含 ; , | 与中文）逐字还原',
    out[0].path === P && out[0].names.join('|') === ROWS.map(r => r.name).join('|'), true);
  check('大小逐条还原', out[0].sizes.join(','), '4096,123456789,-1');
  check('日期（mtime）逐条还原', out[0].mtimes.join(','), '1766000000000,1766000123000,0');
  check('按名查大小 / 日期',
    dirMetaSizeOf(out[0], 'a,b;c|d.jpg') === 123456789 &&
    dirMetaMtimeOf(out[0], 'a,b;c|d.jpg') === 1766000123000, true);
  check('未知名 → -1 / 0',
    dirMetaSizeOf(out[0], '不存在') === DM_SIZE_UNKNOWN &&
    dirMetaMtimeOf(out[0], '不存在') === DM_MTIME_UNKNOWN, true);
  check('undefined 元数据 → -1 / 0',
    dirMetaSizeOf(undefined, '任何') === DM_SIZE_UNKNOWN &&
    dirMetaMtimeOf(undefined, '任何') === DM_MTIME_UNKNOWN, true);
}

console.log('--- ② 脏值 / 容量容错（配置缺失 / 读失败 / 异常回退）---');
{
  check('空文本 / 空数组 / 非法上限 → 空数组',
    decodeDirMetaText('', 12).length === 0 &&
    encodeDirMetaText([], DM_MAX_CHARS) === '' &&
    encodeDirMetaText([dirMetaFromRows(P, ROWS)], 0) === '', true);
  const dirty = '%E4%B8%AD%E6%96%87|x,notANumber,5|good,10,20||bad|%ZZ,1,2|z,1,2,3';
  const out = decodeDirMetaText(dirty, 12);
  check('坏数值 / 坏转义 / 字段数不对 / 空段一律跳过，只保留合法条',
    out.length === 1 && out[0].names.join('|') === 'good' &&
    out[0].sizes[0] === 10 && out[0].mtimes[0] === 20, true);
  check('非法 size / mtime 归一为 -1 / 0',
    (() => {
      const e = dirMetaFromRows(P, [{ name: 'x', size: NaN, mtime: Infinity },
        { name: 'y', size: -9, mtime: -1 }]);
      return e.sizes.join(',') === '-1,-1' && e.mtimes.join(',') === '0,0';
    })(), true);
  const many = Array.from({ length: 20 }, (_, i) =>
    dirMetaFromRows('/vol/d' + i, [{ name: 'n' + i, size: i, mtime: 1000 + i }]));
  check('层数封顶只留尾部 12 层',
    decodeDirMetaText(encodeDirMetaText(many, DM_MAX_CHARS), DM_MAX_ENTRIES).length, 12);
  const longNames = dirMetaFromRows('/vol/x',
    Array.from({ length: 100 }, (_, i) => ({ name: 'n' + i, size: i, mtime: i })));
  check('每层条目封顶 64',
    decodeDirMetaText(encodeDirMetaText([longNames], DM_MAX_CHARS), 12)[0].names.length,
    DM_MAX_NAMES);
  check('总长封顶不抛异常且不超上限',
    encodeDirMetaText(many, 120).length <= 120, true);
  check('同层重复保留最后一份',
    (() => {
      const a = dirMetaFromRows('/vol/dup', [{ name: 'a', size: 1, mtime: 1 }]);
      const b = dirMetaFromRows('/vol/dup', [{ name: 'b', size: 2, mtime: 2 }]);
      const t = encodeDirMetaText([a], 1000) + ';' + encodeDirMetaText([b], 1000);
      const o = decodeDirMetaText(t, 12);
      return o.length === 1 && o[0].names[0] === 'b';
    })(), true);
  check('读失败 / 缺失 key 的调用方拿空串 → 空数组',
    decodeDirMetaText('', DM_MAX_ENTRIES).length === 0, true);
}

console.log('--- ③ 缓存更新检测与每次进入目录的检查结论 ---');
{
  const entry = dirMetaFromRows(P, ROWS);
  check('与自身比较：无更新', dirMetaChangedOf(entry, ROWS), false);
  check('没有元数据（首次进入）→ 需要记录', dirMetaChangedOf(undefined, ROWS), true);
  check('名字集合变化 → 有更新',
    dirMetaChangedOf(entry, ROWS.concat([{ name: '新增', size: 1, mtime: 1 }])), true);
  check('名字改名 → 有更新',
    dirMetaChangedOf(entry, [{ name: '改过名', size: 4096, mtime: 1766000000000 },
      ROWS[1], ROWS[2]]), true);
  check('仅大小变了 → 有更新',
    dirMetaChangedOf(entry, [{ name: ROWS[0].name, size: 99999, mtime: 1766000000000 },
      ROWS[1], ROWS[2]]), true);
  check('仅日期（mtime）变了 → 有更新',
    dirMetaChangedOf(entry, [{ name: ROWS[0].name, size: 4096, mtime: 1766009999000 },
      ROWS[1], ROWS[2]]), true);
  check('顺序颠倒但名字 / 日期 / 大小都一致 → 无更新',
    dirMetaChangedOf(entry, [ROWS[2], ROWS[0], ROWS[1]]), false);
  check('三种检查状态',
    dirCacheStateOf(false, false) === DM_CACHE_NONE &&
    dirCacheStateOf(true, false) === DM_CACHE_FRESH &&
    dirCacheStateOf(true, true) === DM_CACHE_STALE, true);
  check('状态文案明确区分无缓存 / 无更新 / 有更新',
    dirCacheHintOf(DM_CACHE_NONE).includes('无目录缓存') &&
    dirCacheHintOf(DM_CACHE_FRESH).includes('无更新') &&
    dirCacheHintOf(DM_CACHE_STALE).includes('检测到更新'), true);
  check('dirMetaMergeOf 同路径替换、新层追加、尾部封顶',
    (() => {
      let es = [dirMetaFromRows('/a', [{ name: 'x', size: 1, mtime: 1 }])];
      es = dirMetaMergeOf(es, dirMetaFromRows('/a', [{ name: 'x', size: 9, mtime: 9 }]), 2);
      const replaced = es.length === 1 && es[0].sizes[0] === 9;
      es = dirMetaMergeOf(es, dirMetaFromRows('/b', []), 2);
      es = dirMetaMergeOf(es, dirMetaFromRows('/c', []), 2);
      return replaced && es.length === 2 && es[0].path === '/b' && es[1].path === '/c';
    })(), true);
}

console.log('--- ④ 端到端：进入目录 → 记录 → 落盘 → 重开左栏有日期/大小 → 检测更新 ---');
{
  const disk = new Map();
  // ① 真实列举完成，cacheDirRows 里 updateDirMeta 记录并置脏
  let meta = [dirMetaFromRows(P, ROWS)];
  let dirty = dirMetaChangedOf(undefined, ROWS);
  check('首次记录置脏（与 upcache 同批落盘）', dirty, true);
  if (dirty) {
    disk.set('lastUpCacheMeta', encodeDirMetaText(meta, DM_MAX_CHARS));
    disk.set('lastUpCache', '旧快照（本测试不关心）');
    dirty = false;
  }
  // ② 重开：restoreUpCache 解码 → 左栏纯清单态按名查 size/mtime
  const restored = decodeDirMetaText(disk.get('lastUpCacheMeta') || '', DM_MAX_ENTRIES);
  check('重开读回 1 层元数据', restored.length, 1);
  check('左栏三行「大小」列有值（不再全是 -1）',
    ROWS.map(r => dirMetaSizeOf(restored[0], r.name)).join(','), '4096,123456789,-1');
  check('左栏三行「日期」列有值（不再全是 0）',
    ROWS.map(r => dirMetaMtimeOf(restored[0], r.name)).join(','),
    '1766000000000,1766000123000,0');
  // ③ 重进同一目录：检查缓存存在 + 检测更新
  const cachedRows = ROWS.map(r => ({ name: r.name, size: r.size, mtime: r.mtime }));
  let state = dirCacheStateOf(true, dirMetaChangedOf(restored[0], cachedRows));
  check('无改动时：命中缓存且无更新', state, DM_CACHE_FRESH);
  // ④ 文件被改：只改大小 → 检测到更新 → 后台真实列举完写回
  const changedRows = cachedRows.map((r, i) => i === 0 ? { ...r, size: 8192 } : r);
  state = dirCacheStateOf(true, dirMetaChangedOf(restored[0], changedRows));
  check('大小变了：命中缓存但检测到更新', state, DM_CACHE_STALE);
  meta = dirMetaMergeOf(meta, dirMetaFromRows(P, changedRows), DM_MAX_ENTRIES);
  if (dirMetaChangedOf(restored[0], changedRows)) {
    disk.set('lastUpCacheMeta', encodeDirMetaText(meta, DM_MAX_CHARS));
    dirty = false;
  }
  const after = decodeDirMetaText(disk.get('lastUpCacheMeta'), DM_MAX_ENTRIES);
  check('写回后新大小落盘，再比较已无更新',
    dirMetaSizeOf(after[0], ROWS[0].name) === 8192 &&
    dirMetaChangedOf(after[0], changedRows) === false, true);
  // ⑤ 配置缺失 / 读失败回退
  disk.delete('lastUpCacheMeta');
  check('缺 key → 空元数据 → 左栏回退 -1 / 0，且检测为「需记录」',
    dirMetaSizeOf(decodeDirMetaText('', 12)[0], '任何') === DM_SIZE_UNKNOWN &&
    dirMetaChangedOf(decodeDirMetaText('', 12)[0], ROWS), true);
}

console.log('--- ⑤ Index 源码契约（防回退到「不记日期/大小 / 不检测更新」）---');
{
  check('独立持久化 key 与老 key 并存',
    SUP.includes("export const POS_KEY_UPCACHE_META: string = 'lastUpCacheMeta';") &&
    SUP.includes("export const POS_KEY_UPCACHE: string = 'lastUpCache';"), true);
  check('readBrowseExtras 独立 try 读 key，失败只回退空串',
    /const rawDirMeta = await p\.get\(POS_KEY_UPCACHE_META, ''\);/.test(IDX) &&
    /this\.savedDirMetaRaw = '';\s*\n\s*hilog\.warn\(DOMAIN, TAG, 'read dir meta failed/.test(IDX), true);
  check('4 处写盘点同批写两个 key（异步 2 / 同步 2）',
    (IDX.match(/await store\.put\(POS_KEY_UPCACHE_META, this\.encodeDirMetaForSave\(\)\);/g) || []).length === 2 &&
    (IDX.match(/store\.putSync\(POS_KEY_UPCACHE_META, this\.encodeDirMetaForSave\(\)\);/g) || []).length === 2, true);
  check('R311：4 处写盘点同批写第三个 key（目录内含档案数量，共用脏标记）',
    (IDX.match(/await store\.put\(POS_KEY_DIRCOUNT_CACHE, this\.encodeDirCountForSave\(\)\);/g) || []).length === 2 &&
    (IDX.match(/store\.putSync\(POS_KEY_DIRCOUNT_CACHE, this\.encodeDirCountForSave\(\)\);/g) || []).length === 2, true);
  check('restoreUpCache 在所有分支解码元数据',
    /private restoreUpCache\(base: string\): number \{[\s\S]{0,400}this\.dirMetaCache = decodeDirMetaText\(/.test(IDX), true);
  check('两处纯清单态 rows 用 dirMetaSizeOf / dirMetaMtimeOf 填日期与大小',
    (IDX.match(/size: dirMetaSizeOf\(meta, nm\), mtime: dirMetaMtimeOf\(meta, nm\)/g) || []).length === 2, true);
  check('renderDirFromCache 每次进入都做缓存检查与更新检测',
    /private renderDirFromCache[\s\S]{0,2200}dirMetaChangedOf\(meta, hit\.rows\)/.test(IDX) &&
    /private renderDirFromCache[\s\S]{0,2400}dirCacheStateOf\(true, changed\)/.test(IDX) &&
    /private renderDirFromCache[\s\S]{0,2500}this\.status = dirCacheHintOf\(cacheState\);/.test(IDX), true);
  check('cacheDirRows 落地时 updateDirMeta 并把脏标记与 upcache 共用',
    /private cacheDirRows[\s\S]{0,1200}this\.updateDirMeta\(base, rows\);/.test(IDX) &&
    /private updateDirMeta[\s\S]{0,900}this\.upCacheDirty = true;/.test(IDX), true);
  check('encodeDirMetaForSave 走纯函数且总长封顶',
    IDX.includes('return encodeDirMetaText(this.dirMetaCache, DM_MAX_CHARS);'), true);
  check('未改动 R30 编解码格式：levels.push / upDirCache.push 逐字保留',
    IDX.includes('levels.push({ path: s.path, names: s.names, kinds: s.kinds });') &&
    IDX.includes('this.upDirCache.push({ path: lv.path, names: lv.names, uris: [], kinds: lv.kinds });'), true);
}

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
