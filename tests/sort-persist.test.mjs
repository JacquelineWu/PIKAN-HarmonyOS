/**
 * 排序设置持久化回归 —— 2026-12-21「退出重开必须恢复字段与方向」。
 *
 *   node --experimental-strip-types tests/sort-persist.test.mjs
 *
 * 直接加载工程里的纯函数源码（common/SortFields.ts），不复制实现；
 * 另加几条 Index.ets 的源码契约，防止恢复链被以后改回「只挂在内容恢复定时器上」。
 */

import { readFileSync } from 'node:fs';
import {
  SF_NAME, SF_DATE, SF_SIZE, sortAfterTapOf, sortAscFor, sortAscBitsOf,
  sortStateFromBits, SORT_ASC_BITS_DEFAULT
} from '../entry/src/main/ets/common/SortFields.ts';

let passed = 0;
let failed = 0;
function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}  ->  ${JSON.stringify(actual)}`);
  } else {
    failed++;
    console.error(`  FAIL  ${label}  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function state(st) {
  return `${st.field}/${st.nameAsc ? 'T' : 'F'}${st.dateAsc ? 'T' : 'F'}${st.sizeAsc ? 'T' : 'F'}`;
}

/** 最小 Preferences 模拟：getSync 无记录时返回默认值（与 OHOS 语义一致）。 */
function makeStore() {
  const m = new Map();
  return {
    putSync: (k, v) => m.set(k, v),
    getSync: (k, d) => m.has(k) ? m.get(k) : d,
    flushSync: () => {},
    raw: m
  };
}
/** 模拟 putUiStateSync 的排序段（变更即存 / 退出兜底都会走）。 */
function save(store, st) {
  store.putSync('uiSort', st.field);
  store.putSync('uiSortAsc', sortAscBitsOf(st.nameAsc, st.dateAsc, st.sizeAsc));
  store.flushSync();
}
/** 模拟 restoreUiStateFrom 的排序段（默认值 = SORT_ASC_BITS_DEFAULT）。 */
function restore(store) {
  const f = store.getSync('uiSort', SF_NAME);
  const bits = store.getSync('uiSortAsc', SORT_ASC_BITS_DEFAULT);
  return sortStateFromBits(f, bits);
}

const DEFAULT = { field: SF_NAME, nameAsc: true, dateAsc: true, sizeAsc: true };

console.log('\n--- ① 打包 / 解包往返：3 字段 × 8 方向组合 ---');
{
  let all = true;
  for (const field of [SF_NAME, SF_DATE, SF_SIZE]) {
    for (let b = 0; b < 8; b++) {
      const st = { field, nameAsc: (b & 1) !== 0, dateAsc: (b & 2) !== 0, sizeAsc: (b & 4) !== 0 };
      const back = sortStateFromBits(field, sortAscBitsOf(st.nameAsc, st.dateAsc, st.sizeAsc));
      if (state(back) !== state(st)) { all = false; }
    }
  }
  check('24 种状态逐一往返一致', all, true);
  check('默认值 7 = 三列升序（不是历史的 3）',
    SORT_ASC_BITS_DEFAULT === 7 && state(sortStateFromBits(SF_NAME, 7)) === state(DEFAULT), true);
}

console.log('\n--- ② 用户操作 → 变更即存 → 退出 → 重开恢复 ---');
{
  // 用户：点日期 → 再点日期（翻降序）→ 点大小 → 再点大小（翻降序）→ 点名字 → 再点名字（翻降序）
  let st = DEFAULT;
  st = sortAfterTapOf(st, SF_DATE);
  st = sortAfterTapOf(st, SF_DATE);
  st = sortAfterTapOf(st, SF_SIZE);
  st = sortAfterTapOf(st, SF_SIZE);
  st = sortAfterTapOf(st, SF_NAME);
  st = sortAfterTapOf(st, SF_NAME);
  const disk = makeStore();
  save(disk, st);                 // applySortTap 末尾 saveUiStateNow
  save(disk, st);                 // onPageHide / quitApp 的 flushPosSync 兜底，不得写成默认
  const back = restore(disk);      // 重开：readLastPos 拿到 prefs 立即 restoreUiStateFrom
  check('字段与三个方向逐项一致（不是默认）', state(back), state(st));
  check('确实不是默认「档案名 + 三列升序」', state(back) === state(DEFAULT), false);
}

console.log('\n--- ③ 用户原症状：按大小 / 降序，重开不得回默认 ---');
{
  let st = sortAfterTapOf(DEFAULT, SF_SIZE);   // 切到大小
  st = sortAfterTapOf(st, SF_SIZE);            // 翻成降序
  const disk = makeStore();
  save(disk, st);
  const back = restore(disk);
  check('按大小 + 大小列降序保持', back.field === SF_SIZE && back.sizeAsc === false, true);
  check('另外两列方向不受影响', back.nameAsc === true && back.dateAsc === true, true);
}

console.log('\n--- ④ 每列方向独立记忆（点别的列不动方向）---');
{
  let st = { field: SF_NAME, nameAsc: false, dateAsc: true, sizeAsc: false };
  st = sortAfterTapOf(st, SF_DATE);            // 换列：方向全不动
  check('切字段只改 field', state(st), `${SF_DATE}/FTF`);
  st = sortAfterTapOf(st, SF_DATE);            // 同列再点：只翻日期
  check('同列再点只翻它自己', state(st), `${SF_DATE}/FFF`);
  const disk = makeStore();
  save(disk, st);
  check('重开后三个方向仍各自独立', state(restore(disk)), state(st));
}

console.log('\n--- ⑤ 脏值兜底：坏配置不得把方向判成全降序 / 字段判成越界 ---');
{
  for (const bad of [NaN, Infinity, -Infinity, '7', null, undefined]) {
    check(`bits=${String(bad)} → 落回默认`, state(sortStateFromBits(99, bad)), state(DEFAULT));
  }
  for (const finite of [-1, 99, 8.7]) {
    check(`bits=${finite} 有限数按位解读，越界字段落回档案名`,
      sortStateFromBits(99, finite).field === SF_NAME, true);
  }
  const disk = makeStore();
  disk.putSync('uiSortAsc', NaN);
  check('NaN 落盘后重开仍是默认，不是全降序', state(restore(disk)), state(DEFAULT));
}

console.log('\n--- ⑥ Index.ets 源码契约：恢复不再被内容恢复链绑架 ---');
{
  const IDX = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
  check('readLastPos 一拿到 prefs 就 restoreUiStateFrom（早于内容恢复链）',
    /const p: preferences\.Preferences \| undefined = await this\.posStore\(\);[\s\S]{0,900}this\.restoreUiStateFrom\(p\);/.test(IDX), true);
  check('beginRestore 仍保留幂等 restoreUiState 兜底且早于 showLastOnStart',
    (() => {
      const i = IDX.indexOf('private beginRestore(): void {');
      const seg = IDX.slice(i, i + 900);
      const r = seg.indexOf('this.restoreUiState();');
      const s = seg.indexOf('this.showLastOnStart()');
      return r >= 0 && s > r;
    })(), true);
  check('restoreUiState 在 prefs 未就绪时异步补齐，不再静默 return',
    /private restoreUiState\(\): void \{[\s\S]{0,900}this\.posStore\(\)\.then\(/.test(IDX), true);
  check('排序两个 key 独立 try + 独立 flushSync',
    /store\.putSync\(POS_KEY_UI_SORT, this\.sortField\);[\s\S]{0,400}store\.flushSync\(\);/.test(IDX) &&
    /putSortStateSync failed/.test(IDX), true);
  check('方向位默认值改为 SORT_ASC_BITS_DEFAULT，且走纯函数解包',
    IDX.includes('store.getSync(POS_KEY_UI_SORT_ASC, SORT_ASC_BITS_DEFAULT)') &&
    IDX.includes('sortStateFromBits(this.sortField, rawBits)'), true);
  check('恢复晚到时补排（applyRestoredSortNow 在 restoreUiStateFrom 末尾）',
    /private restoreUiStateFrom\(store: preferences\.Preferences\): void \{[\s\S]{0,6000}this\.applyRestoredSortNow\(\);/.test(IDX), true);
}

console.log('\n--- ⑦ R305：目录态清单也必须按当前排序呈现 ---');
{
  const IDX = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
  check('重启目录上下文恢复先重排再落地（不再用快照原始顺序）',
    /private restoreDirContextOnly\(\): void \{[\s\S]{0,4000}let rows: ImageItem\[\] = \[\];[\s\S]{0,7000}rows = this\.resortDirRows\(rows, this\.sortField, this\.activeSortAsc\(\)\);/.test(IDX), true);
  check('往上层 APP 内清单同样重排',
    /private showUpListInApp\([\s\S]{0,7000}rows = this\.resortDirRows\(rows, this\.sortField, this\.activeSortAsc\(\)\);/.test(IDX), true);
  check('目录态点排序先零 IO 立即重排，再走 openFolder',
    /private applySortTap[\s\S]{0,1500}this\.rows = this\.resortDirRows\(this\.rows, next\.field, this\.activeSortAsc\(\)\);[\s\S]{0,700}this\.openFolder\(this\.browseBase, false\);/.test(IDX), true);
  check('纯清单态元数据缺失时用档案名作次级键',
    /const cmp2 = \(a: ImageItem, b: ImageItem\): number => \{[\s\S]{0,300}naturalCompare\(a\.name, b\.name\)/.test(IDX) &&
    /dirs\.sort\(cmp2\);/.test(IDX), true);
}

console.log('\n--- ⑧ 目录态顺序行为模拟（分组 + 字段 + 方向；非源码复刻）---');
{
  // 纯清单态：size / mtime 全缺失，组内只能靠名称次级键；验证升 / 降确实改变左栏顺序。
  const mk = (name, kind) => ({ name, kind, size: -1, mtime: 0 });
  const all = [mk('b.jpg', 'image'), mk('A', 'folder'), mk('a.jpg', 'image'), mk('B', 'folder')];
  const natural = (a, b) => a.toLowerCase() < b.toLowerCase() ? -1
    : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
  function order(st) {
    const dirs = all.filter(r => r.kind === 'folder');
    const imgs = all.filter(r => r.kind === 'image');
    const cmp = st.field === SF_SIZE ? (a, b) => a.size - b.size
      : st.field === SF_DATE ? (a, b) => a.mtime - b.mtime
      : (a, b) => natural(a.name, b.name);
    const cmp2 = (a, b) => cmp(a, b) !== 0 ? cmp(a, b) : natural(a.name, b.name);
    dirs.sort(cmp2);
    imgs.sort(cmp2);
    if (!sortAscFor(st.field, st.nameAsc, st.dateAsc, st.sizeAsc)) {
      dirs.reverse();
      imgs.reverse();
    }
    return dirs.concat(imgs).map(r => r.name).join(',');
  }
  const up = { field: SF_NAME, nameAsc: true, dateAsc: true, sizeAsc: true };
  const down = sortAfterTapOf(up, SF_NAME);
  check('名称升序：文件夹组在前，组内按名称', order(up), 'A,B,a.jpg,b.jpg');
  check('名称降序：两组都反过来（不是默认顺序）', order(down), 'B,A,b.jpg,a.jpg');
  check('按大小且元数据全缺失时仍按名称兜底，方向仍生效',
    order({ ...up, field: SF_SIZE, sizeAsc: false }), 'B,A,b.jpg,a.jpg');
}

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
