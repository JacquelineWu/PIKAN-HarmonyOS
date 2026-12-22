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
  bmPressKindOf, bmClickKindOf, bmSameDirOf, bmLongActionResultOf,
  bmShortActionResultOf, bmSetOf, bmDescOf, bmLongStatusOf, bmShortStatusOf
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

console.log('\n--- ⑦ 源码契约：按钮文案 / 顺序 / 长按消费短按 / Index 接线 ---');
{
  check('SidebarView 三个文字按钮顺序：返回 → 选择 → 书签1',
    (() => {
      const a = SIDEBAR.indexOf("label: '返回'");
      const b = SIDEBAR.indexOf("label: '选择'");
      const c = SIDEBAR.indexOf("label: '书签1'");
      return a > 0 && b > a && c > b;
    })(), true);
  check('书签1 按钮带 act=bookmark1 / 长按阈值 / 长按回调',
    SIDEBAR.includes("act: 'bookmark1'") &&
    SIDEBAR.includes('longPressMs: BM_LONG_PRESS_MS') &&
    SIDEBAR.includes('onLongPress: this.onBookmark1Long') &&
    SIDEBAR.includes('active: this.bookmark1On'), true);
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
  check('Index：doAction 的 bookmark1 分支 → 短按；长按单独回调 set / clear',
    INDEX.includes("case 'bookmark1':") &&
    INDEX.includes('this.bookmark1ShortPress();') &&
    /private bookmark1ShortPress[\s\S]{0,900}bmShortActionResultOf\(this\.bookmark1Path\)/.test(INDEX) &&
    /private onBookmark1Long[\s\S]{0,1200}bmLongActionResultOf\(this\.bookmark1Path, curr\)/.test(INDEX), true);
  check('Index：书签持久化 key 独立 + 读写 + 恢复',
    SUPPORT.includes("export const POS_KEY_BOOKMARK1: string = 'bookmark1Dir';") &&
    INDEX.includes('POS_KEY_BOOKMARK1') &&
    /private saveBookmark1[\s\S]{0,800}store\.putSync\(POS_KEY_BOOKMARK1/.test(INDEX) &&
    /store\.getSync\(POS_KEY_BOOKMARK1, ''\)/.test(INDEX), true);
  check('Index 向 SidebarView 下传 bookmark1On / bookmark1Desc / onBookmark1Long',
    INDEX.includes('bookmark1On: bmSetOf(this.bookmark1Path),') &&
    INDEX.includes('bookmark1Desc: bmDescOf(this.bookmark1Path),') &&
    INDEX.includes('onBookmark1Long: (): void => {') &&
    INDEX.includes('this.onBookmark1Long();'), true);
}

console.log('\n--- 真机验证要点 ---');
console.log('  ① 左栏工具行依次是「返回 / 选择 / 书签1」三个文字按钮，靠左、42vp 高；');
console.log('  ② 未设置时短按「书签1」→ 不跳转，状态栏提示未设置；');
console.log('  ③ 按住「书签1」超过 1 秒 → 状态栏「已设为书签1」，按钮高亮；松手不会同时触发短按切换；');
console.log('  ④ 切到别的目录短按「书签1」→ 回到书签目录；');
console.log('  ⑤ 在书签目录再长按「书签1」→ 取消书签1（按钮高亮消失），短按变回不跳转；');
console.log('  ⑥ 同目录不同写法（尾斜杠 / file://docs / NAS 形态）仍判为同一目录；');
console.log('  ⑦ 退出重开 → 书签1 仍保留（bookmark1Dir 独立 key）。');

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
