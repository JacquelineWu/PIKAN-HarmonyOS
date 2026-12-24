/**
 * config/Constants.ets —— 应用层常量与诊断开关（2026-12-17 分组优化 Phase 1）
 *
 *  从 pages/Index.ets 头部 320-808 行**原样迁出**：逐字保留轮次注释与取值，
 *  仅把顶层 const 改成 export const。改开关 / 调预算只动这一个文件。
 *  依赖方向：本文件 → common/*（4 个纯函数真值源）；pages/Index.ets → 本文件。无环。
 */
import { LOUPE_CM_14, loupeDiameterVp } from '../common/InteractionPlan';
import { SPLIT_DIVIDER_W } from '../common/SidebarSplit';
import { SLIDE_FADE_STEPS, slideFadeTickMsOf } from '../common/SlideFade';
import { SR_AUTO_GATE_EDGE } from '../common/SuperResPlan';

/** 第二十轮：根组件焦点 id。真全屏 / 退出全屏会重建布局，窗口管理器也可能收走焦点；
 *  .defaultFocus(true) 只在首次构建生效，焦点一丢，之后所有按键（含 ESC）都到不了 onKey。
 *  进出全屏后用 focusControl.requestFocus(ROOT_FOCUS_ID) 把焦点抢回来。 */
export const ROOT_FOCUS_ID: string = 'heicRootKeys';
/** 第二十轮：全屏切换后重聚焦的延时（ms）。等 ArkUI 完成整块布局重建再请求焦点，
 *  太早时根组件还没挂上新 id，requestFocus 会静默失败。 */
export const ESC_REFOCUS_DELAY_MS: number = 120;
/** 第二十一轮：常显在右下角缩放角标的构建标记 —— 从截图一眼确认装的是不是新包。 */
export const ESC_BUILD_TAG: string = 'R296';
/** 第二十三轮订正：**恢复 true**。
 *  R22 实机关掉本开关后截图变成 `full=T · win=T · keys=0` —— 连「第一次 ESC
 *  返回普通模式」都消失了；对比 R21（本开关 true）的 `full=F` 可证：系统消费首次
 *  ESC 时会让窗口退出沉浸、产生 windowStatusChange，APP 才能同步回普通态。
 *  而 R22 关掉后 keys 依然为 0，说明「关闭系统沉浸能让 ESC 变普通按键」的推测
 *  不成立 —— ESC 被系统窗口管理器全局消费，与是否沉浸无关。故恢复 true 以保留
 *  首次 ESC 可返回的行为，退出问题改由 inputConsumer 通道 + 应用内退出按钮解决。
 *  改回 false 可复现 R22 的纯应用内全屏行为（可逆开关）。 */
export const USE_SYSTEM_IMMERSIVE: boolean = true;
/** 抢焦点重试：PC 上窗口键盘焦点可能晚于页面首帧才到位，前几秒持续重试。 */
export const FOCUS_RETRY_MS: number = 350;
export const FOCUS_RETRY_MAX: number = 12;
/** 第二十一轮：天然可聚焦的 Button 锚点 id。Column / Stack 布局容器在 PC 上即使
 *  .focusable(true) 也未必真能拿到键盘焦点，Button 一定可以。 */
export const KEY_FOCUS_ID: string = 'heicKeyFocusAnchor';
/** 窗口状态监听注册重试：mainWindow 由 EntryAbility 异步缓存，需要等就绪。 */
export const WIN_STATUS_RETRY_MS: number = 200;
export const WIN_STATUS_RETRY_MAX: number = 12;
/** terminateSelf 后窗口仍在时的 destroyWindow 兜底延时。 */
export const QUIT_FALLBACK_DELAY_MS: number = 400;

/** 版本号（与 AppScope/app.json5 的 versionName 保持一致），用于窗口标题栏。
 *  Win64 版 3ea7419 起标题栏带版本号；鸿蒙没有「读取程序集版本」的等价物，故用常量。 */
export const APP_VERSION: string = '1.0.7';
/** 「往上层」目录层级导航的诊断标记（仅用于右下角诊断串截图辨认新旧包，
 *  不是版本号，不改 AppScope/app.json5）。旧包诊断串里是 anchors/stack，新包是 up4/L 层级。 */
export const UP_NAV_TAG: string = 'up4';
/** 「启动恢复上次相片」的诊断标记（也不是版本号）。状态栏出现 rs1 即表示装的是新包。 */
export const RESUME_TAG: string = 'rs1';
/** 「恢复名单降级为只读」的诊断标记（也不是版本号）。
 *  2026-11-11 实机反馈：重开后名单在、图片白、按钮与列表点不动。根因是快照 uri 的
 *  逐 URI 授权在重启后失效，恢复链却照常对这批死 uri 跑预载/补体积/对开探测，
 *  几百次同步跨进程调用把主线程打满。状态栏/提示卡片出现 ro1 即表示装的是带此修复的新包。 */
export const RESTORE_TAG: string = 'ro1';
/** 恢复前最多探几张 uri 判断授权是否还在。⚠️ 必须保持很小：
 *  每次 fs.openSync 对失效授权 uri 都是一次同步跨进程调用，批量探测会把主线程打满。 */
export const RESTORE_PROBE_LIMIT: number = 3;
/** 「目录 URI 持久授权」的诊断标记（也不是版本号）。实机诊断串出现 p1 即带此功能。 */
export const PERSIST_TAG: string = 'p1';
/** 「恢复后重建往上层目录层级」的诊断标记（也不是版本号）。
 *  2026-11-11 第三次实机反馈：p1 后重开能出图了，但「往上层」仍按不动 ——
 *  因为恢复链只把原始目录 URI 拿去 activate，没回填 browseBase。出现 uc1 即带此修复。 */
export const UP_CTX_TAG: string = 'uc1';
/** 「往上层改为 APP 内清单」的诊断标记（也不是版本号）。
 *  2026-11-11 第四次实机反馈：点「往上层」会弹出系统选择目录 dialog，不是原意；
 *  原意是在 APP 内显示上层档案目录 / 档案清单。出现 ul1 即带此修复。 */
export const UP_LIST_TAG: string = 'ul1';
/** 启动激活持久授权最多等多久（ms）。activatePermission 是跨进程调用，
 *  必须有超时兜底，否则系统服务挂住时恢复链永远不往下走、界面停在空态。 */
export const PERSIST_ACTIVATE_MS: number = 1500;
/** 第四十四轮：NAS / 网络目录重启后首次访问可能 13900002（挂载 / 授权未就绪）。
 *  列举全败且末次错误是 ENOENT 时按此节奏重试（毫秒），重试前静默重推持久授权。 */
export const NAS_RETRY_DELAYS: number[] = [600, 1800];
/** R323：启动 activatePermission 失败的**重试等待**（ms）：跨进程服务可能一时没就绪，
 *  等一小会儿再 activate 一次，成功就照常恢复（不再一失败就踢去选目录）。 */
export const NAF_WAIT_MS: number = 400;
/** 上面这个超时的硬上限：防止以后有人把它调成几十秒，变相把恢复拖回启动关键路径。 */
export const PERSIST_TIMEOUT_MAX_MS: number = 3000;
/** 「启动恢复进入上次目录」的总预算（ms）。从排程恢复那一刻起算：
 *  activatePermission(1500ms) + 读快照 + 探测 uri + 建列表都要在预算内完成并真正出图，
 *  否则（NAS 不可达 / 授权失效 / 系统服务挂住）不再继续尝试，直接打开选择文件夹。 */
export const RESTORE_ENTER_TIMEOUT_MS: number = 3000;
/** 上述预算的诊断标记：状态栏/诊断串出现 et1 即表示装的是带超时收口的新包。 */
export const ENTER_TAG: string = 'et1';
/** 第十轮诊断标记：状态栏 / 诊断串出现 ff1 即表示「遇到问题立即放弃」已生效。 */
export const FF_TAG: string = 'ff1';
/** 一次 persist / activate 最多带几个 policy。**恒为 1**：只授权 picker 返回的原始
 *  目录 URI，绝不把快照里几百条拼出来的子文件 uri 塞进去（批量跨进程调用 = 冻结源）。 */
export const PERSIST_POLICY_LIMIT: number = 1;
/** R328：删除时逐个尝试的 URI 形态候选上限（授权形态 / docs / plain / 解码 / 去尾斜杠）。
 *  每个只是一次轻量 unlink/rmdir 失败即返回，封顶避免 bmFormsOf 生成过多形态拖慢点击。 */
export const DEL_CAND_MAX: number = 8;
/** R325：目录 URI 的持久授权 / 激活用「读 + 写 + 建 + 删 + 改名」完整模式。
 *  R120 起一直用 READ_MODE（只读）→ 右键「删除」调 fs.unlink / fs.rmdir 必被系统拒绝
 *  （「删除『xxx』失败（只读授权或被系统拒绝）」）。SDK 26 的 OperationMode 位掩码：
 *    READ_MODE=0b1(11) · WRITE_MODE=0b10(11) · CREATE_MODE=0b100(20+) ·
 *    DELETE_MODE=0b1000(20+) · RENAME_MODE=0b10000(20+)。
 *  用位或组合成一个 number，persist / activate / 书签激活 全用同一套；
 *  平台拒绝写权限时（如只读 URI）persist 失败会走既有降级，不影响读。 */
export const PERSIST_MODE_RW: number = 0b11111;
/** 预览区底色：Win64 版 c42d92b 起由近黑 #0a0b0d 改为中灰 #5F5F5F —— 看竖图 / 白底扫描件时
 *  更容易判断图片边界，也不至于把暗部细节和背景混在一起。想回深色改回 '#0a0b0d' 即可。 */
export const CANVAS_BG: string = '#5F5F5F';
/** 第一百二十五轮：并排预览两页底部的档案名条（每条只写**自己那一张**的名字）。 */
/** 第一百三十七轮：人脸框样式（空心正方形、浅色描边，压亮 / 暗图都清楚）。 */
/** 人脸检测**算法版本**（诊断串里的 R1xx 由 ESC_BUILD_TAG 管，这里是检测链路自己的版本）。
 *  任何一次改动「送检图生成 / 尺寸选择 / 过滤阈值 / 送检图的图源」都必须 +1
 *  —— 它参与 faceCache 的 key，让旧结果整体失效。
 *
 *  版本履历（改过就记一笔，避免再犯 R162/R163 那种「改了算法但缓存还命中」的坑）：
 *    1 → 初版
 *    2 → 阶梯放大（R144）
 *    3 → 送检图重编码 / 目标尺寸重建（R145~R150）
 *    4 → R162 修「空 ArrayBuffer 建出全黑图」+ R163 修「送检图取错张」
 *    5 → R164 送检图落盘核对 + 诊断串带图名（本次）
 */
export const FACE_ALGO_VER: number = 6;
/** 第二百六十七轮：**临时诊断开关** —— 跳过人脸结果缓存，每次都重新推理。
 *  目的：判定"回卷后绿框错位"是否由**缓存串图**引起。
 *    · 打开后若错位消失 ⇒ 缓存 key / 命中判据有问题；
 *    · 打开后仍错位 ⇒ 换算路径的问题（与缓存无关）。
 *  排查完改回 false。 */
export const FACE_CACHE_DISABLED: boolean = false;
/** 第一百六十七轮：人脸框层渲染自检锚点（页框左上角画品红圆点）。
 *  排查「有框数据但看不见」时置 true；确认后置 false。 */
export const FACE_DEBUG_DOT: boolean = false;
export const FACE_BOX_BORDER_W: number = 2;
export const FACE_BOX_COLOR: string = '#00E5A0';
export const FACE_BOX_RADIUS: number = 2;
export const SPREAD_NAME_H: number = 22;          // 文字行高（仅用于布局占位，不再画底色）
export const SPREAD_NAME_FONT: number = 11;       // 字号
export const SPREAD_NAME_FG: string = '#dfe5f0';
// 第一百二十六轮：名条**不再有底色**，直接叠在图上。
// 没了底色就只剩文字本身的对比度 —— 用一圈深色描边把亮图 / 白页压住，
// 比「半透明底板」更轻、更贴图（文字视觉上直接浮在画面底部）。
export const SPREAD_NAME_STROKE: number = 3;      // 描边宽度
export const SPREAD_NAME_STROKE_COLOR: string = '#000000';
export const SPREAD_NAME_PAD_X: number = 8;       // 左右内边距
/** 第一百二十八轮：名字改到**左上角**，距图片上边 / 左边各 0.5mm。
 *  项目沿用「1mm ↔ 1vp」口径（见 README「关于 1mm」），0.5mm = 0.5vp。
 *  这个值只出现在 position 里，与 zoom / 窗口尺寸无关 ⇒ 相对图片位置恒定。 */
export const SPREAD_NAME_INSET_MM: number = 0.5;
/** 名字最多两行：第一行放不下就换行，两行还放不下才省略号（遮挡面积上限）。 */
export const SPREAD_NAME_MAX_LINES: number = 2;
/** 第一百三十六轮：标签宽度上限（vp）。原来「页宽 − 内缩 − 右留白」在竖图并排时
 *  几乎等于整页宽，长名字会横跨整张图；改为「页宽上限」与「按字号估算的一行
 *  文字宽度」两者取小 —— 既能换行，又不会盖住大半个画面。
 *  第二百八十八轮：**不再参与宽度计算**（估算宽偏小导致过早换行，见 nameSpotOf）；
 *  仅保留常量与 nameTextWOf 供回归引用。 */
export const SPREAD_NAME_MAX_W_VP: number = 220;
/** 每个字符的宽度估算系数（中文 ≈ 1em、西文 ≈ 0.55em；取偏大值宁可早换行）。 */
export const SPREAD_NAME_CHAR_EM: number = 0.92;
/** 右侧留白：标签宽度 = 页宽 − 两侧内缩 − 这个值，不横跨整张图。 */
export const SPREAD_NAME_RIGHT_GAP: number = 12;
/** 缩放角标的口径：true = 相对「原图像素」的倍率（100% = 1:1，与 ACDSee / Photoshop 一致）；
 *  false = 相对「适应窗口」的倍率（旧行为，适应窗口时显示 100%）。 */
export const ZOOM_PCT_RELATIVE_TO_PIXEL: boolean = true;
/** 右下角「目录诊断串」显示开关（2026-11-11 用户要求：预览右下角只显示
 *  「缓存数量」与「缩放百分比」两项）。默认 false = 完全不画诊断行。
 *  需要实机截图排查时临时改成 true 即可：diagLine 的赋值逻辑全部保留，
 *  不改任何业务流程、不用重新加代码。 */
export const SHOW_DIAG_BADGE: boolean = false;
/** 第二十五轮：ESC 排查诊断层的**运行时**总开关（默认关闭 = 正式版干净界面）。
 *  与编译期的 SHOW_DIAG_BADGE 不同，此开关在 APP 内随时可切：
 *  `Ctrl+D` 或单击右下角缩放百分比。打开后一次性显示构建标记 /
 *  full win keys dsp hk wf / ESC# 链路 / 焦点结果 / 通道计数 /「退出 APP」按钮，
 *  供回归复查截图；关闭时右下角只剩缩放百分比。
 *  纯 UI 状态，不触碰 ESC 分派 / 焦点 / 窗口形态，零回归风险。 */
export const DIAG_OVERLAY_DEFAULT: boolean = false;
/** 左栏是否隐藏以 . 开头的档案名 / 目录名（Win64 4600bcc） */
export const HIDE_DOT_FILES: boolean = true;
/** 是否启用「竖图对开」（连续两张竖图左右并排）。对应 Win64 6347756。
 *  关掉它 = 永远单页显示，翻页 / 预载逻辑完全不变。 */
export const SPREAD_PORTRAIT: boolean = true;
/** 当前目录的变动自检间隔（ms）。鸿蒙 SDK 26 没有 @ohos.file.fileObserver，
 *  没法挂 inotify 式的文件系统监听，只能退化为「定时比对目录 mtime」；
 *  检测到变化后去抖重扫，并保持当前张不闪（Win64 2bcbbb1 的变形实现）。 */
export const DIR_POLL_MS: number = 1500;
/** 第四十六轮：mtime 探测的异步 stat 超时（毫秒）。NAS 中途掉线 / 休眠时一次
 *  stat 能挂很久 —— 异步化后用 race 兜底，超时按「本轮没探到」处理，绝不冻结 UI。 */
export const MTIME_STAT_TIMEOUT_MS: number = 3000;
/** 第四十七轮：对开右页解码失败的重试节奏（毫秒）。大 JPG 目录**首次**打开时，
 *  右页解码与预载链并发争内存，可能一次性失败（OOM）/ IO 超时；旧版直接留空且
 *  uri 进 failed 黑名单 → 右页整个会话空白（右页刻意不做 uri 兜底，无任何自救）。
 *  这里按节奏补试：通常第一次重试就能命中预载链刚解好的缓存（decodeTo 复用路径，
 *  零解码）；真解不开的坏文件快速失败两次后放弃，不无限重试。 */
export const RIGHT_PAGE_RETRY_DELAYS: number[] = [600, 1800];
export const DIR_RESCAN_DEBOUNCE_MS: number = 900;
/** 第五十六轮：返回 APP 时若恰有在途操作，最多延后重试几次、每次间隔多久。
 *  既不抢占用户操作，也不让「返回后自动同步」被一次瞬时忙状态永久吞掉。 */
export const RESUME_REFRESH_RETRY_MS: number = 400;
export const RESUME_REFRESH_RETRY_MAX: number = 3;
/** 第五十七轮：冷启动补刷 —— 恢复链可能走满 900ms 定时器 + 3s 看门狗，
 *  重试窗口要盖得住；只在「恢复链尚未收口 / 在途操作」这类可恢复等待态重试，
 *  用户已动手 / 只读名单态 / 已消费资格一律不重试。 */
export const BOOT_REFRESH_RETRY_MS: number = 400;
export const BOOT_REFRESH_RETRY_MAX: number = 12;
/** 刷新来源：切后台返回（R56）/ 冷启动重启（R57）—— 只影响状态栏文案，
 *  两条链共用同一段真实列举与状态对账执行体。 */
export const RESUME_SCENE_BACK: number = 0;
export const RESUME_SCENE_BOOT: number = 1;

/** 第九十三轮：全屏切换后的「画布信任窗」——这段时间内禁止根容器反推覆盖实测画布。
 *  进出全屏时 root 与 preview 两个 onAreaChange 必然错帧，反推值会偏小（实测 1490×978 → 1470×941），
 *  而预览 Stack 的实测值才是真值。 */
export const CANVAS_ROOT_TRUST_MS: number = 1500;
/** 第九十三轮：判「画布缩小是否与根同幅」的容差（vp）。小于它视为一致（像素取整 / 滚动条抖动）。 */
export const CANVAS_SHRINK_TOL_VP: number = 2;
/** 第九十一轮：退出全屏后第二次画布采样的延迟（晚于 260ms 的落定、早于用户感知「稳定」）。 */
export const FULL_EXIT_SAMPLE_MS: number = 1500;
/** 第九十五轮：F 键切换全屏的连按去抖窗口（ms）。
 *  按住 F 时系统会连发 Down（每次都是新 KeyEvent 对象，跨通道同对象去重拦不住），
 *  而 setFull 里的窗口 API 是异步的 —— 没有这层会把全屏刷成频闪、并出现
 *  「状态位已翻、窗口还在过渡」的错位。250ms 既能吃掉连发与同帧双通道回声，
 *  又不会挡掉用户有意的一下一按。注意：**只有 F 走这个去抖**，
 *  ESC / F11 / 双击仍立即响应（ESC 最忌讳被吞）。 */
export const FULL_TOGGLE_GUARD_MS: number = 250;
/** 第十四轮：预览图放大镜 —— 直径由 3cm 翻倍到 6cm（1vp = 1/160 inch，故约 378vp）、
 *  局部放大仍是 3 倍。直径取 InteractionPlan.LOUPE_CM_14 单一真值来源，避免魔数漂移。
 *  左右并排两页各挂一层、按 pane 独立判定；全屏态同样保留；模式切换时统一复位。
 *  移入显示、移出立即隐藏、边缘夹界不空白。 */
export const LOUPE_CM: number = LOUPE_CM_14;
export const LOUPE_ZOOM: number = 3;
export const LOUPE_D_VP: number = loupeDiameterVp(LOUPE_CM);
/** 第十七轮：密度比兜底基准（读不到 display 时 1vp ≈ 1px，与屏幕 dpi 解耦）。
 *  真实密度由 loupeDensityOf() 懒读 display.getDefaultDisplaySync().densityPixels
 *  并经 loupeDensityRatioOf 归一化；有效放大倍率 = LOUPE_ZOOM × 主视图 zoom × 真实密度。 */
export const LOUPE_DENSITY_RATIO: number = 1;
/** 第十六轮：重采样目标解码边上限（防止超大画布 ×3 放大把解码分辨率推到失控）。
 *  第十七轮：作为 loupeResampleEdge2Of 的 cap，并额外夹到原图长边 ——
 *  decodePx 的 desiredSize 只能降采样不能升采样，请求超过原图边毫无意义。 */
export const LOUPE_RESAMPLE_MAX_EDGE: number = 8192;
/** 第十六轮：解码边稳定阈值 —— 相邻两档目标边差小于该值就不重解，性能稳定。 */
export const LOUPE_RESAMPLE_STABLE_MIN_DELTA: number = 64;
/** 第十七轮：重解码「真实像素增益」阈值 —— 目标边相对主视图解码边的提升不足该值时
 *  跳过重解码（小图 / 原图分辨率不足时补不出像素），省一次解码与一张大图内存。 */
export const LOUPE_RESAMPLE_MIN_GAIN: number = 96;
// 第十六轮 400ms 时间冷却、第十八轮 pendingSystemEcho（一次性补发标志）均已废除：
// 两者本质都是对「系统补发 ESC」的错误猜测。实机真全屏首次 ESC 由系统消费后并不补发给
// APP，补发标志不会被任何事件消费，反而把用户主动的第二次 ESC 误吞 →「第二次 ESC 无响应」。
// 第十九轮定稿：escActionByState 严格只按 fullscreen 两态分派，不依赖任何时间窗 / 瞬时标志，
// shouldArmSystemEcho 恒不置位，pendingSystemEcho 恒 false。
/** 第七十七轮：左栏展开 / 收起宽度、三列宽度**全部改为 adaptive**。
 *  · 已移除 LIST_W=280 / LIST_MAX_W=900 / LIST_COLLAPSED_W=224 /
 *    listWidthForNames 固定开销 226 等一切预设 / 固定宽度限制；
 *  · 展开宽 / 收起宽 / 大小列 / 日期列都由 common/AdaptiveColumn.ts 的
 *    acLayoutOf(容器宽, 档案名内容, 大小列内容) 按「内容长度 + 容器尺寸」实时推出；
 *  · 窗口 resize（根 Stack 的 onAreaChange）会重算一次，列宽随容器动态伸缩。
 *  第一百零八轮：再叠一层「用户手工拖宽」—— 见 common/SidebarSplit.ts，
 *  用户没拖过（sidebarUserW = 0）时仍逐字走上面的自适应。 */
export const SPLIT_W: number = SPLIT_DIVIDER_W;   // 分隔条宽度（不是档案列表列宽）
/** 第一百零九轮：拖拽手感参数。
 *  · SLOP：PanGesture 的识别阈值 —— 位移不到它就算「点按」（按钮 click 生效）；
 *          够到它就进入拖动，并压掉这次 click。**点按与拖动的唯一分界线**。
 *  · CLICK_TOL：拖动结束时的写盘闸门 —— 位移不超过它视为「点了一下」，不写盘。 */
export const SPLIT_DRAG_SLOP: number = 4;
export const SPLIT_CLICK_TOL_PX: number = 3;
/** 第一百一十七轮：按钮里那枚三角形图标的尺寸。
 *  宽度沿用原字形宽 10vp；高度 = 原字号的 **3 倍**（10 × 3 = 30vp），用户要求只加高不加宽。 */
export const SPLIT_ICON_W: number = 10;
export const SPLIT_ICON_H: number = 30;

export const MIN_SCALE: number = 0.05;
export const MAX_SCALE: number = 16.0;
export const SLIDE_INTERVAL: number = 3000;
/** 第九十九轮：图像超分的调用超时（ms）。超分是 NPU 推理，正常几百毫秒；
 *  2.5s 还没回来就认定这拍不走超分，立刻用原图渲染（画面绝不等 AI）。 */
export const SR_TIMEOUT_MS: number = 2500;
/** 第二百二十二轮：**强制超分**（诊断开关）。
 *  置 true 时**忽略判据**，任何图都送进推理 —— 用来单独验证
 *  「Core Vision Kit 在本机能不能出图」，排除判据干扰。
 *  ⚠️ 验证完必须改回 false，否则每张图都会跑一次重推理（费电、切图变慢）。 */
export const FORCE_SR: boolean = false;
/** 第二百二十四轮：**超分产物缓存预算**。
 *  单张竖图产物可达 4096x2304 RGBA ≈ 36MB（R224 加了 SR_MAX_OUT_EDGE 闸门后封顶 4096），
 *  这里留 256MB ≈ 7 张，超出按 LRU 淘汰最旧的。
 *  与预载预算（PRELOAD_MAX_BYTES = 1GB）分开计，互不挤占。 */
// 第二百六十三轮：**256MB → 2GB**（需求明确：缓存总上限 2GB）。
//  超限由 srCachePut 内的 LRU 按插入顺序从旧到新淘汰，直到装得下。
//  ⚠ 只缓存 PixelMap（不写盘），2GB 是进程内预算；设备内存紧张时
//    仍受系统约束，srCachePut 对"单张就超预算"的情况会直接拒收。
export const SR_CACHE_MAX_BYTES: number = 2 * 1024 * 1024 * 1024;
/** 后台预跑：每张之间的让出间隔（ms）。给主线程留出响应时间，
 *  避免连续推理把切图 / 滚动拖卡。 */
export const SR_QUEUE_YIELD_MS: number = 120;
/** 第二百四十三轮：用户操作后多久内**不推进后台超分队列**（让路给预览）。
 *  只延后不取消：用户停手后队列自动续上，进度不丢。 */
export const SR_QUEUE_USER_IDLE_MS: number = 600;
/** 第二百五十六轮：进入目录后，等多久再自动跑批量超分。
 *  刚进目录时 items 还在陆续就位、预览也在解码，立刻扫描会漏图并抢 IO。 */
export const BATCH_AUTO_DELAY_MS: number = 1200;
/** 第二百六十四轮：**自动超分的分辨率门槛**（长边，像素）。
 *
 *  语义（用户明确要求）：**长边达到或超过门槛的图片，跳过自动超分**。
 *  与"显示需求 needEdge"是两件事 ——
 *    · needEdge  是"屏幕这一刻需要多少像素"，随窗口 / 缩放变化；
 *    · 门槛      是"这张原图本身够不够清晰"的固定标准，与窗口无关。
 *  原图长边 ≥ 门槛 ⇒ 本身已经是高清图，再超分只是白白耗电，直接跳过。
 *  改这一个值即可调整门槛（批量侧同值，见 BATCH_SR_DEFAULTS.minEdge）。 */
export const AUTO_SR_MIN_EDGE: number = SR_AUTO_GATE_EDGE;
/** 第二百八十一轮：**预超分下一张**的延时（ms）。
 *  当前张上屏 / 超分完成后，稍等一会儿再在后台超分 cur+1 ——
 *  给当前张的 UI 稳定、给用户可能的快速连翻留出"不白算"的窗口。 */
export const PRE_SR_NEXT_DELAY_MS: number = 600;
/** 第九十六轮：幻灯片交叉淡化的总时长与每步间隔（步数真值源在 common/SlideFade.ts）。
 *  420ms：短于 3s 间隔的 1/6，用户读完一张的时间不受影响；又足够长到「看得出是淡入淡出」
 *  而不是「跳一下」。 */
export const SLIDE_FADE_MS: number = 420;
export const SLIDE_FADE_TICK_MS: number = slideFadeTickMsOf(SLIDE_FADE_MS, SLIDE_FADE_STEPS);
/** 第九十六轮：等新图就绪的轮询间隔 / 上限（80ms × 16 ≈ 1.3s）。
 *  超时**不淡化**（宁可停在旧图上继续等），因为淡到一半底下没图就是空白。 */
export const SLIDE_WAIT_POLL_MS: number = 80;
export const SLIDE_WAIT_POLL_MAX: number = 16;

/** 图库选择器 maxSelectNumber 的系统上限（官方：最大 500，默认 50）。
 *  仅供已停用的 openPicker() 使用；「打开图库」按钮取消后不会再触发。 */
export const PICKER_MAX: number = 500;
/** 【已停用入口】原「打开图库」每次都弹系统选择器让用户重新挑（true），还是先试免交互的全量扫描（false）。
 *
 *  默认 **true**：用户要的就是「点一下就能重新挑要走哪些图」。原来那套「先静默全量扫描 →
 *  再用快照恢复 → 再申请受限权限 → 最后才弹选择器」的降级链，实际效果常常是**根本弹不出
 *  选择器**（快照一命中就直接用旧列表顶替了），而且中间夹着一次 requestPermissionsFromUser，
 *  紧接着拉起选择器容易互相干扰。
 *
 *  改成 true 之后：点原「打开图库」= 直接进图库界面勾选，行为可预期。
 *  想回到「零交互载入全部」那套（需先在 AGC 申请到 READ_IMAGEVIDEO 并配置正式签名），
 *  把它改回 false。 */
export const GALLERY_ALWAYS_PICK: boolean = true;
/** 【已停用入口】原「打开图库」弹哪个选择器：
 *  true  = 系统图库选择器 PhotoViewPicker（界面就是图库，免权限、可多选、上限 500）
 *  false = 文件选择器 DocumentViewPicker + 图片后缀过滤（PC/2in1 上更稳，但要自己走到图片目录）
 *  若你机器上 PhotoViewPicker 打开后**图片选不了**，把它改成 false 立刻可用，其余逻辑不变。
 *  该入口现已取消，此常量只影响停用的 openPicker()；现在唯一入口是「选择文件夹」。 */
export const GALLERY_USE_PHOTO_PICKER: boolean = true;
/** 直接扫描图库时的安全上限，避免超大图库一次性吃满内存 */
export const SCAN_CAP: number = 20000;

/** 鼠标键缩放倍率（旧配置，第七轮起**停用**）：左键放大 50%（×1.5）。
 *  用户要求「取消左 click 放大功能，仅保留双击进入全屏」→ onMouseButton 不再调用
 *  zoomAt(ZOOM_LEFT)。两个常量保留只为兼容旧配置与文档，当前路径均不使用。
 *  第十五轮起右键改为「toggle 放大镜总开关」（原「还原」按用户要求移除）。 */
export const ZOOM_LEFT: number = 1.5;
export const ZOOM_RIGHT: number = 2.0;
/** 按下到抬起若移动超过该距离（vp）就判定为「拖拽平移」，不触发点击 */
export const CLICK_MOVE_TOL: number = 4;
/** 双击判定窗口（ms）：保留给「双击档案名 / 双击画布」时撤销残留单击快照用；
 *  第七轮起左键单击本身不放大，这个值只作防御性兼容。 */
export const DBL_CLICK_UNDO_MS: number = 400;

/** 预载窗口：当前位置「往后」的张数（主要浏览方向）。
 *  2026-11-11 由 50 扩到 100（用户：「尽量缓存前后 100 张图」）——
 *  长图库连翻 / 快速跳读更容易命中，翻页不等解码。
 *  「尽量」= 窗口目标放宽到 100，实际驻留由 PRELOAD_COUNT / PRELOAD_MAX_BYTES 双重预算裁剪；
 *  右下角角标「缓存 N 张」显示真实值（不再显示内存占用 / 上限），不强行保证 201 张全驻留。 */
export const PRELOAD_FWD: number = 100;
/** 预载窗口：当前位置「往前」的张数 —— 没有它的话，快速往回滚就一张都命中不了缓存。
 *  改这两个常量就等于改窗口大小；缓存是**跟着当前位置滑动**的（见 evictOutside），
 *  所以前后各 100 意味着最多同时驻留 201 张，而不是越翻越多。 */
export const PRELOAD_BACK: number = 100;
/** 缓存条目上限（LRU 容量）。窗口 = 100+100+1 = 201 张，留 15 张余量：
 *  容量必须 > 窗口大小，否则每入一张就淘汰一张、又被预载链加回来，会来回抖动。 */
export const PRELOAD_COUNT: number = 216;
/** 未命中缓存时的低清占位档位（单张约 1.7MB）—— 只为「不空白」，不是拿来显示的 */
export const QUICK_EDGE: number = 768;
/** 预载档位（长边像素）的下限 / 上限，实际取值由 preloadEdge() 按画布尺寸动态算。
 *
 *  ⚠️ 关键教训（Win64 版实测，10-27 提交 51ac4d3）：**必须向上量化**。
 *  早先把 1133 向下量化成 1024，结果档位反而小于屏幕实际要显示的 1196 像素，
 *  于是每张命中缓存的图都还得再解一次全清才能看 —— 大图那一次能解到 1.5 秒，
 *  切图卡顿就是这么来的。缓存要存「可直接显示」的清晰度，命中就上屏，不再补解码。 */
export const PRELOAD_MIN_EDGE: number = 1024;
export const PRELOAD_MAX_EDGE: number = 1536;
/** 第七轮：预载解码档位的硬上限。预载不再只解「偏保守的低档位」，而是按
 *  decodeEdgeOf() 抬到「当前画布可直接显示」的档位 —— 同一张图只在载入时解一次，
 *  滚轮切到任意一张都直接复用已解码 PixelMap，不再当场补一次全清解码。
 *  2048 是「画质到位」与「1GB 缓存预算能多装几张」的折中：普通画布（约 1600vp）
 *  按 1.05 headroom 只需要约 1700 像素，2048 已满足，命中即上屏、无需再解；
 *  比直接按 displayEdge()(约 2400~3840) 解全库多驻留约一倍的张数，滚轮连翻更稳。
 *  全屏时仍用 FULLSCREEN_PRELOAD_MAX_EDGE=2560 放宽。 */
export const PRELOAD_DECODE_MAX_EDGE: number = 2048;
/** 预载档位 = 画布长边 × 该系数，再向上量化到 PRELOAD_QUANT 的倍数（留一点放大余量） */
export const PRELOAD_EDGE_FACTOR: number = 1.15;
export const PRELOAD_QUANT: number = 256;
/** 预载缓存的总字节上限（双重保险，防 OOM）。
 *  窗口 201 张 × 1536 档位（3:2 图约 6.3MB/张）≈ 1.27GB；方图（1536² 约 9.4MB/张）≈ 1.9GB。
 *  2026-11-11 由 512MB 提到 1GB：旧上限只够约 80 张，窗口扩到 100 后会被立刻挤掉，等于白扩。
 *  ⚠️ 鸿蒙设备内存普遍小于 PC，1GB 是「尽量」的安全天花板 —— 触顶即按 LRU 淘汰并收工
 *     （preloadSaturated 防止「解→淘汰→再解」死循环），实际驻留数看角标「N 张」。
 *  ⚠️ 内存吃紧的机器：把 PRELOAD_MAX_BYTES 调回 512MB，或把 PRELOAD_MAX_EDGE 调到 1280
 *     （单张约 4.4MB，1GB 反而能装下整窗 201 张）—— 不要调低 PRELOAD_MIN_EDGE，
 *     档位小于屏幕实际像素会让每张命中缓存的图都得再解一次全清（切图卡顿老问题）。 */
export const PRELOAD_MAX_BYTES: number = 1024 * 1024 * 1024;
/** 全量缓存模式（2026-11-11 第四轮，用户要求「全量缓存到内存、载入时同时预解码」）。
 *  true = 预载顺序铺满整个图库（fullPreloadIndex），不再按「当前位置前后各 100」滑动窗口，
 *         也不再 evictOutside() 淘汰窗口外的图；滚轮跳到任意一张都能命中缓存、瞬时上屏。
 *  false = 回退到旧窗口链（preloadOrder / evictOutside），实机内存吃紧时可一键切回。
 *  ⚠️ 全量是「尽力铺满」：PRELOAD_ALL_CAP / PRELOAD_MAX_BYTES 仍是防 OOM 的硬闸，
 *     只读名单态（ro1）的 bulkIoAllowed 闸门也绝不绕过 —— 历史 appfreeze 的教训。 */
export const PRELOAD_ALL: boolean = true;
/** 全量缓存的张数上限（与 SCAN_CAP 同量级）。超过就触顶收工，不无限吃内存。 */
export const PRELOAD_ALL_CAP: number = 20000;
/** 载入时「同时预解码」的受控并发路数。
 *  历史上 decodePx 的 fs.openSync 是同步跨进程调用，一次并发几百个会把主线程打满；
 *  第二十七轮起整条读链路已真异步，仍保留受控并发 —— 限制在途 IO 与内存峰值，
 *  不让一批几百个 fs.read / ArrayBuffer 同时压上来。整批落地后再灌下一批。 */
export const PRELOAD_CONCURRENCY: number = 4;
/** 全量预载每批之间让出主线程的间隔（ms）。0 = 尽快但不堆叠在途异步 IO。 */
export const PRELOAD_ALL_YIELD_MS: number = 0;
/** 主视图解码：长边 = 画布长边 × 该系数，并夹在 [VIEW_EDGE_MIN, VIEW_EDGE_MAX] 内。
 *  系数取 1.5 而不是 2（Win64 版实测）：×2 时一张大图能解到 1.5 秒，
 *  而屏幕实际只需要约 1.0 倍像素 —— 多出来的既不显示又拖慢切图。 */
export const VIEW_EDGE_FACTOR: number = 1.5;
export const VIEW_EDGE_MIN: number = 1200;
export const VIEW_EDGE_MAX: number = 4096;
/** 显示需求余量：左右页共用 ViewPlan.displayEdgeOf 的 headroom（旧 showNeed 口径 1.05）。
 *  抽成常量是为了让「左页 / 右页 / 全清升级」三个调用点用同一个纯函数、同一组参数。 */
export const DISPLAY_HEADROOM: number = 1.05;
/** 全屏时主视图解码倍率：画布变大后按新尺寸解到位，绝不把旧分辨率的 PixelMap 拉大。
 *  全屏用 2.0（普通态 1.5），上限仍是 VIEW_EDGE_MAX = 4096 控内存。 */
export const FULLSCREEN_VIEW_EDGE_FACTOR: number = 2.0;
/** 全屏时预载档位上限：普通态封顶 1536，全屏大画布放宽到 2560，
 *  避免前后 100 张仍是旧的小档位。字节预算 PRELOAD_MAX_BYTES 仍是最终闸门。 */
export const FULLSCREEN_PRELOAD_MAX_EDGE: number = 2560;
/** 全屏时是否仍画应用内的顶栏浮层 / 退出按钮。
 *  2026-11-11 用户要求「真正全屏、不会有标题列」→ false，全屏画面只剩图片；
 *  退出用 Esc / F11 / 双击画布，左上角信息浮层会写一行提示。 */
export const SHOW_FULLSCREEN_CHROME: boolean = false;
/** 窗口实例可能还没被 EntryAbility 缓存好（getMainWindow 是异步的）：延时重试次数 / 间隔 */
export const FULLSCREEN_WINDOW_RETRY_MAX: number = 2;
export const FULLSCREEN_WINDOW_RETRY_MS: number = 120;
/** 画布尺寸变化后 pendingReload 的兜底超时（ms）：
 *  窗口 API 若不产生 onAreaChange，也要按当前画布重解一次，别让标志永远留着。 */
export const CANVAS_RELOAD_FALLBACK_MS: number = 800;
/** 第八十二轮：退出全屏后的「确认式重新适配」延时。
 *  等三块栏回来 + 窗口退出沉浸的布局动画基本落定（通常 < 200ms），
 *  又明显早于 800ms 的画质兜底 —— 不抢首次 onAreaChange，也不拖到用户可感知。 */
export const FULL_EXIT_REFIT_MS: number = 260;
/** 普通拖窗口 resize 的重解**节流**间隔（ms）：拖动过程中每过这个间隔就按当前画布重解一次，
 *  停手后最后那次也会重解。不能用防抖 —— 每帧尺寸变化都重挂计时器的话，
 *  只要用户一直拖着，计时器永远不到点，重解一次都不会发生（第四轮实机失效原因之一）。
 *  布局层由 @State 直接驱动本来就实时；这里补的是「按新画布档位重新解码」。 */
export const RESIZE_RELOAD_THROTTLE_MS: number = 140;
/** resize 重解的最小累积尺寸变化（vp）：相对「上次真正重解时的画布」比较，
 *  不能用相邻两帧之差（拖窗口每帧只变 1~3vp，永远够不到阈值）。 */
export const RESIZE_MIN_DELTA_PX: number = 8;
/** 第五十八轮：固定栏偏移 chrome 自洽采样的容差（vp）与「固定栏占根尺寸」上限。
 *  chrome 是左栏 + 顶栏等固定占用，resize 时恒定；采样值超过基准 + 容差即判为
 *  跨帧污染（用旧根尺寸减新画布），保持原基准。maxRatio 兜住「chrome 吃掉大半个屏」。 */
export const CHROME_SAMPLE_TOL: number = 2;
export const CHROME_SAMPLE_MAX_RATIO: number = 0.6;
/** 第五十八轮：根容器反推画布覆盖 canvasW/canvasH 前的塌缩护栏 —— 画布至少占
 *  根尺寸的这个比例；低于它（或超过根尺寸）一律判为塌缩 / 越界反推值，拒绝覆盖，
 *  保留当前可信画布。真实画布通常占根 70%~100%，0.4 只挡极端塌缩，不误伤正常布局。 */
export const CANVAS_MIN_ROOT_RATIO: number = 0.4;
/** 全屏态下画布缩到「全屏基准」的这个比例以下，判定系统已自行退出沉浸。
 *  真全屏下 ESC 常被窗口管理器消费，APP 收不到按键；此时窗口会缩小，
 *  据此自愈退出 APP 全屏态、恢复完整界面（与双击退出对齐）。
 *  第十六轮仅靠 0.92 比例阈值（要求缩小 8%），但「只回来标题栏 / dock」往往只
 *  缩小几十 px（~0.95），根本触发不了 —— 第十八轮补绝对像素判据见下方。
 *  误判由 FULL_SELF_HEAL_GUARD_MS 稳定期挡住。 */
export const FULL_EXIT_SHRINK_RATIO: number = 0.92;
/** 第十八轮：系统退出沉浸自愈的「最小可见缩小」绝对像素阈值。
 *  真全屏 ESC 被系统消费后，常见表现只是 title / dock / 系统栏恢复，画布缩小几十 px；
 *  比例阈值(0.92)触发不了 → fullscreen 与真实窗口长期脱节、ESC 分状态整体失效。
 *  改用绝对像素即可捕获，同时用 8px 挡住 1~3px 的正常布局抖动。 */
export const FULL_SELF_HEAL_MIN_SHRINK_PX: number = 8;
/** 进全屏后的自愈稳定期（ms）：真全屏的 maximize / layout 是一连串异步 await，
 *  过渡期画布尺寸会来回变，这段时间不做「缩小→退全屏」判定，避免刚进全屏就被误踢出来。
 *  用户按 ESC 通常发生在进全屏很久之后，不受影响。 */
export const FULL_SELF_HEAL_GUARD_MS: number = 900;
/** 预载命中后，停手多久才补一张全清（ms）。
 *  连续翻页时这一步会被下一切图作废，所以延迟执行能省掉大量无用解码。 */
export const UPGRADE_DELAY_MS: number = 250;
/** 是否还播「低清 + 大模糊 → 分档对焦 → 淡出」的切图动画。
 *
 *  默认 **false**（与 Win64 版 10-27 提交 042d2fe 一致）：命中缓存即刻上屏、瞬时替换最跟手，
 *  而早期加模糊是为了掩盖「切图要等解码」—— 如今解码已在后台预载完成，掩盖对象不存在了。
 *  想看回老效果把它改回 true 即可，代码都在（startFocus / finishFocus / BLUR_* 常量）。 */
export const FOCUS_BLUR: boolean = false;

/** 切图过渡（动态模糊 → 对焦 → 清晰）：
 *  切到新图时先盖一层「低清预览 + 大模糊」，然后分几档把模糊半径收下来（对焦感），
 *  清晰图就绪后整层淡出，露出下面的清晰图。
 *  ⚠️ 模糊只加在 768px 的低清层上（GPU 开销极小），绝不加在清晰大图上。 */
export const BLUR_MAX: number = 14;     // 过渡起始的模糊半径（够大才有「糊」的观感，再大就看不出是什么了）
/** 过渡层附加的轻微放大：模糊最大时 +2%，随对焦回到 1.0 —— 让过渡有「推近对焦」的动感 */
export const BLUR_ZOOM: number = 0.02;
/** 过渡总时长已按「加快 2 倍」调过：对焦 + 淡出各约 88ms。
 *  ⚠️ 每档间隔别低于一帧（16.7ms）：再快也只是让几档挤进同一帧，观感不会更顺滑，
 *  反而白白多几次重绘 —— 所以这里是「减半时长」而不是「无脑缩间隔」。 */
export const BLUR_STEPS: number = 4;    // 分几档收敛（档数越多越顺滑，代价是重绘次数）
export const BLUR_STEP_MS: number = 22; // 每档间隔 → 对焦阶段约 88ms（原 180ms 的一半）
export const BLUR_FADE_STEPS: number = 4;    // 清晰图到达后分几档淡出
export const BLUR_FADE_STEP_MS: number = 22; // 每档间隔 → 淡出约 88ms（原 176ms 的一半）

/** 滚轮：一个物理刻度会连发多个轴事件，该窗口内「同方向」的事件只算一步（去抖）。
 *  若实机上一个刻度仍被算成两步，把这个值调大（如 100）。 */
export const WHEEL_NOTCH_MS: number = 60;
/** ⚠️ 已废弃（不再做定时节流），保留常量仅为说明历史做法。
 *
 *  旧实现：攒下的步数要等一个 120ms 的定时器才落到渲染上。那是早期防
 *  「滚动快过解码 → 队列堆积 → 图片错位」加的。Win64 版实测（10-27 提交 649a79c）：
 *  快速连滚时每次切换被推迟 40~125ms，还会攒成一次跳 2~3 张，明显比键盘慢。
 *  现在预载存的已是「可直接显示」的清晰度、命中即刻上屏，
 *  防堆积交给「代号校验作废在途回调」，不再靠翻页节流兜底。 */
/** 收到轴事件后多久内「不接受拖拽平移」（ms）。
 *
 *  这是修「快速滚动时大图整体上下跑」的关键：在 PC / 2in1 上，滚轮与触控板滚动会被 ArkUI
 *  一并派发给 PanGesture（当作一次拖拽），于是画布被当成在拖 —— 向下滚 = offsetY 为负 = 大图上移，
 *  向上滚 = 大图下移，与实测现象完全吻合。滚轮期间屏蔽平移即可，手指/鼠标真实拖拽不受影响
 *  （它们不会产生轴事件）。 */
export const WHEEL_PAN_GUARD_MS: number = 300;
/** @deprecated 见 WHEEL_NOTCH_MS 上方注释：滚轮翻页已去掉定时节流。 */


/** R316：换目录 / 重扫落地后「尽快踢一次目录计数心跳」的短延时（ms）。
 *  到点仍完整走 tickDirCount 的七条闸门 + 两级放行判定，只把下一拍提前，
 *  不让用户干等 1.5~3s 的心跳周期；心跳仍在，绝不改成唯一触发源。 */
export const DIR_COUNT_KICK_MS: number = 400;
/** R316：mtime 忙窗口补拍上限。连续补 3 拍仍被挡（stat 真的卡住）就停手，
 *  交还给 1.5~3s 的正常心跳节奏，绝不让 400ms 定时器空转刷屏。 */
export const DIR_COUNT_KICK_RETRY_MAX: number = 3;
