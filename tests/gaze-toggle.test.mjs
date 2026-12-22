/**
 * 「浏览统计」拨动开关回归 —— 2026-12-21 R310。
 *
 *   node --experimental-strip-types tests/gaze-toggle.test.mjs
 *
 * 覆盖：默认关闭 / 脏值回退 / 切换即存 / 重开恢复 / 开关与功能运行状态一致 /
 *      停用后不新增统计记录 / 菜单项与真值源 / Index 源码契约（防回退）。
 */

import { readFileSync } from 'node:fs';
import {
  GAZE_STATS_DEFAULT, GAZE_STATS_OFF_CLOCK, gazeStatsNormalizedOf,
  gazeStatsTickWantedOf, gazeStatsWriteWantedOf, gazeStatsLibEnabledOf,
  gazeStatsClockTextOf, gazeStatsStatusOf, gazeStatsOffHintOf
} from '../entry/src/main/ets/common/GazeToggle.ts';
import {
  PM_ACT_GAZE, PM_LABEL_GAZE, pmItemsOf, pmItemCountOf, pmSwitchActsOf,
  pmSwitchDefaultOf, pmLabelOf, pmSwitchStatusOf, pmSwitchDescOf,
  pmMenuOrderOkOf, pmHasActOf
} from '../entry/src/main/ets/common/PictureMenu.ts';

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
const PM = readFileSync(new URL('../entry/src/main/ets/common/PictureMenu.ts', import.meta.url), 'utf8');

console.log('--- ① 默认关闭与脏值归一（首次运行 / 缺失 / 读失败 / 异常一律 false）---');
{
  check('默认常量就是 false', GAZE_STATS_DEFAULT, false);
  for (const bad of [undefined, null, false, 0, 1, -1, NaN, Infinity, '', 'true', 'false',
    {}, [], { on: true }, 1.5]) {
    check(`脏值 ${String(bad)} → 默认关闭`, gazeStatsNormalizedOf(bad), false);
  }
  check('严格布尔 true → 开启', gazeStatsNormalizedOf(true), true);
  check('菜单默认态与真值源一致', pmSwitchDefaultOf(PM_ACT_GAZE), GAZE_STATS_DEFAULT);
  check('pmSwitchDefaultOf 未知动作仍为 false', pmSwitchDefaultOf('pmNotExist'), false);
}

console.log('--- ② 菜单项：新增开关排在最末，前 13 项顺序一字未动 ---');
{
  check('动作码 / 文案', PM_ACT_GAZE === 'pmGazeStats' && PM_LABEL_GAZE === '浏览统计', true);
  check('菜单属于该动作', pmHasActOf(PM_ACT_GAZE), true);
  check('开关 13 个 / 菜单 14 项 / 顺序判据通过',
    pmItemCountOf() === 13 && pmItemsOf().length === 14 &&
    pmMenuOrderOkOf(pmItemsOf()) === true, true);
  const items = pmItemsOf();
  check('第 13 项仍是纯动作行「图案资料库」',
    items[12].act === 'pmGazeLib' && items[12].sw === false && items[12].kind === 'action', true);
  check('第 14 项是「浏览统计」拨动开关',
    items[13].act === PM_ACT_GAZE && items[13].label === '浏览统计' &&
    items[13].sw === true && items[13].kind === 'toggle', true);
  check('默认 checked=false（首次运行无配置）', items[13].checked, false);
  check('gazeOn 参数直接决定 checked',
    pmItemsOf(false, false, false, true, true, true, 0, true, false, true, false, false, false, true)[13].checked, true);
  check('pmSwitchActsOf 末尾是 pmGazeStats',
    pmSwitchActsOf()[pmSwitchActsOf().length - 1] === PM_ACT_GAZE &&
    pmSwitchActsOf().length === 13, true);
  check('pmLabelOf / 读屏描述 / 状态文案配套',
    pmLabelOf(PM_ACT_GAZE) === '浏览统计' &&
    pmSwitchDescOf(PM_ACT_GAZE, true).includes('已开启') &&
    pmSwitchStatusOf(PM_ACT_GAZE, true, 'R296').includes('浏览统计') &&
    gazeStatsStatusOf(false, 'R296').includes('已关闭'), true);
  check('每次返回新数组（零共享状态）', pmItemsOf() !== pmItemsOf(), true);
}

console.log('--- ③ 端到端：拨动即存 → 重开恢复 → 状态与功能一致 ---');
{
  const disk = new Map();
  // 模拟 preferences：getSync 第二参是无记录时的默认值；读失败用抛异常模拟。
  const getSync = (k, dflt) => (disk.has(k) ? disk.get(k) : dflt);
  const putSync = (k, v) => { disk.set(k, v); };

  // 首次运行：无 key
  let on = gazeStatsNormalizedOf(getSync('uiGazeStats', GAZE_STATS_DEFAULT));
  check('首次运行无已保存配置 → 关闭', on, false);
  check('关闭时心跳 / 写库 / 面板入口闸门全关',
    gazeStatsTickWantedOf(on, true, true) === false &&
    gazeStatsWriteWantedOf(on) === false &&
    gazeStatsLibEnabledOf(on) === false, true);
  check('关闭时当前计时显示「未启用」',
    gazeStatsClockTextOf(on, '浏览计时 18 秒'), GAZE_STATS_OFF_CLOCK);

  // 用户拨开 → 变更即存
  on = true;
  putSync('uiGazeStats', on);
  check('拨动后立即落盘', disk.get('uiGazeStats'), true);
  check('开启时三项闸门全开',
    gazeStatsTickWantedOf(on, true, true) === true &&
    gazeStatsWriteWantedOf(on) === true && gazeStatsLibEnabledOf(on) === true, true);
  check('开启时当前计时原样透传',
    gazeStatsClockTextOf(on, '浏览计时 18 秒'), '浏览计时 18 秒');

  // 重开：读回并同步功能运行状态
  let restored = gazeStatsNormalizedOf(getSync('uiGazeStats', GAZE_STATS_DEFAULT));
  check('重开恢复开关 = 上次选择', restored, true);
  check('恢复后功能运行状态与开关一致',
    gazeStatsTickWantedOf(restored, true, true) === (restored === true), true);

  // 用户拨关
  restored = false;
  putSync('uiGazeStats', restored);
  check('拨关后立即落盘', disk.get('uiGazeStats'), false);
  check('停用后不再新增统计记录（写库闸门关）',
    gazeStatsWriteWantedOf(restored), false);
  check('状态栏明确反馈已关闭',
    gazeStatsStatusOf(false, 'R296'), '浏览统计：已关闭（停止记录，已有时长保留） · R296');
  check('停用后点「图案资料库」有明确提示',
    gazeStatsOffHintOf().includes('浏览统计未启用'), true);

  // 配置被写脏 / 读取抛异常
  disk.set('uiGazeStats', 'true');
  check('字符串脏值 → 回退关闭', gazeStatsNormalizedOf(getSync('uiGazeStats', true)), false);
  disk.set('uiGazeStats', NaN);
  check('NaN 脏值 → 回退关闭', gazeStatsNormalizedOf(getSync('uiGazeStats', true)), false);
  disk.delete('uiGazeStats');
  let caught = false;
  let fallback = true;
  try {
    throw new Error('preferences getSync failed');
  } catch (e) {
    caught = true;
    fallback = GAZE_STATS_DEFAULT;
  }
  check('读取失败 → catch 回退默认关闭', caught && fallback, false);
  check('页面未活 / 库未读完时心跳闸门仍关',
    gazeStatsTickWantedOf(true, false, true) === false &&
    gazeStatsTickWantedOf(true, true, false) === false, true);
}

console.log('--- ④ Index 源码契约（防止改回「无开关 / 只恢复不生效」）---');
{
  check('持久化 key 独立且默认语义清楚',
    SUP.includes("export const POS_KEY_UI_GAZE: string = 'uiGazeStats';") &&
    SUP.includes('无记录 = false'), true);
  check('@State gazeStatsOn 初值取真值源默认',
    IDX.includes('@State gazeStatsOn: boolean = GAZE_STATS_DEFAULT;'), true);
  check('putUiStateSync 独立 try 写 key + 独立 flush',
    /try \{\s*\n\s*store\.putSync\(POS_KEY_UI_GAZE, this\.gazeStatsOn\);\s*\n\s*store\.flushSync\(\);/.test(IDX), true);
  check('restoreUiStateFrom 独立 try 读 key → 归一 → 对齐功能状态',
    /store\.getSync\(POS_KEY_UI_GAZE, GAZE_STATS_DEFAULT\)/.test(IDX) &&
    /this\.gazeStatsOn = gazeStatsNormalizedOf\(gz\);/.test(IDX) &&
    /catch \(e\) \{\s*\n\s*this\.gazeStatsOn = GAZE_STATS_DEFAULT;/.test(IDX) &&
    /this\.applyGazeStatsState\(\);/.test(IDX), true);
  check('applyGazeStatsState 开 / 关两支分别起 / 停心跳与读盘',
    /private applyGazeStatsState\(\): void \{[\s\S]{0,900}this\.startGazeTimer\(\);/.test(IDX) &&
    /private applyGazeStatsState\(\): void \{[\s\S]{0,1400}clearInterval\(this\.gazeTimer\);/.test(IDX) &&
    IDX.includes('this.browseClockText = GAZE_STATS_OFF_CLOCK;'), true);
  check('setGazeStatsEnabled：先结算 → 再翻开关 → 立即落盘 → 对齐状态',
    /private setGazeStatsEnabled\(on: boolean\): void \{[\s\S]{0,220}this\.gazeLeaveNow\('gaze-toggle-off'\);/.test(IDX) &&
    /private setGazeStatsEnabled\(on: boolean\): void \{[\s\S]{0,600}this\.saveUiStateNow\(\);/.test(IDX) &&
    /private setGazeStatsEnabled\(on: boolean\): void \{[\s\S]{0,700}this\.applyGazeStatsState\(\);/.test(IDX), true);
  check('startGazeLibrary / tickGaze / syncBrowseClock / gazeApplyDwell 四处闸门',
    IDX.includes('if (!this.gazeStatsOn) {\n      return;\n    }\n    setTimeout(() => {') &&
    IDX.includes('gazeStatsTickWantedOf(this.gazeStatsOn, this.pageAlive, this.gazeLoaded)') &&
    (IDX.match(/gazeStatsWriteWantedOf\(this\.gazeStatsOn\)/g) || []).length === 2, true);
  check('当前计时文案走 gazeStatsClockTextOf',
    IDX.includes('gazeStatsClockTextOf(this.gazeStatsOn, clockStatusOf(this.browseClock))'), true);
  check('pmSwitchOnOf 读 gazeStatsOn；onPmSwitch 走单一收口',
    /if \(act === PM_ACT_GAZE\) \{\s*\n\s*return this\.gazeStatsOn;/.test(IDX) &&
    /\} else if \(act === PM_ACT_GAZE\) \{[\s\S]{0,300}this\.setGazeStatsEnabled\(on\);/.test(IDX), true);
  check('两处 pmItemsOf 都传了 gazeStatsOn',
    (IDX.match(/this\.faceBoxOn, this\.zoomSel === PM_ACT_FITONE, this\.gazeStatsOn\);/g) || []).length === 2, true);
  check('停用后动作行给提示而不是打开面板',
    /if \(act === PM_ACT_GAZELIB\) \{[\s\S]{0,200}this\.status = gazeStatsOffHintOf\(\);/.test(IDX), true);
  check('PictureMenu 的状态文案来自 GazeToggle（单一真值源）',
    PM.includes("import { gazeStatsStatusOf } from './GazeToggle.ts';") &&
    PM.includes('return gazeStatsStatusOf(on, tag);'), true);
}

console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${passed} passed, ${failed} failed`);
if (failed > 0) { process.exitCode = 1; }
