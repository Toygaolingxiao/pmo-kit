import { readFileSync } from "node:fs";
import { prepareProjectPlan } from "./domain/project-plan.ts";
import { assessScheduleHealth } from "./domain/schedule-health.ts";

const usage = `使い方:
  node --import tsx src/schedule-health-cli.ts --in <計画 JSON> --long-days <長工期の日数>

すべての WBS 作業定義を対象に暦日で検査します。長工期の閾値は利用者が明示してください。
結果は検査の根拠であり、DCMA 14 項目への準拠や計画の承認を意味しません。`;

function main(args: string[]): void {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(usage);
    return;
  }
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if ((key !== "--in" && key !== "--long-days") || value === undefined || value.startsWith("--") || options.has(key)) {
      throw new Error(`引数が不正です。\n${usage}`);
    }
    options.set(key, value);
  }
  const path = options.get("--in");
  const thresholdText = options.get("--long-days");
  if (!path || !thresholdText || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(thresholdText)) {
    throw new Error(`計画 JSON と 0 以上の長工期閾値を指定してください。\n${usage}`);
  }
  const threshold = Number(thresholdText);
  if (!Number.isFinite(threshold)) throw new Error("長工期の閾値は有限の数値で指定してください。");
  const plan = prepareProjectPlan(JSON.parse(readFileSync(path, "utf8"))).plan;
  const result = assessScheduleHealth(plan.wbs, { longDurationThresholdDays: threshold });
  console.log(JSON.stringify({
    scope: "全 WBS 作業定義（親作業を含む）",
    calendarPolicy: "暦日・休日調整なし",
    standardCompliance: "未評価",
    result,
  }, null, 2));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`排程の検査に失敗しました: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
