import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { csvEscape, mdCell, parseArgs, renderHtml, renderMermaid, renderWeekly } from "../src/render.ts";
import { prepareProjectPlan } from "../src/domain/project-plan.ts";
import { buildWeeklyReport } from "../web/js/weekly.js";

const plan: any = {
  meta: { projectName: "P", planStart: "2026-01-01", planEnd: "2026-03-31", dataDate: "2026-02-01", overallStatus: "GREEN" },
  milestones: [{ id: "M1", name: "Gate, One", date: "2026-02-01", status: "todo", exitCriteria: "ok" }],
  sprints: [], roles: [], raci: [],
  raid: [{ id: "R1", type: "Risk", title: "a|b", impact: "高", likelihood: "中", owner: "X", response: "c|d", status: "open" }],
  tickets: [],
  wbs: [
    { id: "1", name: "Phase; One", level: 1, type: "phase", status: "in_progress", pct: 50, owner: "GAO", sprint: "", start: "2026-01-01", end: "2026-02-28", effortDays: 10, dependsOn: [], deliverable: "D", checklistRef: "" },
    { id: "1.1", name: "=2+5+cmd", level: 2, type: "task", status: "todo", pct: 0, owner: "GAO", sprint: "", start: "2026-02-01", end: "2026-02-28", effortDays: 10, dependsOn: ["1"], deliverable: "D", checklistRef: "" },
    { id: "2", name: "<script>alert(1)</script>", level: 1, type: "task", status: "todo", pct: 0, owner: "GAO", sprint: "", start: "2026-03-01", end: "2026-03-31", effortDays: 5, dependsOn: [], deliverable: "D", checklistRef: "" },
  ],
};

test("CSV：数式インジェクションになる先頭文字を無害化する", () => {
  assert.ok(csvEscape("=2+5+cmd").startsWith("'"));
  assert.ok(csvEscape("  @SUM(A1)").startsWith("'"));
  assert.equal(csvEscape("通常テキスト"), "通常テキスト");
});

test("Mermaid：依存関係が after で出力され、カンマ・セミコロンで構文が壊れない", () => {
  const out = renderMermaid(plan);
  assert.match(out, /after t1,/);
  assert.ok(!out.includes("Phase; One"));
  assert.ok(!out.includes("Gate, One"));
});

test("HTML：計画データのスクリプト文字列はエスケープされる", () => {
  const html = renderHtml(plan);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.match(html, /lang="ja"/);
});

test("HTML：検証を通る各表の識別子と RAID 属性もエスケープされる", () => {
  const payload = `<img src=x onerror=alert(1)>`;
  const input = structuredClone(plan);
  input.wbs = [{ ...input.wbs[0], id: payload, dependsOn: [], sprint: "" }];
  input.milestones[0].id = payload;
  input.roles = [{ id: payload, title: "担当", person: "GAO", focus: "" }];
  input.raid[0] = { ...input.raid[0], id: payload, impact: payload, likelihood: payload, owner: payload };
  input.sprints = [{ id: payload, name: "作業周期", start: "2026-01-01", end: "2026-01-31", goal: "" }];
  const html = renderHtml(prepareProjectPlan(input).plan);
  assert.ok(!html.includes(payload));
  assert.equal(html.split("&lt;img src=x onerror=alert(1)&gt;").length - 1, 9);
});

test("週次：RAID 表の | はエスケープされ、集計は末端口径で矛盾しない", () => {
  const md = renderWeekly(plan);
  assert.ok(md.includes("a\\|b"));
  assert.ok(md.includes("末端タスクは完了 0 件、未完了 2 件"));
});

test("mdCell：改行と | を処理する", () => {
  assert.equal(mdCell("a\nb|c"), "a b\\|c");
});

test("週次：同じ文脈なら Web と CLI は同一の報告を生成する", () => {
  const options = { statusDate: "2026-02-02", periodStart: "2026-01-20", periodEnd: "2026-02-01", generatedAt: "2026-02-04T03:04:05Z", timeZone: "Asia/Tokyo" };
  assert.equal(renderWeekly(plan, options), buildWeeklyReport(plan, options));
  assert.match(renderWeekly(plan, options), /報告期間: 2026-01-20 から 2026-02-01/);
});

test("週次：CLI 引数を実際の出力に反映し、不正な入力では出力しない", () => {
  const out = join(process.cwd(), `weekly-test-${randomUUID()}`);
  const input = join(process.cwd(), "examples", "development", "project-plan.json");
  const args = ["--in", input, "--out", out, "--status-date", "2026-02-02", "--period-start", "2026-01-20", "--period-end", "2026-02-01", "--generated-at", "2026-02-04T03:04:05Z", "--time-zone", "Asia/Tokyo"];
  try {
    execFileSync(process.execPath, ["--import", "tsx", "src/render.ts", ...args], { cwd: process.cwd() });
    const output = readFileSync(join(out, "reports", "weekly-status-latest.md"), "utf8");
    const fixture = prepareProjectPlan(JSON.parse(readFileSync(input, "utf8"))).plan;
    assert.equal(output, buildWeeklyReport(fixture, parseArgs(args).weeklyOptions));
    rmSync(out, { recursive: true, force: true });
    const invalid = spawnSync(process.execPath, ["--import", "tsx", "src/render.ts", ...args, "--period-start", "2026-02-30"], { encoding: "utf8" });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /開始日/);
    assert.throws(() => readFileSync(join(out, "reports", "weekly-status-latest.md")));
    assert.throws(() => parseArgs(["--in", input, "--time-zone"]), /値を指定/);
    assert.throws(() => parseArgs(["--in", input, "--unknown", "x"]), /不明な引数/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("CLI の概要・週報・JSON は未判定と担当不明の赤を同じ根拠で示す", () => {
  const dir = join(process.cwd(), `governance-test-${randomUUID()}`);
  const out = join(dir, "out");
  const fixture = JSON.parse(readFileSync(join(process.cwd(), "examples", "development", "project-plan.json"), "utf8"));
  fixture.meta.overallStatus = "GREEN";
  fixture.tickets[0].ballUnknown = true;
  fixture.tickets[0].id = "T-RED";
  fixture.raid[0].id = "<R-RED>";
  fixture.raid[0].owner = "";
  try {
    mkdirSync(dir);
    const input = join(dir, "plan.json");
    writeFileSync(input, JSON.stringify(fixture), "utf8");
    execFileSync(process.execPath, ["--import", "tsx", "src/render.ts", "--in", input, "--out", out,
      "--generated-at", "2026-10-01T00:00:00Z", "--time-zone", "Asia/Tokyo"], { cwd: process.cwd() });
    const html = readFileSync(join(out, "plan.html"), "utf8");
    const report = readFileSync(join(out, "reports", "weekly-status-latest.md"), "utf8");
    const summary = JSON.parse(readFileSync(join(out, "status-summary.json"), "utf8"));
    assert.match(html, /手入力 GREEN/);
    assert.match(html, /総合算出 未判定/);
    assert.match(html, /旧口径の進捗のみ/);
    assert.match(html, /RED（既知の根拠）: 課題 T-RED/);
    assert.ok(html.includes("&lt;R-RED&gt;"));
    assert.ok(!html.includes("<R-RED>"));
    assert.match(report, /算出した総合状態: 未判定/);
    assert.match(report, /RED（既知の根拠）: 課題 T-RED/);
    assert.ok(report.includes("&lt;R-RED&gt;"));
    assert.equal(summary.derivedHealth, "UNKNOWN");
    assert.equal(summary.healthConflict, null);
    assert.equal(summary.overallStatus, "GREEN");
    assert.equal(summary.governance.knownRisks[0].status, "RED");
    assert.equal(summary.progressEvidence.ruleVersion, "project-health-v1");
    assert.equal(summary.progressEvidence.actualPct, summary.actualPct);
    assert.equal(summary.legacyProgressStatus, summary.progressEvidence.legacyStatus);
    assert.ok(Array.isArray(summary.legacyProgressReasons));
    assert.equal("healthReasons" in summary, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI と Web の週報は表と各項目の HTML を同じように無害化する", () => {
  const input = structuredClone(plan);
  const payload = '<img src=x onerror=alert(1)>';
  input.meta.projectName = payload;
  input.raid[0] = { ...input.raid[0], id: payload, title: payload, owner: payload, response: payload };
  input.decisions = [{ question: payload, decider: payload, status: "open", dueDate: "2026-01-01" }];
  const options = { statusDate: "2026-02-01", generatedAt: "2026-02-01T00:00:00Z", timeZone: "UTC" };
  const report = renderWeekly(input, options);
  assert.equal(report, buildWeeklyReport(input, options));
  assert.ok(!report.includes(payload));
  assert.ok(report.includes("&lt;img src=x onerror=alert\\(1\\)&gt;"));
});

test("CLI の状態日を HTML・週報・JSON の手入力選択に共通適用する", () => {
  const dir = join(process.cwd(), `manual-status-test-${randomUUID()}`);
  const out = join(dir, "out");
  const fixture = JSON.parse(readFileSync(join(process.cwd(), "examples", "development", "project-plan.json"), "utf8"));
  fixture.meta.overallStatus = "GREEN";
  fixture.manualStatusHistory = [
    { status: "RED", reason: "重要<script>", declaredBy: "担当者", effectiveFrom: "2026-09-01", effectiveUntil: "2026-09-20", recordedAt: "2026-09-01T00:00:00Z" },
    { status: "AMBER", reason: "将来の記録", declaredBy: "責任者", effectiveFrom: "2026-10-01", effectiveUntil: "2026-10-31", recordedAt: "2026-09-15T00:00:00Z" },
  ];
  try {
    mkdirSync(dir);
    const input = join(dir, "plan.json");
    writeFileSync(input, JSON.stringify(fixture), "utf8");
    const generate = (date: string) => {
      execFileSync(process.execPath, ["--import", "tsx", "src/render.ts", "--in", input, "--out", out,
        "--status-date", date, "--generated-at", "2026-10-01T00:00:00Z", "--time-zone", "Asia/Tokyo"], { cwd: process.cwd() });
      return {
        html: readFileSync(join(out, "plan.html"), "utf8"),
        weekly: readFileSync(join(out, "reports", "weekly-status-latest.md"), "utf8"),
        summary: JSON.parse(readFileSync(join(out, "status-summary.json"), "utf8")),
      };
    };
    const active = generate("2026-09-16");
    assert.match(active.html, /手入力 RED（有効/);
    assert.match(active.html, /重要&lt;script&gt;/);
    assert.match(active.weekly, /手入力の状態: RED（状態日: 有効/);
    assert.equal(active.summary.dataDate, "2026-09-16");
    assert.equal(active.summary.overallStatus, "RED");
    assert.equal(active.summary.manualStatus.validity, "effective");
    assert.equal(active.summary.legacyOverallStatus, "GREEN");
    assert.equal(active.summary.derivedHealth, "UNKNOWN");
    const expired = generate("2026-09-25");
    assert.match(expired.html, /手入力 RED（期限切れ/);
    assert.match(expired.weekly, /手入力の状態: RED（状態日: 期限切れ/);
    assert.equal(expired.summary.manualStatus.validity, "expired");
    assert.equal(expired.summary.legacyProgressConflict, false);
    const upcoming = generate("2026-08-31");
    assert.match(upcoming.html, /手入力 RED（開始前/);
    assert.match(upcoming.weekly, /手入力の状態: RED（状態日: 開始前/);
    assert.equal(upcoming.summary.manualStatus.validity, "upcoming");
    delete fixture.manualStatusHistory;
    writeFileSync(input, JSON.stringify(fixture), "utf8");
    const legacy = generate("2026-09-16");
    assert.match(legacy.html, /手入力 GREEN（旧値/);
    assert.match(legacy.weekly, /GREEN（旧値/);
    assert.equal(legacy.summary.manualStatus.source, "legacy");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
