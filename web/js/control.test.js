import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { getNextTaskId } from "./components/dialogs.js";
import { importPlanBuffer, exportPlanBuffer, fillWorkbook, readWorkbook } from "./excel-io.js";
import { findPlanDateError } from "./plan-check.js";
import {
  analyzeSchedule,
  completionBlocked,
  exposureScore,
  freezeBaseline,
  isOverdue,
  slipDays,
} from "./schedule.js";
import { buildWeeklyReport, weeklyReportContext } from "./weekly.js";
import { baselineSlipCounts, naturalMonth, naturalWeek, rollingWindow } from "./report-period.js";
import { assertWbsOrder, duplicateWbsTask, insertWbsTask, moveWbsTask, nextSiblingId } from "./wbs-operations.js";
import { timelineGroupLabel, timelineGroups } from "./timeline-scale.js";
import { dayNumber, isoDate } from "./utils.js";

test("刻度は表示端を含み、週は月曜、月は暦月で区切る", () => {
  const start = dayNumber("2024-02-28");
  const weeks = timelineGroups(start, 7, "week");
  assert.deepEqual(weeks.map((group) => [isoDate(group.start), group.days]), [["2024-02-28", 5], ["2024-03-04", 2]]);
  assert.equal(timelineGroupLabel(weeks[0], "week"), "2/28 - 3/3");
  const months = timelineGroups(start, 7, "month");
  assert.deepEqual(months.map((group) => [isoDate(group.start), group.days]), [["2024-02-28", 2], ["2024-03-01", 5]]);
  assert.equal(timelineGroupLabel(months[0], "month"), "2024年2月");
  assert.equal(timelineGroups(start, 7, "day").length, 7);
});

test("WBS の複製は同じ親の末端作業に一意の番号を付ける", () => {
  const wbs = [{ id: "1", level: 1 }, { id: "1.1", level: 2, name: "作業", relations: [] }, { id: "1.3", level: 2 }];
  const result = duplicateWbsTask(wbs, "1.1");
  assert.equal(result.id, "1.4");
  assert.deepEqual(result.wbs.map((task) => task.id), ["1", "1.1", "1.4", "1.3"]);
  assert.equal(result.wbs[2].name, "作業（複製）");
  assert.notEqual(result.wbs[2].relations, wbs[1].relations);
  assert.throws(() => duplicateWbsTask(wbs, "1"), /子作業/);
  assert.equal(nextSiblingId([{ id: "6" }, { id: "6.9" }], "6"), "7");
});

test("WBS の移動は同階層の部分木を入れ替える", () => {
  const wbs = ["1", "1.1", "1.1.1", "1.2", "1.2.1", "2"].map((id) => ({ id }));
  const down = moveWbsTask(wbs, "1.1", 1);
  assert.deepEqual(down.map((task) => task.id), ["1", "1.2", "1.2.1", "1.1", "1.1.1", "2"]);
  assert.deepEqual(moveWbsTask(down, "1.1", -1), wbs);
  assert.throws(() => moveWbsTask(wbs, "1.1", -1), /移動先/);
  assert.throws(() => assertWbsOrder([{ id: "1" }, { id: "1.1" }, { id: "2" }, { id: "1.1.1" }]), /階層順序/);
});

test("子作業の追加は親の部分木の末尾に配置する", () => {
  const wbs = ["1", "1.1", "1.1.1", "1.2", "2"].map((id) => ({ id }));
  const result = insertWbsTask(wbs, { id: "1.1.2" });
  assert.deepEqual(result.map((task) => task.id), ["1", "1.1", "1.1.1", "1.1.2", "1.2", "2"]);
  assertWbsOrder(result);
  assert.throws(() => insertWbsTask(wbs, { id: "4.1" }), /親作業/);
});

test("クリティカルパスは長い経路だけを選ぶ", () => {
  const result = analyzeSchedule([
    { id: "A", start: "2026-09-01", end: "2026-09-02" },
    { id: "B", start: "2026-09-03", end: "2026-09-05", dependsOn: ["A"] },
    { id: "C", start: "2026-09-03", end: "2026-09-03", dependsOn: ["A"] },
  ]);
  assert.equal(result.byId.B.critical, true);
  assert.equal(result.byId.B.slack, 0);
  assert.equal(result.byId.C.critical, false);
  assert.equal(result.byId.C.slack, 2);
  assert.equal(result.byId.A.critical, true);
});

test("循環依存はクリティカルにしない", () => {
  const result = analyzeSchedule([
    { id: "A", start: "2026-09-01", end: "2026-09-02", dependsOn: ["B"] },
    { id: "B", start: "2026-09-03", end: "2026-09-04", dependsOn: ["A"] },
  ]);
  assert.equal(result.byId.A.cycle, true);
  assert.equal(result.byId.A.critical, false);
  assert.equal(result.byId.B.critical, false);
});

test("基線の終了日より後ろなら遅れ日数になる", () => {
  const plan = { wbs: [{ id: "1", start: "2026-09-01", end: "2026-09-03", effortDays: 3 }] };
  const baseline = freezeBaseline(plan, "2026-09-01T09:00:00", "GAO");
  plan.wbs[0].end = "2026-09-06";
  assert.equal(slipDays(plan.wbs[0].end, baseline.tasks[0].end), 3);
  assert.equal(baseline.tasks[0].end, "2026-09-03");
});

test("基線の番号は既存 ID と衝突せず、欠番と任意の ID を扱う", () => {
  const plan = {
    baselines: [{ id: "BL-01" }, { id: "BL-03" }, { id: "既存基線" }],
    wbs: [],
  };
  assert.equal(freezeBaseline(plan, "2026-09-01T00:00:00Z", "担当").id, "BL-02");
  plan.baselines.push({ id: "BL-02" });
  assert.equal(freezeBaseline(plan, "2026-09-01T00:00:00Z", "担当").id, "BL-04");
});

test("露出と期限超過", () => {
  assert.equal(exposureScore("高", "中"), 6);
  assert.equal(exposureScore("未評価", "高"), null);
  assert.equal(isOverdue("2026-09-01", "2026-09-14", "open"), true);
  assert.equal(isOverdue("2026-09-01", "2026-09-14", "closed"), false);
});

test("受入条件があって証拠が空なら完了できない", () => {
  assert.equal(completionBlocked({ acceptance: "レビュー済み", evidence: "" }), true);
  assert.equal(completionBlocked({ acceptance: "レビュー済み", evidence: "議事録" }), false);
  assert.equal(completionBlocked({ acceptance: "", evidence: "" }), false);
});

test("週次報告に遅延と未決を入れる", () => {
  const markdown = buildWeeklyReport({
    meta: { projectName: "サンプル", dataDate: "2026-09-14", planStart: "2026-09-01", planEnd: "2026-09-30", pm: "GAO" },
    wbs: [{ id: "1", name: "設計", end: "2026-09-10", status: "in_progress", pct: 40, owner: "GAO" }],
    raid: [{ title: "仕様未確定", dueDate: "2026-09-12", status: "open", impact: "高", likelihood: "高", owner: "GAO" }],
    decisions: [{ question: "方式を決める", decider: "GAO", dueDate: "2026-09-13", status: "open" }],
    tickets: [],
    milestones: [],
  }, "2026-09-14");
  assert.match(markdown, /設計/);
  assert.match(markdown, /算出/);
  assert.match(markdown, /休日を除/);
  assert.match(markdown, /仕様未確定/);
  assert.match(markdown, /方式を決める/);
});

test("週次は総合未判定と担当不明の赤、旧進捗の入力・重み・除外を明示する", () => {
  const tasks = [
    { id: "1", name: "親", start: "2026-09-14", end: "2026-09-18", pct: 0, effortDays: 5, status: "in_progress" },
    { id: "1.1", name: "子", start: "2026-09-14", end: "2026-09-18", pct: 40, effortDays: 0, status: "in_progress" },
    { id: "2", name: "保留作業", start: "2026-09-14", end: "2026-09-18", pct: 0, effortDays: 2, status: "deferred" },
  ];
  const plan = {
    meta: { dataDate: "2026-09-16", overallStatus: "GREEN" }, wbs: tasks,
    tickets: [
      { id: "T1", status: "todo", assignee: "起票者", reporter: "起票者", ballUnknown: true },
      { id: "T2", status: "closed", assignee: "", ballUnknown: true },
    ],
    raid: [{ id: "R1", status: "open", owner: "" }],
  };
  const before = structuredClone(plan);
  const report = buildWeeklyReport(plan, { generatedAt: "2026-09-16T00:00:00Z", timeZone: "Asia/Tokyo" });
  assert.match(report, /手入力の状態: GREEN/);
  assert.match(report, /算出した総合状態: 未判定/);
  assert.match(report, /旧口径の進捗のみの算出/);
  assert.match(report, /RED（既知の根拠）: 課題 T1/);
  assert.match(report, /RED（既知の根拠）: RAID R1/);
  assert.doesNotMatch(report, /RED（既知の根拠）: 課題 T2/);
  assert.match(report, /1 親：除外（子作業を持つ親作業）/);
  assert.match(report, /2 保留作業：除外（保留）/);
  assert.match(report, /重み 1（工数 0 または未入力の代替）/);
  assert.match(report, /入力進捗 40%、入力工数 0/);
  assert.match(report, /状態 進行中、入力進捗/);
  assert.doesNotMatch(report, /状態 in_progress/);
  assert.match(report, /重み付き実績 40/);
  assert.match(report, /意思決定: 未判定/);
  assert.deepEqual(plan, before);
});

test("週次の状態マスタの表示名を使用し、利用者入力の HTML と表構文を無害化する", () => {
  const payload = '<img src=x onerror=alert(1)> &lt;script&gt; |';
  const plan = {
    meta: { projectName: payload, pm: payload, dataDate: "2026-09-16" },
    masters: { statuses: [{ id: "custom", label: payload, kind: "in_progress", color: "#123456" }] },
    wbs: [{ id: "1", name: payload, start: "2026-09-01", end: "2026-09-10", pct: 10, effortDays: 1, status: "custom", owner: payload }],
    raid: [{ id: payload, title: payload, impact: payload, likelihood: "高", owner: payload, response: payload, dueDate: "2026-09-10", status: "open" }],
    decisions: [{ question: payload, decider: payload, dueDate: "2026-09-10", status: "open" }],
    milestones: [{ date: "2026-09-17", name: payload }],
    baselines: [{ id: payload, frozenAt: "不正<img>", tasks: [{ id: "1", end: "2026-09-01" }] }],
  };
  const report = buildWeeklyReport(plan, { generatedAt: "2026-09-16T00:00:00Z", timeZone: "Asia/Tokyo" });
  assert.doesNotMatch(report, /<img|<script>/);
  assert.ok(report.includes("&lt;img src=x onerror=alert\\(1\\)&gt; &amp;lt;script&amp;gt; \\|"));
  assert.match(report, /状態 &lt;img/);
  assert.doesNotMatch(report, /状態 custom/);
  assert.match(report, /\| &lt;img.*\\\| \|/);
  assert.match(report, /基線作成時刻: 不正&lt;img&gt;/);
});

test("週次は最新の手入力履歴と状態日の有効性を算出結果と併記する", () => {
  const plan = {
    meta: { dataDate: "2026-09-16", overallStatus: "GREEN" }, wbs: [], raid: [], decisions: [],
    manualStatusHistory: [
      { status: "RED", reason: "確認待ち", declaredBy: "担当者", effectiveFrom: "2026-09-01", effectiveUntil: "2026-09-15", recordedAt: "2026-09-01T00:00:00Z" },
    ],
  };
  const options = { generatedAt: "2026-09-16T00:00:00Z", timeZone: "Asia/Tokyo" };
  const report = buildWeeklyReport(plan, options);
  assert.match(report, /手入力の状態: RED（状態日: 期限切れ、理由: 確認待ち/);
  assert.match(report, /算出した総合状態: 未判定/);
  const legacy = buildWeeklyReport({ ...plan, manualStatusHistory: [] }, options);
  assert.match(legacy, /GREEN（旧値、理由・有効期間・申告者は未記録）/);
  plan.manualStatusHistory.push({ status: "GREEN", reason: "後日の記録", declaredBy: "担当者", effectiveFrom: "2026-10-01", effectiveUntil: "2026-10-15", recordedAt: "2026-09-10T00:00:00Z" });
  assert.match(buildWeeklyReport(plan, { ...options, statusDate: "2026-09-10" }), /手入力の状態: RED（状態日: 有効/);
  assert.match(buildWeeklyReport(plan, options), /手入力の状態: RED（状態日: 期限切れ/);
});

test("週次は状態日に有効な手入力記録を選び、重複と不在を明示する", () => {
  const amber = { status: "AMBER", reason: "確認待ち", declaredBy: "担当", effectiveFrom: "2026-09-01", effectiveUntil: "2026-09-10", recordedAt: "2026-09-01T00:00:00Z" };
  const red = { status: "RED", reason: "対応遅延", declaredBy: "責任者", effectiveFrom: "2026-09-11", effectiveUntil: "2026-09-30", recordedAt: "2026-09-02T00:00:00Z" };
  const plan = { meta: { dataDate: "2026-09-05" }, wbs: [], raid: [], decisions: [], manualStatusHistory: [amber, red] };
  const options = { generatedAt: "2026-09-05T00:00:00Z", timeZone: "UTC" };
  const active = buildWeeklyReport(plan, options);
  assert.match(active, /手入力の状態: AMBER（状態日: 有効/);
  assert.doesNotMatch(active, /状態日に有効な手入力記録が .* 件重複/);
  const overlap = buildWeeklyReport({ ...plan, manualStatusHistory: [amber, { ...red, effectiveFrom: "2026-09-04" }] }, options);
  assert.match(overlap, /手入力の状態: RED（状態日: 有効/);
  assert.match(overlap, /有効な手入力記録が 2 件重複.*履歴の末尾/);
  const expired = buildWeeklyReport(plan, { ...options, statusDate: "2026-10-01" });
  assert.match(expired, /手入力の状態: RED（状態日: 期限切れ/);
  assert.match(expired, /状態日に有効な手入力記録はありません/);
  const upcoming = buildWeeklyReport(plan, { ...options, statusDate: "2026-08-31" });
  assert.match(upcoming, /手入力の状態: AMBER（状態日: 開始前/);
  assert.match(upcoming, /状態日に有効な手入力記録はありません/);
});

test("週次の基線差異は前倒し・遅れ・一致・比較不能を区別する", () => {
  const task = { status: "todo", pct: 0, effortDays: 1, start: "2026-09-01" };
  const plan = {
    meta: { dataDate: "2026-09-05" }, raid: [], decisions: [],
    wbs: [
      { ...task, id: "1", name: "前倒し", end: "2026-09-08" },
      { ...task, id: "2", name: "遅れ", end: "2026-09-12" },
      { ...task, id: "3", name: "一致", end: "2026-09-10" },
      { ...task, id: "4", name: "追加", end: "2026-09-10" },
      { ...task, id: "5", name: "不正日付", end: "2026-09-10" },
    ],
    baselines: [{ id: "BL1", frozenAt: "2026-09-01T00:00:00Z", tasks: [
      { id: "1", end: "2026-09-10" }, { id: "2", end: "2026-09-10" },
      { id: "3", end: "2026-09-10" }, { id: "5", end: "2026-02-30" },
    ] }],
  };
  const options = { generatedAt: "2026-09-05T00:00:00Z", timeZone: "UTC" };
  const report = buildWeeklyReport(plan, options);
  assert.match(report, /1 前倒し（基線から 2 日前倒し/);
  assert.match(report, /2 遅れ（基線から 2 日遅れ/);
  assert.match(report, /3 一致（基線から 差なし/);
  assert.match(report, /4 追加（比較不能: 基線に作業がありません/);
  assert.match(report, /5 不正日付（比較不能: 計画終了日または基線終了日が未入力・不正/);
  assert.match(buildWeeklyReport({ ...plan, baselines: [] }, options), /未比較（基線なし）/);
  assert.match(buildWeeklyReport({ ...plan, wbs: [] }, options), /比較対象の作業がありません/);
});

test("週次の既定は状態日を含む自然週で、月曜から日曜", () => {
  const options = { generatedAt: "2026-12-11T00:00:00Z", timeZone: "Asia/Tokyo" };
  const pick = (context) => (({ statusDate, periodKind, periodStart, periodEnd }) => ({ statusDate, periodKind, periodStart, periodEnd }))(context);
  assert.deepEqual(
    pick(weeklyReportContext({ meta: { dataDate: "2026-12-11" } }, options)),
    { statusDate: "2026-12-11", periodKind: "week", periodStart: "2026-12-07", periodEnd: "2026-12-13" },
  );
  assert.deepEqual(naturalWeek("2026-12-07"), { start: "2026-12-07", end: "2026-12-13" });
  assert.deepEqual(naturalWeek("2026-12-13"), { start: "2026-12-07", end: "2026-12-13" });
  assert.deepEqual(naturalWeek("2026-01-01"), { start: "2025-12-29", end: "2026-01-04" });
  assert.deepEqual(naturalMonth("2024-02-29"), { start: "2024-02-01", end: "2024-02-29" });
  assert.deepEqual(naturalMonth("2026-12-11"), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(
    pick(weeklyReportContext({ meta: { dataDate: "2026-12-11" } }, { ...options, periodKind: "month" })),
    { statusDate: "2026-12-11", periodKind: "month", periodStart: "2026-12-01", periodEnd: "2026-12-31" },
  );
  assert.deepEqual(rollingWindow("2024-03-01"), { start: "2024-02-24", end: "2024-03-01" });
  assert.equal(weeklyReportContext({ meta: { dataDate: "2026-01-03" } }, { ...options, periodKind: "rolling" }).periodStart, "2025-12-28");
  assert.equal(weeklyReportContext({ meta: { dataDate: "2024-03-01" } }, { ...options, periodStart: "2024-02-24", periodEnd: "2024-03-01" }).periodKind, "rolling");
  assert.throws(() => weeklyReportContext({ meta: { dataDate: "2026-12-11" } }, { ...options, periodKind: "week", periodStart: "2026-12-01" }), /任意期間/);
  assert.throws(() => weeklyReportContext({ meta: { dataDate: "2026-12-11" } }, { ...options, periodKind: "quarter" }), /区切り/);
  assert.equal(weeklyReportContext({}, options).statusDate, "2026-12-11");
  assert.equal(weeklyReportContext({}, { generatedAt: "2024-03-01T00:00:00Z", timeZone: "America/Los_Angeles" }).statusDate, "2024-02-29");
  const slip = baselineSlipCounts({
    wbs: [{ id: "1", end: "2026-09-12" }, { id: "2", end: "2026-09-08" }, { id: "3", end: "2026-09-10" }],
    baselines: [{ id: "BL", tasks: [{ id: "1", end: "2026-09-10" }, { id: "2", end: "2026-09-10" }, { id: "3", end: "2026-09-10" }] }],
  });
  assert.deepEqual(slip, { behind: 1, ahead: 1, same: 1, unknown: 0 });
  assert.equal(baselineSlipCounts({ wbs: [], baselines: [] }), null);
});

test("週次の入力不正を項目別に拒否する", () => {
  const plan = { meta: { dataDate: "2024-03-01" } };
  const options = { generatedAt: "2024-03-01T00:00:00Z", timeZone: "Asia/Tokyo" };
  assert.throws(() => weeklyReportContext(plan, { ...options, statusDate: "2024-02-30" }), /状態日/);
  assert.throws(() => weeklyReportContext(plan, { ...options, periodStart: "" }), /開始日/);
  assert.throws(() => weeklyReportContext(plan, { ...options, periodEnd: "2024-13-01" }), /終了日/);
  assert.throws(() => weeklyReportContext(plan, { ...options, periodStart: "2024-03-02", periodEnd: "2024-03-01" }), /開始日以降/);
  assert.throws(() => weeklyReportContext(plan, { ...options, generatedAt: "2024-03-01T09:00:00" }), /生成時刻/);
  for (const generatedAt of ["2024-03-01T24:00:00Z", "2024-03-01T09:60:00Z", "2024-03-01T09:00:60Z", "2024-03-01T09:00:00+24:00", "2024-02-30T09:00:00Z"]) {
    assert.throws(() => weeklyReportContext(plan, { ...options, generatedAt }), /生成時刻/, generatedAt);
  }
  assert.equal(weeklyReportContext(plan, { ...options, generatedAt: "2024-02-29T23:59:59.123+09:00" }).generatedAt, "2024-02-29T14:59:59.123Z");
  assert.throws(() => weeklyReportContext(plan, { ...options, timeZone: "Invalid/Zone" }), /タイムゾーン/);
});

test("週次の期限超過は状態日を基準とし、当日は含めない", () => {
  const plan = {
    meta: { dataDate: "2026-09-14", planStart: "2026-01-01", planEnd: "2026-12-31" },
    wbs: [], tickets: [], milestones: [],
    raid: [
      { title: "前日", dueDate: "2026-09-13", status: "open" },
      { title: "当日", dueDate: "2026-09-14", status: "open" },
      { title: "完了", dueDate: "2026-09-01", status: "closed" },
    ],
    decisions: [
      { question: "前日の判断", dueDate: "2026-09-13", status: "open" },
      { question: "当日の判断", dueDate: "2026-09-14", status: "open" },
      { question: "決定済", dueDate: "2026-09-01", status: "decided" },
    ],
  };
  const report = buildWeeklyReport(plan, { generatedAt: "2026-09-20T00:00:00Z", timeZone: "Asia/Tokyo", periodStart: "2026-09-01", periodEnd: "2026-09-10" });
  assert.match(report, /報告期間: 2026-09-01 から 2026-09-10/);
  assert.match(report, /プロジェクト計画期間: 2026-01-01 から 2026-12-31/);
  assert.match(report, /前日（1 日超過/);
  assert.match(report, /前日の判断（決定者 未設定、1 日超過/);
  assert.doesNotMatch(report, /当日（\d+ 日超過|当日の判断（決定者 未設定、\d+ 日超過|決定済/);
  assert.match(report, /過去の状態は復元できません/);
});

test("基線の時刻は改変せず、時差と欠落を考慮して注意を出す", () => {
  const plan = { meta: { dataDate: "2026-09-14" }, wbs: [], baselines: [{ id: "BL-01", frozenAt: "2026-09-14T16:00:00Z", tasks: [] }] };
  const options = { generatedAt: "2026-09-14T00:00:00Z", timeZone: "Asia/Tokyo" };
  assert.match(buildWeeklyReport(plan, options), /基線は状態日より後/);
  assert.doesNotMatch(buildWeeklyReport(plan, { ...options, timeZone: "UTC" }), /基線は状態日より後/);
  plan.baselines[0].frozenAt = "2026-09-14T09:00:00";
  assert.match(buildWeeklyReport(plan, options), /タイムゾーンがないか不正/);
  assert.match(buildWeeklyReport(plan, options), /基線作成時刻: 2026-09-14T09:00:00/);
});

test("基線の日時は各項目を厳密に検証し、判定不能でも原文を残す", () => {
  const plan = { meta: { dataDate: "2026-02-28" }, wbs: [], baselines: [{ id: "BL-01", frozenAt: "", tasks: [] }] };
  const options = { generatedAt: "2026-03-01T00:00:00Z", timeZone: "UTC" };
  const invalid = [
    "2026-02-30T00:00:00Z", "2026-02-29T00:00:00Z", "2024-04-31T00:00:00Z",
    "2026-13-01T00:00:00Z", "2026-00-01T00:00:00Z", "2026-02-00T00:00:00Z",
    "2026-02-28T24:00:00Z", "2026-02-28T23:60:00Z", "2026-02-28T23:59:60Z",
    "2026-02-28T23:59:59+24:00", "2026-02-28T23:59:59+09:60",
    "2026-02-28T23:59:59", "2026-02-28", "2026-02-28 23:59:59Z",
  ];
  for (const frozenAt of invalid) {
    plan.baselines[0].frozenAt = frozenAt;
    const report = buildWeeklyReport(plan, options);
    assert.ok(report.includes(`基線作成時刻: ${frozenAt}`), frozenAt);
    assert.match(report, /タイムゾーンがないか不正.*判定できません/, frozenAt);
    assert.doesNotMatch(report, /事後設定の基線/, frozenAt);
  }
});

test("基線の有効な閏日・時差・小数秒は状態日と比較する", () => {
  const plan = { meta: { dataDate: "2024-02-29" }, wbs: [], baselines: [{ id: "BL-01", frozenAt: "", tasks: [] }] };
  const options = { generatedAt: "2024-03-01T00:00:00Z", timeZone: "Asia/Tokyo" };
  plan.baselines[0].frozenAt = "2024-02-29T23:59:59.123+09:00";
  let report = buildWeeklyReport(plan, options);
  assert.match(report, /基線作成時刻: 2024-02-29T23:59:59\.123\+09:00/);
  assert.doesNotMatch(report, /判定できません|事後設定の基線/);
  plan.baselines[0].frozenAt = "2024-02-29T15:00:00Z";
  report = buildWeeklyReport(plan, options);
  assert.match(report, /基線は状態日より後/);
  assert.match(report, /基線の設定: 不明/);
  assert.doesNotMatch(report, /判定できません|回溯基線/);
  plan.baselines[0].frozenAt = "2024-02-29T12:00:00-03:00";
  assert.match(buildWeeklyReport(plan, options), /基線は状態日より後/);
});

test("報告の状態日と基線自身の状態日を混同せず申告内容を表示する", () => {
  const plan = { meta: { dataDate: "2026-09-10" }, wbs: [], baselines: [{
    id: "BL-01", frozenAt: "2026-09-14T16:00:00.000Z", statusDate: "2026-09-15",
    timeZone: "Asia/Tokyo", author: "申告者", retrospectiveReason: "", note: "<備考>", tasks: [],
  }] };
  const options = { generatedAt: "2026-09-20T00:00:00Z", timeZone: "UTC" };
  let report = buildWeeklyReport(plan, options);
  assert.match(report, /基線は状態日より後/);
  assert.match(report, /基線の設定: 事後設定ではない/);
  assert.match(report, /基線の備考: &lt;備考&gt;/);
  plan.baselines[0].statusDate = "2026-09-14";
  plan.baselines[0].retrospectiveReason = "承認待ち";
  report = buildWeeklyReport(plan, options);
  assert.match(report, /基線の設定: 事後設定\n/);
  assert.match(report, /基線の事後設定理由: 承認待ち/);
});

test("遅延も期限超過もない場合、会議で遅延確認を提案しない", () => {
  const report = buildWeeklyReport({ meta: { dataDate: "2026-09-14" }, wbs: [], raid: [], decisions: [] }, { generatedAt: "2026-09-14T00:00:00Z", timeZone: "UTC" });
  assert.match(report, /遅延の有無は確認できません/);
  assert.doesNotMatch(report, /遅延作業の回復日を確認する/);
});

test("基線ずれだけでは遅延確認を提案せず、未決の判断は会議に含める", () => {
  const report = buildWeeklyReport({
    meta: { dataDate: "2026-09-14" },
    wbs: [{ id: "1", name: "完了", start: "2026-09-01", end: "2026-09-20", pct: 100, status: "done" }],
    baselines: [{ id: "BL-01", frozenAt: "2026-09-01T00:00:00Z", tasks: [{ id: "1", end: "2026-09-18" }] }],
    decisions: [{ question: "判断", status: "open", dueDate: "2026-09-15" }],
  }, { generatedAt: "2026-09-14T00:00:00Z", timeZone: "UTC" });
  assert.match(report, /基線から 2 日遅れ/);
  assert.match(report, /未決の意思決定を確認する/);
  assert.doesNotMatch(report, /遅延作業の回復日を確認する/);
  assert.match(report, /報告期間内の変化: 履歴がないため確認できません/);
});

test("Excel 往復で課題と基線を落とさない", async () => {
  const plan = {
    meta: { projectName: "往復", projectCode: "RT", planStart: "2026-09-01", planEnd: "2026-09-30", dataDate: "2026-09-14", pm: "GAO" },
    wbs: [{ id: "1", name: "作業", level: 1, type: "task", status: "todo", owner: "GAO", start: "2026-09-01", end: "2026-09-02", effortDays: 2, pct: 0, deliverable: "文書", evidence: "なし", relations: [] }],
    tickets: [{ id: "T-01", title: "残す課題", status: "todo" }],
    raid: [{ id: "R-01", type: "risk", title: "残すリスク", impact: "中", likelihood: "低", owner: "GAO", response: "見る", status: "open", dueDate: "2026-09-20", wbsId: "1" }],
    decisions: [{ id: "D-01", question: "残す論点", status: "open", decider: "GAO" }],
    baselines: [{ id: "BL-01", frozenAt: "2026-09-01T00:00:00", author: "GAO", tasks: [{ id: "1", start: "2026-09-01", end: "2026-09-02", effortDays: 2 }] }],
    calendar: { weekendAutoHoliday: true, holidays: [{ date: "2026-09-21", name: "敬老の日" }], weeklyMeetings: [] },
    masters: { people: [{ name: "GAO", group: "PMO" }], statuses: [] },
  };
  const buffer = await exportPlanBuffer(ExcelJS, plan);
  const restored = await importPlanBuffer(ExcelJS, buffer, { tickets: [], raid: [], wbs: [] });
  assert.equal(restored.tickets[0].title, "残す課題");
  assert.equal(restored.raid[0].dueDate, "2026-09-20");
  assert.equal(restored.decisions[0].question, "残す論点");
  assert.equal(restored.baselines[0].id, "BL-01");
  assert.equal(restored.calendar.holidays[0].date, "2026-09-21");
  assert.equal(restored.wbs[0].evidence, "なし");
});

test("空の日付は取り込む前に場所つきで断る", () => {
  const plan = {
    meta: { planStart: "2026-09-01", planEnd: "2026-09-30", dataDate: "2026-09-14" },
    wbs: [{ id: "2", name: "空欄", start: "", end: "2026-09-02" }],
  };
  assert.match(findPlanDateError(plan), /作業 2 の start が空です/);
  assert.equal(findPlanDateError({
    meta: { planStart: "2026-10-01", planEnd: "2026-10-31", dataDate: "2026-10-02" },
    wbs: [{ id: "1", start: "2026-10-01", end: "2026-10-03" }],
  }), null);
});

test("Excel のセル先頭が式になる文字は文字列にする", async () => {
  const plan = {
    meta: { projectName: "式", projectCode: "EQ", planStart: "2026-09-01", planEnd: "2026-09-30", dataDate: "2026-09-14", pm: "GAO" },
    wbs: [{ id: "1", name: "=1+1", level: 1, type: "task", status: "todo", owner: "GAO", start: "2026-09-01", end: "2026-09-02", effortDays: 1, pct: 0 }],
    tickets: [],
    raid: [],
    decisions: [],
    baselines: [],
    calendar: { holidays: [] },
  };
  const buffer = await exportPlanBuffer(ExcelJS, plan);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const cell = workbook.getWorksheet("WBS").getRow(2).getCell(2);
  assert.equal(cell.formula, undefined);
  assert.match(String(cell.value), /1\+1/);
});

test("表示シートの編集、追加、削除を非表示データと統合する", async () => {
  const plan = {
    meta: { projectName: "計画" }, tickets: [{ id: "T", extra: "保持" }],
    wbs: [
      { id: "A", name: "=旧", level: 1, start: "2026-01-01", end: "2026-01-02", dependsOn: ["X"], secret: { a: 1 } },
      { id: "B", name: "削除", secret: 2 },
    ],
    raid: [{ id: "R", title: "旧", hidden: 3 }],
    decisions: [{ id: "D", question: "旧", options: ["一", "二"], hidden: 4 }],
    baselines: [
      { id: "BL", frozenAt: "2026-01-01", extra: 5, tasks: [{ id: "A", start: "2026-01-01", end: "2026-01-02", effortDays: 1, extra: 6 }] },
      { id: "EMPTY", frozenAt: "", tasks: [], extra: 7 },
    ],
  };
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exportPlanBuffer(ExcelJS, plan));
  assert.deepEqual(readWorkbook(workbook, null), plan);
  const wbs = workbook.getWorksheet("WBS");
  wbs.getCell("A2").value = "A2";
  wbs.getCell("B2").value = "+新";
  wbs.getCell("R2").value = "Z:SS:2";
  wbs.spliceRows(3, 1);
  wbs.addRow(["C", "追加"]);
  const raid = workbook.getWorksheet("RAID");
  raid.getCell("C2").value = "新";
  const decisions = workbook.getWorksheet("Decisions");
  decisions.getCell("C2").value = "三 / 四";
  const baselines = workbook.getWorksheet("Baselines");
  baselines.getCell("F2").value = "2026-01-04";
  const result = await importPlanBuffer(ExcelJS, await workbook.xlsx.writeBuffer(), null);
  assert.equal(result.wbs.length, 2);
  assert.equal(result.wbs[0].id, "A2");
  assert.equal(result.wbs[0].name, "+新");
  assert.deepEqual(result.wbs[0].secret, { a: 1 });
  assert.deepEqual(result.wbs[0].relations, [{ predecessorId: "Z", type: "SS", lagDays: 2 }]);
  assert.deepEqual(result.wbs[0].dependsOn, ["Z"]);
  assert.equal(result.wbs[1].id, "C");
  assert.deepEqual(result.tickets, plan.tickets);
  assert.equal(result.raid[0].title, "新");
  assert.equal(result.raid[0].hidden, 3);
  assert.deepEqual(result.decisions[0].options, ["三", "四"]);
  assert.equal(result.decisions[0].hidden, 4);
  assert.equal(result.baselines[0].tasks[0].end, "2026-01-04");
  assert.equal(result.baselines[0].tasks[0].extra, 6);
  assert.equal(result.baselines[0].extra, 5);
  assert.deepEqual(result.baselines[1], plan.baselines[1]);
});

test("欠落シートと列、長い JSON、式対策文字列をそのまま保持する", async () => {
  const plan = { meta: { note: "x".repeat(29990) + "  " + "y".repeat(500) }, tickets: [{ id: "T" }],
    wbs: [{ id: "1", name: "=1+1", owner: "'=元", dependsOn: ["A"], custom: 1 }], raid: [{ id: "R" }] };
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  workbook.removeWorksheet(workbook.getWorksheet("RAID").id);
  const sheet = workbook.getWorksheet("WBS");
  sheet.getCell("F1").value = null;
  assert.deepEqual(await importPlanBuffer(ExcelJS, await workbook.xlsx.writeBuffer(), null), plan);
});

test("数式セルはキャッシュ値を信用せず位置を示して拒否する", () => {
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, { wbs: [{ id: "1", name: "旧" }] });
  workbook.getWorksheet("WBS").getCell("B2").value = { formula: "1+1", result: "新" };
  assert.throws(() => readWorkbook(workbook, null), /WBS の B2 に数式/);
});

test("pmo-kit の計画データを含まない Excel は取り込まない", () => {
  const workbook = new ExcelJS.Workbook();
  const wbs = workbook.addWorksheet("WBS");
  wbs.addRow(["ID", "作業項目"]);
  wbs.addRow(["1", "設計"]);
  assert.throws(() => readWorkbook(workbook), /pmo-kit で出力した Excel のみ/);
});

test("各表の行削除と追加、基線タスクの非表示属性を保持する", () => {
  const plan = {
    wbs: [], raid: [{ id: "R1" }, { id: "R2" }],
    decisions: [{ id: "D1" }, { id: "D2" }],
    baselines: [{ id: "BL", frozenAt: "日時", tasks: [
      { id: "A", start: "2026-01-01", author: "タスクの属性", baselineId: "隠し属性" },
      { id: "B", start: "2026-01-02" },
    ] }],
  };
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  for (const [name, id] of [["RAID", "R3"], ["Decisions", "D3"]]) {
    const sheet = workbook.getWorksheet(name);
    sheet.spliceRows(2, 1);
    sheet.addRow([id, "追加"]);
  }
  const sheet = workbook.getWorksheet("Baselines");
  sheet.getCell("E2").value = "2026-01-03";
  sheet.spliceRows(3, 1);
  sheet.addRow(["BL", "日時", "", "C", "2026-01-04"]);
  const result = readWorkbook(workbook, null);
  assert.deepEqual(result.raid.map((row) => row.id), ["R2", "R3"]);
  assert.deepEqual(result.decisions.map((row) => row.id), ["D2", "D3"]);
  assert.deepEqual(result.baselines[0].tasks.map((row) => row.id), ["A", "C"]);
  assert.equal(result.baselines[0].tasks[0].author, "タスクの属性");
  assert.equal(result.baselines[0].tasks[0].baselineId, "隠し属性");
  assert.equal(result.baselines[0].tasks[0].start, "2026-01-03");
  assert.equal("author" in result.baselines[0], false);
});

test("文字列の空白編集と分割境界の絵文字を保持する", async () => {
  const plan = { meta: { note: "" }, wbs: [{ id: "1", name: "作業" }] };
  plan.meta.note = "😀";
  const prefix = JSON.stringify(plan).indexOf("😀");
  plan.meta.note = "a".repeat(29999 - prefix) + "😀";
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exportPlanBuffer(ExcelJS, plan));
  assert.deepEqual(readWorkbook(workbook, null), plan);
  workbook.getWorksheet("WBS").getCell("B2").value = " 作業 ";
  assert.equal(readWorkbook(workbook, null).wbs[0].name, " 作業 ");
});

test("壊れた非表示データを黙って捨てない", () => {
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, { wbs: [] });
  workbook.getWorksheet("PlanJson").getCell("A2").value = "{";
  assert.throws(() => readWorkbook(workbook, null), /PlanJson の JSON/);
});

test("行識別情報を保持した ID の入れ替えと新規行を扱う", () => {
  const plan = { wbs: [{ id: "A", name: "一", secret: 1 }, { id: "B", name: "二", secret: 2 }] };
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  const sheet = workbook.getWorksheet("WBS");
  sheet.getCell("A2").value = "B";
  sheet.getCell("A3").value = "A";
  const result = readWorkbook(workbook, null);
  assert.deepEqual(result.wbs.map((item) => [item.id, item.secret]), [["B", 1], ["A", 2]]);
  const second = new ExcelJS.Workbook();
  fillWorkbook(second, plan);
  const copied = second.getWorksheet("WBS");
  const values = copied.getRow(2).values.slice();
  values[1] = "C";
  copied.insertRow(2, values);
  assert.throws(() => readWorkbook(second), /行識別情報が不正または重複/);
  copied.getCell(2, copied.getRow(1).values.indexOf("__pmo_row")).value = null;
  const rows = readWorkbook(second).wbs;
  assert.deepEqual(rows.map((item) => [item.id, item.secret]), [["C", undefined], ["A", 1], ["B", 2]]);
});

test("行識別列のない旧 Excel は編集内容にかかわらず拒否する", async () => {
  const plan = { wbs: [
    { id: "1", name: "一", checklistRef: "一の非表示項目", actualEffort: 37 },
    { id: "2", name: "二", checklistRef: "二の非表示項目", actualEffort: 82 },
    { id: "3", name: "三", checklistRef: "三の非表示項目" },
  ] };
  const make = async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportPlanBuffer(ExcelJS, plan));
    const sheet = workbook.getWorksheet("WBS");
    sheet.spliceColumns(sheet.getRow(1).values.indexOf("__pmo_row"), 1);
    return workbook;
  };
  for (const edit of [
    () => {},
    (sheet) => { sheet.getCell("A2").value = "4"; },
    (sheet) => { sheet.getCell("A2").value = "4"; sheet.spliceRows(3, 1); sheet.addRow(["5", "追加"]); },
    (sheet) => { sheet.getCell("A2").value = "2"; sheet.spliceRows(3, 1); sheet.addRow(["5", "追加"]); },
    (sheet) => { sheet.getCell("A2").value = "2"; sheet.spliceRows(3, 1); },
    (sheet) => { sheet.getCell("A2").value = "2"; sheet.getCell("A3").value = "1"; },
    (sheet) => { sheet.getCell("A2").value = "2"; sheet.getCell("B2").value = "一を編集"; sheet.getCell("A3").value = "1"; sheet.getCell("B3").value = "二を編集"; },
  ]) {
    const workbook = await make();
    edit(workbook.getWorksheet("WBS"));
    await assert.rejects(importPlanBuffer(ExcelJS, await workbook.xlsx.writeBuffer()), /WBS に行識別列がありません/);
  }
});

test("行識別情報の欠落、不正値、重複は取り込まない", () => {
  const plan = { wbs: [{ id: "1", name: "一", actualEffort: 37 }, { id: "2", name: "二", actualEffort: 82 }] };
  for (const edit of [
    (sheet, column) => { sheet.getCell(2, column).value = null; },
    (sheet, column) => { sheet.getCell(2, column).value = "invalid"; },
    (sheet, column) => { sheet.getCell(2, column).value = "999"; },
    (sheet, column) => { sheet.getCell(2, column).value = sheet.getCell(3, column).value; },
  ]) {
    const workbook = new ExcelJS.Workbook();
    fillWorkbook(workbook, plan);
    const sheet = workbook.getWorksheet("WBS");
    edit(sheet, sheet.getRow(1).values.indexOf("__pmo_row"));
    assert.throws(() => readWorkbook(workbook), /行識別情報が不正または重複/);
  }
});

test("各表で行識別列の欠落を拒否する", () => {
  const plan = {
    wbs: [],
    raid: [{ id: "R1", title: "一", hidden: 1 }, { id: "R2", title: "二", hidden: 2 }],
    decisions: [{ id: "D1", question: "一", hidden: 1 }, { id: "D2", question: "二", hidden: 2 }],
    baselines: [{ id: "BL", tasks: [{ id: "1", start: "2026-01-01", hidden: 1 }, { id: "2", start: "2026-01-02", hidden: 2 }] }],
  };
  for (const [name, idCell] of [["RAID", "A2"], ["Decisions", "A2"], ["Baselines", "D2"]]) {
    const workbook = new ExcelJS.Workbook();
    fillWorkbook(workbook, plan);
    const sheet = workbook.getWorksheet(name);
    sheet.spliceColumns(sheet.getRow(1).values.indexOf("__pmo_row"), 1);
    sheet.getCell(idCell).value = "new";
    assert.throws(() => readWorkbook(workbook), new RegExp(`${name} に行識別列がありません`));
  }
});


test("次の作業番号は子作業の小数表記に影響されない", () => {
  assert.equal(getNextTaskId([{ id: "1" }, { id: "6" }, { id: "6.9" }, { id: "6.10" }]), "7");
  assert.equal(getNextTaskId([]), "1");
});
