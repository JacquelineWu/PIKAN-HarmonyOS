/**
 * common/GazeToggle.ts —— 右键菜单「浏览统计」拨动开关的唯一真值源（R310）
 *
 *  需求口径：
 *   · 默认关闭；首次运行 / 无已保存配置 / 读取失败 / 配置缺失 / 脏值一律回退 false；
 *   · 用户拨动立即启用或停用浏览统计功能，并持久化选择；
 *   · 重开菜单 / 下次使用从持久化配置恢复开关状态，**同时**让功能运行状态与之一致。
 *
 *  与 GazeLibrary.ts 的分工：
 *   · GazeLibrary.ts 管「一条记录累计了多久」的数值真值源；
 *   · 本文件管「这套统计功能现在到底开没开」的开关真值源与闸门判据。
 *
 *  严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

/** 默认态：关闭。所有「读不到 / 读到脏值」的分支都必须落回这里。 */
export const GAZE_STATS_DEFAULT: boolean = false;

/** 停用态下「当前计时」展示文案（启用时仍由 GazeLibrary.clockStatusOf 给出）。 */
export const GAZE_STATS_OFF_CLOCK: string = '浏览计时 未启用';

/**
 * 配置值归一：只有**严格布尔 true** 才算开启。
 *
 *  preferences.getSync 的第二参是「无记录时的返回值」，但读失败 / 老版本残留 /
 *  类型被写脏（'true' / 1 / NaN / null / undefined / Object）都可能漏进来。
 *  这里一刀切：不是 `=== true` 一律 GAZE_STATS_DEFAULT，保证
 *  「配置缺失 / 读取失败 / 异常值」三种情况与「首次运行」完全同义。
 */
export function gazeStatsNormalizedOf(raw: Object | undefined): boolean {
  if (typeof raw !== 'boolean') {
    return GAZE_STATS_DEFAULT;
  }
  return raw === true ? true : GAZE_STATS_DEFAULT;
}

/** 是否允许推进 1s 停留心跳（页面活着 + 已读库 + 开关开启，三者缺一不可）。 */
export function gazeStatsTickWantedOf(enabled: boolean, pageAlive: boolean,
  loaded: boolean): boolean {
  return enabled === true && pageAlive === true && loaded === true;
}

/** 是否允许把一次停留写进资料库（停用后不再新增任何统计记录）。
 *  ⚠️ 停用瞬间由 Index 先结算当前会话再翻开关，所以「结清已发生的时长」
 *    走的是旧状态，不会被这个闸门误吞。 */
export function gazeStatsWriteWantedOf(enabled: boolean): boolean {
  return enabled === true;
}

/** 「图案资料库」动作行是否可用：停用时不给入口，避免"关了还能看/改统计"。 */
export function gazeStatsLibEnabledOf(enabled: boolean): boolean {
  return enabled === true;
}

/** 当前计时文案：停用显示固定「未启用」，启用原样透传 clockStatusOf 的结果。 */
export function gazeStatsClockTextOf(enabled: boolean, clockText: string): string {
  return enabled === true ? clockText : GAZE_STATS_OFF_CLOCK;
}

/** 状态栏反馈（拨动后必须看得见反应）。 */
export function gazeStatsStatusOf(on: boolean, tag: string): string {
  const tail: string = tag.length > 0 ? ' · ' + tag : '';
  return on === true
    ? '浏览统计：已开启（开始记录浏览时长）' + tail
    : '浏览统计：已关闭（停止记录，已有时长保留）' + tail;
}

/** 停用态下打开面板的明确提示（不静默吞掉点击）。 */
export function gazeStatsOffHintOf(): string {
  return '浏览统计未启用 · 请在右键菜单中打开「浏览统计」';
}
