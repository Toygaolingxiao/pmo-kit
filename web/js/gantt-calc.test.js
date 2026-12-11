import assert from "node:assert/strict";
import test from "node:test";
import { getProgressLineDate } from "./gantt-calc.js";

const statusDate = "2026-09-16";

function iso(task) {
  return getProgressLineDate(task, task, statusDate).toISOString().slice(0, 10);
}

test("稲妻線は完了を基準日に揃える", () => {
  assert.equal(iso({ start: "2026-09-01", end: "2026-09-10", pct: 100, status: "done" }), statusDate);
});

test("稲妻線は進行中を進捗の位置に置く", () => {
  assert.equal(iso({ start: "2026-09-14", end: "2026-09-18", pct: 50, status: "in_progress" }), "2026-09-16");
});

test("稲妻線は未来の未着手を基準日に揃える", () => {
  assert.equal(iso({ start: "2026-09-20", end: "2026-09-22", pct: 0, status: "todo" }), statusDate);
});

test("稲妻線は過ぎた未着手を開始日に打つ", () => {
  assert.equal(iso({ start: "2026-09-10", end: "2026-09-20", pct: 0, status: "todo" }), "2026-09-10");
});
