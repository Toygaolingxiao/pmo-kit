/**
 * 編集中の計画から週次報告の本文を作ります。
 */

import { leafTasks, projectHealth, taskHealth } from "./domain/project-control.js";
import { ticketQueues, QUEUE_LABELS } from "./ticket-fsm.js";
import { daysPast, exposureScore, isOverdue, latestBaseline, slipDays } from "./schedule.js";

function linesOf(title, rows) {
  if (!rows.length) return [`## ${title}`, "", "- なし", ""];
  return [`## ${title}`, "", ...rows.map((row) => `- ${row}`), ""];
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function weeklyReportContext(plan, options = {}) {
  if (typeof options === "string") options = { statusDate: options };
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  if (typeof generatedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(generatedAt) || !Number.isFinite(Date.parse(generatedAt)) || !validDate(generatedAt.slice(0, 10))) {
    throw new Error("生成時刻はタイムゾーン付きの日時で指定してください。");
  }
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  let generationDate;
  try {
    if (!timeZone) throw new Error();
    generationDate = dateInZone(new Date(generatedAt), timeZone);
  } catch {
    throw new Error("タイムゾーンは有効な IANA 名で指定してください。");
  }
  const statusDate = options.statusDate ?? plan?.meta?.dataDate ?? generationDate;
  if (!validDate(statusDate)) throw new Error("状態日は有効な日付で指定してください。");
  const periodStart = options.periodStart ?? new Date(Date.parse(`${statusDate}T00:00:00Z`) - 6 * 86400000).toISOString().slice(0, 10);
  const periodEnd = options.periodEnd ?? statusDate;
  if (!validDate(periodStart)) throw new Error("報告期間の開始日は有効な日付で指定してください。");
  if (!validDate(periodEnd)) throw new Error("報告期間の終了日は有効な日付で指定してください。");
  if (periodStart > periodEnd) throw new Error("報告期間の終了日は開始日以降にしてください。");
  return { generatedAt: new Date(generatedAt).toISOString(), timeZone, generationDate, statusDate, periodStart, periodEnd };
}

function mdCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function buildWeeklyReport(plan, options = {}) {
  const { generatedAt, timeZone, generationDate, statusDate, periodStart, periodEnd } = weeklyReportContext(plan, options);
  const meta = plan?.meta || {};
  const tasks = plan?.wbs || [];
  const calendar = plan?.calendar || {};
  const health = projectHealth(tasks, statusDate, calendar);
  const baseline = latestBaseline(plan);
  const delayed = leafTasks(tasks).filter((task) => taskHealth(task, statusDate, calendar).delayed);
  const slipped = baseline
    ? tasks.flatMap((task) => {
      const frozen = baseline.tasks.find((row) => row.id === task.id);
      const slip = frozen ? slipDays(task.end, frozen.end) : null;
      return slip > 0 ? [`${task.id} ${task.name}（基線から ${slip} 日遅れ、計画終了 ${task.end}）`] : [];
    })
    : [];
  const raid = (plan?.raid || []).filter((item) => item.status !== "closed");
  const overdueRaid = raid.filter((item) => isOverdue(item.dueDate, statusDate, item.status));
  const decisions = (plan?.decisions || []).filter((item) => item.status !== "decided");
  const overdueDecisions = decisions.filter((item) => isOverdue(item.dueDate, statusDate, item.status));
  const queues = ticketQueues(plan?.tickets || [], meta.pm || "", statusDate);
  const queueRows = Object.keys(QUEUE_LABELS)
    .filter((key) => (queues[key] || []).length)
    .map((key) => `${QUEUE_LABELS[key]} ${(queues[key] || []).length} 件`);
  const milestones = (plan?.milestones || [])
    .filter((item) => item.date >= statusDate)
    .slice(0, 5)
    .map((item) => `${item.date} ${item.name}`);

  const baselineTime = baseline?.frozenAt || "";
  const hasBaselineZone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(baselineTime) && Number.isFinite(Date.parse(baselineTime));
  const baselineWarning = baseline && (!hasBaselineZone
    ? "基線作成時刻にタイムゾーンがないか不正なため、状態日との前後関係を判定できません。"
    : dateInZone(new Date(baselineTime), timeZone) > statusDate
      ? "基線は状態日より後に作成されています。状態日時点の基線ではありません。"
      : "");
  const leaves = leafTasks(tasks);
  const complete = leaves.filter((task) => task.status === "done" || task.pct === 100).length;
  const raidTable = (plan?.raid || []).filter((item) => item.status === "open" || item.status === "mitigating")
    .map((item) => `| ${mdCell(item.id)} | ${mdCell(item.title)} | ${mdCell(item.impact)} | ${mdCell(item.owner)} | ${mdCell(item.response)} |`);
  return [
    "# 週次報告",
    "",
    `- プロジェクト: ${meta.projectName || "-"}`,
    `- 生成時刻: ${generatedAt}`,
    `- タイムゾーン: ${timeZone}`,
    `- 状態日: ${statusDate}`,
    `- 報告期間: ${periodStart} から ${periodEnd}（両端を含む）`,
    `- プロジェクト計画期間: ${meta.planStart || "-"} から ${meta.planEnd || "-"}`,
    `- 責任者: ${meta.pm || "-"}`,
    `- 手入力の状態: ${meta.overallStatus || "-"}`,
    `- 算出: ${health.label}（${health.reason}）`,
    `- 基線: ${baseline ? baseline.id : "未凍結"}`,
    `- 基線作成時刻: ${baseline ? baselineTime || "不明" : "なし"}`,
    ...(baselineWarning ? [`- 注意: ${baselineWarning}`] : []),
    ...(statusDate < generationDate ? ["- 注意: 過去の状態日でも現在のスナップショットを表示しています。過去の状態は復元できません。"] : []),
    "",
    ...linesOf("遅延している作業", delayed.map((task) => `${task.id} ${task.name}（終了 ${task.end}、担当 ${task.owner || "未設定"}）`)),
    ...linesOf("基線からのずれ", slipped),
    ...linesOf("期限を過ぎた管理項目", overdueRaid.map((item) => `${item.title}（${daysPast(item.dueDate, statusDate)} 日超過、露出 ${exposureScore(item.impact, item.likelihood) ?? "未評価"}、担当 ${item.owner || "未設定"}）`)),
    ...linesOf("未決の意思決定", decisions.map((item) => {
      const age = isOverdue(item.dueDate, statusDate, item.status) ? `、${daysPast(item.dueDate, statusDate)} 日超過` : "";
      return `${item.question}（決定者 ${item.decider || "未設定"}${age}）`;
    })),
    ...linesOf("期限を過ぎた意思決定", overdueDecisions.map((item) => item.question)),
    ...linesOf("課題キュー", queueRows),
    ...linesOf("次のマイルストーン", milestones),
    "## 次回定例で決めること",
    "",
    overdueDecisions.length || overdueRaid.length
      ? "- 期限を過ぎた項目の扱いを決める"
      : delayed.length ? "- 遅延作業の回復日を確認する" : "- 確認が必要な期限超過項目や遅延作業はありません",
    "",
    "## 集計",
    "",
    `末端タスクは完了 ${complete} 件、未完了 ${leaves.length - complete} 件です。`,
    "",
    "## RAID 一覧",
    "",
    "| ID | 内容 | 影響 | 担当 | 対応 |",
    "| :--- | :--- | :--- | :--- | :--- |",
    ...(raidTable.length ? raidTable : ["| — | — | — | — | — |"]),
    "",
  ].join("\n");
}
