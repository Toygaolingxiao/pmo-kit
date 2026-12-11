import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import { exportWorkbook, importWorkbook } from "../src/excel.ts";
import { prepareProjectPlan } from "../src/domain/project-plan.ts";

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
