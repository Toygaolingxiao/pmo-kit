import assert from "node:assert/strict";
import test from "node:test";
import { deriveHealthReport, projectHealth, taskHealth, weightedProgress } from "./project-control.ts";

const task = {
  id: "1",
  name: "設計",
  level: 1,
  start: "2026-09-14",
  end: "2026-09-18",
  pct: 40,
  status: "in_progress",
  effortDays: 5,
};

test("同じ作業・同じ基準日なら、休日があると計画消化が変わる", () => {
  const open = taskHealth(task, "2026-09-16", { weekendAutoHoliday: true, holidays: [] });
  const withHoliday = taskHealth(task, "2026-09-16", {
    weekendAutoHoliday: true,
    holidays: [{ date: "2026-09-16", name: "会社休日" }],
  });
  assert.notEqual(open.plannedPct, withHoliday.plannedPct);
  assert.equal(open.actualPct, withHoliday.actualPct);
  assert.match(withHoliday.reason, /休日を除く/);
});

test("概要と行と週次が使う遅延判定は同じ結果になる", () => {
  const calendar = { weekendAutoHoliday: true, holidays: [{ date: "2026-09-16", name: "会社休日" }] };
  const row = taskHealth(task, "2026-09-16", calendar);
  const project = projectHealth([task], "2026-09-16", calendar);
  assert.equal(project.delayedCount, row.delayed ? 1 : 0);
  assert.equal(project.plannedPct, Math.round(row.plannedPct));
});

test("開始日当日の未着手は遅延にしない", () => {
  const health = taskHealth({ ...task, pct: 0, status: "todo" }, "2026-09-14", {});
  assert.equal(health.delayed, false);
  assert.equal(health.direction, "not_started");
});

test("判定対象が空または保留だけなら UNKNOWN にして理由を返す", () => {
  const empty = projectHealth([], "2026-09-16");
  assert.equal(empty.status, "UNKNOWN");
  assert.equal(empty.actualPct, null);
  assert.match(empty.reason, /判定対象/);

  const deferred = deriveHealthReport([{ ...task, status: "deferred" }], "2026-09-16");
  assert.equal(deferred.status, "UNKNOWN");
  assert.equal(deferred.evaluatedCount, 0);
  assert.equal(deferred.reasons.length, 1);
});

test("加重進捗は末端作業の工数を重みにする", () => {
  assert.equal(weightedProgress([
    { ...task, id: "1", pct: 100, effortDays: 1 },
    { ...task, id: "2", pct: 0, effortDays: 100 },
  ]), 1);
  assert.equal(weightedProgress([]), null);
});
