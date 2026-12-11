import assert from "node:assert/strict";
import test from "node:test";
import { projectHealth, type ControlTask } from "./project-control.ts";
import {
  aggregateGovernance, assessManualStatus, currentGovernance, findUnknownOwners, ownerGovernanceDimension, progressEvidence, selectManualStatus,
  type GovernanceDimension, type GovernancePolicy, type ManualStatus,
} from "./traceable-control.ts";

const task: ControlTask = { id: "1", status: "in_progress", start: "2026-09-14", end: "2026-09-18", pct: 40, effortDays: 5 };
const calendar = { weekendAutoHoliday: true, holidays: [{ date: "2026-09-16", name: "休日" }] };
const progressPolicy = { confirmation: "confirmed" as const, version: "project-health-v1" };
const green: GovernanceDimension = {
  id: "progress", applicability: "applicable", completeness: "complete", freshness: "current",
  population: "present", status: "GREEN", reasons: [],
};
const policy: GovernancePolicy = { confirmation: "confirmed", version: "v1", requiredDimensions: ["progress", "issues"] };
const manual: ManualStatus = {
  status: "GREEN", reason: "対策済みと判断", effectiveFrom: "2026-12-01", effectiveUntil: "2026-12-11",
  declaredBy: "担当者の申告", recordedAt: "2026-12-01T10:00:00+09:00",
};

test("進捗根拠は既存計算と一致し、親・保留・重み・寄与を示す", () => {
  const tasks = [
    { ...task, id: "1", pct: 90 },
    { ...task, id: "1.1", pct: 100, effortDays: 2 },
    { ...task, id: "1.2", pct: 0, effortDays: 0 },
    { ...task, id: "2", status: "deferred", pct: 10 },
  ];
  const result = progressEvidence(tasks, "2026-09-16", calendar, progressPolicy);
  const original = projectHealth(tasks, "2026-09-16", calendar);
  assert.equal(result.ruleVersion, "project-health-v1");
  assert.equal(result.actualPct, 67);
  assert.equal(result.actualPct, original.actualPct);
  assert.equal(result.plannedPct, original.plannedPct);
  assert.equal(result.status, original.status);
  assert.equal(result.totalWeight, 3);
  assert.deepEqual(result.rows.map((row) => row.excluded), ["summary", null, null, "deferred"]);
  assert.equal(result.rows[1].weightedActual, 200);
  assert.equal(result.rows[2].weight, 1);
  assert.equal(result.rows[2].weightRule, "fallback");
  assert.equal(result.rows[1].plannedPct, 100);
  assert.equal(result.rows[1].weightedPlanned, 200);
  assert.equal(result.rows[2].plannedPct, 50);
  assert.equal(result.missing.length, 0);
});

test("進捗の不足と既知の赤を併記し、参照切れや未入力を隠さない", () => {
  const result = progressEvidence([
    { ...task, id: "1", pct: 0, dependsOn: ["404"] },
    { ...task, id: "2", pct: undefined, effortDays: undefined, end: "" },
  ], "2026-09-17", calendar, progressPolicy);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.knownRisks[0].status, "RED");
  assert.ok(result.missing.some((value) => value.includes("依存先 404")));
  assert.ok(result.missing.some((value) => value.includes("進捗率")));
  assert.ok(result.missing.some((value) => value.includes("工数")));
  assert.ok(result.missing.some((value) => value.includes("終了日")));
  assert.equal(result.rows[1].weight, 1);
  assert.notEqual(result.actualPct, null);
});

test("空、保留のみ、不正な日付・数値・重複 ID は未判定となる", () => {
  assert.equal(progressEvidence([], "2026-09-16").status, "UNKNOWN");
  assert.equal(progressEvidence([{ ...task, status: "deferred" }], "2026-09-16").status, "UNKNOWN");
  const result = progressEvidence([{ ...task, pct: NaN }, { ...task, start: "2026-02-30" }], "2026-09-16");
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.actualPct, null);
  assert.ok(result.missing.some((item) => item.includes("重複")));
  assert.ok(result.missing.some((item) => item.includes("進捗率または工数")));
  assert.ok(result.missing.some((item) => item.includes("開始日")));
  assert.equal(progressEvidence([task], "2026-02-30").plannedPct, null);
  assert.equal(progressEvidence([task], "2026-09-16", { holidays: [{ date: "不正" }] }).status, "UNKNOWN");
});

test("既存進捗判定は参考として残すが、方針未確認では全緑でも未判定となる", () => {
  const result = progressEvidence([{ ...task, pct: 100 }], "2026-09-16", calendar);
  assert.equal(result.legacyStatus, "GREEN");
  assert.equal(result.status, "UNKNOWN");
  assert.ok(result.missing.some((value) => value.includes("方針")));
  assert.equal(progressEvidence([{ ...task, pct: 100 }], "2026-09-16", calendar, progressPolicy).status, "GREEN");
  const delayed = progressEvidence([{ ...task, pct: 0 }], "2026-09-17", calendar);
  assert.equal(delayed.status, "UNKNOWN");
  assert.equal(delayed.legacyStatus, "RED");
  assert.equal(delayed.knownRisks.length, 0);
  assert.equal(delayed.candidateRisks[0].status, "RED");
});

test("根拠は入力のスナップショットを保持し元データを変更しない", () => {
  const tasks = [{ ...task, dependsOn: ["2"] }, { ...task, id: "2", dependsOn: [] }];
  const input = structuredClone(tasks);
  const sourceCalendar = structuredClone(calendar);
  const result = progressEvidence(tasks, "2026-09-16", sourceCalendar, progressPolicy);
  assert.deepEqual(tasks, input);
  tasks[0].dependsOn.push("3");
  sourceCalendar.holidays[0].name = "変更";
  assert.deepEqual(result.rows[0].input.dependsOn, ["2"]);
  assert.equal(result.calendar.holidays![0].name, "休日");
});

test("確認済み方針の全適用次元は worst-of、確認済み空は未確認空と異なる", () => {
  const issues: GovernanceDimension = { ...green, id: "issues", population: "confirmed_empty" };
  assert.equal(aggregateGovernance([green, issues], policy).status, "GREEN");
  assert.equal(aggregateGovernance([green, { ...issues, status: "AMBER" }], policy).status, "AMBER");
  assert.equal(aggregateGovernance([green, { ...issues, status: "RED" }], policy).status, "RED");
  const empty = aggregateGovernance([green, { ...issues, population: "unconfirmed_empty" }], policy);
  assert.equal(empty.status, "UNKNOWN");
  assert.ok(empty.missing.some((item) => item.includes("対象の有無")));
  assert.equal(aggregateGovernance([green, { ...issues, status: "UNKNOWN" }], policy).status, "UNKNOWN");
});

test("次元欠落、鮮度、適用性、未確認方針はいずれも緑にせず既知の警告を保持する", () => {
  const red: GovernanceDimension = { ...green, status: "RED", reasons: ["遅延"] };
  const result = aggregateGovernance([red], policy);
  assert.equal(result.status, "UNKNOWN");
  assert.deepEqual(result.knownRisks, [{ id: "progress", status: "RED", reasons: ["遅延"] }]);
  const issues: GovernanceDimension = { ...green, id: "issues" };
  for (const dimension of [
    { ...issues, freshness: "stale" as const },
    { ...issues, completeness: "incomplete" as const },
    { ...issues, applicability: "unknown" as const },
    { ...issues, population: "unknown" as const },
  ]) assert.equal(aggregateGovernance([green, dimension], policy).status, "UNKNOWN");
  assert.equal(aggregateGovernance([green, issues], { ...policy, confirmation: "unconfirmed" }).status, "UNKNOWN");
  assert.equal(aggregateGovernance([green, issues], { ...policy, version: "" }).status, "UNKNOWN");
  assert.equal(aggregateGovernance([], { ...policy, requiredDimensions: [] }).status, "UNKNOWN");
  assert.equal(aggregateGovernance([green, green, issues], policy).status, "UNKNOWN");
  assert.equal(aggregateGovernance([green, { ...issues, applicability: "not_applicable" }], policy).status, "GREEN");
});

test("課題の解決済みは終端ではなく、玉持ち不明を担当者名より優先する", () => {
  const result = findUnknownOwners([
    { id: "T1", status: "todo", assignee: "起票者", ballUnknown: true },
    { id: "T2", status: "resolved", assignee: "", ballUnknown: false },
    { id: "T3", status: "closed", assignee: "", ballUnknown: true },
    { id: "T4", status: "cancelled", assignee: "", ballUnknown: true },
    { id: "T5", status: "in_progress", assignee: "担当者", ballUnknown: false },
  ], [
    { id: "R1", status: "open", owner: "  " },
    { id: "R2", status: "closed", owner: "" },
    { id: "R3", status: "done", owner: "" },
  ]);
  assert.deepEqual(result.map((item) => [item.source, item.id, item.status]), [
    ["ticket", "T1", "RED"], ["ticket", "T2", "RED"], ["raid", "R1", "RED"],
  ]);
  const evidence = { applicability: "applicable" as const, completeness: "incomplete" as const, freshness: "unknown" as const, population: "present" as const };
  const dimension = ownerGovernanceDimension([{ id: "T1", status: "todo", assignee: "起票者", ballUnknown: true }], [], evidence);
  const aggregate = aggregateGovernance([green, dimension], policy);
  assert.equal(aggregate.status, "UNKNOWN");
  assert.equal(aggregate.knownRisks[0].status, "RED");
  assert.equal(ownerGovernanceDimension([], [], evidence).status, "UNKNOWN");
});

test("現行データの総合判定は未確認のまま、担当不明の確定ルールだけを赤で残す", () => {
  const plan = {
    tickets: [
      { id: "T1", status: "todo" as const, assignee: "起票者", ballUnknown: true },
      { id: "T2", status: "closed" as const, assignee: "", ballUnknown: true },
      { id: "T3", status: "resolved" as const, assignee: " ", ballUnknown: false },
    ],
    raid: [{ id: "R1", status: "open" as const, owner: "" }, { id: "R2", status: "closed" as const, owner: "" }],
  };
  const before = structuredClone(plan);
  const result = currentGovernance(plan);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.policy.confirmation, "unconfirmed");
  assert.equal(result.dimensions.length, 5);
  assert.ok(result.dimensions.every((item) => item.applicability === "unknown" && item.freshness === "unknown"));
  assert.deepEqual(result.knownRisks[0].reasons.map((item) => item.match(/[TR]\d/)?.[0]), ["T1", "T3", "R1"]);
  assert.match(result.knownRisks[0].reasons[0], /玉持ちが不明/);
  assert.match(result.knownRisks[0].reasons[1], /担当者が不明/);
  assert.deepEqual(plan, before);
  const empty = currentGovernance({});
  assert.equal(empty.status, "UNKNOWN");
  assert.equal(empty.knownRisks.length, 0);
  assert.ok(empty.dimensions.every((item) => item.status === "UNKNOWN"));
  assert.equal(currentGovernance({ tickets: [], raid: [] }).dimensions.find((item) => item.id === "issues")?.population, "unconfirmed_empty");
});

test("人工状態は理由・申告・期間・記録日時を検証し、算出値を変更しない", () => {
  const active = assessManualStatus("RED", manual, "2026-12-11");
  assert.equal(active.valid, true);
  assert.equal(active.effective, true);
  assert.equal(active.conflict, true);
  assert.equal(active.computed, "RED");
  assert.equal(assessManualStatus("RED", manual, "2026-12-12").effective, false);
  assert.equal(assessManualStatus("RED", manual, "2026-11-30").effective, false);
  assert.equal(assessManualStatus("UNKNOWN", manual, "2026-12-01").conflict, false);
  const invalid = assessManualStatus("RED", {
    ...manual, reason: " ", declaredBy: "", effectiveFrom: "2026-02-30", recordedAt: "2026-12-01T10:00:00",
  }, "2026-12-01");
  assert.equal(invalid.valid, false);
  assert.equal(invalid.effective, false);
  assert.equal(invalid.errors.length, 4);
  assert.equal(assessManualStatus("RED", { ...manual, effectiveFrom: "2026-12-12" }, "2026-12-01").valid, false);
  assert.equal(assessManualStatus("RED", { ...manual, recordedAt: "2026-12-01T24:00:00Z" }, "2026-12-01").valid, false);
});

test("状態日に有効な最新記録を選び、期限切れ・開始前・旧値を区別する", () => {
  const first: ManualStatus = { ...manual, status: "RED", effectiveFrom: "2026-12-01", effectiveUntil: "2026-12-20" };
  const later: ManualStatus = { ...manual, status: "AMBER", effectiveFrom: "2026-12-10", effectiveUntil: "2026-12-15" };
  const future: ManualStatus = { ...manual, status: "GREEN", effectiveFrom: "2027-01-01", effectiveUntil: "2027-01-20" };
  const history = [first, later, future];
  assert.equal(selectManualStatus(history, "GREEN", "2026-12-05", "UNKNOWN").status, "RED");
  assert.equal(selectManualStatus(history, "GREEN", "2026-12-10", "GREEN").status, "AMBER");
  assert.equal(selectManualStatus(history, "GREEN", "2026-12-10", "GREEN").conflict, true);
  assert.equal(selectManualStatus(history, "GREEN", "2026-12-16", "UNKNOWN").status, "RED");
  assert.equal(selectManualStatus(history, "GREEN", "2026-12-21", "GREEN").validity, "expired");
  assert.equal(selectManualStatus(history, "GREEN", "2026-11-30", "GREEN").validity, "upcoming");
  assert.equal(selectManualStatus([], "GREEN", "2026-12-01", "RED").source, "legacy");
  assert.equal(selectManualStatus([], "GREEN", "2026-12-01", "RED").conflict, false);
  assert.equal(selectManualStatus([], undefined, "2026-12-01", "RED").source, "none");
  assert.throws(() => selectManualStatus(history, undefined, "2026-02-30", "UNKNOWN"), /状態日/);
});
