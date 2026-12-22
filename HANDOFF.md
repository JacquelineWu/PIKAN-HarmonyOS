# PIKAN-HarmonyOS · 上下文交接摘要（HANDOFF）

> v8 · 2026-12-17 · 依据 `README.md`（截至 R150）、`git log`（截至 R296 + 文档提交）、`build.sh`、本机 `build-profile.json5` 整理
> v8 变更（新增功能）：**图片浏览时长统计**（暂停/恢复计时）已落地 —— `common/GazeLibrary.ts` 增 `BrowseClock` 状态机（`clockEnter` / `clockPause` / `clockResume` / `clockTick` / `clockCommit`，暂停码 `BCK_*`）+ 状态栏「浏览计时」实时显示 + 面板「当前：…」与每张图片总浏览时长排行；挂点：1s 心跳 `syncBrowseClock`、切后台 `gazePauseForHide`、切图 `gazeSwitchForCur`、文本预览 `gazePauseForClose`。状态、硬性约束及其余断言答案不变。
> v7 变更（新增功能）：**图案资料库（眼睛停留时长）**已落地 —— `common/GazeLibrary.ts`（纯逻辑）+ `services/GazeLibraryStore.ts`（文件持久化到 `<filesDir>/library/gaze-library.json`）+ 右键菜单「图案资料库」动作行（`PM_ACT_GAZELIB`）。第 4 节指针表补 2 个服务/逻辑文件与 `tests/gazelib.test.mjs`；状态、硬性约束及其余断言答案不变。
> v6 变更（治本）：仓库 HEAD 的 hash 不再写死——每次文档提交都会变，v5 写死的具体 hash 在提交后立即过期；改为动态指针 `git log -1`，同步修正第 2、8 节与断言表第 8 条。状态、硬性约束及其余断言答案不变。
> v5 变更（首轮验收发现的指针漂移）：仓库 HEAD 已变为文档提交 `a299e38`（前一条 `4c22281` 同为文档提交），R295 / R296 不再是 `git log` 最新两条；改为按 commit hash 定位（R295=`c4df17a`、R296=`1163d41`），并同步修正第 2、8 节与断言表第 8 条答案。状态、硬性约束及其余断言答案不变。
> v4 变更：第二步执行包已落地 `docs/TASK-SPLIT-KIT.md`（分组参数、功能域任务、首轮话术、验收清单）；状态、约束与断言答案不变。
> v3 变更（冷启动验证发现的事实漂移）：SDK 字段当前为 `"26.0.1"`（README 的 `"26.0.0"` 是历史口径）；bundleName 当前为 `com.workbuddy.heicviewer`（"包名 pikan" 是早期提交历史）；指针表补两个配置文件。
> v2 变更：R289–R294 调试链已由用户确认完成（不再 proceed），状态由「未收敛」改为「已收口」；HEAD 更新至 R296。
> **用途：新任务 / 新会话首轮唯一输入。** 只放稳定事实、当前状态与指针，不放过程细节。
> 更细的来龙去脉见 `docs/archive/` 与旧任务记录；**不要整体读取 1.0 MB 的 `README.md`**。

## 1. 项目是什么

- PIKAN · 鸿蒙 PC 原生看图软件（ACDSee 风格），ArkTS + ArkUI，纯 ArkTS 工程、无 native 代码；当前 bundleName `com.workbuddy.heicviewer`（`AppScope/app.json5`），早期提交曾把包名改为 `pikan`，属历史沿革。
- MIT，Copyright (c) 2026 JacquelineWu (flyercat)；上游对照 [`PIKAN-Win64`](https://gitee.com/flyercat/PIKAN-Win64)（Gitee）。
- 形态：左栏文件浏览器 + 右栏大图预览；HEIC/HEIF/JPG/PNG/WEBP/BMP/GIF、纯文本/源码预览、FITS/XISF 天文图像预览。

## 2. 当前状态（截至 2026-12-17）

- 迭代 HEAD `1163d41`（**R296**，最后一条功能提交）；仓库 HEAD 是文档提交，**以 `git log -1` 为准**（每次文档提交都会变化，不写死 hash），R295 / R296 需按 commit hash 定位。共 **314 次迭代提交**（不含文档提交），跨度 2026-10-28 → 12-17。
- **文档覆盖缺口**：`README.md` 只写到 **R150**（12-01）；**R151–R296 没有任何文档章节**，只有提交标题。R151–R294 见 `docs/archive/R151-R294-gitlog.md`（148 条）；R295 / R296 见 `c4df17a` / `1163d41` 的 commit message（勿按 `git log` 最新两条定位，现为文档提交）。
- **已完成的调试链（R289–R294，2026-12-17 用户确认收口，不再 proceed）**：
  下面是已解决问题的**根因记录**，用于防重走老路，不是待办。
  - R294：适配宽度「下拉到头」底部仍有部分看不到 —— flex 的 `Center` 不居中溢出子项。
  - R293：适配高度 / 适配宽度裁切 —— 拖拽只能看到「裁好的窗口」，看不到被裁的隐藏部分。
  - R290：超分后方块伪影仍在 —— 超时后 `analyzer.process` 仍在飞，新 `enhance` 与它并发 ⇒ tile 错乱。
  - R289：SR 输入 PixelMap 被「升级补解」提前 `release`。
  - R292 / R291：右键菜单新增「适配高度」「绿框」拨动开关（默认 fit to height / 绿框默认关，拨动即生效、持久化）。
- **最后两条功能提交**：R295 = `c4df17a`，右键菜单「缩放选项」改为 4 个互斥选项（适配宽度 / 适配高度 / 自动适配 / 1:1缩放，单选）；R296 = `1163d41`，绿框在 1:1 缩放时错位 —— 框层没有跟图片一起 `scale`，已修复，commit message 内含根因、修复与验证（dirname 4030 项 + hdrprobe 16 项 ALL PASS、clean 全量 BUILD SUCCESSFUL）。

## 3. 硬性约束（写错必炸）

- SDK 26：`compileSdkVersion` / `compatibleSdkVersion` / `targetSdkVersion` 必须是**字符串**；当前本机 `build-profile.json5` 为 `"26.0.1"`，`runtimeOS` = `HarmonyOS`（README 的 `"26.0.0"` 是历史口径）；写数值 `26` 报 `00306042`。
- 命令行构建必须导出 `DEVECO_SDK_HOME=<hmos-clt>/sdk`，否则报 `00303217`；工程**无** `local.properties`（有意不带）。
- 必须用 hmos-clt 自带 node（`/data/service/hnp/hmos-clt.org/hmos-clt_1.0.0/node/bin`）；系统 node 与 hvigor 不配套。
- 签名材料不入版本库。
- 口径：`100% = 原图像素 1:1`；`Ctrl+D` 开诊断层；`Esc` 严格两态（全屏下首次只退全屏，普通模式再按才退出 APP）。

## 4. 关键指针（只给位置，不贴全文）

| 用途 | 路径（相对项目根） |
|---|---|
| 项目根 | `/storage/Users/currentUser/WorkBuddy/Project/Pikan_HMOS/` |
| 构建入口 | `./build.sh`（等价 `assembleHap --mode module -p product=default`） |
| 本机构建/签名配置 | `build-profile.json5`（被 `.gitignore` 忽略，含证书绝对路径与口令，勿入库/勿外贴）；模板 `build-profile.json5.example` |
| 应用标识 | `AppScope/app.json5`（bundleName / 版本号） |
| HAP 产物 | `entry/build/default/outputs/default/entry-default-signed.hap` |
| 主源码 | `entry/src/main/ets/pages/Index.ets`（16,942 行单文件，按需读片段，勿整读） |
| 模块 | `entry/src/main/ets/common/*.ts`（40+ 个）；2026-12-17 新增 `common/GazeLibrary.ts`（图案资料库纯逻辑） |
| 服务 | `entry/src/main/ets/services/*.ts`；2026-12-17 新增 `services/GazeLibraryStore.ts`（资料库文件持久化） |
| 真机步骤 | `tests/dirname.test.mjs`（1.4 MB，勿整读）；`tests/gazelib.test.mjs`（图案资料库回归，Node 直跑） |
| 稳定知识 | `docs/SPEC.md`（README 稳定章节原文） |
| 拆分方案 | `docs/README-SPLIT-PLAN.md` |
| 切任务执行包 | `docs/TASK-SPLIT-KIT.md`（分组参数、5 个功能域任务名与首轮话术） |
| 轮次归档 | `docs/archive/R001-R055.md`、`R056-R098.md`、`R099-R136.md`、`R137-R178.md`、`R151-R294-gitlog.md` |

## 5. 已否决方案（防重走老路）

- 放大镜三档 / MipMap 方案（R16–R17 推翻）→ 改 `>1:1` 一律 High(Cubic) 插值 + PixelMap 边缘 AA。
- 批量超分（R281 取消，改「只预先超分下一张」）；R282 修「预超分与当前张并发抢同一个 analyzer」。
- `ForEach` 的 key 恒为 `'face_i'` 致位置变了不重建（R280）；`@Builder` 参数不驱动重建（R283）。
- ESC 排查结论：按键到达靠 `onKeyEventDispatch` / `inputConsumer.keyPressed`，焦点树在 2in1 上不可靠；`Ctrl+Q` 与右下角「退出 APP」是不依赖键盘的确定解。
- 应用内自绘顶栏 / 自动隐藏顶栏（R94 整条删除）；目录名改由系统窗口标题栏显示。

## 6. 下一步（建议，非既成事实）

1. **R289–R294 已收口**（用户 2026-12-17 确认完成，不再 proceed）→ **当前处于自然断点，可以切任务**。
2. 按**功能域**切分新任务：分组参数、5 个任务名与首轮话术见 `docs/TASK-SPLIT-KIT.md`；归入同一分组并关联项目文件夹，旧任务**归档不删除**，新任务首轮只给本文件。客户端侧建分组 / 建任务 / 归档由用户执行。
3. 把 1.0 MB `README.md` 换成 `docs/README.slim.md`（执行与回滚见 `docs/README-SPLIT-PLAN.md`），旧内容已按域归档，不丢失。
4. 每完成一个里程碑更新本文件并升版本号，状态变更时同步改断言表答案，保持常量级篇幅。
5. 图案资料库（2026-12-17，v7 新增）：数据在应用沙箱 `<filesDir>/library/gaze-library.json`；右键菜单「图案资料库」打开查看/管理面板（删除/清空/排序）。若后续要接真实眼动传感器，只需替换 `common/GazeLibrary.ts` 中「视线目标」的采集口径，其余（累计/离开保存/持久化/管理）复用。

## 7. 冷启动验证断言表

新任务只给本文件，逐条作答核对（答案均在本文件或指针文件中可查）：

1. SDK 26 三个字段的类型与取值？ → 字符串；当前本机 `"26.0.1"`（README 历史口径 `"26.0.0"`）。
2. 不导出 `DEVECO_SDK_HOME` 的报错码？ → `00303217`。
3. 命令行构建入口与 HAP 产物路径？ → `./build.sh`；`entry/build/default/outputs/default/entry-default-signed.hap`。
4. README 覆盖到哪一轮、缺口在哪？ → R150；R151–R296 无文档章节，R151–R294 有 git log 索引（148 条）。
5. 人脸绿框 42 轮排查归档在哪？ → `docs/archive/R137-R178.md`。
6. R280 / R289 / R290 / R294 各自根因？ → 见第 2、5 节。
7. 签名材料是否入版本库？ → 否。
8. 当前是否处于可切任务的自然断点？ → 是，R289–R294 已收口（2026-12-17 用户确认），迭代 HEAD `1163d41`（R296）；仓库 HEAD 为文档提交，见 `git log -1`。

补充验证：让新任务复述「当前状态 / 硬性约束 / 下一步」与第 2、3、6 节对照；再跑一次 `./build.sh` 看是否需要追问环境；逐一确认第 4 节路径存在。

## 8. 回溯入口

- 轮次原文：`docs/archive/R001-R055.md`、`R056-R098.md`、`R099-R136.md`、`R137-R178.md`（各文件头部有 README 原行号索引）。
- R151–R294：`docs/archive/R151-R294-gitlog.md`（提交标题索引，非文档原文，最新到 R294=`a8ef3a5`）；R295 / R296 用 `git show -s --format=%B c4df17a` / `1163d41` 看 commit message（含完整根因、修复与验证记录；勿按 `git log` 最新两条定位）。
- 稳定知识：`docs/SPEC.md` 含历史沿革说明，**权威口径以本文件为准**。
- 兜底：旧 WorkBuddy 任务记录、全局搜索（任务/分组/产物/资料库）、对话内搜索。
