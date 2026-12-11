/**
 * 編集中の計画から週次報告の本文を作ります。
 */

import { leafTasks, projectHealth, taskHealth } from "./domain/project-control.js";
import { currentGovernance, CURRENT_GOVERNANCE_DIMENSIONS, progressEvidence, selectManualStatus } from "./domain/traceable-control.js";
import { ticketQueues, QUEUE_LABELS } from "./ticket-fsm.js";
import { daysPast, exposureScore, isOverdue, latestBaseline, slipDays } from "./schedule.js";
import { normalizeMasters, statusRecord } from "./masters.js";
import { REPORT_KIND_LABELS, REPORT_TITLES, naturalMonth, naturalWeek, resolveReportKind, rollingWindow } from "./report-period.js";

function linesOf(title, rows) {
  if (!rows.length) return [`## ${title}`, "", "- なし", ""];
  return [`## ${title}`, "", ...rows.map((row) => `- ${mdText(row)}`), ""];
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validZonedTimestamp(value) {
  if (typeof value !== "string") return false;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i.exec(value);
  if (!match || !validDate(match[1])) return false;
  return Number(match[2]) <= 23 && Number(match[3]) <= 59 && Number(match[4]) <= 59
    && (!match[5] || Number(match[6]) <= 23 && Number(match[7]) <= 59)
    && Number.isFinite(Date.parse(value));
}

function dateInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function weeklyReportContext(plan, options = {}) {
  if (typeof options === "string") options = { statusDate: options };
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  if (!validZonedTimestamp(generatedAt)) {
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
  const periodKind = resolveReportKind(options);
  const natural = periodKind === "week" ? naturalWeek(statusDate) : periodKind === "month" ? naturalMonth(statusDate) : null;
  if (natural && (options.periodStart || options.periodEnd)) {
    const start = options.periodStart ?? natural.start;
    const end = options.periodEnd ?? natural.end;
    if (start !== natural.start || end !== natural.end) {
      throw new Error("自然週と自然月の期間は状態日から決まります。開始日と終了日を指定する場合は任意期間を選んでください。");
    }
  }
  const period = natural
    ? natural
    : {
        start: options.periodStart ?? rollingWindow(statusDate).start,
        end: options.periodEnd ?? statusDate,
      };
  if (!validDate(period.start)) throw new Error("報告期間の開始日は有効な日付で指定してください。");
  if (!validDate(period.end)) throw new Error("報告期間の終了日は有効な日付で指定してください。");
  if (period.start > period.end) throw new Error("報告期間の終了日は開始日以降にしてください。");
  return {
    generatedAt: new Date(generatedAt).toISOString(),
    timeZone,
    generationDate,
    statusDate,
    periodKind,
    periodStart: period.start,
    periodEnd: period.end,
  };
}

function mdCell(value) {
  return mdText(value);
}

function mdText(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/[\r\n]+/g, " ").replace(/([\\`*_{}\[\]()#|])/g, "\\$1");
}

export function buildWeeklyReport(plan, options = {}) {
  const { generatedAt, timeZone, generationDate, statusDate, periodKind, periodStart, periodEnd } = weeklyReportContext(plan, options);
  const meta = plan?.meta || {};
  const tasks = plan?.wbs || [];
  const calendar = plan?.calendar || {};
  const health = projectHealth(tasks, statusDate, calendar);
  const governance = currentGovernance(plan || {});
  const manual = selectManualStatus(plan?.manualStatusHistory, meta.overallStatus, statusDate, governance.status);
  const effectiveManualCount = (plan?.manualStatusHistory || [])
    .filter((entry) => entry.effectiveFrom <= statusDate && statusDate <= entry.effectiveUntil).length;
  const manualValidity = { effective: "有効", expired: "期限切れ", upcoming: "開始前", unknown: "判定不能", none: "未記録" };
  const evidence = progressEvidence(tasks, statusDate, calendar);
  const statuses = normalizeMasters(plan).statuses;
  const otherStatusLabels = { planned: "計画済み", open: "未対応", mitigating: "対応中", accepted: "受容", closed: "クローズ" };
  const evidenceRows = evidence.rows.map((row, index) => {
    const source = `${mdText(row.id)} ${mdText(tasks[index]?.name || "")}`;
    if (row.excluded) return `${source}：除外（${row.excluded === "summary" ? "子作業を持つ親作業" : "保留"}）${row.missing.length ? `、不足 ${row.missing.map(mdText).join("、")}` : ""}`;
    const weight = row.weightRule === "effort" ? "計画工数" : "工数 0 または未入力の代替";
    const status = row.input.status;
    const displayStatus = status ? statusRecord(status, statuses)?.label || otherStatusLabels[status] || "未登録の状態" : "未入力";
    return `${source}：期間 ${mdText(row.input.start || "未入力")}～${mdText(row.input.end || "未入力")}、状態 ${mdText(displayStatus)}、入力進捗 ${row.input.pct ?? "未入力"}%、入力工数 ${row.input.effortDays ?? "未入力"}、重み ${row.weight}（${weight}）、計画 ${row.plannedPct ?? "未算出"}%、実績 ${row.actualPct ?? "未算出"}%、重み付き計画 ${row.weightedPlanned ?? "未算出"}、重み付き実績 ${row.weightedActual ?? "未算出"}${row.missing.length ? `、不足 ${row.missing.map(mdText).join("、")}` : ""}`;
  });
  const baseline = latestBaseline(plan);
  const delayed = leafTasks(tasks).filter((task) => taskHealth(task, statusDate, calendar).delayed);
  const baselineComparisons = baseline
    ? tasks.map((task) => {
      const frozen = (baseline.tasks || []).find((row) => row.id === task.id);
      if (!frozen) return `${task.id} ${task.name}（比較不能: 基線に作業がありません）`;
      if (!validDate(task.end || "") || !validDate(frozen.end || "")) {
        return `${task.id} ${task.name}（比較不能: 計画終了日または基線終了日が未入力・不正）`;
      }
      const slip = slipDays(task.end, frozen.end);
      const result = slip > 0 ? `${slip} 日遅れ` : slip < 0 ? `${-slip} 日前倒し` : "差なし";
      return `${task.id} ${task.name}（基線から ${result}、基線終了 ${frozen.end}、計画終了 ${task.end}）`;
    })
    : ["未比較（基線なし）"];
  if (baseline && !tasks.length) baselineComparisons.push("比較対象の作業がありません");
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
  const hasBaselineZone = validZonedTimestamp(baselineTime);
  const baselineWarning = baseline && (!hasBaselineZone
    ? "基線作成時刻にタイムゾーンがないか不正なため、状態日との前後関係を判定できません。"
    : dateInZone(new Date(baselineTime), timeZone) > statusDate
      ? "基線は状態日より後に作成されています。状態日時点の基線とは見なせません。"
      : "");
  let baselineDeclaration = "不明（旧形式または情報不足）";
  if (baseline && validDate(baseline.statusDate || "") && hasBaselineZone && baseline.timeZone) {
    try {
      baselineDeclaration = baseline.statusDate < dateInZone(new Date(baselineTime), baseline.timeZone)
        ? "事後設定" : "事後設定ではない";
    } catch {}
  }
  const leaves = leafTasks(tasks);
  const complete = leaves.filter((task) => task.status === "done" || task.pct === 100).length;
  const raidTable = (plan?.raid || []).filter((item) => item.status === "open" || item.status === "mitigating")
    .map((item) => `| ${mdCell(item.id)} | ${mdCell(item.title)} | ${mdCell(item.impact)} | ${mdCell(item.owner)} | ${mdCell(item.response)} |`);
  return [
    `# ${REPORT_TITLES[periodKind]}`,
    "",
    `- プロジェクト: ${mdText(meta.projectName || "-")}`,
    `- 生成時刻: ${generatedAt}`,
    `- タイムゾーン: ${timeZone}`,
    `- 状態日: ${statusDate}`,
    `- 報告の区切り: ${REPORT_KIND_LABELS[periodKind]}`,
    `- 報告期間: ${periodStart} から ${periodEnd}（両端を含む）`,
    `- プロジェクト計画期間: ${mdText(meta.planStart || "-")} から ${mdText(meta.planEnd || "-")}`,
    `- 責任者: ${mdText(meta.pm || "-")}`,
    `- 手入力の状態: ${manual.entry ? `${manual.status}（状態日: ${manualValidity[manual.validity]}、理由: ${mdText(manual.entry.reason)}、有効期間: ${manual.entry.effectiveFrom} から ${manual.entry.effectiveUntil}、申告者: ${mdText(manual.entry.declaredBy)}、記録日時: ${manual.entry.recordedAt}）` : manual.source === "legacy" ? `${manual.status}（旧値、理由・有効期間・申告者は未記録）` : "未記録"}`,
    ...(effectiveManualCount > 1 ? [`- 注意: 状態日に有効な手入力記録が ${effectiveManualCount} 件重複しています。履歴の末尾に近い記録を表示しています。`] : []),
    ...(manual.entry && manual.validity !== "effective" ? ["- 注意: 状態日に有効な手入力記録はありません。表示した記録は参考情報です。"] : []),
    `- 算出した総合状態: 未判定（方針・次元の適用性・完全性・鮮度が未確認）`,
    `- 旧口径の進捗のみの算出: ${mdText(health.label)}（${mdText(health.reason)}）。総合状態ではありません。`,
    `- 基線: ${mdText(baseline ? baseline.id : "未凍結")}`,
    `- 基線作成時刻: ${mdText(baseline ? baselineTime || "不明" : "なし")}`,
    ...(baseline ? [
      `- 基線の状態日: ${mdText(baseline.statusDate || "不明（旧形式）")}`,
      `- 基線の申告者: ${mdText(baseline.author || "不明")}`,
      `- 基線の申告時タイムゾーン: ${mdText(baseline.timeZone || "不明")}`,
      `- 基線の設定: ${baselineDeclaration}`,
      `- 基線の事後設定理由: ${mdText(baseline.retrospectiveReason || "未記録")}`,
      `- 基線の備考: ${mdText(baseline.note || "なし")}`,
    ] : []),
    ...(baselineWarning ? [`- 注意: ${baselineWarning}`] : []),
    ...(statusDate < generationDate ? ["- 注意: 過去の状態日でも現在のスナップショットを表示しています。過去の状態は復元できません。"] : []),
    "- 集計対象: 現在のスナップショットを状態日で評価しています。",
    "- 報告期間内の変化: 履歴がないため確認できません。以下は期間内の出来事の一覧ではありません。",
    "",
    "## 治理状態の根拠",
    "",
    ...CURRENT_GOVERNANCE_DIMENSIONS.map(({ id, label }) => {
      const dimension = governance.dimensions.find((item) => item.id === id);
      return `- ${label}: ${dimension?.status === "RED" ? "RED（既知の担当不明）" : "未判定"}（適用性・完全性・鮮度は未確認）`;
    }),
    ...(governance.knownRisks.length
      ? governance.knownRisks.flatMap((risk) => risk.reasons.map((reason) => `- RED（既知の根拠）: ${mdText(reason)}`))
      : ["- 担当・玉持ち不明の検出: 現在の記録には該当なし（網羅性は未確認）"]),
    "",
    "## 旧口径の進捗の計算根拠",
    "",
    `- 出典: 現在の WBS とカレンダー、状態日 ${statusDate}。ルール ${evidence.ruleVersion}（未確認の参考口径）。`,
    ...evidence.rules.map((rule) => `- ${rule}`),
    `- 土日自動休日: ${calendar.weekendAutoHoliday === false ? "無効" : "有効（未設定時の既定値を含む）"}、登録休日: ${(calendar.holidays || []).map((holiday) => mdText(holiday.date)).join("、") || "登録なし（網羅性は未確認）"}。`,
    `- 重み合計 ${evidence.totalWeight}、計画 ${evidence.plannedPct ?? "未算出"}%、実績 ${evidence.actualPct ?? "未算出"}%。各値は重み付き寄与の合計を重み合計で割り整数に丸めます。`,
    ...(evidence.missing.length ? evidence.missing.map((item) => `- 未確認・不足: ${mdText(item)}`) : []),
    ...(evidenceRows.length ? evidenceRows.map((row) => `- ${row}`) : ["- 作業がなく、進捗は未判定です。"]),
    "",
    ...linesOf("遅延している作業", delayed.map((task) => `${task.id} ${task.name}（終了 ${task.end}、担当 ${task.owner || "未設定"}）`)),
    ...linesOf("現在の計画終了日と基線終了日のずれ（暦日）", baselineComparisons),
    "- 予測終了日と基線終了日の比較: 未算出",
    "",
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
    ...(overdueDecisions.length || overdueRaid.length ? ["- 期限を過ぎた項目の扱いを決める"] : []),
    ...(decisions.length ? ["- 未決の意思決定を確認する"] : []),
    ...(delayed.length ? ["- 遅延作業の回復日を確認する"] : []),
    ...(!overdueDecisions.length && !overdueRaid.length && !decisions.length && !delayed.length
      ? [leaves.length ? "- 確認が必要な期限超過項目や遅延作業はありません" : "- 作業がないため、遅延の有無は確認できません"] : []),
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
