/**
 * common/SortFields.ts —— 第一百一十九轮：左栏三种排序（档案名 / 日期 / 大小）的唯一真值源
 *
 * 用户要求（R119）：
 *   · 原「排列」一个按钮拆成**三个独立按钮**，图案分别表达「档案名排序」「日期排序」「大小排序」；
 *   · **每个按钮只控制自己那一列**的排序，绝不动另外两列的状态；
 *   · 同一个按钮再点一次 → 在升序 / 降序之间切换，方向要在按钮里有清晰反馈；
 *   · 按钮尺寸 / 间距 / 视觉风格与原界面一致（1:1 正方形，不随栏宽被拉伸）。
 *
 * 数据模型：**字段 + 每字段各自的方向**
 *   `SortState = { field, nameAsc, dateAsc, sizeAsc }`
 *   · `field` 是「当前用哪一列排序」；
 *   · 三个 `*Asc` 各自独立 —— 点日期排序不会改写 nameAsc，切回档案名时方向还是原样。
 *
 * 点击语义（`sortAfterTapOf`）：
 *   · 点的是**另一个**字段 → 只切 `field`，任何方向都不动（沿用它上次的方向）；
 *   · 点的是**当前**字段 → 只翻转该字段的方向。
 *
 * 严格零 SDK / 零 IO / 零异步 / 零 throw / 零定时器 / 零全局可变状态。
 */

export const SF_NAME: number = 0;
export const SF_DATE: number = 1;
export const SF_SIZE: number = 2;

/** 排序状态快照（不可变；每次点击产出一份新的）。 */
export interface SortState {
  field: number;
  nameAsc: boolean;
  dateAsc: boolean;
  sizeAsc: boolean;
}

/** 脏值兜底：只认 1 / 2，其余一律按档案名处理。 */
export function sortFieldOf(v: number): number {
  return v === SF_DATE || v === SF_SIZE ? v : SF_NAME;
}

/** 取某字段当前的方向（脏值按升序）。 */
export function sortAscFor(field: number, nameAsc: boolean, dateAsc: boolean, sizeAsc: boolean): boolean {
  const f: number = sortFieldOf(field);
  if (f === SF_DATE) {
    return dateAsc !== false;
  }
  if (f === SF_SIZE) {
    return sizeAsc !== false;
  }
  return nameAsc !== false;
}

/** 当前生效的方向（按 state 里的 field）。 */
export function sortActiveAscOf(st: SortState): boolean {
  return sortAscFor(st.field, st.nameAsc, st.dateAsc, st.sizeAsc);
}

/** 点某个排序按钮之后的新状态：只动被点的那个字段。 */
export function sortAfterTapOf(st: SortState, tapped: number): SortState {
  const f: number = sortFieldOf(tapped);
  const same: boolean = sortFieldOf(st.field) === f;
  const next: SortState = {
    field: f,
    nameAsc: st.nameAsc !== false,
    dateAsc: st.dateAsc !== false,
    sizeAsc: st.sizeAsc !== false
  };
  if (!same) {
    // 换字段：只切「用哪一列排」，三个方向都原样保留。
    return next;
  }
  // 同一字段：只翻转它自己的方向。
  if (f === SF_DATE) {
    next.dateAsc = !next.dateAsc;
  } else if (f === SF_SIZE) {
    next.sizeAsc = !next.sizeAsc;
  } else {
    next.nameAsc = !next.nameAsc;
  }
  return next;
}

/** 按钮主图案：分别表达三种排序。 */
export function sortGlyphOf(field: number): string {
  const f: number = sortFieldOf(field);
  if (f === SF_DATE) {
    return '日';
  }
  if (f === SF_SIZE) {
    return '大';
  }
  return '名';
}

/** 按钮副图案：方向箭头（同一个按钮里点一下就翻）。 */
export function sortArrowOf(asc: boolean): string {
  return asc === false ? '↓' : '↑';
}

/** 字段名（状态栏 / 读屏用）。 */
export function sortLabelOf(field: number): string {
  const f: number = sortFieldOf(field);
  if (f === SF_DATE) {
    return '日期';
  }
  if (f === SF_SIZE) {
    return '大小';
  }
  return '档案名';
}

/** 该按钮是否为「当前排序列」（高亮判据）。 */
export function sortActiveOf(st: SortState, field: number): boolean {
  return sortFieldOf(st.field) === sortFieldOf(field);
}

/** 状态栏文案：'排序：档案名 · 升序 ↑'。 */
export function sortStatusOf(st: SortState): string {
  const asc: boolean = sortActiveAscOf(st);
  return '排序：' + sortLabelOf(st.field) + ' · ' + (asc ? '升序 ↑' : '降序 ↓');
}

/** 读屏文案：'按日期排序，当前降序，点按切换方向'。 */
export function sortDescOf(st: SortState, field: number): string {
  const asc: boolean = sortAscFor(field, st.nameAsc, st.dateAsc, st.sizeAsc);
  return '按' + sortLabelOf(field) + '排序，当前' + (asc ? '升序' : '降序') + '，点按切换方向';
}

// --------------------------------------------------------------------
// 排序设置的持久化打包 / 解包（2026-12-21：重开必须恢复字段与方向）
// --------------------------------------------------------------------

/** 无记录时的默认方向位：三列都升序。
 *  ⚠️ 历史 getSync 默认值曾写 3（0b011）⇒ 大小列默认降序，与 @State 初值 true 不一致。 */
export const SORT_ASC_BITS_DEFAULT: number = 7;

/** 三个方向打包成一个整数（位 0 = 名字升序 / 1 = 日期升序 / 2 = 大小升序）。
 *  与 sortStateFromBits 严格互逆；脏值按升序处理，绝不写 throw。 */
export function sortAscBitsOf(nameAsc: boolean, dateAsc: boolean, sizeAsc: boolean): number {
  return (nameAsc !== false ? 1 : 0) | (dateAsc !== false ? 2 : 0) | (sizeAsc !== false ? 4 : 0);
}

/** 从「字段 + 方向位」还原 SortState：持久化读回的唯一口径。
 *  · 字段走 sortFieldOf 兜脏值（未知 → 档案名）；
 *  · bits 非数字 / 非有限数 → 按 SORT_ASC_BITS_DEFAULT（三列升序）；
 *  · 只认低 3 位，多余高位不影响结果；NaN / Infinity 不会把三列判成全降序。 */
export function sortStateFromBits(field: number, bits: number): SortState {
  const b: number = Number.isFinite(bits) ? Math.trunc(bits) : SORT_ASC_BITS_DEFAULT;
  return {
    field: sortFieldOf(field),
    nameAsc: (b & 1) !== 0,
    dateAsc: (b & 2) !== 0,
    sizeAsc: (b & 4) !== 0
  };
}
