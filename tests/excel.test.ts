import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import { exportWorkbook, importWorkbook } from "../src/excel.ts";
import { checkBaselineProtection } from "../src/domain/baseline-protection.ts";
import { prepareProjectPlan } from "../src/domain/project-plan.ts";
import { compareImportBaselines, fillWorkbook, readWorkbook } from "../web/js/excel-io.js";

test("CLI とブラウザーの共通読込で表示シートの編集を反映する", async () => {
  const prefix = path.join(process.cwd(), `.excel-test-${randomUUID()}`);
  const excel = `${prefix}.xlsx`;
  const json = `${prefix}.json`;
  try {
    const plan = prepareProjectPlan(JSON.parse(await fs.readFile("examples/development/project-plan.json", "utf8"))).plan;
    await exportWorkbook(plan, excel);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(excel);
    workbook.getWorksheet("WBS")!.getCell("B2").value = "CLI の編集";
    await workbook.xlsx.writeFile(excel);
    const imported = await importWorkbook(excel);
    assert.equal(imported.wbs[0].name, "CLI の編集");
    assert.deepEqual(imported.tickets, plan.tickets);
    execFileSync(process.execPath, ["--import", "tsx", "src/excel.ts", "--in", excel, "--out", json]);
    const result = JSON.parse(await fs.readFile(json, "utf8"));
    assert.equal(result.wbs[0].name, "CLI の編集");
    assert.deepEqual(result.tickets, plan.tickets);
  } finally {
    await Promise.all([fs.rm(excel, { force: true }), fs.rm(json, { force: true })]);
  }
});

test("JSON 候補の基線追加・不変・競合を副作用なく比較する", () => {
  const baseline = { id: "B-1", frozenAt: "2026-01-01", tasks: [{ id: "T-1", start: "2026-01-01" }] };
  const existing = { baselines: [baseline] };
  const unchanged = structuredClone(existing);
  const added = { baselines: [structuredClone(baseline), { id: "B-2", tasks: [] }] };
  const changed = structuredClone(added);
  changed.baselines[0].tasks[0].start = "2026-02-01";
  const original = structuredClone(changed);
  assert.deepEqual(compareImportBaselines(existing, unchanged, checkBaselineProtection), {
    allowed: true, addedIds: [], unchangedIds: ["B-1"], issues: [],
  });
  assert.deepEqual(compareImportBaselines(existing, added, checkBaselineProtection), {
    allowed: true, addedIds: ["B-2"], unchangedIds: ["B-1"], issues: [],
  });
  const result = compareImportBaselines(existing, changed, checkBaselineProtection);
  assert.equal(result.allowed, false);
  assert.deepEqual(result.addedIds, ["B-2"]);
  assert.deepEqual(result.unchangedIds, []);
  assert.equal(result.issues[0].code, "changed");
  assert.deepEqual(result.issues[0].paths, ["/tasks/0/start"]);
  assert.match(result.issues[0].reason, /変更できません/);
  assert.deepEqual(changed, original);
  const removed = compareImportBaselines(existing, { baselines: [] }, checkBaselineProtection);
  assert.equal(removed.issues[0].code, "removed");
  assert.match(removed.issues[0].reason, /削除できません/);
  const duplicate = compareImportBaselines(existing, { baselines: [baseline, baseline] }, checkBaselineProtection);
  assert.equal(duplicate.issues[0].code, "duplicate-id");
  assert.deepEqual(duplicate.unchangedIds, []);
  const invalid = compareImportBaselines(existing, { baselines: null }, checkBaselineProtection);
  assert.equal(invalid.allowed, false);
  assert.equal(invalid.issues[0].code, "invalid");
  assert.match(invalid.issues[0].reason, /配列/);
  assert.deepEqual(invalid.unchangedIds, []);
  assert.deepEqual(compareImportBaselines({}, {}, checkBaselineProtection).unchangedIds, []);
  assert.throws(() => compareImportBaselines(existing, unchanged, undefined), /判定関数が必要/);
});

test("Excel の通常読込は制限せず、読込後に既存計画と基線を比較する", () => {
  const existing = {
    wbs: [],
    baselines: [{ id: "B-1", frozenAt: "2026-01-01", author: "担当", tasks: [{ id: "T-1", start: "2026-01-01", end: "2026-01-02", effortDays: 2 }] }],
  };
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, existing);
  const sheet = workbook.getWorksheet("Baselines")!;
  const unchanged = readWorkbook(workbook);
  assert.deepEqual(compareImportBaselines(existing, unchanged, checkBaselineProtection).unchangedIds, ["B-1"]);
  sheet.getCell("E2").value = "2026-01-03";
  const candidate = readWorkbook(workbook);
  const result = compareImportBaselines(existing, candidate, checkBaselineProtection);
  assert.equal(result.allowed, false);
  assert.equal(result.issues[0].code, "changed");
  assert.ok(result.issues[0].paths.includes("/tasks/0/start"));
  assert.equal(existing.baselines[0].tasks[0].start, "2026-01-01");
});
