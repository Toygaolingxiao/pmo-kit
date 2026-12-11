import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import ExcelJS from "exceljs";
import { fillWorkbook, readWorkbook } from "../web/js/excel-io.js";
import { getProgressLineDate } from "../web/js/gantt-calc.js";
import { prepareProjectPlan } from "../web/js/domain/project-plan.js";
import { buildWeeklyReport } from "../web/js/weekly.js";

async function showcasePlan() {
  const source = JSON.parse(
    await fs.readFile(new URL("../examples/showcase/project-plan.json", import.meta.url), "utf8"),
  );
  return prepareProjectPlan(source).plan;
}

async function roundTrip(plan: ReturnType<typeof prepareProjectPlan>["plan"]) {
  const exported = new ExcelJS.Workbook();
  fillWorkbook(exported, plan);
  const buffer = await exported.xlsx.writeBuffer();
  const imported = new ExcelJS.Workbook();
  await imported.xlsx.load(buffer);
  return prepareProjectPlan(readWorkbook(imported)).plan;
}

test("基線の状態日・申告・事後理由と備考をネイティブ Excel で保持する", async () => {
  const plan = await showcasePlan();
  plan.baselines!.push({
    id: "申告基線", frozenAt: "2026-09-14T16:00:00.000Z", statusDate: "2026-09-14",
    timeZone: "Asia/Tokyo", author: "申告者", retrospectiveReason: "承認待ち", note: "備考",
    tasks: [{ id: plan.wbs[0].id, start: plan.wbs[0].start, end: plan.wbs[0].end }],
  });
  const normalized = prepareProjectPlan(plan).plan;
  const restored = await roundTrip(normalized);
  assert.deepEqual(restored.baselines, normalized.baselines);
  const report = buildWeeklyReport(restored, { statusDate: "2026-09-10", generatedAt: "2026-09-20T00:00:00Z", timeZone: "UTC" });
  assert.match(report, /基線は状態日より後/);
  assert.match(report, /基線の設定: 事後設定/);
  assert.match(report, /基線の事後設定理由: 承認待ち/);
});

test("showcase 計画の構造・順序・日付・依存・進捗をネイティブ Excel で往復する", async () => {
  const plan = await showcasePlan();
  const restored = await roundTrip(plan);

  assert.deepEqual(restored, plan);
  assert.deepEqual(restored.wbs.map(({ id, level }) => [id, level]), plan.wbs.map(({ id, level }) => [id, level]));
  assert.deepEqual(
    restored.wbs.map(({ id, start, end, dependsOn, pct, status }) => [id, start, end, dependsOn, pct, status]),
    plan.wbs.map(({ id, start, end, dependsOn, pct, status }) => [id, start, end, dependsOn, pct, status]),
  );

  const task = plan.wbs.find(({ id }) => id === "3.1.2");
  const restoredTask = restored.wbs.find(({ id }) => id === "3.1.2");
  assert.ok(task);
  assert.ok(restoredTask);
  assert.equal(restored.meta.dataDate, plan.meta.dataDate);
  assert.equal(
    getProgressLineDate(task, task, plan.meta.dataDate).toISOString(),
    getProgressLineDate(restoredTask, restoredTask, restored.meta.dataDate).toISOString(),
  );

  assert.deepEqual(restored.calendar, plan.calendar);
  assert.deepEqual(restored.milestones, plan.milestones);
  assert.deepEqual(restored.raci, plan.raci);
  assert.deepEqual(restored.tickets, plan.tickets);
  assert.deepEqual(restored.masters, plan.masters);
  assert.deepEqual(restored.org, plan.org);
});

test("表示列の編集を反映しつつ非表示 PlanJson の対応フィールドを保持する", async () => {
  const plan = await showcasePlan();
  const task = plan.wbs.find(({ id }) => id === "3.1.2");
  assert.ok(task);
  task.nameJa = "見積承認ワークフロー（日本語名称）";
  task.checklistRef = "CHK-SHOWCASE-0312";

  const exported = new ExcelJS.Workbook();
  fillWorkbook(exported, plan);
  const firstBuffer = await exported.xlsx.writeBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(firstBuffer);

  const sheet = workbook.getWorksheet("WBS");
  assert.ok(sheet);
  const targetRow = sheet.findRow(1 + plan.wbs.findIndex(({ id }) => id === "3.1.2")! + 1);
  assert.ok(targetRow);
  targetRow.getCell(2).value = "見積承認ワークフローの編集後名称";
  targetRow.getCell(12).value = 70;

  const editedBuffer = await workbook.xlsx.writeBuffer();
  const importedWorkbook = new ExcelJS.Workbook();
  await importedWorkbook.xlsx.load(editedBuffer);
  const restored = prepareProjectPlan(readWorkbook(importedWorkbook)).plan;
  const restoredTask = restored.wbs.find(({ id }) => id === "3.1.2");

  assert.ok(restoredTask);
  assert.equal(restoredTask.name, "見積承認ワークフローの編集後名称");
  assert.equal(restoredTask.pct, 70);
  assert.equal(restoredTask.nameJa, task.nameJa);
  assert.equal(restoredTask.checklistRef, task.checklistRef);
  assert.deepEqual(restored.calendar, plan.calendar);
  assert.deepEqual(restored.tickets, plan.tickets);
  assert.deepEqual(restored.org, plan.org);
});

test("旧形式および破損した WBS 行識別子を拒否する", async () => {
  const plan = await showcasePlan();

  const legacy = new ExcelJS.Workbook();
  const legacySheet = legacy.addWorksheet("WBS");
  legacySheet.addRow(["ID", "作業項目"]);
  legacySheet.addRow(["1", "旧形式の行"]);
  const legacyInput = new ExcelJS.Workbook();
  await legacyInput.xlsx.load(await legacy.xlsx.writeBuffer());
  assert.throws(() => readWorkbook(legacyInput), /pmo-kit で出力した Excel のみ取り込めます/);

  const exported = new ExcelJS.Workbook();
  fillWorkbook(exported, plan);
  const headerValues = exported.getWorksheet("WBS")!.getRow(1).values;
  assert.ok(Array.isArray(headerValues));
  const markerColumn = headerValues.findIndex((value) => value === "__pmo_row");
  assert.ok(markerColumn > 0);
  exported.getWorksheet("WBS")!.getCell(2, markerColumn).value = "破損した行 ID";
  const damagedInput = new ExcelJS.Workbook();
  await damagedInput.xlsx.load(await exported.xlsx.writeBuffer());
  assert.throws(() => readWorkbook(damagedInput), /行識別情報が不正または重複しています/);
});

test("旧値と手入力状態履歴をネイティブ Excel の PlanJson で保持する", async () => {
  const plan = await showcasePlan();
  plan.meta.overallStatus = "GREEN";
  plan.manualStatusHistory = [
    { status: "AMBER", reason: "確認待ち", declaredBy: "申告者", effectiveFrom: "2026-09-01", effectiveUntil: "2026-09-10", recordedAt: "2026-09-01T00:00:00Z" },
    { status: "RED", reason: "対応遅延", declaredBy: "責任者", effectiveFrom: "2026-09-11", effectiveUntil: "2026-09-30", recordedAt: "2026-09-11T00:00:00Z" },
  ];
  const restored = await roundTrip(plan);
  assert.equal(restored.meta.overallStatus, "GREEN");
  assert.deepEqual(restored.manualStatusHistory, plan.manualStatusHistory);
  assert.deepEqual(JSON.parse(JSON.stringify(restored)).manualStatusHistory, plan.manualStatusHistory);
});
