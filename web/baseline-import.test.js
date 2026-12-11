import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ExcelJS from "exceljs";
import { assessBaselineImport, replacementRefusal, saveRefusal } from "./baseline-import.js";
import { prepareProjectPlan } from "./js/domain/project-plan.js";
import { fillWorkbook, importPlanBuffer } from "./js/excel-io.js";

const seed = JSON.parse(await readFile(new URL("../examples/development/project-plan.json", import.meta.url), "utf8"));
const baseline = (id) => ({
  id, frozenAt: "2026-01-01T00:00:00.000Z", author: "担当",
  tasks: [{ id: "T-1", start: "2026-01-01", end: "2026-01-02", effortDays: 2 }],
});
const prepare = (plan) => prepareProjectPlan(plan).plan;
const existing = () => prepare({ ...structuredClone(seed), baselines: [baseline("B-1"), baseline("B-2")] });

async function excelCandidate(plan, edit) {
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  if (edit) edit(workbook);
  return prepare(await importPlanBuffer(ExcelJS, await workbook.xlsx.writeBuffer()));
}

test("JSON の基線変更と削除を ID、理由、項目付きで列挙し入力を変更しない", () => {
  const current = existing();
  const candidate = JSON.parse(JSON.stringify(current));
  candidate.baselines[0].tasks[0].effortDays = 3;
  candidate.baselines.pop();
  const normalized = prepare(candidate);
  const before = structuredClone(current);
  const nextBefore = structuredClone(normalized);
  const result = assessBaselineImport(current, normalized);
  assert.equal(result.allowed, false);
  assert.match(result.message, /B-1.*変更できません/);
  assert.match(result.message, /\/tasks\/0\/effortDays/);
  assert.match(result.message, /B-2.*削除できません/);
  assert.deepEqual(current, before);
  assert.deepEqual(normalized, nextBefore);
});

test("Excel 表示シートの基線変更と別計画による基線削除を拒否する", async () => {
  const current = existing();
  const edited = await excelCandidate(current, (workbook) => {
    workbook.getWorksheet("Baselines").getCell("G2").value = 9;
  });
  const changed = assessBaselineImport(current, edited);
  assert.equal(changed.allowed, false);
  assert.match(changed.message, /B-1.*変更できません/);
  assert.match(changed.message, /\/tasks\/0\/effortDays/);
  const other = structuredClone(current);
  other.meta.projectName = "別の計画";
  other.baselines = [];
  const removed = assessBaselineImport(current, await excelCandidate(other));
  assert.equal(removed.allowed, false);
  assert.match(removed.message, /B-1.*削除できません/);
  assert.match(removed.message, /B-2.*削除できません/);
});

test("JSON と Excel の既存基線が不変なら編集と新規基線追加を許可する", async () => {
  const current = existing();
  const candidate = structuredClone(current);
  candidate.meta.projectName = "更新";
  for (const next of [prepare(JSON.parse(JSON.stringify(candidate))), await excelCandidate(candidate)]) {
    const result = assessBaselineImport(current, next);
    assert.equal(result.allowed, true);
    assert.deepEqual(result.addedIds, []);
    assert.equal(result.message, "");
  }
  candidate.baselines.push(baseline("B-3"));
  for (const next of [prepare(JSON.parse(JSON.stringify(candidate))), await excelCandidate(candidate)]) {
    const result = assessBaselineImport(current, next);
    assert.equal(result.allowed, true);
    assert.deepEqual(result.addedIds, ["B-3"]);
    assert.match(result.message, /回溯理由は確認していません/);
  }
});

test("無効データ、重複 ID と未初期化の計画を拒否する", () => {
  const current = existing();
  const duplicate = { baselines: [baseline("B-1"), baseline("B-1"), baseline("B-2")] };
  const result = assessBaselineImport(current, duplicate);
  assert.equal(result.allowed, false);
  assert.match(result.message, /B-1.*重複/);
  const invalid = assessBaselineImport(current, { baselines: null });
  assert.equal(invalid.allowed, false);
  assert.match(invalid.message, /ID 不明.*配列/);
  const notReady = assessBaselineImport(null, current);
  assert.equal(notReady.allowed, false);
  assert.match(notReady.message, /読み込みが完了していません/);
});

test("元に戻す、サンプル置換、別画面の保存は既存基線を変えられない", () => {
  const current = existing();
  const removed = structuredClone(current);
  removed.baselines = [current.baselines[0]];
  const undo = replacementRefusal({
    current,
    stored: current,
    candidate: removed,
    action: "元に戻す操作",
  });
  assert.match(undo, /元に戻す操作を中止しました/);
  assert.match(undo, /B-2.*削除できません/);
  assert.equal(undo.split("削除できません").length - 1, 1);

  const edited = structuredClone(current);
  edited.wbs[0].name = "変更後";
  assert.equal(replacementRefusal({
    current,
    stored: current,
    candidate: edited,
    action: "開発サンプルの読み込み",
  }), null);

  const stored = existing();
  stored.baselines.push({
    ...stored.baselines[0],
    id: "B-9",
  });
  const save = saveRefusal(stored, current);
  assert.match(save, /保存を中止しました/);
  assert.match(save, /B-9.*削除できません/);
  assert.equal(saveRefusal(current, prepare(JSON.parse(JSON.stringify(current)))), null);
});

test("基線がない計画への追加は許可し、削除を伴う ID 変更は拒否する", () => {
  const current = existing();
  const empty = prepare({ ...structuredClone(seed), baselines: [] });
  const added = assessBaselineImport(empty, current);
  assert.equal(added.allowed, true);
  assert.deepEqual(added.addedIds, ["B-1", "B-2"]);
  const renamed = structuredClone(current);
  renamed.baselines[0].id = "B-3";
  const result = assessBaselineImport(current, renamed);
  assert.equal(result.allowed, false);
  assert.match(result.message, /B-1.*削除できません/);
});
