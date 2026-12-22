/**
 * common/SortHeader.ts —— 第三百零六轮：左栏「固定排序表头」（名称 / 大小 / 日期）唯一真值源
 *
 * 用户要求：列表顶部固定表头，三个列标题同时是排序按钮；点标题即按对应字段排序、
 * 反复点在升序 / 降序之间切换；当前排序字段与排序方向必须清晰可见。
 *
 * 与既有链路的关系（**零新增状态、零新增回调、零新增分发分支**）：
 *  · 字段 / 三列方向仍由 SortState + common/SortFields.ts 管，方向与字段照旧持久化；
 *  · 表头点击直接走 SidebarView 既有 onAction('sortName' / 'sortSize' / 'sortDate')，
 *    经 Index.doAction → applySortTap → putUiStateSync，与工具行三个图案按钮同源；
 *  · 列宽 / 收起态沿用 Index 下传的 colSizeW / colDateW / listCollapsed，
 *    与 ArchiveRow 三栏严格对齐（名称 layoutWeight(1)，另两列固定宽 + 5 / 6vp 间距）。
 *
 * 「切换方向」语义沿用 R119 的 sortAfterTapOf：点当前列翻它自己的方向；
 * 点另一列切字段并沿用它上次记住的方向，再点一次即翻转 —— 三列方向各自独立。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

import { SF_NAME, SF_DATE, SF_SIZE, sortFieldOf, sortAscFor,
  sortArrowOf, sortActiveAscOf } from './SortFields.ts';
// 类型是编译期产物：显式 import type，Node --experimental-strip-types 直接擦除，
// ArkTS 侧也照常拿到 SortState 签名（与直接 import 等价）。
import type { SortState } from './SortFields.ts';

/** 表头三列固定顺序：名称 → 大小 → 日期（与 ArchiveRow 行内三栏顺序一致）。 */
export const SH_ORDER: Array<number> = [SF_NAME, SF_SIZE, SF_DATE];

/** 与 ArchiveRow 行内间距同源：名称栏 ↔ 大小栏 5vp；大小栏 ↔ 日期栏 6vp。 */
export const SH_SIZE_GAP_VP: number = 5;
export const SH_DATE_GAP_VP: number = 6;

/** 列标题（用户指定文案；与 sortLabelOf 的「档案名」口径不同，表头专用）。 */
export function sortHeaderLabelOf(field: number): string {
  const f: number = sortFieldOf(field);
  if (f === SF_DATE) {
    return '日期';
  }
  if (f === SF_SIZE) {
    return '大小';
  }
  return '名称';
}

/** 列标题 → 既有工具行动作码（Index.doAction 早已收口，绝不新增分支）。 */
export function sortHeaderActOf(field: number): string {
  const f: number = sortFieldOf(field);
  if (f === SF_DATE) {
    return 'sortDate';
  }
  if (f === SF_SIZE) {
    return 'sortSize';
  }
  return 'sortName';
}

/** 是否为当前排序列（唯一高亮判据）。 */
export function sortHeaderActiveOf(st: SortState, field: number): boolean {
  return sortFieldOf(st.field) === sortFieldOf(field);
}

/** 标题文案：**只有当前列**追加方向箭头 ↑ / ↓，其余列只有标题 —— 字段与方向一眼可辨。 */
export function sortHeaderTextOf(st: SortState, field: number): string {
  const label: string = sortHeaderLabelOf(field);
  return sortHeaderActiveOf(st, field) ? label + ' ' + sortArrowOf(sortActiveAscOf(st)) : label;
}

/** 状态文案真值源：'排序：名称 · 升序 ↑'，把当前字段与方向写成明确中文。
 *  R308 起界面不再渲染这一行（表头只留标题行），纯函数保留供回归测试与未来复用。 */
export function sortHeaderStatusOf(st: SortState): string {
  return '排序：' + sortHeaderLabelOf(st.field) + ' · ' +
    (sortActiveAscOf(st) ? '升序 ↑' : '降序 ↓');
}

/** 读屏文案：'按大小排序，当前降序，点按切换方向'。 */
export function sortHeaderDescOf(st: SortState, field: number): string {
  const asc: boolean = sortAscFor(field, st.nameAsc, st.dateAsc, st.sizeAsc);
  return '按' + sortHeaderLabelOf(field) + '排序，当前' +
    (asc ? '升序' : '降序') + '，点按切换方向';
}

/** 当前列 / 非当前列的前景与底色（与 SideToolButton 的 active 高亮同色系）。 */
export function sortHeaderFgOf(active: boolean): string {
  return active ? '#ffffff' : '#9aa4b8';
}

export function sortHeaderBgOf(active: boolean): string {
  return active ? '#40507a' : '#1e2430';
}
