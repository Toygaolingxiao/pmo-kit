import ExcelJS from "exceljs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prepareProjectPlan, type ProjectPlan } from "./domain/project-plan.ts";

async function sheetApi() {
  const href = new URL("../web/js/excel-io.js", import.meta.url).href;
  return import(href) as Promise<{
    fillWorkbook: (workbook: ExcelJS.Workbook, plan: ProjectPlan) => void;
    readWorkbook: (workbook: ExcelJS.Workbook) => ProjectPlan;
  }>;
}

export async function exportWorkbook(plan: ProjectPlan, outputFile: string) {
  const { fillWorkbook } = await sheetApi();
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  await workbook.xlsx.writeFile(outputFile);
}

export async function importWorkbook(inputFile: string): Promise<ProjectPlan> {
  const { readWorkbook } = await sheetApi();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(inputFile);
  return readWorkbook(workbook);
}

async function main() {
  const args = process.argv.slice(2);
  const input = args[args.indexOf("--in") + 1];
  const output = args[args.indexOf("--out") + 1];
  if (!input || !output) throw new Error("使い方: tsx src/excel.ts --in input.json|input.xlsx --out output.xlsx|output.json");
  if (path.extname(input).toLowerCase() === ".xlsx") {
    await fs.writeFile(output, JSON.stringify(prepareProjectPlan(await importWorkbook(input)).plan, null, 2));
  } else {
    await exportWorkbook(prepareProjectPlan(JSON.parse(await fs.readFile(input, "utf8"))).plan, output);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
