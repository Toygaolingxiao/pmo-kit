import { leafTasks, taskHealth, type ControlTask, type ProjectCalendar, type ProjectStatus } from "./project-control.ts";
import type { ProjectPlan, Ticket } from "./project-plan.ts";

type KnownStatus = Exclude<ProjectStatus, "UNKNOWN">;
type RelationInput = Pick<Partial<ProjectPlan["wbs"][number]>, "dependsOn" | "relations">;
export type EvidenceTask = ControlTask & RelationInput;

export type ProgressRow = {
  id: string;
  input: EvidenceTask;
  excluded: "summary" | "deferred" | null;
  weight: number | null;
  weightRule: "effort" | "fallback" | null;
  plannedPct: number | null;
  actualPct: number | null;
  weightedPlanned: number | null;
  weightedActual: number | null;
  missing: string[];
};

export type ProgressEvidence = {
  ruleVersion: "project-health-v1";
  policy: { confirmation: "confirmed" | "unconfirmed"; version: string };
  rules: string[];
  dataDate: string;
  calendar: ProjectCalendar;
  rows: ProgressRow[];
  missing: string[];
  totalWeight: number;
  plannedPct: number | null;
  actualPct: number | null;
  legacyStatus: ProjectStatus;
  status: ProjectStatus;
  knownRisks: Array<{ id: string; status: "RED" | "AMBER"; reason: string }>;
  candidateRisks: Array<{ id: string; status: "RED" | "AMBER"; reason: string }>;
};

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * 既存の projectHealth と同じ末端・保留除外・重み・丸めを用いる。
 * 不足がある場合は参考値を残しつつ、判定を未判定にする。
 */
export function progressEvidence(
  tasks: readonly EvidenceTask[],
  dataDate: string,
  calendar: ProjectCalendar = {},
  policy: { confirmation: "confirmed" | "unconfirmed"; version: string } = { confirmation: "unconfirmed", version: "" },
): ProgressEvidence {
  const missing: string[] = [];
  if (policy.confirmation !== "confirmed" || policy.version !== "project-health-v1") missing.push("進捗判定方針 project-health-v1 が未確認です");
  if (!validDate(dataDate)) missing.push("基準日が不正です");
  if ((calendar.holidays ?? []).some((holiday) => !validDate(holiday.date))) missing.push("休日の日付が不正です");
  const ids = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) duplicateIds.add(task.id);
    ids.add(task.id);
  }
  if (duplicateIds.size) missing.push(`作業 ID が重複しています: ${[...duplicateIds].join("、")}`);
  const leaves = new Set(leafTasks([...tasks]));
  const risks: ProgressEvidence["knownRisks"] = [];
  const rows = tasks.map((task): ProgressRow => {
    const rowMissing: string[] = [];
    if (!task.id.trim()) rowMissing.push("作業 ID がありません");
    const excluded = !leaves.has(task) ? "summary" : task.status === "deferred" ? "deferred" : null;
    for (const id of [...(task.dependsOn ?? []), ...(task.relations ?? []).map((relation) => relation.predecessorId)]) {
      if (!ids.has(id)) rowMissing.push(`依存先 ${id} がありません`);
    }
    if (excluded) return { id: task.id, input: structuredClone(task), excluded, weight: null, weightRule: null, plannedPct: null, actualPct: null, weightedPlanned: null, weightedActual: null, missing: rowMissing };
    if (task.pct === undefined) rowMissing.push("進捗率がありません（既存ルールでは 0%）");
    if (task.effortDays === undefined) rowMissing.push("工数がありません（既存ルールでは重み 1）");
    if (!task.start || !validDate(task.start)) rowMissing.push("開始日がないか不正です");
    if (!task.end || !validDate(task.end)) rowMissing.push("終了日がないか不正です");
    if (!task.status) rowMissing.push("状態がありません");
    if (task.start && task.end && validDate(task.start) && validDate(task.end) && task.end < task.start) rowMissing.push("終了日が開始日より前です");
    const validNumbers = (task.pct === undefined || Number.isFinite(task.pct) && task.pct >= 0 && task.pct <= 100)
      && (task.effortDays === undefined || Number.isFinite(task.effortDays) && task.effortDays >= 0);
    if (!validNumbers) rowMissing.push("進捗率または工数が不正です");
    const weightRule = typeof task.effortDays === "number" && task.effortDays > 0 && Number.isFinite(task.effortDays) ? "effort" : "fallback";
    const weight = weightRule === "effort" ? task.effortDays! : 1;
    const validDates = (!task.start || validDate(task.start)) && (!task.end || validDate(task.end))
      && (!task.start || !task.end || task.start <= task.end);
    const health = validNumbers && validDates && validDate(dataDate) && !missing.some((item) => item.startsWith("休日"))
      ? taskHealth(task, dataDate, calendar) : null;
    if (health?.delayed && task.pct !== undefined && task.start && task.end && task.status) risks.push({ id: task.id, status: health.variancePct <= -20 ? "RED" : "AMBER", reason: health.reason });
    return {
      id: task.id, input: structuredClone(task), excluded, weight, weightRule,
      plannedPct: health?.plannedPct ?? null, actualPct: health?.actualPct ?? null,
      weightedPlanned: health ? weight * health.plannedPct : null,
      weightedActual: health ? weight * health.actualPct : null, missing: rowMissing,
    };
  });
  for (const row of rows) for (const issue of row.missing) missing.push(`${row.id || "（ID なし）"}: ${issue}`);
  const eligible = rows.filter((row) => row.excluded === null);
  if (!eligible.length) missing.push("判定対象の末端タスクがありません");
  const calculable = eligible.length > 0 && eligible.every((row) => row.actualPct !== null && row.plannedPct !== null);
  const totalWeight = eligible.reduce((sum, row) => sum + (row.weight ?? 0), 0);
  const plannedPct = calculable ? Math.round(eligible.reduce((sum, row) => sum + row.weightedPlanned!, 0) / totalWeight) : null;
  const actualPct = calculable ? Math.round(eligible.reduce((sum, row) => sum + row.weightedActual!, 0) / totalWeight) : null;
  const legacyRows = eligible.map((row) => {
    if (row.actualPct === null || row.plannedPct === null) return null;
    return taskHealth(row.input, dataDate, calendar);
  });
  const legacyStatus = !calculable ? "UNKNOWN" : legacyRows.some((row) => row?.delayed && row.variancePct <= -20)
    ? "RED" : legacyRows.some((row) => row?.delayed) ? "AMBER" : "GREEN";
  const confirmed = policy.confirmation === "confirmed" && policy.version === "project-health-v1";
  const knownRisks = confirmed ? risks : [];
  const candidateRisks = confirmed ? [] : risks;
  const status = missing.length ? "UNKNOWN" : knownRisks.some((risk) => risk.status === "RED") ? "RED" : knownRisks.length ? "AMBER" : "GREEN";
  return {
    ruleVersion: "project-health-v1", policy: { ...policy },
    rules: ["ID のドット区切りで親を除外し、保留の末端を除外", "正の工数を重みとし、0 以下または未入力は重み 1", "休日を除く計画消化と手入力進捗の加重平均を整数に丸める", "遅延差 -20pt 以下は RED、それ以外の遅延は AMBER", "参考値は出来高（EV）ではない"],
    dataDate, calendar: structuredClone(calendar), rows, missing, totalWeight, plannedPct, actualPct, legacyStatus, status, knownRisks, candidateRisks,
  };
}

export type GovernanceDimension = {
  id: string;
  applicability: "applicable" | "not_applicable" | "unknown";
  completeness: "complete" | "incomplete" | "unknown";
  freshness: "current" | "stale" | "unknown";
  population: "present" | "confirmed_empty" | "unconfirmed_empty" | "unknown";
  status: ProjectStatus;
  reasons: readonly string[];
};

export type GovernancePolicy = {
  confirmation: "confirmed" | "unconfirmed";
  version: string;
  requiredDimensions: readonly string[];
};

export type GovernanceResult = {
  status: ProjectStatus;
  policy: GovernancePolicy;
  dimensions: GovernanceDimension[];
  missing: string[];
  knownRisks: Array<{ id: string; status: "RED" | "AMBER"; reasons: string[] }>;
};

export function aggregateGovernance(dimensions: readonly GovernanceDimension[], policy: GovernancePolicy): GovernanceResult {
  const missing: string[] = [];
  if (policy.confirmation !== "confirmed" || !policy.version.trim()) missing.push("集約方針またはその版が未確認です");
  if (!policy.requiredDimensions.length) missing.push("必須次元が未確認です");
  const byId = new Map<string, GovernanceDimension>();
  for (const dimension of dimensions) {
    if (!dimension.id.trim() || byId.has(dimension.id)) missing.push(`次元 ID が空または重複しています: ${dimension.id}`);
    byId.set(dimension.id, dimension);
  }
  for (const id of policy.requiredDimensions) {
    const dimension = byId.get(id);
    if (!dimension) missing.push(`必須次元 ${id} がありません`);
    else if (dimension.applicability === "unknown") missing.push(`必須次元 ${id} の適用性が未確認です`);
  }
  const applicable = dimensions.filter((dimension) => dimension.applicability === "applicable");
  if (!applicable.length) missing.push("判定可能な適用次元がありません");
  for (const dimension of dimensions) {
    if (dimension.applicability === "unknown") missing.push(`${dimension.id}: 適用性が未確認です`);
    if (dimension.applicability !== "applicable") continue;
    if (dimension.status === "UNKNOWN") missing.push(`${dimension.id}: 状態が未判定です`);
    if (dimension.completeness !== "complete") missing.push(`${dimension.id}: データの完全性が未確認です`);
    if (dimension.freshness !== "current") missing.push(`${dimension.id}: データの鮮度が未確認または期限切れです`);
    if (dimension.population === "unconfirmed_empty" || dimension.population === "unknown") missing.push(`${dimension.id}: 対象の有無が未確認です`);
  }
  const knownRisks = dimensions.flatMap((dimension) =>
    dimension.applicability !== "not_applicable" && (dimension.status === "RED" || dimension.status === "AMBER")
      ? [{ id: dimension.id, status: dimension.status, reasons: [...dimension.reasons] }] : []);
  const status = missing.length ? "UNKNOWN" : knownRisks.some((risk) => risk.status === "RED") ? "RED" : knownRisks.length ? "AMBER" : "GREEN";
  return {
    status, policy: { ...policy, requiredDimensions: [...policy.requiredDimensions] },
    dimensions: dimensions.map((dimension) => ({ ...dimension, reasons: [...dimension.reasons] })), missing, knownRisks,
  };
}

type OwnerTicket = Pick<Ticket, "id" | "status" | "assignee" | "ballUnknown">;
type OwnerRaid = Pick<ProjectPlan["raid"][number], "id" | "status" | "owner">;

export function findUnknownOwners(tickets: readonly OwnerTicket[], raid: readonly OwnerRaid[]): Array<{ source: "ticket" | "raid"; id: string; reason: string; status: "RED" }> {
  return [
    ...tickets.filter((ticket) => ticket.status !== "closed" && ticket.status !== "cancelled" && (ticket.ballUnknown || !ticket.assignee.trim()))
      .map((ticket) => ({ source: "ticket" as const, id: ticket.id, reason: ticket.ballUnknown ? "未完了の課題の玉持ちが不明です" : "未完了の課題の担当者が不明です", status: "RED" as const })),
    ...raid.filter((item) => item.status !== "closed" && item.status !== "done" && !item.owner.trim())
      .map((item) => ({ source: "raid" as const, id: item.id, reason: "未完了の RAID の担当が不明です", status: "RED" as const })),
  ];
}

export function ownerGovernanceDimension(
  tickets: readonly OwnerTicket[],
  raid: readonly OwnerRaid[],
  evidence: Pick<GovernanceDimension, "applicability" | "completeness" | "freshness" | "population">,
): GovernanceDimension {
  const risks = findUnknownOwners(tickets, raid);
  return {
    id: "issues", ...evidence, status: risks.length ? "RED" : "UNKNOWN",
    reasons: risks.length ? risks.map((risk) => `${risk.source} ${risk.id}: ${risk.reason}`) : ["担当不明以外の課題判定方針は未確認です"],
  };
}

export const CURRENT_GOVERNANCE_DIMENSIONS = [
  { id: "progress", label: "進捗" },
  { id: "decisions", label: "意思決定" },
  { id: "issues", label: "課題・RAID" },
  { id: "scope_change", label: "範囲・変更" },
  { id: "data_quality", label: "データ品質" },
] as const;

export function currentGovernance(plan: {
  tickets?: readonly Partial<OwnerTicket>[];
  raid?: readonly Partial<OwnerRaid>[];
}): GovernanceResult {
  const tickets = (plan.tickets ?? [])
    .filter((ticket): ticket is Partial<OwnerTicket> & { status: Ticket["status"] } =>
      ticket.status === "todo" || ticket.status === "in_progress" || ticket.status === "resolved" || ticket.status === "closed" || ticket.status === "cancelled")
    .map((ticket) => ({ id: ticket.id || "（ID 未設定）", status: ticket.status, assignee: ticket.assignee ?? "", ballUnknown: ticket.ballUnknown === true }));
  const raid = (plan.raid ?? [])
    .filter((item): item is Partial<OwnerRaid> & { status: OwnerRaid["status"] } => Boolean(item.status))
    .map((item) => ({ id: item.id || "（ID 未設定）", status: item.status, owner: item.owner ?? "" }));
  const risks = findUnknownOwners(tickets, raid);
  const dimensions: GovernanceDimension[] = CURRENT_GOVERNANCE_DIMENSIONS.map(({ id }) => ({
    id,
    applicability: "unknown",
    completeness: "unknown",
    freshness: "unknown",
    population: id !== "issues" ? "unknown"
      : (plan.tickets?.length || plan.raid?.length) ? "present"
      : plan.tickets && plan.raid ? "unconfirmed_empty" : "unknown",
    status: id === "issues" && risks.length ? "RED" : "UNKNOWN",
    reasons: id === "issues" && risks.length
      ? risks.map((risk) => `${risk.source === "ticket" ? "課題" : "RAID"} ${risk.id}: ${risk.reason}`)
      : ["適用性・完全性・鮮度と判定方針は未確認です"],
  }));
  return aggregateGovernance(dimensions, {
    confirmation: "unconfirmed", version: "", requiredDimensions: CURRENT_GOVERNANCE_DIMENSIONS.map(({ id }) => id),
  });
}

export type ManualStatus = {
  status: KnownStatus;
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string;
  declaredBy: string;
  recordedAt: string;
};

export function assessManualStatus(computed: ProjectStatus, manual: ManualStatus, asOf: string): {
  computed: ProjectStatus; manual: ManualStatus; valid: boolean; effective: boolean; conflict: boolean; errors: string[];
} {
  const errors: string[] = [];
  if (!["GREEN", "AMBER", "RED"].includes(manual.status)) errors.push("人工状態が不正です");
  if (!manual.reason.trim()) errors.push("人工状態の理由を入力してください");
  if (!manual.declaredBy.trim()) errors.push("申告者を入力してください");
  if (!validDate(asOf)) errors.push("基準日が不正です");
  if (!validDate(manual.effectiveFrom) || !validDate(manual.effectiveUntil)) errors.push("有効期間の日付が不正です");
  else if (manual.effectiveFrom > manual.effectiveUntil) errors.push("有効期間の終了日が開始日より前です");
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(manual.recordedAt)
      || !validDate(manual.recordedAt.slice(0, 10)) || !Number.isFinite(Date.parse(manual.recordedAt))) errors.push("記録日時はタイムゾーン付きで入力してください");
  const valid = errors.length === 0;
  const effective = valid && manual.effectiveFrom <= asOf && asOf <= manual.effectiveUntil;
  return { computed, manual: { ...manual }, valid, effective, conflict: effective && computed !== "UNKNOWN" && computed !== manual.status, errors };
}

export type SelectedManualStatus = {
  source: "history" | "legacy" | "none";
  status: KnownStatus | null;
  validity: "effective" | "expired" | "upcoming" | "unknown" | "none";
  entry: ManualStatus | null;
  conflict: boolean;
};

export function selectManualStatus(
  history: readonly ManualStatus[] | undefined,
  legacy: string | string[] | undefined,
  asOf: string,
  computed: ProjectStatus,
): SelectedManualStatus {
  if (!validDate(asOf)) throw new Error("状態日が不正です");
  const entries = history ?? [];
  const effective = [...entries].reverse().find((entry) => entry.effectiveFrom <= asOf && asOf <= entry.effectiveUntil);
  const expired = entries.filter((entry) => entry.effectiveUntil < asOf)
    .reduce<ManualStatus | undefined>((best, entry) => !best || entry.effectiveUntil >= best.effectiveUntil ? entry : best, undefined);
  const upcoming = entries.filter((entry) => entry.effectiveFrom > asOf)
    .reduce<ManualStatus | undefined>((best, entry) => !best || entry.effectiveFrom <= best.effectiveFrom ? entry : best, undefined);
  const entry = effective ?? expired ?? upcoming;
  if (entry) {
    const assessment = assessManualStatus(computed, entry, asOf);
    return {
      source: "history", status: entry.status,
      validity: !assessment.valid ? "unknown" : assessment.effective ? "effective" : entry.effectiveUntil < asOf ? "expired" : "upcoming",
      entry: { ...entry }, conflict: assessment.conflict,
    };
  }
  if (legacy === "GREEN" || legacy === "AMBER" || legacy === "RED") {
    return { source: "legacy", status: legacy, validity: "unknown", entry: null, conflict: false };
  }
  return { source: "none", status: null, validity: "none", entry: null, conflict: false };
}
