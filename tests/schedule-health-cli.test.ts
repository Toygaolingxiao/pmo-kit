import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/schedule-health-cli.ts", ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

test("明示した閾値と全作業の根拠を JSON として返す", () => {
  const result = run("--in", "examples/development/project-plan.json", "--long-days", "7");
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.scope, "全 WBS 作業定義（親作業を含む）");
  assert.equal(output.calendarPolicy, "暦日・休日調整なし");
  assert.equal(output.standardCompliance, "未評価");
  assert.equal(output.result.longDurationThresholdDays, 7);
  assert.ok(output.result.denominator.allTaskDefinitionCount > 0);
  assert.ok(output.result.checks.some((check: { code: string }) => check.code === "long-duration"));
});

test("閾値の省略・不正値・重複と不正な入力ファイルを拒否する", () => {
  for (const args of [
    ["--in", "examples/development/project-plan.json"],
    ["--in", "examples/development/project-plan.json", "--long-days", "-1"],
    ["--in", "examples/development/project-plan.json", "--long-days", "Infinity"],
    ["--in", "examples/development/project-plan.json", "--long-days", "7", "--long-days", "8"],
    ["--in", "存在しない計画.json", "--long-days", "7"],
  ]) {
    const result = run(...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /排程の検査に失敗しました/);
    assert.equal(result.stdout, "");
  }
});

test("ヘルプは制約と閾値の明示を説明する", () => {
  const result = run("--help");
  assert.equal(result.status, 0);
  assert.match(result.stdout, /利用者が明示/);
  assert.match(result.stdout, /DCMA/);
});
