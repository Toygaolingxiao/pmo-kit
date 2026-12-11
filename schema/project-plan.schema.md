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
| `manualStatusHistory[]` |  | 人工状态记录；每项包含 `status`、`reason`、`effectiveFrom`、`effectiveUntil`、`declaredBy`、`recordedAt`，详见下文 |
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

## 人工状态记录

`status` 为 `GREEN`、`AMBER` 或 `RED`；`reason` 和 `declaredBy` 不能为空。`effectiveFrom` 与 `effectiveUntil` 为 `YYYY-MM-DD`，两端均含，结束日不能早于开始日。`recordedAt` 为包含时区偏移或 `Z` 的日期时间。记录中的申告人只是本地声明，并非认证身份。

报告按状态日选择有效记录；旧数据没有历史记录时，`meta.overallStatus` 作为有效性未知的旧值显示，不会自动变成带理由的记录。人工状态不改写计算状态，也不能据此推断历史计划数据已被重建。原生 Excel 通过隐藏的 `PlanJson` 保留这些记录；早期版本可能不认识新字段，交换前应保留原始 JSON 备份。

## 基線の記録

新しい基線は `id`、実際の UTC 作成時刻 `frozenAt`、申告者 `author`、基線の `statusDate`、作成時の IANA `timeZone`、`retrospectiveReason`、`note` と凍結した `tasks[]` を持ちます。申告者は認証済みの本人を意味しません。作成時刻を申告時のタイムゾーンに変換した日より `statusDate` が前の場合、事後設定理由は空白にできません。基線は現在の計画の写しであり、過去の計画を復元しません。

旧形式は状態日や理由がなくても読み込め、事後設定かどうかは不明として扱います。報告の状態日と作成時刻の前後関係は、基線自身の事後設定判定とは別です。ネイティブ Excel ではこれらの追加項目を非表示の `PlanJson` に保持します。基線表には表示されないため、表から新規作成・編集する場合は元 JSON の保管と取込後の確認が必要です。基線凍結時は保存前データをブラウザ内にバックアップし、取消・やり直し履歴を消去します。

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
