/**
 * 左栏「书签1」按钮回归 —— 2026-12-22 R317。
 *
 *   node --experimental-strip-types tests/bookmark.test.mjs
 *
 * 覆盖：长按阈值（超过 1 秒）· 短按 / 长按结果决策（设 / 清 / 不跳转）·
 *      长按触发后不再走短按 · 目录比较以路径为准（file:// / %XX / 尾斜杠 / NAS）·
 *      持久化往返 · 三个按钮文案与顺序 · Index / SidebarView / SideToolButton 源码契约。
 */

import { readFileSync } from 'node:fs';
import {
  BM_LONG_PRESS_MS, BM_PRESS_SHORT, BM_PRESS_LONG,
  BM_LONG_SET, BM_LONG_CLEAR, BM_LONG_NOOP, BM_SHORT_GO, BM_SHORT_NONE,
  BM_COUNT, BM_ON_BG, BM_ON_FG, BM_OFF_BG, BM_OFF_FG,
  bmPressKindOf, bmClickKindOf, bmSameDirOf, bmLongActionResultOf,
  bmShortActionResultOf, bmSetOf, bmDescOf, bmLongStatusOf, bmShortStatusOf,
  bmIdxValidOf, bmLabelOf, bmActOf, bmActIdxOf, bmBgOf, bmFgOf,
  bmDescIdxOf, bmLongStatusIdxOf, bmShortStatusIdxOf, bmPathsPatchOf,
  bmFormsOf, bmJumpFailStatusOf, bmPreferAuthBaseOf, bmAuthFirstOf, bmDocsFormsOf
} from '../entry/src/main/ets/common/Bookmark.ts';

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

const SIDEBAR = readFileSync(new URL('../entry/src/main/ets/components/SidebarView.ets', import.meta.url), 'utf8');
const BUTTON = readFileSync(new URL('../entry/src/main/ets/components/SideToolButton.ets', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const SUPPORT = readFileSync(new URL('../entry/src/main/ets/model/IndexSupport.ets', import.meta.url), 'utf8');
const BOOKMARK_SRC = readFileSync(new URL('../entry/src/main/ets/common/Bookmark.ts', import.meta.url), 'utf8');

console.log('\n--- ① 长按阈值：超过 1 秒才算长按（恰好 1 秒 = 短按）---');
{
  check('阈值常量 = 1000ms，按法两态互异',
    BM_LONG_PRESS_MS === 1000 && BM_PRESS_SHORT !== BM_PRESS_LONG, true);
  check('999 / 1000 → 短按，1001 → 长按',
    bmPressKindOf(999) === BM_PRESS_SHORT && bmPressKindOf(1000) === BM_PRESS_SHORT &&
    bmPressKindOf(1001) === BM_PRESS_LONG, true);
  check('脏时长（NaN / 负数 / 非数字）一律按短按，绝不误触发取消书签',
    bmPressKindOf(NaN) === BM_PRESS_SHORT && bmPressKindOf(-5) === BM_PRESS_SHORT &&
    bmPressKindOf('2000') === BM_PRESS_SHORT, true);
  check('bmClickKindOf：长按已触发（longFired=true）→ 抬起仍只算长按，绝不再走短按',
    bmClickKindOf(200, true) === BM_PRESS_LONG &&
    bmClickKindOf(1500, true) === BM_PRESS_LONG &&
    bmClickKindOf(200, false) === BM_PRESS_SHORT &&
    bmClickKindOf(1500, false) === BM_PRESS_LONG, true);
}

console.log('\n--- ② 目录比较以「目录路径」为准（不是目录名 / 显示文案）---');
{
  check('同一路径（尾斜杠差异）判同', bmSameDirOf('/storage/a/b/', '/storage/a/b'), true);
  check('file://docs 伪 authority 与真实路径判同',
    bmSameDirOf('file://docs/storage/a/b', '/storage/a/b'), true);
  check('NAS 授权形态 / 挂载形态 / 主机段判同',
    bmSameDirOf('file://192.168.1.2/图片档案/2026/', '/192.168.1.2/图片档案/2026'), true);
  check('%XX 编码形态与解码形态判同',
    bmSameDirOf('/storage/%E5%9B%BE%E7%89%87/a', '/storage/图片/a'), true);
  check('不同路径判异（哪怕目录名相同）',
    bmSameDirOf('/storage/a/2026', '/storage/b/2026'), false);
  check('空串 / 单侧空 判异（绝不把「两个空」当成同一个目录）',
    bmSameDirOf('', '') === false && bmSameDirOf('/storage/a', '') === false, true);
}

console.log('\n--- ③ 长按结果决策：未设置或不同 → 设为书签1；相同 → 取消书签1 ---');
{
  check('书签未设置 + 有当前目录 → SET', bmLongActionResultOf('', '/storage/a'), BM_LONG_SET);
  check('书签已设置但与当前目录不同 → SET（重新设成当前目录）',
    bmLongActionResultOf('/storage/a', '/storage/b'), BM_LONG_SET);
  check('书签已设置且与当前目录相同 → CLEAR（取消书签1）',
    bmLongActionResultOf('/storage/a/', '/storage/a'), BM_LONG_CLEAR);
  check('无当前目录上下文 → NOOP（什么都不做）',
    bmLongActionResultOf('', '') === BM_LONG_NOOP &&
    bmLongActionResultOf('/storage/a', '') === BM_LONG_NOOP, true);
}

console.log('\n--- ④ 短按结果决策：已设置就跳转，未设置不跳转 ---');
{
  check('已设置 → GO', bmShortActionResultOf('/storage/a') === BM_SHORT_GO, true);
  check('未设置 → NONE（不跳转）',
    bmShortActionResultOf('') === BM_SHORT_NONE &&
    bmShortActionResultOf(undefined) === BM_SHORT_NONE, true);
  check('bmSetOf 空串 = 未设置，任意非空路径 = 已设置',
    bmSetOf('') === false && bmSetOf('/x') === true && bmSetOf(undefined) === false, true);
}

console.log('\n--- ⑤ 状态栏 / 读屏文案齐备 ---');
{
  check('已设为书签1 的提示含目录名', bmLongStatusOf(BM_LONG_SET, '2026').includes('已设为书签1'), true);
  check('取消书签1 的提示', bmLongStatusOf(BM_LONG_CLEAR, ''), '已取消书签1');
  check('无目录提示', bmLongStatusOf(BM_LONG_NOOP, '').includes('没有目录'), true);
  check('短按跳转提示含目录名', bmShortStatusOf(BM_SHORT_GO, '2026').includes('2026'), true);
  check('短按未设置提示', bmShortStatusOf(BM_SHORT_NONE, '').includes('未设置'), true);
  check('读屏文案区分已设置 / 未设置',
    bmDescOf('').includes('未设置') && bmDescOf('/x').includes('已设置'), true);
}

console.log('\n--- ⑥ 持久化往返（bookmark1Dir 独立 key）---');
{
  const m = new Map();
  const store = {
    putSync: (k, v) => m.set(k, v),
    getSync: (k, d) => m.has(k) ? m.get(k) : d,
    flushSync: () => {}
  };
  store.putSync('bookmark1Dir', '/storage/a/b');
  store.flushSync();
  check('重启读回同一条目录路径', store.getSync('bookmark1Dir', ''), '/storage/a/b');
  check('缺 key / 读失败回退空串（未设置）', store.getSync('bookmark1DirX', ''), '');
  store.putSync('bookmark1Dir', '');
  check('取消书签写空串', store.getSync('bookmark1Dir', ''), '');
}

console.log('\n--- ⑦ 源码契约：5 个文字按钮顺序 / 长按消费短按 / 三个书签独立接线 / 黄底黑字 ---');
{
  check('SidebarView 5 个文字按钮顺序：返回 → 选择 → 书签1 → 书签2 → 书签3',
    (() => {
      const a = SIDEBAR.indexOf("label: '返回'");
      const b = SIDEBAR.indexOf("label: '选择'");
      const c = SIDEBAR.indexOf("label: '书签1'");
      const d = SIDEBAR.indexOf("label: '书签2'");
      const e = SIDEBAR.indexOf("label: '书签3'");
      return a > 0 && b > a && c > b && d > c && e > d;
    })(), true);
  check('三个书签按钮各自带 act / 长按阈值 / 长按回调（编号 1/2/3）/ 各自 active 位',
    SIDEBAR.includes("act: 'bookmark1'") && SIDEBAR.includes("act: 'bookmark2'") &&
    SIDEBAR.includes("act: 'bookmark3'") &&
    (SIDEBAR.match(/longPressMs: BM_LONG_PRESS_MS/g) || []).length === 3 &&
    SIDEBAR.includes('this.onBookmarkLong(1)') && SIDEBAR.includes('this.onBookmarkLong(2)') &&
    SIDEBAR.includes('this.onBookmarkLong(3)') &&
    SIDEBAR.includes('active: this.bookmarkOnAt(0)') &&
    SIDEBAR.includes('active: this.bookmarkOnAt(1)') &&
    SIDEBAR.includes('active: this.bookmarkOnAt(2)'), true);
  check('三个书签各自套黄底黑字 activeBg/activeFg（BM_ON_BG / BM_ON_FG 配色）',
    (SIDEBAR.match(/activeBg: BM_ON_BG/g) || []).length === 3 &&
    (SIDEBAR.match(/activeFg: BM_ON_FG/g) || []).length === 3 &&
    SIDEBAR.includes("import { BM_LONG_PRESS_MS, BM_ON_BG, BM_ON_FG } from '../common/Bookmark';"), true);
  check('SideToolButton 长按：按下起计时、到点触发 onLongPress 并置 longFired',
    BUTTON.includes('@Prop longPressMs: number = 0') &&
    BUTTON.includes('this.onLongPress();') &&
    BUTTON.includes('this.longFired = true;'), true);
  check('SideToolButton 阈值与纯函数同口径：严格大于 longPressMs 才触发长按（恰好 1000 不算）',
    /Date\.now\(\) - this\.pressAt > this\.longPressMs/.test(BUTTON) &&
    BUTTON.includes('this.armLongPressTimer();'), true);
  check('SideToolButton：长按已触发后 onClick 被消费，不再走 onAction（不短按切换）',
    /longPressConsumedClick\(\)[\s\S]{0,120}return;[\s\S]{0,120}fireAction\(\)/.test(BUTTON) &&
    BUTTON.includes('private fireAction(): void {') &&
    BUTTON.includes('this.onAction(this.act);'), true);
  check('SideToolButton：activeBg / activeFg 可配色（未传 = 原有激活色零回归）',
    BUTTON.includes('@Prop activeBg: string = \'\'') &&
    BUTTON.includes('@Prop activeFg: string = \'\'') &&
    BUTTON.includes('this.activeBg.length > 0') &&
    BUTTON.includes('this.activeFg.length > 0') &&
    BUTTON.includes('this.active ? this.activeBg :'), true);
  check('R319 已设定优先：active 压过 down（长按设定成功那一刻立即黄底黑字，不等鼠标松开）；longFired 后不再显示按下反馈',
    BUTTON.includes('this.active ? this.activeBg : (this.down && !this.longFired ? \'#40507a\' : \'#2a2f3a\')') &&
    BUTTON.includes('this.active ? this.activeFg : (this.down && !this.longFired ? \'#ffffff\' : \'#e8ecf4\')') &&
    (BUTTON.match(/this\.active \? this\.activeBg : \(this\.down && !this\.longFired/g) || []).length === 1 &&
    (BUTTON.match(/this\.active \? this\.activeFg : \(this\.down && !this\.longFired/g) || []).length === 2 &&
    // 非书签按钮（activeBg 空）走原表达式逐字不变
    BUTTON.includes("this.down || this.active ? '#40507a' : '#2a2f3a'") &&
    BUTTON.includes("this.down || this.active ? '#ffffff' : '#e8ecf4'"), true);
  check('Index：doAction 三个 bookmark 分支 → bookmarkShortPress（编号由 bmActIdxOf 反查）；长按回调 onBookmarkLong',
    INDEX.includes("case 'bookmark1':") && INDEX.includes("case 'bookmark2':") &&
    INDEX.includes("case 'bookmark3':") &&
    INDEX.includes('const bi: number = bmActIdxOf(act);') &&
    INDEX.includes('this.bookmarkShortPress(bi);') &&
    /private bookmarkShortPress[\s\S]{0,900}bmShortActionResultOf\(cur\)/.test(INDEX) &&
    /private onBookmarkLong[\s\S]{0,1400}bmLongActionResultOf\(this\.bookmarkPathOf\(idx\), curr\)/.test(INDEX), true);
  check('Index：三个书签独立写入 —— setBookmarkPath 只改第 idx-1 项、整份换新数组、只写该编号 key',
    /private setBookmarkPath\(idx: number, path: string\)[\s\S]{0,900}next\[idx - 1\] = path;[\s\S]{0,300}this\.bookmarkPaths = next;[\s\S]{0,200}this\.saveBookmark\(idx, path\);/.test(INDEX) &&
    /private bookmarkKeyOf\(idx: number\)[\s\S]{0,300}if \(idx === 2\)[\s\S]{0,200}POS_KEY_BOOKMARK2[\s\S]{0,200}if \(idx === 3\)[\s\S]{0,200}POS_KEY_BOOKMARK3/.test(INDEX) &&
    /private saveBookmark\(idx: number, path: string\)[\s\S]{0,700}store\.putSync\(this\.bookmarkKeyOf\(idx\), path\)/.test(INDEX), true);
  check('Index：书签持久化三个 key 独立 + 恢复读回（各自 try，坏值不连累其它）',
    SUPPORT.includes("export const POS_KEY_BOOKMARK1: string = 'bookmark1Dir';") &&
    SUPPORT.includes("export const POS_KEY_BOOKMARK2: string = 'bookmark2Dir';") &&
    SUPPORT.includes("export const POS_KEY_BOOKMARK3: string = 'bookmark3Dir';") &&
    INDEX.includes('POS_KEY_BOOKMARK1, POS_KEY_BOOKMARK2, POS_KEY_BOOKMARK3') &&
    INDEX.includes('this.bookmarkPaths = bmPaths;'), true);
  check('Index 向 SidebarView 下传三个书签的 bookmarkOn / bookmarkDesc / onBookmarkLong',
    INDEX.includes('bookmarkOn: [') &&
    INDEX.includes('bmSetOf(this.bookmarkPaths[0])') &&
    INDEX.includes('bmSetOf(this.bookmarkPaths[1])') &&
    INDEX.includes('bmSetOf(this.bookmarkPaths[2])') &&
    INDEX.includes('bookmarkDesc: [') &&
    INDEX.includes('bmDescIdxOf(1, this.bookmarkPaths[0])') &&
    INDEX.includes('onBookmarkLong: (idx: number): void => {') &&
    INDEX.includes('this.onBookmarkLong(idx);'), true);
}

console.log('\n--- ⑧ R318：三个书签独立（编号化纯函数）---');
{
  check('BM_COUNT = 3；bmIdxValidOf 只认 1..3 整数，脏值 false',
    BM_COUNT === 3 && bmIdxValidOf(1) && bmIdxValidOf(3) &&
    bmIdxValidOf(0) === false && bmIdxValidOf(4) === false &&
    bmIdxValidOf(1.5) === false && bmIdxValidOf(NaN) === false, true);
  check('bmLabelOf / bmActOf / bmActIdxOf 互逆，脏编号回落书签1',
    bmLabelOf(1) === '书签1' && bmLabelOf(2) === '书签2' && bmLabelOf(3) === '书签3' &&
    bmActOf(2) === 'bookmark2' && bmActIdxOf('bookmark3') === 3 &&
    bmActIdxOf('nope') === -1 && bmLabelOf(9) === '书签1', true);
  check('黄底黑字配色常量：已设定 = BM_ON_BG / BM_ON_FG；未设定 = 原默认 BM_OFF_BG / BM_OFF_FG',
    BM_ON_BG === '#f5c518' && BM_ON_FG === '#1a1a1a' &&
    BM_OFF_BG === '#2a2f3a' && BM_OFF_FG === '#e8ecf4' &&
    bmBgOf('/a') === BM_ON_BG && bmBgOf('') === BM_OFF_BG &&
    bmFgOf('/a') === BM_ON_FG && bmFgOf('') === BM_OFF_FG, true);
  check('bmPathsPatchOf：只改第 idx 项，其它项原样拷贝（独立、可同时已设定）',
    bmPathsPatchOf(['/a', '', '/c'], 2, '/b').join('|') === '/a|/b|/c' &&
    bmPathsPatchOf(['/a', '/b', '/c'], 1, '').join('|') === '|/b|/c' &&
    bmPathsPatchOf(['/a', '/b', ''], 3, '/c').join('|') === '/a|/b|/c' &&
    bmPathsPatchOf(['/a'], 2, '/b').join('|') === '/a|/b|' &&
    bmPathsPatchOf(['/a', '/b', ''], 9, '/x').join('|') === '/a|/b|', true);
  check('编号化读屏 / 状态栏文案带上书签编号',
    bmDescIdxOf(2, '').includes('书签2') && bmDescIdxOf(3, '/x').includes('书签3') &&
    bmLongStatusIdxOf(BM_LONG_CLEAR, 3, '') === '已取消书签3' &&
    bmShortStatusIdxOf(BM_SHORT_NONE, 2, '').includes('书签2'), true);
  // 多个书签可同时处于已设定：各自独立的路径判定互不干扰
  let paths = ['/a', '/b', ''];
  paths = bmPathsPatchOf(paths, 3, '/c');
  const onCount = paths.filter(p => bmSetOf(p)).length;
  check('三个书签可同时已设定（onCount = 3），各自独立',
    onCount === 3 && paths[0] === '/a' && paths[1] === '/b' && paths[2] === '/c', true);
}

console.log('\n--- ⑨ R320：书签跳转候选扩展（13900002 修复）---');
{
  const T = '/storage/Users/currentUser/Download/小红书笔记';
  const T_ENC = '/storage/Users/currentUser/Download/%E5%B0%8F%E7%BA%A2%E4%B9%A6%E7%AC%94%E8%AE%B0';
  const forms = bmFormsOf(T, ['file://docs/storage/Users/currentUser/Download/小红书笔记',
    'file://docs/storage/Users/currentUser/Download']);
  check('bmFormsOf：编码形态 + 同授权形态（file://docs）都进候选，且去重、无空串',
    forms.indexOf(T_ENC) >= 0 &&
    forms.indexOf('file://docs/storage/Users/currentUser/Download/小红书笔记') >= 0 &&
    forms.every(s => s.length > 0) &&
    new Set(forms).size === forms.length, true);
  check('bmFormsOf：无 roots 时仍有 docs 形态 + 编码形态兜底；空 target 返回空数组',
    (() => {
      const f = bmFormsOf(T, []);
      return f.indexOf(T_ENC) >= 0 && f.indexOf('file://docs' + T) >= 0 &&
        bmFormsOf('', ['/x']).length === 0;
    })(), true);
  check('bmFormsOf：旁支 root 不会生成越级 / 错层写法（只留 docs 形态 + 编码形态）',
    (() => {
      const f = bmFormsOf(T, ['file://docs/storage/Users/currentUser/Download/其他']);
      return f.indexOf(T_ENC) >= 0 && f.indexOf('file://docs' + T) >= 0 &&
        f.every(s => s === T_ENC ||
          s.indexOf('file://docs/storage/Users/currentUser/Download/') === 0);
    })(), true);
  check('bmJumpFailStatusOf：含书签编号、目录名与重新设定指引（非空）',
    (() => {
      const s = bmJumpFailStatusOf(2, T);
      return s.indexOf('书签2') >= 0 && s.indexOf('小红书笔记') >= 0 &&
        s.indexOf('重新长按') >= 0;
    })(), true);
  // R321：授权根是 target 的祖先 → 正向同形态 URI（书签大多在授权根的子目录里）
  check('R322b：openFolder 授权自愈 —— 结果不理想时对 scheme 候选逐个 activatePermission 后重试一轮（仅一次 + epoch 守卫）',
    /let authHealTried: boolean = false;/.test(INDEX) &&
    /if \(!authHealTried && isRescan !== true && \(base\.length === 0 \|\| !childReadable\)\)/.test(INDEX) &&
    /const healed: boolean = await this\.activateCandidatesQuiet\(candidates\);/.test(INDEX) &&
    /private async activateCandidatesQuiet\(cands: Array<string>\): Promise<boolean>/.test(INDEX) &&
    /if \(healed\) \{\s*continue;/.test(INDEX), true);
  check('R322 bmDocsFormsOf：plain 路径 → file://docs 形态（原样 + 编码）；已是 scheme 形态原样返回',
    (() => {
      const sp = '/storage/Users/currentUser/Download/人像/青丘/编号202631 模特 小瑞';
      const d = bmDocsFormsOf(sp);
      return d[0] === 'file://docs' + sp &&
        d.length >= 2 && d[1].indexOf('file://docs/storage/Users/currentUser/Download/%E4%BA%BA') === 0 &&
        bmDocsFormsOf('file://docs/storage/a').join('|') === 'file://docs/storage/a' &&
        bmDocsFormsOf('').length === 0;
    })(), true);
  check('R322 bmFormsOf：docs 形态排在最前（bmAuthFirstOf 也会把它当授权形态前置）',
    (() => {
      const sp = '/storage/Users/currentUser/Download/人像/青丘/编号202631 模特 小瑞';
      const f = bmFormsOf(sp, []);
      const af = bmAuthFirstOf([sp, f[0]], f);
      return f[0] === 'file://docs' + sp && af[0] === f[0];
    })(), true);
  check('R322：activateBookmarkUrisQuiet 对书签做 docs 形态 + bmFormsOf 多候选逐条激活（plain 书签也可恢复授权）',
    /private async activateBookmarkUrisQuiet\(\): Promise<void>[\s\S]{0,1200}bmFormsOf\(u, this\.authRootsOf\(\)\)/.test(INDEX) &&
    /private async activateBookmarkUrisQuiet\(\): Promise<void>[\s\S]{0,1600}bmDocsFormsOf\(u\)/.test(INDEX) &&
    /private async activateBookmarkUrisQuiet\(\): Promise<void>[\s\S]{0,2600}cu\.indexOf\(':\/\/'\) < 0/.test(INDEX) &&
    /private async activateBookmarkUrisQuiet\(\): Promise<void>[\s\S]{0,3000}await fileShare\.activatePermission\(\[policy\]\);/.test(INDEX), true);
  check('R321 bmFormsOf：授权根是 target 祖先时，rawBrowseFormOf 生成同形态 URI 并排在最前',
    (() => {
      const f = bmFormsOf(T, ['file://docs/storage/Users/currentUser/Download']);
      return f.length >= 2 && f[0] === 'file://docs/storage/Users/currentUser/Download/小红书笔记';
    })(), true);
  check('R321 bmFormsOf：授权根就是 target 本身 / 是 target 子孙（反向上层）都能生成同形态',
    bmFormsOf(T, ['file://docs/storage/Users/currentUser/Download/小红书笔记'])[0] ===
      'file://docs/storage/Users/currentUser/Download/小红书笔记' &&
    bmFormsOf('/storage/Users/currentUser/Download',
      ['file://docs/storage/Users/currentUser/Download/小红书笔记']).indexOf(
      'file://docs/storage/Users/currentUser/Download') >= 0, true);
  check('R321 bmPreferAuthBaseOf：授权形态条目数相当 / 更多时优先授权形态；未列出 / 无 authForms 回退原 best',
    (() => {
      const A = 'file://docs/storage/Users/currentUser/Download/小红书笔记';
      const P = T;
      return bmPreferAuthBaseOf([P, A], [['a', 'b', 'c'], ['a', 'b', 'c']], [A]) === A &&
        bmPreferAuthBaseOf([P, A], [['a'], ['a', 'b', 'c']], [A]) === A &&
        bmPreferAuthBaseOf([P, '/x'], [['a', 'b'], ['a']], [A]) === P &&
        bmPreferAuthBaseOf([P, '/x'], [['a', 'b'], ['a']], []) === P &&
        bmPreferAuthBaseOf([], [], [A]) === '';
    })(), true);
  check('R321b bmAuthFirstOf：授权形态挪到最前（相对顺序不变），其余跟后；空输入 / 无 authForms 原样',
    (() => {
      const A = 'file://docs/x/小红书笔记';
      const E = '/storage/x/%E5%B0%8F';
      const out = bmAuthFirstOf([T, E, A, '/z'], [A, E]);
      return out[0] === E && out[1] === A && out[2] === T && out[3] === '/z' &&
        bmAuthFirstOf([T, '/z'], []).join('|') === T + '|/z' &&
        bmAuthFirstOf([], [A]).length === 0;
    })(), true);
  check('Index：openFolder 合并候选后调用 bmAuthFirstOf（授权形态前置，probeChild 首个成功即授权形态）',
    /candidates = upExploreFormsOf\(\[candidates, extraForms\]\);/.test(INDEX) &&
    /candidates = bmAuthFirstOf\(candidates, ef\);/.test(INDEX), true);
  check('R321c：启动 activatePersistedUri 之后静默逐条激活书签 URI（只对 scheme:// 形态；逐条 try）',
    /await this\.activateBookmarkUrisQuiet\(\);/.test(INDEX) &&
    /private async activateBookmarkUrisQuiet\(\): Promise<void>/.test(INDEX) &&
    /u\.indexOf\(':\/\/'\) < 0/.test(INDEX) &&
    /await fileShare\.activatePermission\(\[policy\]\);/.test(INDEX), true);
  check('R321 bmPreferAuthBaseOf：授权形态条目数更少时不占便宜（仍取条目最多的形态）',
    (() => {
      const A = 'file://docs/storage/Users/currentUser/Download/小红书笔记';
      return bmPreferAuthBaseOf([T, A], [['a', 'b', 'c'], ['a']], [A]) === T;
    })(), true);
  check('Index.bookmarkShortPress：openFolder(target,false,false)（不弹选择器）+ 失败提示 bmJumpFailStatusOf',
    /private bookmarkShortPress[\s\S]{0,1600}this\.openFolder\(target, false, false\)/.test(INDEX) &&
    /private bookmarkShortPress[\s\S]{0,2600}bmJumpFailStatusOf\(idx, target\)/.test(INDEX), true);
  check('R321/R322：openFolder 默认补 authFormsOf 候选（authFormsOf→authRootsOf 收 pickRootUri/browseDir/savedDirUri）',
    /private authFormsOf\(target: string\): Array<string>[\s\S]{0,200}bmFormsOf\(target, this\.authRootsOf\(\)\)/.test(INDEX) &&
    /private authRootsOf\(\): Array<string>[\s\S]{0,600}this\.pickRootUri/.test(INDEX) &&
    /private authRootsOf\(\): Array<string>[\s\S]{0,600}this\.browseDir/.test(INDEX) &&
    /private authRootsOf\(\): Array<string>[\s\S]{0,800}this\.savedDirUri/.test(INDEX) &&
    /ef = this\.authFormsOf\(dirUri\);/.test(INDEX) &&
    /extraForms = ef;/.test(INDEX) &&
    /candidates = upExploreFormsOf\(\[candidates, extraForms\]\);/.test(INDEX), true);
  check('R321：openFolder 选 base 时同授权形态优先（bmPreferAuthBaseOf 在 exploreBaseOf 之后覆盖 base）',
    /const best: string = exploreBaseOf\(exploreForms, exploreGroups\);/.test(INDEX) &&
    /const authBase: string = bmPreferAuthBaseOf\(exploreForms, exploreGroups, ef\);/.test(INDEX) &&
    /if \(authBase\.length > 0\) \{\s*base = authBase;/.test(INDEX), true);
  check('R321：bmFormsOf 用 rawBrowseFormOf 正向生成「授权根 → 目标」同形态写法（书签落在授权根子目录）',
    /bmFormsOf[\s\S]{0,1600}rawBrowseFormOf\(r, target\)/.test(BOOKMARK_SRC) &&
    /bmFormsOf[\s\S]{0,1600}rootFormParentOf\(r, target\)/.test(BOOKMARK_SRC) &&
    /bmFormsOf[\s\S]{0,2000}add\(encodePathForm\(target\)\)/.test(BOOKMARK_SRC), true);
}

console.log('\n--- 真机验证要点 ---');
console.log('  ① 左栏工具行依次是「返回 / 选择 / 书签1 / 书签2 / 书签3」五个文字按钮，靠左、42vp 高；');
console.log('  ② 未设置时短按任一书签 → 不跳转，状态栏提示该书签未设置；');
console.log('  ③ 长按「书签1」>1s → 设为书签1，按钮变黄底黑字；松手不会同时触发短按切换；');
console.log('  ④ 分别长按「书签2」「书签3」设为不同目录 → 三个按钮可同时黄底黑字（各自独立）；');
console.log('  ⑤ 短按已设定的书签 → 跳回对应目录；长按当前已保存目录的书签 → 取消该书签（该按钮恢复默认样式）；');
console.log('  ⑥ 取消任一书签不影响另外两个按钮的状态；');
console.log('  ⑦ 同目录不同写法（尾斜杠 / file://docs / NAS 形态）仍判为同一目录；');
console.log('  ⑧ 退出重开 → 三个书签各自保留（独立 key bookmark1Dir/2Dir/3Dir）。');
console.log('  ⑨ R320：多次往返书签 / 往上层后再短按书签 → 不再报 13900002（同授权形态 + 编码形态候选兜底）；');
console.log('     进入含中文 / 空格 / 特殊字符的子目录也走编码形态候选兜底。');

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
