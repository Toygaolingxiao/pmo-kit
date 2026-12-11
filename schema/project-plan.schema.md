# project-plan.json

浏览器和命令行读的是同一份结构。入口是 `prepareProjectPlan`：没有 `schemaVersion` 的旧文件先补上可以空着的数组，再校验。校验失败时，错误里带字段路径，例如 `wbs[0].end`。正在打开的计划不会被这份失败的文件替换。

当前 `schemaVersion` 是 **1**。比 1 新的文件先不要打开，等工具自己升级。

## 根上的字段

| 路径 | 必填 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 写入后有 | 现在是 `1`。旧文件没有这个字段时，打开过程会补上 |
| `meta.projectName` | ✓ | 项目名称 |
| `meta.planStart` / `planEnd` / `dataDate` | ✓ | `YYYY-MM-DD`。结束日不能早于开始日 |
| `meta.projectCode` / `pm` / `baseline` / `overallStatus` |  | `baseline` 是这份计划自己的基线名。`overallStatus` 用 `GREEN` / `AMBER` / `RED` |
| `calendar` |  | 周末是否当休日、`holidays[]`（`date`，以及 `name`）、`regularMeetings[]` |
| `milestones[]` | 数组要在 | `id`、`name`、`date`、`status`、`exitCriteria` |
| `sprints[]` / `roles[]` / `raci[]` | 数组要在 | 可以是空数组 |
| `wbs[]` | ✓ | 见下 |
| `raid[]` | 数组要在 | `id`、`type`、`title`、`impact`、`likelihood`、`owner`、`response`、`status`，以及可选的 `dueDate`、`wbsId` |
| `decisions[]` | 可缺，迁移时补成 `[]` | 论点、选项、建议、决定者、期限、`wbsId`、`status`（`open` / `decided`） |
| `baselines[]` | 可缺，迁移时补成 `[]` | 冻结时的开始日和结束日。不覆盖当前日程 |
| `tickets[]` | 可缺，迁移时补成 `[]` | 课题。状态是 `todo` / `in_progress` / `resolved` / `closed` / `cancelled` |
| `masters` |  | `people[]` 是名字和所属。`statuses[]` 是 id、显示名、颜色、含义 |
| `changeLog[]` | 可缺，迁移时补成 `[]` | 日期、作者、说明 |

## wbs[]

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` / `name` | ✓ | 编号和作业名 |
| `level` | ✓ | 1 起的正整数。树的父子还看数组顺序和这个层级 |
| `type` | ✓ | 例如 `phase`、`task` |
| `status` | ✓ | 内置是 `todo` / `in_progress` / `done` / `deferred`。マスタ里还可以有别的 id，含义用 `masters.statuses` |
| `pct` | ✓ | 0–100 |
| `owner` |  | 担当者的名字，可以空 |
| `start` / `end` | ✓ | `YYYY-MM-DD`，结束日不能早于开始日 |
| `effortDays` | ✓ | 0 以上 |
| `dependsOn` |  | 前置作业 id。没有就当空数组 |
| `relations` |  | `{ predecessorId, type: FS\|SS\|FF\|SF, lagDays }` |
| `deliverable` |  | 成果物，可以空 |
| `acceptance` / `evidence` |  | 有受入条件且证据为空时，不能把作业改成完了 |
| `forecastEnd` |  | 预测结束日，和计划结束日分开 |
| `actualStart` / `actualEnd` / `actualEffort` |  | 实绩。写了就必须是合法日期或数字 |
| `sprint` / `checklistRef` / `nameJa` |  | 没有 `sprint` 时，校验会补 `SP-1` |

改完 JSON 后：

```bash
npm run render -- --in path/to/project-plan.json --out path/to/out
```
