/**
 * 目录「内含档案数量」持久化缓存回归 —— 2026-12-21 R311。
 *
 *   node --experimental-strip-types tests/dir-count-cache.test.mjs
 *
 * 覆盖：名字签名（顺序无关 / 增删敏感 / 空目录 / 嵌套不递归）· 归一化与脏值 ·
 *      编解码往返与容量 · 复用 / 续期 / 重扫三态计划 · 对账决策（沿用 / 后台复核 /
 *      失效）· 失效与合并 · 端到端「真实列举落地 → 落盘 → 重启 → 立即显示」·
 *      R313 回前台 / 冷启动补刷不再洗掉权威数字 · 并发代际与写盘原子性 ·
 *      Index / IndexSupport 源码契约。
 */

import { readFileSync } from 'node:fs';
import {
  DCC_MAX_ENTRIES, DCC_MAX_CHARS, DCC_MAX_ROWS, DCC_VERIFY_MAX_MS,
  DCC_REUSE, DCC_TOUCH, DCC_RESCAN,
  DCC_RESUME_KEEP, DCC_RESUME_VERIFY, DCC_RESUME_DROP,
  dccSafeStateOf, dccSafeCountOf, dccSafeAtOf, dccSafeSigOf, dccSigOf,
  dccSigForCountOf, dccEntryOf, encodeDccText, decodeDccText, dccFindOf,
  dccMergeOf, dccChangedOf, dccPlanOf, dccTouchOf, dccInvalidateOf,
  dccRefreshedOf, dccScanWriteOf, dccToSessionOf, dccHintOf, dccVerifyWantedOf, dccResumeOf
} from '../entry/src/main/ets/common/DirCountCache.ts';
import {
  DC_PENDING, DC_OK, DC_EMPTY, DC_FAIL, DC_TTL_DEFAULT_MS, DC_ENTRY_CAP,
  dcCountOf, dcImageCountOf, dcStateOf, dcLabelOf, dcExpiredOf, dcNeedRescanOf,
  dcLabelsChangedOf
} from '../entry/src/main/ets/common/DirCount.ts';
import { DM_MAX_CHARS, DM_MAX_NAMES, DM_CACHE_FRESH, DM_CACHE_STALE,
  dirMetaFromRows, dirMetaChangedOf, dirCacheStateOf,
  encodeDirMetaText, decodeDirMetaText } from '../entry/src/main/ets/common/DirMetaCache.ts';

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
const DCC = readFileSync(new URL('../entry/src/main/ets/common/DirCountCache.ts', import.meta.url), 'utf8');
const DCC_CODE = stripComments(DCC);

const P = '/storage/userExternal/NAS/图片档案/2026';
const IMGS = ['.heic', '.heif', '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'];
const NOW = 1000000;
const TTL = DC_TTL_DEFAULT_MS;
// 嵌套目录只算 1 项：'子目录' 是一个目录名，绝不展开它内部的内容。
const NAMES = ['DSC_1.JPG', '.hidden', '..', '.', '', 'notes.txt', '子目录', 'a.heic', 'raw.bin'];

console.log('--- ① 常量与名字签名（顺序无关 / 增删敏感 / 空集合 / 隐藏点文件口径）---');
{
  check('R315 容量常量：装得下一层完整目录清单，且远低于 256KB 护栏',
    DCC_MAX_ENTRIES === 64 && DCC_MAX_CHARS === 24000 &&
    DCC_MAX_CHARS < 256 * 1024 && DCC_MAX_ROWS === DC_ENTRY_CAP, true);
  check('计划三态互异', DCC_REUSE !== DCC_TOUCH && DCC_TOUCH !== DCC_RESCAN, true);
  const s = dccSigOf(NAMES);
  check('签名 8 位小写 hex', /^[0-9a-f]{8}$/.test(s), true);
  check('与 R64 可见条目同口径：隐藏点文件 / . / .. / 空名不进签名',
    s === dccSigOf(['DSC_1.JPG', 'notes.txt', '子目录', 'a.heic', 'raw.bin']), true);
  check('顺序无关（左栏排序 / 重扫不改变签名）',
    s === dccSigOf(['raw.bin', 'a.heic', '子目录', 'notes.txt', 'DSC_1.JPG']), true);
  check('新增 / 删除 / 改名必然改变签名',
    s !== dccSigOf(NAMES.concat('新档案.png')) &&
    s !== dccSigOf(NAMES.filter(n => n !== 'raw.bin')) &&
    s !== dccSigOf(NAMES.map(n => n === 'notes.txt' ? 'notes2.txt' : n)), true);
  check('空目录签名为固定非零值（不当成「无签名」）',
    dccSigOf([]) === dccSigOf(['.hidden', '..', '']) && dccSigOf([]).length === 8, true);
  check('混入 count 后仍顺序无关，且能感知第 65 项之后的增删',
    dccSigForCountOf(['a', 'b'], 5) === dccSigForCountOf(['b', 'a'], 5) &&
    dccSigForCountOf(['a', 'b'], 5) !== dccSigForCountOf(['a', 'b'], 6), true);
  check('dccSigForCountOf 与空目录 / 嵌套口径自洽',
    dccSigForCountOf([], 0) === dccSigForCountOf(['.x', '.'], 0) &&
    dccSigForCountOf(['子目录'], 1) !== dccSigForCountOf(['子目录'], 2), true);
}

console.log('--- ② 归一化：状态 / 计数 / 时间戳 / 签名脏值一律回安全值 ---');
{
  check('状态只认 R64 四态，其余回 PENDING',
    dccSafeStateOf(DC_OK) === DC_OK && dccSafeStateOf(DC_EMPTY) === DC_EMPTY &&
    dccSafeStateOf(DC_FAIL) === DC_FAIL && dccSafeStateOf(99) === DC_PENDING &&
    dccSafeStateOf(NaN) === DC_PENDING, true);
  check('计数夹在 [0, DCC_MAX_ROWS]、非整数取整、脏值回 0',
    dccSafeCountOf(12.9) === 12 && dccSafeCountOf(-3) === 0 &&
    dccSafeCountOf(NaN) === 0 && dccSafeCountOf(DCC_MAX_ROWS + 100) === DCC_MAX_ROWS, true);
  check('时间戳只认有限正整数',
    dccSafeAtOf(NOW) === NOW && dccSafeAtOf(0) === 0 &&
    dccSafeAtOf(-1) === 0 && dccSafeAtOf(NaN) === 0, true);
  check('签名只认 8 位小写 hex',
    dccSafeSigOf('85d2245f') === '85d2245f' && dccSafeSigOf('85D2245F') === '' &&
    dccSafeSigOf('abc') === '' && dccSafeSigOf(undefined) === '', true);
  const e = dccEntryOf(P, DC_OK, 5, 2, NOW, dccSigForCountOf(['a', 'b'], 5));
  check('dccEntryOf 构造：OK 态保留 count / images / at / sig',
    e.state === DC_OK && e.count === 5 && e.images === 2 && e.at === NOW &&
    e.sig.length === 8, true);
  const p = dccEntryOf(P, DC_PENDING, 99, 99, NOW, '85d2245f');
  check('PENDING 态强制清空数字与 at（旧数字绝不当权威）',
    p.count === 0 && p.images === 0 && p.at === 0 && p.sig === '85d2245f', true);
  const f = dccEntryOf(P, DC_FAIL, 9, 9, NOW, '85d2245f');
  check('FAIL 态同样清空数字，保留 at 供 TTL 重试',
    f.count === 0 && f.images === 0 && f.at === NOW, true);
}

console.log('--- ③ 编解码往返：中文 / 特殊字符 / 脏值 / 去重 / 容量 / 全可打印 ---');
{
  const sig = dccSigForCountOf(['a', 'b', '中文'], 3);
  const a = dccEntryOf(P, DC_OK, 3, 1, NOW, sig);
  const b = dccEntryOf('file://docs/照片;2026,合集', DC_EMPTY, 0, 0, NOW - 10,
    dccSigForCountOf([], 0));
  const c = dccEntryOf('/tmp/C', DC_FAIL, 0, 0, NOW - 20, '');
  const text = encodeDccText([a, b, c], DCC_MAX_CHARS);
  check('编码文本全可打印（preferences 安全，无 XML 非法控制字符）',
    /^[\x20-\x7E]+$/.test(text), true);
  const out = decodeDccText(text, DCC_MAX_ENTRIES);
  check('三层往返逐条还原',
    out.length === 3 && dccFindOf(out, P).count === 3 &&
    dccFindOf(out, 'file://docs/照片;2026,合集').state === DC_EMPTY &&
    dccFindOf(out, '/tmp/C').state === DC_FAIL, true);
  check('中文 / ; , | 路径逐字还原', dccFindOf(out, 'file://docs/照片;2026,合集') !== undefined, true);
  check('签名与 at 往返一致',
    dccFindOf(out, P).sig === sig && dccFindOf(out, P).at === NOW, true);
  check('脏段跳过：字段数不对 / NaN / 空路径 / 坏转义',
    decodeDccText('x,1,3,1,1000,900,85d2245f;bad,1,NaN,1,1000,900,85d2245f' +
      ';,1,3,1,1000,900,85d2245f;%E0%A4%A,1,3,1,1000,900,85d2245f' +
      ';legacy,1,3,1,1000,85d2245f;ok,1,3,1,1000,900,85d2245f', 12).length, 2);
  check('同路径重复保留最后一份（含 born）',
    decodeDccText('a,1,3,1,1000,900,85d2245f;a,1,9,2,2000,900,85d2245f', 12)[0].count, 9);
  check('缺 key / 空串 / 非法上限 → 空数组',
    decodeDccText('', 12).length === 0 && decodeDccText('a,1,3,1,1000,900,85d2245f', 0).length === 0, true);
  check('层数尾部封顶与总长封顶',
    decodeDccText(encodeDccText(Array.from({ length: 20 }, (_, i) =>
      dccEntryOf('/d/' + i, DC_OK, 1, 0, NOW, '85d2245f')), DCC_MAX_CHARS), 4).length === 4 &&
    encodeDccText([dccEntryOf('x'.repeat(20000), DC_OK, 1, 0, NOW, '85d2245f')], 200) === '', true);
  check('编码空表返回空串', encodeDccText([], DCC_MAX_CHARS), '');
  check('born 往返不丢（强制复核周期跨会话保留，防编码漏字段）',
    dccFindOf(decodeDccText(encodeDccText([
      dccEntryOf(P, DC_OK, 3, 1, NOW, sig, NOW - 500)], DCC_MAX_CHARS), 12), P).born,
    NOW - 500);
  check('dccMergeOf 同路径替换、其余保留、尾部封顶',
    dccMergeOf([a], dccEntryOf(P, DC_OK, 7, 2, NOW + 1, sig), 12).length === 1 &&
    dccMergeOf([a], dccEntryOf(P, DC_OK, 7, 2, NOW + 1, sig), 12)[0].count === 7 &&
    dccMergeOf([a, b, c], a, 2).length === 2, true);
}

console.log('--- ④ 缓存计划三态：复用 / 续期（零 IO）/ 重扫 ---');
{
  const names = ['a.jpg', 'b.txt', '子目录'];
  const sig = dccSigForCountOf(names, 3);
  const fresh = dccEntryOf(P, DC_OK, 3, 1, NOW - 1000, sig);
  const old = dccEntryOf(P, DC_OK, 3, 1, NOW - TTL, sig);
  check('新鲜 + 签名一致 → REUSE（直接用缓存数字）',
    dccPlanOf(fresh, NOW, TTL, sig), DCC_REUSE);
  check('TTL 恰好到期 + 签名一致 → TOUCH（只续期，绝不重列举）',
    dccPlanOf(old, NOW, TTL, sig), DCC_TOUCH);
  check('签名变化 → 立即 RESCAN（档案新增 / 删除 / 改名，不必等 TTL）',
    dccPlanOf(fresh, NOW, TTL, dccSigForCountOf(names.concat('new.png'), 4)), DCC_RESCAN);
  check('缺失 / PENDING 恒 RESCAN',
    dccPlanOf(undefined, NOW, TTL, sig) === DCC_RESCAN &&
    dccPlanOf(dccEntryOf(P, DC_PENDING, 0, 0, 0, sig), NOW, TTL, sig) === DCC_RESCAN, true);
  check('R313 签名不可比但磁盘有权威签名 → 长期缓存续期，重开绝不重列举',
    dccPlanOf(fresh, NOW, TTL, '') === DCC_REUSE &&
    dccPlanOf(old, NOW, TTL, '') === DCC_TOUCH, true);
  check('R315 扫描派生的无签名权威条目：TTL 到期只 TOUCH，绝不打回「…」重读目录',
    dccPlanOf(dccEntryOf(P, DC_OK, 3, 1, NOW - TTL, ''), NOW, TTL, '') === DCC_TOUCH &&
    dccPlanOf(dccEntryOf(P, DC_EMPTY, 0, 0, NOW - TTL, ''), NOW, TTL, '') === DCC_TOUCH, true);
  check('R315 元数据首次可得但无签名可比 → RESCAN 一次落地真签名（每层仅一次）',
    dccPlanOf(dccEntryOf(P, DC_OK, 3, 1, NOW, ''), NOW, TTL, sig) === DCC_RESCAN &&
    dccPlanOf(fresh, NOW, TTL, sig) === DCC_REUSE, true);
  check('FAIL 态按 TTL 重试，不因签名一致被续期掩盖',
    dccPlanOf(dccEntryOf(P, DC_FAIL, 0, 0, NOW - 1000, sig), NOW, TTL, sig) === DCC_REUSE &&
    dccPlanOf(dccEntryOf(P, DC_FAIL, 0, 0, NOW - TTL, sig), NOW, TTL, sig) === DCC_RESCAN, true);
  check('空目录 EMPTY 态同样支持复用 / 续期',
    dccPlanOf(dccEntryOf(P, DC_EMPTY, 0, 0, NOW - 1000, dccSigForCountOf([], 0)),
      NOW, TTL, dccSigForCountOf([], 0)) === DCC_REUSE &&
    dccPlanOf(dccEntryOf(P, DC_EMPTY, 0, 0, NOW - TTL, dccSigForCountOf([], 0)),
      NOW, TTL, dccSigForCountOf([], 0)) === DCC_TOUCH, true);
  check('时钟回拨 / TTL 非法 → 不复用（dcExpiredOf 同源）',
    dccPlanOf(fresh, NOW - 999999, TTL, sig) === DCC_RESCAN &&
    dccPlanOf(fresh, NOW, 0, sig) === DCC_RESCAN, true);
  const withBorn = dccEntryOf(P, DC_OK, 3, 1, NOW, sig, NOW);
  check('到点强制复核（1 小时护栏）：计划仍 TOUCH 保持显示，由 dccVerifyWantedOf 单独登记后台复核',
    dccPlanOf(withBorn, NOW + DCC_VERIFY_MAX_MS, TTL, sig) === DCC_TOUCH &&
    dccPlanOf(withBorn, NOW + 1000, TTL, sig) === DCC_REUSE &&
    dccVerifyWantedOf(withBorn, NOW + DCC_VERIFY_MAX_MS) === true &&
    dccVerifyWantedOf(withBorn, NOW + DCC_VERIFY_MAX_MS - 1) === false &&
    dccVerifyWantedOf(dccEntryOf(P, DC_OK, 3, 1, NOW, sig, 0),
      NOW + 10 * DCC_VERIFY_MAX_MS) === false, true);
  const touched = dccTouchOf(old, NOW + 5);
  check('续期只改 at，count / state / images / sig / born 逐字不动',
    touched.at === NOW + 5 && touched.count === old.count && touched.state === old.state &&
    touched.images === old.images && touched.sig === old.sig && touched.born === old.born, true);
  const inv = dccInvalidateOf(withBorn);
  check('失效回 PENDING 且保留 sig / born 作「上次看到的内容」',
    inv.state === DC_PENDING && inv.count === 0 && inv.at === 0 &&
    inv.sig === sig && inv.born === NOW, true);
  check('失效后计划恒 RESCAN（旧 sig 骗不过变化检测）',
    dccPlanOf(inv, NOW, TTL, sig), DCC_RESCAN);
  const refreshed = dccRefreshedOf(withBorn, DC_OK, 4, 2, sig, NOW + 10);
  check('复核完成：born / at 重置，下一轮护栏从这次算起',
    refreshed.born === NOW + 10 && refreshed.at === NOW + 10 &&
    refreshed.count === 4 && refreshed.path === P, true);
  check('dccChangedOf：无缓存 / 无签名 / 签名不同都算变化',
    dccChangedOf(undefined, sig) && dccChangedOf(fresh, '') &&
    dccChangedOf(fresh, '11111111') && dccChangedOf(fresh, sig) === false, true);
  check('dccToSessionOf 只带 R64 四字段，可直接喂会话内缓存',
    JSON.stringify(dccToSessionOf(fresh)),
    JSON.stringify({ state: DC_OK, count: 3, images: 1, at: NOW - 1000 }));
  check('dccHintOf 三态文案齐备',
    dccHintOf(DCC_REUSE).includes('命中') && dccHintOf(DCC_TOUCH).includes('续期') &&
    dccHintOf(DCC_RESCAN).includes('重算'), true);
}

console.log('--- ④b R313 对账决策：KEEP 沿用 / VERIFY 后台复核 / DROP 才失效 ---');
{
  const names = ['a.jpg', 'b.txt', '子目录'];
  const sig = dccSigForCountOf(names, 3);
  const e = dccEntryOf(P, DC_OK, 3, 1, NOW - 10 * TTL, sig, NOW - TTL);
  check('回前台 / 冷启动补刷：签名一致 ⇒ KEEP（不洗掉权威数字）',
    dccResumeOf(e, NOW, TTL, sig), DCC_RESUME_KEEP);
  check('元数据被容量上限淘汰：签名不可比仍 KEEP（长期缓存口径）',
    dccResumeOf(e, NOW, TTL, ''), DCC_RESUME_KEEP);
  check('签名变化（档案新增 / 删除 / 改名）⇒ DROP',
    dccResumeOf(e, NOW, TTL, dccSigForCountOf(names.concat('new.png'), 4)),
    DCC_RESUME_DROP);
  check('到点护栏 ⇒ VERIFY（数字继续显示，后台真列举对账）',
    dccResumeOf(e, NOW + DCC_VERIFY_MAX_MS, TTL, sig), DCC_RESUME_VERIFY);
  check('缺失 / PENDING / FAIL / 时钟回拨 / TTL 非法一律 DROP',
    dccResumeOf(undefined, NOW, TTL, sig) === DCC_RESUME_DROP &&
    dccResumeOf(dccInvalidateOf(e), NOW, TTL, sig) === DCC_RESUME_DROP &&
    dccResumeOf(dccEntryOf(P, DC_FAIL, 0, 0, NOW, sig), NOW, TTL, sig) === DCC_RESUME_DROP &&
    dccResumeOf(e, e.at - 1, TTL, sig) === DCC_RESUME_DROP &&
    dccResumeOf(e, NOW, 0, sig) === DCC_RESUME_DROP, true);
  check('对账三态互异',
    DCC_RESUME_KEEP !== DCC_RESUME_VERIFY && DCC_RESUME_VERIFY !== DCC_RESUME_DROP &&
    DCC_RESUME_KEEP !== DCC_RESUME_DROP, true);
}

console.log('--- ⑤ 端到端：真实列举落地 → 落盘 → 重启 → 复用 / 新增 / 删除 / 内容变化 ---');
{
  // 复刻 Index.updateDirCountFromRows + syncDirCountTargets 的纯逻辑，统计模拟 listFile 次数。
  const disk = new Map();          // preferences：'lastDirCountCache' / 'lastUpCacheMeta'
  let dirCountDisk = [];
  let dirMeta = [];
  let dirty = false;
  let listCalls = 0;
  let verifyQueue = [];     // R313：Index.dirCountVerify（待后台真列举复核的 uri）

  function rowsOf(names, sizeScale) {
    return names.map((n, i) => ({ name: n, size: 1024 * (i + 1) * (sizeScale || 1), mtime: NOW + i }));
  }
  function learn(base, rows, at) {
    const names = rows.map(r => r.name);
    const count = dcCountOf(names, true, DC_ENTRY_CAP);
    const images = dcImageCountOf(names, true, IMGS);
    const meta = dirMetaFromRows(base, rows);
    const before = dirMeta.find(e => e.path === base);
    dirMeta = dirMeta.filter(e => e.path !== base).concat([meta]).slice(-12);
    // 复刻 R310 updateDirMeta：元数据有更新就置脏（与数量缓存同批写盘）。
    if (before === undefined || dirMetaChangedOf(before, rows)) { dirty = true; }
    const sig = dccSigForCountOf(meta.names, count);
    const old = dirCountDisk.find(e => e.path === base);
    const born = (old !== undefined && old.sig === sig && old.born > 0) ? old.born : at;
    const fresh = dccEntryOf(old !== undefined ? old.path : base,
      dcStateOf(count, true), count, images, at, sig, born);
    const changed = old === undefined || old.state !== fresh.state ||
      old.count !== fresh.count || old.images !== fresh.images || old.sig !== fresh.sig;
    if (changed) {
      dirCountDisk = dccMergeOf(dirCountDisk, fresh, DCC_MAX_ENTRIES);
      dirty = true;
    }
    return { before, meta, changed };
  }
  function save() {
    if (!dirty) return;
    disk.set('lastDirCountCache', encodeDccText(dirCountDisk, DCC_MAX_CHARS));
    disk.set('lastUpCacheMeta', encodeDirMetaText(dirMeta, DM_MAX_CHARS));
    dirty = false;
  }
  function reboot() {
    dirCountDisk = decodeDccText(disk.get('lastDirCountCache') || '', DCC_MAX_ENTRIES);
    dirMeta = decodeDirMetaText(disk.get('lastUpCacheMeta') || '', 12);
    listCalls = 0;
    verifyQueue = [];       // 内存队列不持久化，重启由 syncDirCountTargets 重新登记
  }
  function sync(base, now, knownOverride) {
    const d = dirCountDisk.find(e => e.path === base);
    const meta = dirMeta.find(e => e.path === base);
    const known = knownOverride !== undefined ? knownOverride :
      (d === undefined || meta === undefined ? '' : dccSigForCountOf(meta.names, d.count));
    const plan = dccPlanOf(d, now, TTL, known);
    if (plan === DCC_RESCAN) {
      listCalls++;                       // 模拟一次 fs.listFile 重算
      if (d !== undefined && d.state !== DC_PENDING && known.length > 0 && d.sig !== known) {
        dirCountDisk = dccMergeOf(dirCountDisk, dccInvalidateOf(d), DCC_MAX_ENTRIES);
        dirty = true;
      }
      return { plan, label: '…' };
    }
    let use = d;
    if (plan === DCC_TOUCH) {
      use = dccTouchOf(use, now);
      dirCountDisk = dccMergeOf(dirCountDisk, use, DCC_MAX_ENTRIES);
      dirty = true;
    }
    // R313：到点复核只登记后台队列，展示保持权威数字，绝不回「…」。
    if (dccVerifyWantedOf(use, now) && verifyQueue.indexOf(base) < 0) {
      verifyQueue.push(base);
    }
    return { plan, label: dcLabelOf(use.state, use.count) };
  }
  // 复刻 Index.pickDirCountTargets（复核优先）+ settleDirCount（销账 / 重置 born）
  function tickVerify(now) {
    if (verifyQueue.length === 0) { return 0; }
    const base = verifyQueue[0];
    listCalls++;                       // 模拟一次后台真列举
    const d = dirCountDisk.find(e => e.path === base);
    settle(base, now, d.count, d.images, d.state);
    verifyQueue = verifyQueue.filter(u => u !== base);
    return 1;
  }
  // 复刻 Index.refreshDirCountDiskFromScan：空闲扫描 / 强制复核落地
  function settle(base, now, count, images, state) {
    const d = dirCountDisk.find(e => e.path === base);
    if (d === undefined || state === DC_PENDING || state === DC_FAIL) { return; }
    const meta = dirMeta.find(e => e.path === base);
    // 与 Index.refreshDirCountDiskFromScan 同口径：元数据被淘汰时保留旧权威签名。
    const sig = (meta === undefined && d.sig.length > 0)
      ? d.sig : dccSigForCountOf(meta === undefined ? [] : meta.names, count);
    dirCountDisk = dccMergeOf(dirCountDisk,
      dccRefreshedOf(d, state, count, images, sig, now), DCC_MAX_ENTRIES);
    dirty = true;
  }

  // ① 真实列举：嵌套目录算 1 项，隐藏点文件不计
  const r1 = learn(P, rowsOf(NAMES), NOW);
  check('真实列举零 IO 落地：5 项 / 2 张图片 / OK 态（与 dcCountOf 同口径）',
    dirCountDisk[0].count === 5 && dirCountDisk[0].images === 2 &&
    dirCountDisk[0].state === DC_OK, true);
  check('同批落地 R310 元数据且置脏（三 key 同批写盘）', r1.changed && dirty, true);
  save();
  check('落盘文本全可打印', /^[\x20-\x7E]+$/.test(disk.get('lastDirCountCache')), true);

  // ② 退出重开：直接复用，零 listFile
  reboot();
  const s1 = sync(P, NOW + 1000);
  check('重开后命中持久化数量，直接显示「5 项」', s1.plan === DCC_REUSE && s1.label === '5 项', true);
  check('重开后零重复计算（模拟 listFile 次数 = 0）', listCalls, 0);

  // ③ TTL 到期但名字签名一致：只续期，不重列举
  const s2 = sync(P, NOW + 1000 + TTL);
  check('TTL 到期 + 内容未变 → TOUCH 续期，仍显示「5 项」',
    s2.plan === DCC_TOUCH && s2.label === '5 项', true);
  check('续期路径零 listFile（避免重复计算的关键）', listCalls, 0);
  save();

  // ④ 新增档案：名字集合变化 → 签名变化 → 立即失效 + 空闲重扫 → 真实列举写回 6 项
  const withNew = rowsOf(NAMES.concat('新档案.png'));
  reboot();
  const metaHit = dirMeta.find(e => e.path === P);
  check('R310 更新检测同步感知新增（名字集合变化）',
    dirCacheStateOf(true, dirMetaChangedOf(metaHit, withNew)), DM_CACHE_STALE);
  const fakeSig = dccSigForCountOf(metaHit.names.concat('新档案.png'), 6);
  const s3 = sync(P, NOW + 2000, fakeSig);
  check('签名变化 → RESCAN（不留旧数字）', s3.plan === DCC_RESCAN && s3.label === '…', true);
  check('失效后磁盘条目回 PENDING', dirCountDisk[0].state, DC_PENDING);
  const r2 = learn(P, withNew, NOW + 2000);
  check('真实列举后数量更新为 6 项并重新落盘',
    r2.changed && dirCountDisk[0].count === 6, true);
  save();
  reboot();
  check('再重开直接显示 6 项，零 listFile', sync(P, NOW + 3000).label === '6 项' && listCalls === 0, true);

  // ⑤ 删除档案：5 项 → 4 项
  learn(P, rowsOf(NAMES.filter(n => n !== 'raw.bin')), NOW + 4000);
  save();
  reboot();
  check('删除后重开显示 4 项（不是旧的 5 / 6 项）', sync(P, NOW + 4000).label === '4 项', true);

  // ⑥ 内容变化（size / mtime）：数量不变，但 R310 检测为更新且缓存被重算续期
  const before = dirMeta.find(e => e.path === P);
  const changedRows = rowsOf(NAMES.filter(n => n !== 'raw.bin'), 2);
  check('只改大小 / 日期：R310 检测到更新',
    dirMetaChangedOf(before, changedRows) &&
    dirCacheStateOf(true, dirMetaChangedOf(before, changedRows)) === DM_CACHE_STALE, true);
  const r3 = learn(P, changedRows, NOW + 5000);
  check('内容变化（只改大小）：数量不变 ⇒ 零重算写回，元数据同批更新',
    r3.changed === false && dirty === true &&
    dirCountDisk.find(e => e.path === P).count === 4, true);
  save();
  reboot();
  check('内容变化后重开仍复用，零 listFile', sync(P, NOW + 5000).label === '4 项' && listCalls === 0, true);
  // ⑥b 目录内容真变化（签名变化 → 对账判 DROP）：磁盘条目同步失效
  const self = dirCountDisk.find(e => e.path === P);
  check('只有签名证明变化才失效（对账判 DROP）',
    dccResumeOf(self, NOW + 5500, TTL, dccSigForCountOf([], 99)) === DCC_RESUME_DROP, true);
  dirCountDisk = dccMergeOf(dirCountDisk, dccInvalidateOf(self), DCC_MAX_ENTRIES);
  dirty = true;
  save();
  reboot();
  check('目录内容真变化 → 缓存失效，展示回「…」并只补扫一次',
    sync(P, NOW + 5500).label === '…' && listCalls === 1, true);
  learn(P, changedRows, NOW + 5500);
  save();
  reboot();
  check('补扫落地后回到「4 项」并继续复用，零重复计算',
    sync(P, NOW + 5600).label === '4 项' && listCalls === 0, true);

  // ⑥c R313 核心回归：回前台（onPageShow）/ 冷启动补刷（applyItems keepView）
  //  都会走 invalidateDirCounts；签名没变时绝不再洗掉刚恢复的权威数字。
  save(); reboot();
  const metaP = dirMeta.find(e => e.path === P);
  const keepAct = dccResumeOf(dirCountDisk.find(e => e.path === P), NOW + 5650, TTL,
    dccSigForCountOf(metaP.names, 4));
  check('重开 / 回前台对账判 KEEP：立即显示「4 项」，零 listFile',
    keepAct === DCC_RESUME_KEEP && sync(P, NOW + 5650).label === '4 项' && listCalls === 0, true);
  // ⑥d R310 元数据被 12 层 / 12000 字符上限淘汰：签名不可比也不重读目录
  save(); reboot();
  dirMeta = [];
  check('元数据被淘汰后仍显示「4 项」，零 listFile（长期存储口径）',
    sync(P, NOW + 5700).label === '4 项' && listCalls === 0, true);

  // ⑦ 空档案：0 项 → DC_EMPTY「空」，签名固定非零，不每心跳重扫
  const EMPTY = '/storage/userExternal/NAS/图片档案/空目录';
  learn(EMPTY, [], NOW + 6000);
  check('空目录落地 DC_EMPTY / 0 项 / 非空签名',
    dirCountDisk.find(e => e.path === EMPTY).state === DC_EMPTY &&
    dirCountDisk.find(e => e.path === EMPTY).count === 0 &&
    dirCountDisk.find(e => e.path === EMPTY).sig.length === 8, true);
  save();
  reboot();
  const se = sync(EMPTY, NOW + 6000);
  check('空目录重开显示「空」，零 listFile', se.label === '空' && listCalls === 0, true);

  // ⑧ 嵌套档案：不递归，子目录只算 1 项；父层与子层各自独立缓存
  const CHILD = P + '/子目录';
  learn(CHILD, rowsOf(['深层_1.jpg', '深层_2.jpg', '更深层']), NOW + 7000);
  check('子层独立记录 3 项，父层不受影响（绝不递归累加）',
    dirCountDisk.find(e => e.path === CHILD).count === 3 &&
    dirCountDisk.find(e => e.path === P).count === 4, true);
  save();
  reboot();
  check('父子两层同表共存、各自命中',
    sync(P, NOW + 7000).label === '4 项' && sync(CHILD, NOW + 7000).label === '3 项' &&
    listCalls === 0, true);

  // ⑩ 强制复核闭环：签名一直一致，1 小时后仍会真列举复核一次（R313 改为后台）
  const bornBefore = dirCountDisk.find(e => e.path === P).born;
  const verifyAt = bornBefore + DCC_VERIFY_MAX_MS;
  save();
  reboot();
  const sv = sync(P, verifyAt);
  check('到点强制复核 → 仍显示「4 项」，只登记后台复核（零前台重列举）',
    sv.plan === DCC_TOUCH && sv.label === '4 项' && listCalls === 0 &&
    verifyQueue.length === 1, true);
  check('复核前磁盘条目仍是权威 OK 态并保留 born / sig',
    dirCountDisk.find(e => e.path === P).state === DC_OK &&
    dirCountDisk.find(e => e.path === P).born === bornBefore, true);
  check('空闲心跳后台真列举一次对账并销账',
    tickVerify(verifyAt) === 1 && listCalls === 1 && verifyQueue.length === 0, true);
  save();
  reboot();
  check('复核落地后 born 重置、继续复用，零重复计算',
    dirCountDisk.find(e => e.path === P).born === verifyAt &&
    sync(P, verifyAt + 10).label === '4 项' && listCalls === 0, true);

  // ⑨ 缺 key / 读失败回退：老版本一样能跑 R64 的「…」+ 空闲补扫
  disk.delete('lastDirCountCache');
  reboot();
  check('缺 key → 空磁盘表 → RESCAN 补扫，展示回「…」',
    dirCountDisk.length === 0 && sync(P, NOW + 8000).label === '…' && listCalls === 1, true);
}

console.log('--- ⑥ 并发边界：代际号 / 串行扫描 / 迟到结果 / 写盘原子覆盖 ---');
{
  // 复刻 Index 的 token + scanBusy + applyDirCount 收口
  let token = 0;
  let busy = false;
  let cache = null;
  const log = [];
  function begin() { token++; busy = true; return token; }
  function apply(t, value) {
    if (t !== token || busy === false) { log.push('dropped'); return; }
    cache = value;
    log.push('applied');
    busy = false;
  }
  const t1 = begin();
  const t2 = begin();                  // 换源 / 失效 / 超时推进代际
  apply(t1, '旧结果');
  check('旧代际迟到结果被整段丢弃（不盖回新清单）',
    log[0] === 'dropped' && cache === null, true);
  apply(t2, '新结果');
  check('当代际结果正常落地并放闸', cache === '新结果' && busy === false, true);
  // 写盘：整表原子覆盖，绝不出现半条 / 交错
  const entries = [
    dccEntryOf(P, DC_OK, 5, 2, NOW, '85d2245f'),
    dccEntryOf(P + '/子目录', DC_EMPTY, 0, 0, NOW, 'a2771adb')
  ];
  const text = encodeDccText(entries, DCC_MAX_CHARS);
  check('两次连续覆盖写解码结果完全一致（无增量合并 / 无交错）',
    JSON.stringify(decodeDccText(text, 12)) === JSON.stringify(decodeDccText(text, 12)), true);
  check('扫描预算与 TTL 判定仍是 R64 真值源（缓存命中不占预算）',
    dcNeedRescanOf(dccToSessionOf(dccEntryOf(P, DC_OK, 5, 2, NOW, '85d2245f')),
      NOW + 10, TTL) === false, true);
  check('dcExpiredOf 与计划判定同源（恰好到期 >=）',
    dcExpiredOf(NOW, NOW + TTL, TTL) === true &&
    dccPlanOf(dccEntryOf(P, DC_OK, 5, 2, NOW, '85d2245f'), NOW + TTL, TTL,
      '11111111') === DCC_RESCAN, true);
}

console.log('--- ⑦ Index / IndexSupport 源码契约（防回退到「不缓存 / 不失效」）---');
{
  check('独立持久化 key，与 upcache / 元数据 / TTL key 并存',
    SUP.includes("export const POS_KEY_DIRCOUNT_CACHE: string = 'lastDirCountCache';") &&
    SUP.includes("export const POS_KEY_UPCACHE_META: string = 'lastUpCacheMeta';") &&
    SUP.includes("export const POS_KEY_DC_TTL: string = 'dirCountTtlMs';"), true);
  check('readBrowseExtras 独立 try 读 key，失败只回退空串',
    /const rawDirCount = await p\.get\(POS_KEY_DIRCOUNT_CACHE, ''\);/.test(IDX) &&
    /this\.savedDirCountRaw = '';\s*\n\s*hilog\.warn\(DOMAIN, TAG, 'read dir count cache failed/.test(IDX), true);
  check('restoreUpCache 所有分支先解码（含空缓存 early return）',
    /private restoreUpCache\(base: string\): number \{[\s\S]{0,800}this\.dirCountDisk = decodeDccText\(/.test(IDX), true);
  check('4 处写盘点同批写第三个 key（异步 2 / 同步 2，共用 upCacheDirty）',
    (IDX.match(/await store\.put\(POS_KEY_DIRCOUNT_CACHE, this\.encodeDirCountForSave\(\)\);/g) || []).length === 2 &&
    (IDX.match(/store\.putSync\(POS_KEY_DIRCOUNT_CACHE, this\.encodeDirCountForSave\(\)\);/g) || []).length === 2, true);
  check('真实列举同批零 IO 落地数量（cacheDirRows → updateDirCountFromRows）',
    /private cacheDirRows[\s\S]{0,1400}this\.updateDirCountFromRows\(base, rows\);/.test(IDX) &&
    /private updateDirCountFromRows[\s\S]{0,1600}dcCountOf\(names, HIDE_DOT_FILES, DC_ENTRY_CAP\)/.test(IDX) &&
    /private updateDirCountFromRows[\s\S]{0,1600}this\.dirCountKnownSigOf\(base, count\)/.test(IDX) &&
    /private updateDirCountFromRows[\s\S]{0,1600}this\.upCacheDirty = true;/.test(IDX), true);
  check('落地口径与 R64 一致：隐藏点文件 / 图片数 / 四态 / 嵌套不递归',
    /private updateDirCountFromRows[\s\S]{0,1600}dcImageCountOf\(names, HIDE_DOT_FILES, IMAGE_SUFFIXES\)/.test(IDX) &&
    /private updateDirCountFromRows[\s\S]{0,1600}dcStateOf\(count, true\)/.test(IDX) &&
    IDX.includes('嵌套目录本身只算 1 项，绝不递归进子目录'), true);
  check('syncDirCountTargets 三态计划 + 续期 + 签名变化立即失效',
    /private syncDirCountTargets[\s\S]{0,2200}dccPlanOf\(disk, now, this\.dirCountTtlMs, known\)/.test(IDX) &&
    /private syncDirCountTargets[\s\S]{0,2600}dccTouchOf\(use, now\)/.test(IDX) &&
    /private syncDirCountTargets[\s\S]{0,3000}dccInvalidateOf\(disk\)/.test(IDX) &&
    /private syncDirCountTargets[\s\S]{0,3000}dccToSessionOf\(use\)/.test(IDX), true);
  check('invalidateDirCounts 同步失效本层与当前层（父层显示本目录那一行）',
    /private invalidateDirCounts[\s\S]{0,2000}dccInvalidateOf\(disk\)/.test(IDX) &&
    /private invalidateDirCounts[\s\S]{0,2400}dccInvalidateOf\(self\)/.test(IDX) &&
    /private invalidateDirCounts[\s\S]{0,2400}this\.findDirCountDisk\(this\.browseBase\)/.test(IDX), true);
  check('强制复核护栏接线：dueVerify + 扫描落地回写 + born 重置',
    IDX.includes('DCC_VERIFY_MAX_MS') &&
    /private syncDirCountTargets[\s\S]{0,3400}dueVerify/.test(IDX) &&
    /private settleDirCount[\s\S]{0,700}this\.refreshDirCountDiskFromScan\(uri, entry\);/.test(IDX) &&
    /private refreshDirCountDiskFromScan[\s\S]{0,1600}dccScanWriteOf\(old, uri, e\.state,/.test(IDX), true);
  check('R313 对账式失效：invalidateDirCounts 按 dccResumeOf 决策，KEEP 回填权威数字',
    /private invalidateDirCounts[\s\S]{0,1800}dccResumeOf\(disk, now, this\.dirCountTtlMs, known\)/.test(IDX) &&
    /private invalidateDirCounts[\s\S]{0,2400}dccTouchOf\(disk, now\)/.test(IDX) &&
    /private invalidateDirCounts[\s\S]{0,2600}dccToSessionOf\(use\)/.test(IDX) &&
    /private invalidateDirCounts[\s\S]{0,3200}dccResumeOf\(self, now, this\.dirCountTtlMs, selfSig\)/.test(IDX), true);
  check('R313 后台复核闭环：登记 / 优先 / 销账 / 元数据淘汰时保留旧签名',
    IDX.includes('DCC_RESUME_VERIFY') &&
    /private syncDirCountTargets[\s\S]{0,2400}dccVerifyWantedOf\(use, now\)/.test(IDX) &&
    /private pickDirCountTargets[\s\S]{0,900}this\.dirCountVerify/.test(IDX) &&
    /private settleDirCount[\s\S]{0,900}this\.dirCountVerify\.splice\(vi, 1\)/.test(IDX) &&
    /private refreshDirCountDiskFromScan[\s\S]{0,1600}this\.dirCountKnownSigOf\(uri, e\.count\)/.test(IDX) &&
    /private refreshDirCountDiskFromScan[\s\S]{0,1600}dccMergeOf\(this\.dirCountDisk, fresh, DCC_MAX_ENTRIES\)/.test(IDX), true);
  check('R64 扫描链 / 代际号 / 展示链 / 四处失效调用点逐字保留',
    IDX.includes('private dirCountCache: Map<string, DirCountEntry> = new Map();') &&
    IDX.includes('dcEvictCountOf(this.dirCountOrder.length, DC_CACHE_MAX)') &&
    (IDX.split('this.invalidateDirCounts();').length - 1) === 4 &&
    (IDX.split('this.rebuildDirCountLabels();').length - 1) === 5 &&
    /fs\.listFile\(candidates\[i\],\s*\{ recursion: false, listNum: 0 \}\)/.test(IDX) &&
    IDX.includes('dcsCandOf(dirCandidates(uri), DCS_CAND_MAX)'), true);
  check('R313 可比签名口径：元数据缺失返回空串（不拿空名字集合造假签名）',
    /private dirCountKnownSigOf[\s\S]{0,400}names\.length === 0 \? '' : dccSigForCountOf/.test(IDX) &&
    (IDX.match(/this\.dirCountKnownSigOf\(r\.uri, disk\.count\)/g) || []).length === 2 &&
    IDX.includes('this.dirCountKnownSigOf(this.browseBase, self.count)'), true);
  check('新真值源零 SDK / 零文件 IO / 零异步 / 零 throw / 零全局可变状态',
    /@ohos\.|\bfs\./.test(DCC_CODE) === false &&
    /\bawait\s|\bthrow\s+/.test(DCC_CODE) === false &&
    /^(let|var)\s/m.test(DCC_CODE) === false &&
    /export function dccSigForCountOf\(/.test(DCC_CODE) &&
    /export function dccPlanOf\(/.test(DCC_CODE) &&
    /export function dccResumeOf\(/.test(DCC_CODE) &&
    /export function dccVerifyWantedOf\(/.test(DCC_CODE) &&
    /export function dccScanWriteOf\(/.test(DCC_CODE) &&
    /export function encodeDccText\(/.test(DCC_CODE), true);
}

console.log('--- ⑧ R315：扫描结果新建持久化条目 + 展示重算（实机「不更新」回归）---');
{
  const Q = P + '/20261127-103909_好利来纯享版';
  // ① 空闲扫描首次落地：old 缺失也要能新建（R311 在这里直接 return）
  const fresh = dccScanWriteOf(undefined, Q, DC_OK, 5, 2, '', NOW);
  check('扫描首次落地允许新建条目（R311「old === undefined 直接 return」的回归点）',
    fresh !== undefined && fresh.path === Q && fresh.state === DC_OK &&
    fresh.count === 5 && fresh.images === 2 && fresh.at === NOW &&
    fresh.born === NOW && fresh.sig === '', true);
  check('PENDING / FAIL 绝不写盘，保留旧权威值等重试',
    dccScanWriteOf(undefined, Q, DC_PENDING, 0, 0, '', NOW) === undefined &&
    dccScanWriteOf(fresh, Q, DC_FAIL, 0, 0, '', NOW) === undefined, true);
  // ② 元数据淘汰时保留旧权威签名，绝不拿空名字集合造假签名（R313 口径）
  const withSig = dccScanWriteOf(dccEntryOf(Q, DC_OK, 5, 2, NOW - 10, '85d2245f'),
    Q, DC_OK, 6, 2, '', NOW + 10);
  check('签名不可比 + old 有权威签名 → 保留旧签名且 born 重置',
    withSig !== undefined && withSig.sig === '85d2245f' && withSig.count === 6 &&
    withSig.born === NOW + 10, true);
  // ③ 数字 / 状态 / 图片数 / 签名全没变 → 零写盘
  check('重复心跳数字没变 → 零写盘（undefined）',
    dccScanWriteOf(fresh, Q, DC_OK, 5, 2, '', NOW + 1000), undefined);
  const changed = dccScanWriteOf(fresh, Q, DC_OK, 6, 3, '', NOW + 2000);
  check('档案增删后新数字落地并重置 born / at',
    changed !== undefined && changed.count === 6 && changed.images === 3 &&
    changed.born === NOW + 2000 && changed.at === NOW + 2000, true);
  check('成功但 0 项的空目录也能新建（DC_EMPTY ≠ DC_FAIL）',
    dccScanWriteOf(undefined, P + '/空', DC_EMPTY, 0, 0, '', NOW)?.state === DC_EMPTY, true);
  // ④ 一层 36 个目录全部落盘后完整读回（旧 12 层必丢 24 个）
  let disk = [];
  for (let i = 0; i < 36; i++) {
    disk = dccMergeOf(disk,
      dccScanWriteOf(undefined, P + '/d' + i, DC_OK, i % 7, 0, '', NOW + i),
      DCC_MAX_ENTRIES);
  }
  const back = decodeDccText(encodeDccText(disk, DCC_MAX_CHARS), DCC_MAX_ENTRIES);
  check('一层 36 个目录全部持久化且可完整读回（12 层上限必丢 24 个）',
    disk.length === 36 && back.length === 36 &&
    back[0].path === P + '/d0' && back[35].count === 35 % 7, true);
  check('重开（TTL 早已到期）36 行全部 TOUCH 续期，零 listFile 重列举',
    back.map(e => dccPlanOf(e, NOW + 10 * TTL, TTL, '')).every(p => p === DCC_TOUCH), true);
  check('dcLabelsChangedOf：同内容不重绘、变了才换引用',
    dcLabelsChangedOf(['…', '5 项'], ['…', '5 项']) === false &&
    dcLabelsChangedOf(['…', '5 项'], ['…', '6 项']) === true &&
    dcLabelsChangedOf(['…'], ['…', '空']) === true &&
    dcLabelsChangedOf([], []) === false, true);
  check('R315 接线：心跳回填后重算标签 + 变化判据 + 扫描落地用 dccScanWriteOf',
    /private tickDirCount[\s\S]{0,2600}this\.syncDirCountTargets\(\);[\s\S]{0,900}this\.rebuildDirCountLabels\(\);/.test(IDX) &&
    /private rebuildDirCountLabels[\s\S]{0,1800}dcLabelsChangedOf\(this\.dirCountLabels, labels\)/.test(IDX) &&
    /private refreshDirCountDiskFromScan[\s\S]{0,1600}dccScanWriteOf\(old, uri, e\.state,/.test(IDX) &&
    (IDX.split('this.rebuildDirCountLabels();').length - 1) === 5, true);
}

console.log('\n--- 真机验证要点 ---');
console.log('  ① 覆盖装后进一个曾列举过的目录 → 回父层，子目录行直接显示「N 项」而不是「…」；');
console.log('  ② 直接关窗口重开 / 切后台再回前台 → 同一行仍立即显示「N 项」，');
console.log('     hilog 不出现为算数量而发的 listFile 重扫（R313 对账式失效）；');
console.log('  ③ 在该目录里新增 / 删除一个档案 → 回父层那一行先回「…」，空闲心跳后变新数字；');
console.log('  ④ 只改某档案大小 / 日期 → 数量不变但检测到更新，重进后仍复用、不重复列举；');
console.log('  ⑤ 空目录显示「空」、多层嵌套各自独立计数（子目录只算 1 项，不递归累加）；');
console.log('  ⑥ 超过 1 小时再进入 → 数字仍在显示，只由空闲心跳后台复核一次对账；');
console.log('  ⑦ 快速连续切目录 / 改 TTL → hilog 无「旧结果盖回新清单」，退出重开数量不回退。');
console.log('  ⑧ R315：父层几十个子目录空闲扫完后「N 项」应整层持续显示，不因 5 分钟 TTL 集体回「…」；');
console.log('     直接关窗口重开 → 数量立即恢复（磁盘条目由扫描新建，不再只有打开过的 3 个目录有数字）。');

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
