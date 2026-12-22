# 切任务执行包（第二步）

> 2026-12-17 · 配套 `HANDOFF.md` v6 与 `docs/README-SPLIT-PLAN.md`。
> **边界**：新建分组 / 新建任务 / 关联文件夹 / 归档旧任务是 WorkBuddy 客户端界面操作，Agent 无对应接口，本文件把参数与首轮话术备齐，做到复制粘贴即可执行。
> 界面入口依据官方文档「任务管理」：分组新建、关联文件夹、组内新建任务、归档与删除。

## 1. 分组参数

| 项 | 值 |
|---|---|
| 分组名 | `PIKAN-HMOS`（不含 `\ / : * ? " < > \|`，同级不重名，≤255 字符） |
| 关联本地文件夹 | `/storage/Users/currentUser/WorkBuddy/Project/Pikan_HMOS/` |
| 文件夹角色 | 设为**主要**（分组内任务共享资料与产物存储位置；一个分组最多关联 16 个文件夹） |
| 分组内任务 | 见第 2 节，5 个功能域任务 |

**创建入口（二选一）**
- 新建任务时，输入框下方的分组选择器 →「新建分组」；
- 左侧栏「分组」标题右侧 →「新建分组」按钮。

创建时点「关联电脑上的文件夹」选择上表路径；事后也可在分组行「⋯」→「编辑分组」中补加或改主要文件夹。

**在分组内新建任务**（推荐，新任务自动归入并选中该分组）
- 左侧列表悬停分组行 → 点击右侧「新建任务」按钮。
- 也可先新建未分组任务，再用任务行「⋯」→「移动到分组」，或直接把任务卡片拖到分组上。

## 2. 五个功能域任务（按域切，不按轮次切）

每个任务**首轮只给 `HANDOFF.md`（v6）**，需要细节再按第 4 节指针按需读取；**不要整读 `README.md` / `Index.ets` / `dirname.test.mjs`**。

### 通用首轮消息模板

```
读 /storage/Users/currentUser/WorkBuddy/Project/Pikan_HMOS/HANDOFF.md（v8，首轮唯一输入）。
先复述：当前状态、硬性约束、下一步；然后开始【<本轮目标>】。
需要细节再按第 4 节指针按需查 docs/SPEC.md 或 docs/archive/ 的单个文件/片段，
不要整体读取 README.md、Index.ets、tests/dirname.test.mjs。
摘要只在首轮给一次；状态或事实变更时更新 HANDOFF 并升版本号（v9…），同步改断言表答案。
```

### 任务清单

| # | 建议任务名 | 范围 | 主要指针（`common/` 模块 / 归档 / SPEC 章节） |
|---|---|---|---|
| 1 | `PIKAN · 目录浏览与导航` | 左栏文件树、往上层、目录名/计数、行样式与排序、会话恢复与超时、分栏 | `TreeNav.ts` `UpReturn.ts` `DirName.ts` `DirCount.ts` `Row*.ts` `SortFields.ts` `AdaptiveColumn.ts` `SidebarSplit.ts` `SessionState.ts` `Resume*.ts` `RestoreTimeout.ts` `PersistPlan.ts`；`docs/archive/R001-R055.md`、`R056-R098.md`；SPEC「功能 / 工程结构 / 实现要点」 |
| 2 | `PIKAN · 预览与缩放适配` | 大图预览、适配宽/高/自动/1:1、并排与裁切、插值与放大质量、预载预算、HDR 预览、绿框层跟随 scale | `PreviewFit.ts` `SpreadFit.ts` `ViewPlan.ts` `ViewQuality.ts` `ResizeQuality.ts` `LoupeQuality.ts` `DecodeCache.ts` `RawCache.ts` `PreloadBudget.ts` `HdrPreview.ts` `HdrBadge.ts`；`R001-R055.md`、`R056-R098.md`、`R151-R294-gitlog.md`（R289–R296）；SPEC「功能 / 实现要点」 |
| 3 | `PIKAN · 超分与画质` | 超分计划、预超分下一张、并发与超时、SR 输入 PixelMap 生命周期、SR 目录缓存与角标 | `SuperResPlan.ts` `BatchSuperRes.ts` `SrDirCache.ts` `SrBadge.ts` `FailFast.ts` `ViewQuality.ts`；`R099-R136.md`、`R151-R294-gitlog.md`；HANDOFF 第 5 节否决方案 |
| 4 | `PIKAN · 人脸绿框` | 人脸检测框层、可见高亮、ForEach key / @Builder 重建、框层与图片缩放同步 | `FaceBox.ts` `HighlightVisible.ts` `HoverGuard.ts`；`docs/archive/R137-R178.md`（42 轮排查全记录）；HANDOFF 第 5 节 |
| 5 | `PIKAN · 文本与天文预览` | 纯文本/源码预览、滚动条、FITS/XISF 天文图像预览 | `TextDoc.ts` `TextScrollBar.ts` `AstroImage.ts`；`R056-R098.md`、`R099-R136.md`；SPEC「功能」 |

**跨域主题**（快捷键 / ESC 两态 / 右键菜单 / 幻灯片）：按当轮目标归入最接近的域；若独立成阶段，再开第 6 个任务，仍在同一分组。相关模块：`Shortcuts.ts` `BackKeyPlan.ts` `FileContextMenu.ts` `PictureMenu.ts` `SlideFade.ts` `InteractionPlan.ts`。

## 3. 旧任务处理

- 在当前（数百轮）旧任务行「⋯」→ **归档**；归档后在「系统设置 > 数据管理」中可查阅，全局搜索（`Ctrl+K`）仍可检索任务、分组、产物与资料库内容。
- **不要删除**：官方文档明确删除后将从所有设备移除且无法恢复；归档是逃生舱。
- 批量操作状态下可用 `E` 归档所选任务、`Delete`/`Backspace` 删除（本流程不用）。
- 可选：把当前任务重命名成体现阶段的标题（如 `PIKAN-HMOS · 上下文优化与交接（已归档）`）。

## 4. 新任务首轮验收（把第一步的"盲测"补齐）

1. **断言表盲测**：新任务只给 `HANDOFF.md`，逐条作答第 7 节 8 条断言，对照答案；缺哪条就补摘要并升版本。
2. **反向状态复述**：让它列「当前状态 / 硬性约束 / 下一步」，与第 2、3、6 节对照——测断言表测不到的隐性上下文。
3. **落地小操作**：`./build.sh` 能出 HAP 且不追问环境（第一步已实测 BUILD SUCCESSFUL in 2s 859ms，产物 2.89 MB）。
4. **指针可达**：第 4 节每个路径确认存在；`build-profile.json5` 被 `.gitignore` 忽略、含证书路径与口令，勿入库/勿外贴。
5. **差异回归**：出现与 HANDOFF 冲突的结论 → 定位摘要缺口 → 补进摘要升版本 → 再测。
6. **成本验证**：对比新任务首轮输入规模/响应延迟与旧任务末轮，确认显著下降。

## 5. 执行顺序与验收清单

```
① 建分组 PIKAN-HMOS + 关联项目文件夹（设为主要）
② 悬停分组 → 新建任务 ×5，按第 2 节命名
③ 每个新任务首轮粘第 2 节模板，只引用 HANDOFF.md
④ 跑第 4 节验收；不通过则修摘要、升版本、再测
⑤ 归档旧任务（不删除）
⑥ 第三步（替换 README）仍需用户确认，回滚见 README-SPLIT-PLAN.md
```

| 验收项 | 通过标准 |
|---|---|
| 分组 | 已建，关联文件夹设为主要，5 个任务均在分组内 |
| 首轮输入 | 只有 `HANDOFF.md`，无 README / Index.ets / 测试文件全文 |
| 断言盲测 | 8/8 通过，反向状态复述一致 |
| 旧任务 | 已归档、未删除，全局搜索可回溯 |
| 逃生舱 | 摘要末尾「回溯入口」+ `docs/archive/` + 全局/对话内搜索可用 |
| 第三步 | **未完成**，等用户确认后替换 `README.md` |

## 6. 现在别做的三件事

- 别补 R151–R296 那 146 轮文档（成本极高、对降 token 几乎无收益）。
- 别顺手重构 16,942 行的 `Index.ets`（代码质量议题，不是上下文优化，会立刻撑胖首轮）。
- 别删旧任务、旧 README；也别用「回退 / 编辑消息 / 刷新回复」清理上下文（会改写历史并可能连带产物版本回退）。
