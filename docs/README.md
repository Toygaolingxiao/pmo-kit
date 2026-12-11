# 文档从哪份读起

代码和版本以仓库里的文件为准。产品当前行为与限制以根目录的 README 和变更记录为准；设计稿保留原始背景，未必代表已实现的能力。

## 先看这些

| 文件 | 现在的用途 |
| --- | --- |
| [../README.md](../README.md) | 怎么把工作台跑起来，仓库里有什么 |
| [../schema/project-plan.schema.md](../schema/project-plan.schema.md) | `project-plan.json` 真正读写的字段 |
| [01-versioning.md](01-versioning.md) | 产品版本怎么升。正本是根目录的 `VERSION` |
| [10-changelog.md](10-changelog.md) | 已经发过的变更 |
| [design/pmo-kit-2.0.0-review-brief.md](design/pmo-kit-2.0.0-review-brief.md) | 2.0.0 审查快照，含功能、架构和已知风险；不是实时状态 |
| [design/2026-12-11-external-review-and-remediation.md](design/2026-12-11-external-review-and-remediation.md) | 外部周报评审记录、代码核查及分阶段改修方案 |
| [design/2026-12-11-full-remediation-plan.md](design/2026-12-11-full-remediation-plan.md) | 经确认的完整实施计划、依赖、兼容性及验收标准 |
| [design/native-excel-fidelity.md](design/native-excel-fidelity.md) | 原生 Excel 往返的现状、保真范围及限制 |
| [design/pmo-kit-rebuild-proposal.md](design/pmo-kit-rebuild-proposal.md) | 重构背景及待重新确认的历史方案 |

## 设计稿，还有效，但不是操作说明

| 文件 | 留下的原因 |
| --- | --- |
| [design/pmo-kit-product-blueprint.md](design/pmo-kit-product-blueprint.md) | 这个工具想回答的五个管理问题。组合视图、收益管理还没做 |
| [design/data-layer-architecture.md](design/data-layer-architecture.md) | 画面只通过 repository 读写。现在是 localStorage，还没上 SQLite |
| [design/architecture-decision-wbs-web.md](design/architecture-decision-wbs-web.md) | 网格如果撑不住，再考虑只换表格。现在不换 React |
| [design/wbs-feature-design.md](design/wbs-feature-design.md) | WBS 编辑能力的设计，对照实现时用 |
| [design/wbs-excel-source-analysis.md](design/wbs-excel-source-analysis.md) | 原始 Excel 模板的分析，不是当前画面的说明书 |
| [design/web-wbs-prototype.md](design/web-wbs-prototype.md) | 早期信息架构。工作台已经能编辑，预览方式以 README 为准 |

## 不要再当成现行规格

[VERSIONING_AND_TITLE_SPEC.md](VERSIONING_AND_TITLE_SPEC.md) 是从另一个产品借来的标题草稿。现行规则在 `01-versioning.md`。画面署名是 `A TAKAE PRODUCTION`。顶栏版本读 `VERSION`，不读 `meta.baseline`。

根目录的 [../wbs.md](../wbs.md) 只保留工作顺序，不再重复设计正文。
