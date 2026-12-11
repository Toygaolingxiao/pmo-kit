import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { getReportBytes, verifyReportSnapshot } from "../src/domain/report-snapshot.ts";
import { buildWeeklyReport, weeklyReportContext } from "./js/weekly.js";
import { createReportSnapshotRepository } from "./report-snapshot-repository.js";
import { appendWeeklySnapshot, weeklyProjectId, weeklySnapshotRequest } from "./weekly-snapshot.js";

const plan = JSON.parse(readFileSync(new URL("../examples/development/project-plan.json", import.meta.url), "utf8"));
const context = weeklyReportContext(plan, {
  statusDate: "2026-12-11",
  periodStart: "2026-12-05",
  periodEnd: "2026-12-11",
  generatedAt: "2026-12-11T16:30:00+09:00",
  timeZone: "Asia/Tokyo",
});
const markdown = buildWeeklyReport(plan, context);

function memoryAdapter() {
  const records = new Map();
  return {
    async append(record) {
      if (records.has(record.id)) return { status: "exists" };
      records.set(record.id, structuredClone(record));
      return { status: "inserted" };
    },
    async get(id) {
      return records.has(id) ? structuredClone(records.get(id)) : null;
    },
    async list() {
      return structuredClone([...records].map(([key, record]) => ({ key, record })));
    },
  };
}

test("表示中の週次本文を追加保存し、計画を変えた後も同じバイトを返す", async () => {
  const current = structuredClone(plan);
  const repository = createReportSnapshotRepository({
    adapter: memoryAdapter(),
    verifyReportSnapshot,
  });
  const saved = await appendWeeklySnapshot({
    repository,
    markdown,
    context,
    plan: current,
    id: "weekly-test-1",
  });
  current.meta.projectName = "変更後の名称";
  const again = await repository.get("weekly-test-1");
  const bytes = await getReportBytes(again.snapshot);

  assert.equal(saved.id, "weekly-test-1");
  assert.equal(saved.projectId, "PMO-KIT-DEV");
  assert.equal(weeklyProjectId(current), "PMO-KIT-DEV");
  assert.deepEqual(bytes, new TextEncoder().encode(markdown));
  assert.equal(new TextDecoder().decode(bytes), markdown);
  assert.equal(again.snapshot.generatedAt, context.generatedAt);
  assert.match(markdown, new RegExp(context.generatedAt.replace(/[.]/g, "\\.")));
  assert.equal(again.snapshot.timeZone, "Asia/Tokyo");
  assert.deepEqual(again.snapshot.period, { start: "2026-12-05", end: "2026-12-11" });
  assert.equal(again.snapshot.project.revision, "1:0");
  assert.equal(again.snapshot.inputSnapshot.plan.meta.projectName, "pmo-kit WBS 開発プロジェクト");
  await assert.rejects(
    appendWeeklySnapshot({ repository, markdown, context, plan, id: "weekly-test-1" }),
    /上書きしません/,
  );
});

test("プロジェクトの識別子がない計画は保存しない", () => {
  const blank = { ...plan, meta: { ...plan.meta, projectCode: "  ", projectName: "" } };
  assert.throws(
    () => weeklySnapshotRequest({ markdown, context, plan: blank, id: "weekly-blank" }),
    /プロジェクトコードまたはプロジェクト名/,
  );
});
