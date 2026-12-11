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

export function buildWeeklyReport(plan, today) {
  const meta = plan?.meta || {};
  const tasks = plan?.wbs || [];
  const statusDate = meta.dataDate || today;
  const calendar = plan?.calendar || {};
  const health = projectHealth(tasks, statusDate, calendar);
  const baseline = latestBaseline(plan);
  const delayed = leafTasks(tasks).filter((task) => taskHealth(task, statusDate, calendar).delayed);
  const slipped = baseline
    ? tasks.flatMap((task) => {
      const frozen = baseline.tasks.find((row) => row.id === task.id);
      const slip = frozen ? slipDays(task.end, frozen.end) : null;
      return slip > 0 ? [`${task.id} ${task.name}（基線から ${slip} 日遅れ、予測 ${task.forecastEnd || task.end}）`] : [];
    })
    : [];
  const raid = (plan?.raid || []).filter((item) => item.status !== "closed");
  const overdueRaid = raid.filter((item) => isOverdue(item.dueDate, today, item.status));
  const decisions = (plan?.decisions || []).filter((item) => item.status !== "decided");
  const overdueDecisions = decisions.filter((item) => isOverdue(item.dueDate, today, item.status));
  const queues = ticketQueues(plan?.tickets || [], meta.pm || "", today);
  const queueRows = Object.keys(QUEUE_LABELS)
    .filter((key) => (queues[key] || []).length)
    .map((key) => `${QUEUE_LABELS[key]} ${(queues[key] || []).length} 件`);
  const milestones = (plan?.milestones || [])
    .filter((item) => item.date >= statusDate)
    .slice(0, 5)
    .map((item) => `${item.date} ${item.name}`);

  return [
    `# 週次報告 ${today}`,
    "",
    `- プロジェクト: ${meta.projectName || "-"}`,
    `- 基準日: ${statusDate}`,
    `- 期間: ${meta.planStart || "-"} から ${meta.planEnd || "-"}`,
    `- 責任者: ${meta.pm || "-"}`,
    `- 手入力の状態: ${meta.overallStatus || "-"}`,
    `- 算出: ${health.label}（${health.reason}）`,
    `- 基線: ${baseline ? `${baseline.id}（${baseline.frozenAt}）` : "未凍結"}`,
    "",
    ...linesOf("遅延している作業", delayed.map((task) => `${task.id} ${task.name}（終了 ${task.end}、担当 ${task.owner || "未設定"}）`)),
    ...linesOf("基線からのずれ", slipped),
    ...linesOf("期限を過ぎた管理項目", overdueRaid.map((item) => `${item.title}（${daysPast(item.dueDate, today)} 日超過、露出 ${exposureScore(item.impact, item.likelihood) ?? "未評価"}、担当 ${item.owner || "未設定"}）`)),
    ...linesOf("未決の意思決定", decisions.map((item) => {
      const age = isOverdue(item.dueDate, today, item.status) ? `、${daysPast(item.dueDate, today)} 日超過` : "";
      return `${item.question}（決定者 ${item.decider || "未設定"}${age}）`;
    })),
    ...linesOf("期限を過ぎた意思決定", overdueDecisions.map((item) => item.question)),
    ...linesOf("課題キュー", queueRows),
    ...linesOf("次のマイルストーン", milestones),
    "## 次回定例で決めること",
    "",
    overdueDecisions.length || overdueRaid.length
      ? "- 期限を過ぎた項目の扱いを決める"
      : "- 新しい判断事項がなければ、遅延作業の回復日だけ確認する",
    "",
  ].join("\n");
}
