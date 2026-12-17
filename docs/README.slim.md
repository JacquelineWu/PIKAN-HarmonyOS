# PIKAN · 鸿蒙 PC 原生看图软件（ACDSee 风格）

> MIT · Copyright (c) 2026 JacquelineWu (flyercat) · 上游对照 [`PIKAN-Win64`](https://gitee.com/flyercat/PIKAN-Win64)
> HarmonyOS SDK 26，ArkTS + ArkUI，纯 ArkTS 工程、无 native 代码。

## 快速开始

```sh
./build.sh     # 命令行编译，见 docs/SPEC.md「命令行编译」
```

产物：`entry/build/default/outputs/default/entry-default-signed.hap`

## 文档地图（按读取优先级）

| 文件 | 用途 | 何时读 |
|---|---|---|
| [`HANDOFF.md`](./HANDOFF.md) | 冷启动摘要：当前状态、硬性约束、关键指针、未决问题、已否决方案 | **新任务首轮唯一输入** |
| [`docs/SPEC.md`](./docs/SPEC.md) | 稳定知识：功能表、工程结构、实现要点、构建、真机验证手册（README 稳定章节原文） | 需要具体口径时 |
| [`docs/README-SPLIT-PLAN.md`](./docs/README-SPLIT-PLAN.md) | README 拆分方案与章节映射、执行/回滚、验证清单 | 维护文档结构时 |
| [`docs/archive/*.md`](./docs/archive/) | 按轮次域归档的原文（R001–R178）与 R151–R294 的 git log 索引 | 追溯某轮细节时 |

功能概览见 `docs/SPEC.md`「功能」章节；当前状态与下一步见 `HANDOFF.md`。
本文件是拆分后的精简候选版，原 1.0 MB `README.md` 保持不动，确认后再替换。
