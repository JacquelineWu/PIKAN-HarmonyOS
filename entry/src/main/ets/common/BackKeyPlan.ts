/**
 * common/BackKeyPlan.ts — 第二百四十四轮：**鼠标拇指侧键（Back）的返回分级规则**
 *
 * 需求：
 *   · 按左侧拇指键时，若在全屏 → 先退出全屏、恢复正常显示；
 *   · 否则若处于子页面 / 子路由 / 弹层 / 子层级 → 返回上一级；
 *   · 若已在顶层或无上级 → **保持当前状态不变**；
 *   · 只识别拇指侧键，绝不影响左键的点击 / 选择 / 拖拽 / 打开；
 *   · 处理快速连按、长按、焦点在输入框等边界，避免重复导航。
 *
 * 本模块只做判定，零 SDK / 零 IO，便于静态契约测试直接跑。
 */

/** 返回动作：什么也不做。 */
export const BK_NONE: number = 0;
/** 关闭 EXIF 面板（最上层的弹层）。 */
export const BK_CLOSE_EXIF: number = 1;
/** 关闭相片右键菜单（浮层）。 */
export const BK_CLOSE_MENU: number = 2;
/** 退出全屏并恢复正常显示。 */
export const BK_EXIT_FULL: number = 3;
/** 返回上一级目录。 */
export const BK_UP_DIR: number = 4;

/** 判定用的状态快照（调用方从 @State 现读，避免本模块依赖 UI）。 */
export interface BackKeyState {
  /** EXIF 资料框是否展开。 */
  exifOn: boolean;
  /** 相片右键菜单是否展开。 */
  menuOn: boolean;
  /** 是否全屏。 */
  fullscreen: boolean;
  /** 当前是否在目录里且有父级（browseBase 非空 && canGoUp）。 */
  canUpDir: boolean;
}

/**
 * **分级返回**：按"离用户最近的那层"优先，一层只退一步。
 *
 * 顺序（越靠上越"上层"，越先关）：
 *   ① EXIF 面板 —— 它是覆盖在预览上的模态层，必须先关；
 *   ② 相片右键菜单 —— 浮层，其次关；
 *   ③ 全屏 —— 需求明确"全屏优先于返回上一级"；
 *   ④ 返回上一级目录 —— 真正改变导航状态的动作；
 *   ⑤ 什么也不做 —— 已在顶层 / 无上级。
 *
 * ⚠️ 严格"一次只退一层"：连按两次就是先关面板、再退全屏，不会一步跳到底。
 */
export function backKeyActionOf(st: BackKeyState): number {
  if (st.exifOn) {
    return BK_CLOSE_EXIF;
  }
  if (st.menuOn) {
    return BK_CLOSE_MENU;
  }
  if (st.fullscreen) {
    return BK_EXIT_FULL;
  }
  if (st.canUpDir) {
    return BK_UP_DIR;
  }
  return BK_NONE;
}

/** 连按闸门：同一物理按键的 Press/Release 都会来，只认 Press；
 *  另外限制最小间隔，防止"按住不放"被系统重复派发成连续返回。 */
export const BK_MIN_INTERVAL_MS: number = 300;

/**
 * 这次事件要不要**真正执行**返回。
 *
 * @param isPress     是否 Press（Release 一律不执行，避免一次按键退两层）
 * @param sinceLastMs 距上次成功执行返回的毫秒数（首次传一个大于间隔的值）
 * @param composing   输入框是否正在组字（中文输入法激活时，侧键应交给输入法）
 */
export function backKeyShouldRunOf(isPress: boolean, sinceLastMs: number,
  composing: boolean): boolean {
  if (!isPress) {
    return false;                    // 只认按下，抬起不重复触发
  }
  if (composing) {
    return false;                    // 焦点在输入框组字中：不抢按键
  }
  return sinceLastMs >= BK_MIN_INTERVAL_MS;
}

/** 该鼠标按键是不是"左侧拇指键"。
 *
 *  SDK `MouseButton.Back` = "Back button on the left of the mouse"（since 8），
 *  正是鼠标左侧拇指位那颗键。这里把枚举值作为参数传入（本模块不 import UI 框架，
 *  保持零依赖可测）：调用方传 `MouseButton.Back`。
 *
 *  ⚠️ Forward（右侧前进键）**不参与** —— 需求只要拇指侧键。
 *  ⚠️ Left / Right / Middle 一律不放行 —— 左侧键绝不能影响点击 / 拖拽 / 右键菜单。
 */
export function isThumbBackButton(button: number, backButton: number): boolean {
  return button === backButton;
}
