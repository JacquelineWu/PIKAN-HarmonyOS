/**
 * 固定排序表头回归 —— 2026-12-21「左栏列表顶部固定表头：名称 / 大小 / 日期」。
 *
 *   node --experimental-strip-types tests/sort-header.test.mjs
 *
 * 直接加载工程里的纯函数源码（common/SortHeader.ts + common/SortFields.ts），不复制实现；
 * 再加 SidebarView / Index 的源码契约，防止表头被改回「随列表滚动 / 只有图案按钮 /
 * 新增第二套状态或分发分支」。
 */

import { readFileSync } from 'node:fs';
import {
  SF_NAME, SF_DATE, SF_SIZE, sortAfterTapOf, sortAscBitsOf, sortStateFromBits,
  SORT_ASC_BITS_DEFAULT
} from '../entry/src/main/ets/common/SortFields.ts';
import {
  sideToolLabelWidthOf, ST_LABEL_FONT_VP, ST_LABEL_TEXT_PAD_VP
} from '../entry/src/main/ets/common/SideToolLabel.ts';
import {
  SH_ORDER, SH_SIZE_GAP_VP, SH_DATE_GAP_VP, sortHeaderLabelOf, sortHeaderActOf,
  sortHeaderActiveOf, sortHeaderTextOf, sortHeaderStatusOf, sortHeaderDescOf,
  sortHeaderFgOf, sortHeaderBgOf
} from '../entry/src/main/ets/common/SortHeader.ts';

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

const stripComments = (s) => s.split('\n').filter(x => !/^\s*(\*|\/\/|\/\*)/.test(x)).join('\n');
const SIDEBAR = stripComments(readFileSync(
  new URL('../entry/src/main/ets/components/SidebarView.ets', import.meta.url), 'utf8'));
const INDEX = stripComments(readFileSync(
  new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8'));
const ARCHIVE = stripComments(readFileSync(
  new URL('../entry/src/main/ets/components/ArchiveRow.ets', import.meta.url), 'utf8'));

const DEFAULT = { field: SF_NAME, nameAsc: true, dateAsc: true, sizeAsc: true };
/** 表头渲染出的三列可见信息（模拟 SidebarView 的 UI 表达式）。 */
function headerOf(st) {
  return SH_ORDER.map(f => ({
    label: sortHeaderLabelOf(f),
    text: sortHeaderTextOf(st, f),
    active: sortHeaderActiveOf(st, f),
    act: sortHeaderActOf(f),
    fg: sortHeaderFgOf(sortHeaderActiveOf(st, f)),
    bg: sortHeaderBgOf(sortHeaderActiveOf(st, f))
  }));
}

console.log('\n--- ① 三列固定顺序与标题文案 ---');
{
  check('顺序：名称 → 大小 → 日期（与 ArchiveRow 行内三栏一致）',
    SH_ORDER, [SF_NAME, SF_SIZE, SF_DATE]);
  check('标题逐字为「名称 / 大小 / 日期」',
    SH_ORDER.map(sortHeaderLabelOf), ['名称', '大小', '日期']);
  check('脏字段一律落回「名称」', sortHeaderLabelOf(99), '名称');
  check('列间距与 ArchiveRow 的 5vp / 6vp 同源', [SH_SIZE_GAP_VP, SH_DATE_GAP_VP], [5, 6]);
}

console.log('\n--- ② 动作码：表头点击与工具行三个按钮同源（零新增分发分支）---');
{
  check('三个动作码逐字对齐 doAction 的 case',
    SH_ORDER.map(sortHeaderActOf), ['sortName', 'sortSize', 'sortDate']);
  check('Index.doAction 三个 case 仍在',
    INDEX.includes("case 'sortName':") && INDEX.includes("case 'sortDate':") &&
    INDEX.includes("case 'sortSize':"), true);
  check('三个 case 仍各自调 applySortTap(SF_*)',
    INDEX.includes('this.applySortTap(SF_NAME);') && INDEX.includes('this.applySortTap(SF_DATE);') &&
    INDEX.includes('this.applySortTap(SF_SIZE);'), true);
  check('脏字段动作码落回 sortName', sortHeaderActOf(-1), 'sortName');
}

console.log('\n--- ③ 当前字段与方向清晰可辨（3 字段 × 8 方向组合全遍历）---');
{
  let all = true;
  let activeCountOk = true;
  for (const field of [SF_NAME, SF_DATE, SF_SIZE]) {
    for (let b = 0; b < 8; b++) {
      const st = { field, nameAsc: (b & 1) !== 0, dateAsc: (b & 2) !== 0, sizeAsc: (b & 4) !== 0 };
      const cols = headerOf(st);
      const asc = field === SF_DATE ? st.dateAsc : field === SF_SIZE ? st.sizeAsc : st.nameAsc;
      const want = sortHeaderLabelOf(field) + (asc ? ' ↑' : ' ↓');
      if (cols.filter(c => c.active).length !== 1) { activeCountOk = false; }
      if (cols.find(c => c.active).text !== want) { all = false; }
      if (cols.filter(c => c.text.includes('↑') || c.text.includes('↓')).length !== 1) { all = false; }
      if (sortHeaderStatusOf(st) !== '排序：' + sortHeaderLabelOf(field) +
          (asc ? ' · 升序 ↑' : ' · 降序 ↓')) { all = false; }
    }
  }
  check('任意状态下恰好一列高亮', activeCountOk, true);
  check('只有当前列带箭头，且箭头 / 状态文案与生效方向一致', all, true);
  check('默认态：名称列高亮「名称 ↑」', headerOf(DEFAULT)[0].text, '名称 ↑');
  check('默认态状态行', sortHeaderStatusOf(DEFAULT), '排序：名称 · 升序 ↑');
  check('按大小降序：只有大小列高亮且显示 ↓',
    headerOf({ ...DEFAULT, field: SF_SIZE, sizeAsc: false }).map(c => c.text),
    ['名称', '大小 ↓', '日期']);
  check('按日期降序状态行', sortHeaderStatusOf({ ...DEFAULT, field: SF_DATE, dateAsc: false }),
    '排序：日期 · 降序 ↓');
  check('高亮色 / 常态色与 SideToolButton 同色系',
    [sortHeaderFgOf(true), sortHeaderBgOf(true), sortHeaderFgOf(false)],
    ['#ffffff', '#40507a', '#9aa4b8']);
  check('读屏文案带字段与当前方向',
    sortHeaderDescOf({ ...DEFAULT, field: SF_SIZE, sizeAsc: false }, SF_SIZE),
    '按大小排序，当前降序，点按切换方向');
}

console.log('\n--- ④ 点击行为：反复点同一标题在升 / 降之间切换 ---');
{
  // 模拟：点表头 → onAction(sortHeaderActOf(f)) → doAction → applySortTap(SF_*)
  const tap = (st, f) => sortAfterTapOf(st, sortHeaderActOf(f) === 'sortDate' ? SF_DATE
    : sortHeaderActOf(f) === 'sortSize' ? SF_SIZE : SF_NAME);
  let st = DEFAULT;
  st = tap(st, SF_SIZE);                 // 从名称切到大小（沿用大小列方向）
  check('第一次点「大小」：字段切到大小', st.field, SF_SIZE);
  st = tap(st, SF_SIZE);                 // 再点一次 → 降序
  check('再点「大小」：翻成降序', st.sizeAsc, false);
  check('表头同步变成「大小 ↓」', headerOf(st)[1].text, '大小 ↓');
  check('另外两列方向不受影响', [st.nameAsc, st.dateAsc], [true, true]);
  st = tap(st, SF_SIZE);
  check('第三次点「大小」：翻回升序', [st.field, st.sizeAsc], [SF_SIZE, true]);
  check('表头同步回到「大小 ↑」', headerOf(st)[1].text, '大小 ↑');
  st = tap(st, SF_DATE);
  check('点「日期」只切字段，大小列方向记忆不变', [st.field, st.sizeAsc, st.dateAsc],
    [SF_DATE, true, true]);
}

console.log('\n--- ⑤ 与上一轮持久化串联：点表头 → 退出 → 重开，表头显示不变 ---');
{
  // 构造真实用户态：点「大小」→ 再点一次翻降序 → 直接关窗口（变更即存 + 退出兜底）
  const st = { field: SF_SIZE, nameAsc: false, dateAsc: true, sizeAsc: false };
  const disk = new Map();
  disk.set('uiSort', st.field);
  disk.set('uiSortAsc', sortAscBitsOf(st.nameAsc, st.dateAsc, st.sizeAsc));
  const back = sortStateFromBits(disk.get('uiSort'), disk.get('uiSortAsc', SORT_ASC_BITS_DEFAULT));
  check('重开后表头仍是「大小 ↓」且状态行一致',
    [headerOf(back)[1].text, sortHeaderStatusOf(back)], ['大小 ↓', '排序：大小 · 降序 ↓']);
  check('当前字段与方向确实来自磁盘而非默认',
    back.field === SF_SIZE && back.sizeAsc === false, true);
}

console.log('\n--- ⑥ SidebarView 源码契约：表头固定、三列可点、与行同源 ---');
{
  check('表头在 List / LazyForEach 之外（固定，不随列表滚动）',
    (() => {
      const h = SIDEBAR.indexOf('sortHeaderTextOf(this.headerState(), SF_NAME)');
      const l = SIDEBAR.indexOf('LazyForEach(this.dataSource');
      return h > 0 && l > h;
    })(), true);
  check('表头在判空态之前（空态 / 有内容两态都固定显示）',
    SIDEBAR.indexOf('sortHeaderTextOf(this.headerState(), SF_NAME)') <
    SIDEBAR.indexOf('if (this.rowCount === 0)'), true);
  check('三个标题各挂一个 onClick，且都走 sortHeaderActOf',
    (SIDEBAR.match(/\.onClick\(\(\) => this\.onAction\(sortHeaderActOf\(/g) || []).length === 3 &&
    SIDEBAR.includes('.onClick(() => this.onAction(sortHeaderActOf(SF_NAME)))') &&
    SIDEBAR.includes('.onClick(() => this.onAction(sortHeaderActOf(SF_SIZE)))') &&
    SIDEBAR.includes('.onClick(() => this.onAction(sortHeaderActOf(SF_DATE)))'), true);
  check('R308：状态行整行移除、表头锁 26vp 不留空白，排序反馈仍由三列标题提供',
    SIDEBAR.includes('Text(sortHeaderStatusOf(this.headerState()))') === false &&
    SIDEBAR.includes('sortHeaderStatusOf') === false &&
    SIDEBAR.includes('.height(16)') === false &&
    SIDEBAR.includes('.height(26)') &&
    SIDEBAR.includes("sortHeaderTextOf(this.headerState(), SF_NAME)") &&
    SIDEBAR.includes('sortHeaderFgOf(sortHeaderActiveOf(this.headerState(), SF_NAME))') &&
    SIDEBAR.includes("backgroundColor('#161a21')") &&
    SIDEBAR.includes('border({ width: { bottom: 1 }, color: \'#2a2f3a\' })'), true);
  check('三列宽 / 间距与 ArchiveRow 严格同源（名称弹性 + 两列动态宽）',
    SIDEBAR.includes('.layoutWeight(1)') && SIDEBAR.includes('.width(this.colSizeW)') &&
    SIDEBAR.includes('.width(this.colDateW)') &&
    SIDEBAR.includes('.margin({ left: SH_SIZE_GAP_VP })') &&
    SIDEBAR.includes('.margin({ left: SH_DATE_GAP_VP })') &&
    ARCHIVE.includes('.width(this.colSizeW)') && ARCHIVE.includes('.width(this.colDateW)'), true);
  check('收起态隐藏大小 / 日期两列（写法不碰 R78/R103 的单分支契约）',
    SIDEBAR.includes('if (this.listCollapsed === false) {') &&
    (SIDEBAR.match(/if \(!this\.listCollapsed\) \{/g) || []).length === 1, true);
  check('状态快照由 headerState() 收口，直接读四个 @Prop',
    SIDEBAR.includes('private headerState(): SortState {') &&
    SIDEBAR.includes('field: this.sortField, nameAsc: this.nameAsc,') &&
    SIDEBAR.includes('dateAsc: this.dateAsc, sizeAsc: this.sizeAsc }'), true);
  check('R318 工具行 5 个文字按钮（返回 / 选择 / 书签1 / 书签2 / 书签3）靠左、42vp 高度；三个排序图案按钮已移除',
    (SIDEBAR.match(/SideToolButton\(\{/g) || []).length === 5 &&
    SIDEBAR.includes("label: '返回'") && SIDEBAR.includes("label: '选择'") &&
    SIDEBAR.includes("label: '书签1'") && SIDEBAR.includes("label: '书签2'") &&
    SIDEBAR.includes("label: '书签3'") &&
    SIDEBAR.includes('justifyContent(FlexAlign.Start)') &&
    SIDEBAR.includes('glyph: sortGlyphOf(SF_NAME)') === false &&
    SIDEBAR.includes('.height(42)') && SIDEBAR.includes("act: 'up'") &&
    SIDEBAR.includes("act: 'folder'") && SIDEBAR.includes("act: 'bookmark1'") &&
    SIDEBAR.includes("act: 'bookmark2'") && SIDEBAR.includes("act: 'bookmark3'"), true);
  check('文字态由 SideToolButton.label 提供，宽度自适应 / 文字靠左；图案态几何零回归',
    (() => {
      const b = stripComments(readFileSync(new URL(
        '../entry/src/main/ets/components/SideToolButton.ets', import.meta.url), 'utf8'));
      return b.includes('@Prop label: string = ') && b.includes('if (this.label.length > 0)') &&
        b.includes('Text(this.label)') && b.includes('Text(this.glyph)') &&
        b.includes('.textAlign(TextAlign.Start)') &&
        b.includes('.constraintSize({ minWidth: sideToolLabelWidthOf(this.label) })') &&
        b.includes('.width(this.side)') && b.includes('.height(this.side)') &&
        b.includes('.margin(3)') && b.includes('private fireAction(): void {') &&
        b.includes('this.onAction(this.act);');
    })(), true);
  check('Index.ets 零改动：不新增 @Prop / 不新增动作分支',
    INDEX.includes('sortHeaderActOf') === false &&
    INDEX.includes("case 'sortHeader") === false, true);
}

console.log('\n--- ⑦ R308：文字态按钮几何真值源 + 状态行移除的纯函数/源码契约 ---');
{
  check('四个汉字宽度 = 4*字号 + 2*留白 = 60vp，两个按钮同宽',
    ST_LABEL_FONT_VP === 12 && ST_LABEL_TEXT_PAD_VP === 6 &&
    sideToolLabelWidthOf('返回上层') === 60 && sideToolLabelWidthOf('选择目录') === 60 &&
    sideToolLabelWidthOf('返回上层') === sideToolLabelWidthOf('选择目录'), true);
  check('两汉字 / 空串 / 单字口径稳定（空串 = 图案态不加宽）',
    sideToolLabelWidthOf('返回') === 36 && sideToolLabelWidthOf('选') === 24 &&
    sideToolLabelWidthOf('') === 0, true);
  check('宽度随字数线性增长，永不小于 0（脏值不会把按钮压扁）',
    sideToolLabelWidthOf('返回上层') > sideToolLabelWidthOf('返回') &&
    sideToolLabelWidthOf('返回上层') > 30 && sideToolLabelWidthOf('') >= 0, true);
  check('真值源独立成模块，两个按钮标签都走它（无第二套魔法数字）',
    (() => {
      const m = stripComments(readFileSync(new URL(
        '../entry/src/main/ets/common/SideToolLabel.ts', import.meta.url), 'utf8'));
      return m.includes('export function sideToolLabelWidthOf(label: string): number') &&
        m.includes('ST_LABEL_FONT_VP') && m.includes('ST_LABEL_TEXT_PAD_VP');
    })(), true);
  check('状态行已不在真值源的界面调用链上（纯函数仍在，UI 不渲染）',
    SIDEBAR.includes('sortHeaderStatusOf') === false &&
    sortHeaderStatusOf({ field: SF_NAME, nameAsc: true, dateAsc: true, sizeAsc: true }) ===
      '排序：名称 · 升序 ↑', true);
  check('表头 / 工具行样式一致：三列标题与工具行同底色分隔线口径、右 padding 未改',
    SIDEBAR.includes(".padding({ right: 8 })") && SIDEBAR.includes(".padding({ right: 6 })") &&
    SIDEBAR.includes('.border({ width: { bottom: 1 }, color: \'#2a2f3a\' })'), true);
}

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
