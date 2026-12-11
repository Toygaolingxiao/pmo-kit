import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import {
  calculateCriticalPath,
  type CriticalPathInput,
  type CriticalPathRelationship,
  type CriticalPathTask,
  type CriticalPathTaskResult,
} from "./critical-path.ts";

type ExistingScheduleResult = {
  byId: Record<string, { slack: number | null; critical: boolean; cycle: boolean }>;
  criticalIds: string[];
};

type ExistingRelationship = Pick<CriticalPathRelationship, "predecessorId" | "type" | "lagDays">;
type ExistingSchedule = (
  tasks: Array<{ id: string; start: string; end: string; relations: ExistingRelationship[] }>,
) => ExistingScheduleResult;
const scheduleModule: { analyzeSchedule: ExistingSchedule } = createRequire(import.meta.url)("../../web/js/schedule.js");
const { analyzeSchedule } = scheduleModule;

function known(input: CriticalPathInput): Extract<ReturnType<typeof calculateCriticalPath>, { status: "KNOWN" }> {
  const result = calculateCriticalPath(input);
  if (result.status === "UNKNOWN") throw new Error(result.reasons.join(" "));
  return result;
}

function unknown(value: unknown, reason: RegExp) {
  const result = calculateCriticalPath(value);
  assert.equal(result.status, "UNKNOWN");
  if (result.status === "UNKNOWN") assert.match(result.reasons.join(" "), reason);
  return result;
}

function task(
  result: Extract<ReturnType<typeof calculateCriticalPath>, { status: "KNOWN" }>,
  id: string,
): CriticalPathTaskResult {
  const found = result.tasks.find((item) => item.id === id);
  assert.ok(found, `作業「${id}」が結果にありません`);
  return found;
}

function currentScheduleResult(input: CriticalPathInput) {
  const tasks = input.tasks.map((item) => {
    const duration = item.durationDays ?? dateDuration(item.start!, item.end!);
    const end = new Date(Date.parse("2026-01-01T00:00:00Z") + (duration - 1) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const relations = input.relationships
      .filter((relation) => relation.successorId === item.id)
      .map((relation) => ({
        predecessorId: relation.predecessorId,
        type: relation.type,
        lagDays: relation.lagDays,
      }));
    return { id: item.id, start: "2026-01-01", end, relations };
  });
  return analyzeSchedule(tasks);
}

function dateDuration(start: string, end: string) {
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
}

test("日付範囲は開始日・終了日を含む暦日工期にし、終了を境界時刻で返す", () => {
  const result = known({
    tasks: [{ id: "A", start: "2026-12-11", end: "2026-12-13" }],
    relationships: [],
  });

  assert.equal(result.calendarPolicy, "暦日・休日調整なし");
  assert.equal(result.projectFinish, 3);
  assert.deepEqual(result.tasks, [{
    id: "A",
    durationDays: 3,
    start: 0,
    end: 3,
    lateStart: 0,
    lateEnd: 3,
    totalFloat: 0,
    critical: true,
  }]);
  assert.match(result.assumptions.join(" "), /終了日を含まない境界時刻/);
  assert.match(result.assumptions.join(" "), /固定日付の制約にはしません/);
  assert.match(result.assumptions.join(" "), /資源制約/);
});

test("FS・SS・FF・SF は正負 lag を含む関係点の制約を手計算どおり適用する", () => {
  const cases: Array<{
    relation: CriticalPathRelationship;
    duration: number;
    expected: [number, number, number];
  }> = [
    { relation: { predecessorId: "A", successorId: "B", type: "FS", lagDays: 2 }, duration: 2, expected: [5, 7, 0] },
    { relation: { predecessorId: "A", successorId: "B", type: "SS", lagDays: -1 }, duration: 2, expected: [0, 2, 1] },
    { relation: { predecessorId: "A", successorId: "B", type: "FF", lagDays: 1 }, duration: 2, expected: [2, 4, 0] },
    { relation: { predecessorId: "A", successorId: "B", type: "SF", lagDays: -1 }, duration: 1, expected: [0, 1, 2] },
  ];

  for (const { relation, duration, expected } of cases) {
    const result = known({
      tasks: [{ id: "A", durationDays: 3 }, { id: "B", durationDays: duration }],
      relationships: [relation],
    });
    const successor = task(result, "B");
    assert.deepEqual([successor.start, successor.end, successor.totalFloat], expected, relation.type);
  }
});

test("複数先行の合流点は最も遅い制約に従い、複数のクリティカル作業を返す", () => {
  const result = known({
    tasks: [
      { id: "A", durationDays: 4 },
      { id: "B", durationDays: 2 },
      { id: "C", durationDays: 1 },
      { id: "D", durationDays: 1 },
    ],
    relationships: [
      { predecessorId: "A", successorId: "C", type: "FS", lagDays: 0 },
      { predecessorId: "B", successorId: "C", type: "FS", lagDays: 0 },
      { predecessorId: "C", successorId: "D", type: "FS", lagDays: 0 },
    ],
  });

  assert.deepEqual([task(result, "C").start, task(result, "C").end], [4, 5]);
  assert.deepEqual(result.criticalTaskIds, ["A", "C", "D"]);
  assert.equal(task(result, "B").totalFloat, 2);
});

test("ゼロ工期作業を含む FS lag 0 は境界時刻を共有する", () => {
  const result = known({
    tasks: [{ id: "milestone", durationDays: 0 }, { id: "work", durationDays: 2 }],
    relationships: [{ predecessorId: "milestone", successorId: "work", type: "FS", lagDays: 0 }],
  });

  assert.deepEqual([task(result, "milestone").start, task(result, "milestone").end], [0, 0]);
  assert.deepEqual([task(result, "work").start, task(result, "work").end], [0, 2]);
  assert.equal(result.projectFinish, 2);
});

test("手算ネットワークの時差は既存 schedule.js と一致する", () => {
  const input: CriticalPathInput = {
    tasks: [
      { id: "A", durationDays: 3 },
      { id: "B", durationDays: 2 },
      { id: "C", durationDays: 1 },
      { id: "D", durationDays: 2 },
      { id: "E", durationDays: 2 },
    ],
    relationships: [
      { predecessorId: "A", successorId: "C", type: "FS", lagDays: 1 },
      { predecessorId: "B", successorId: "C", type: "SS", lagDays: 0 },
      { predecessorId: "C", successorId: "D", type: "FF", lagDays: -1 },
      { predecessorId: "A", successorId: "E", type: "SF", lagDays: -1 },
    ],
  };
  const result = known(input);
  const existing = currentScheduleResult(input);

  assert.deepEqual(
    result.tasks.map((item) => [item.id, item.totalFloat, item.critical]),
    Object.entries(existing.byId).map(([id, value]) => [id, value.slack, value.critical]),
  );
  assert.deepEqual(result.criticalTaskIds, existing.criticalIds);
});

test("先行作業欠落、未対応関係、日付工期の矛盾、循環を UNKNOWN として説明する", () => {
  unknown({
    tasks: [{ id: "A", durationDays: 1 }],
    relationships: [{ predecessorId: "missing", successorId: "A", type: "FS", lagDays: 0 }],
  }, /先行作業「missing」が存在しません/);
  unknown({
    tasks: [{ id: "A", durationDays: 1 }, { id: "B", durationDays: 1 }],
    relationships: [{ predecessorId: "A", successorId: "B", type: "SFx", lagDays: 0 }],
  }, /FS、SS、FF、SF/);
  unknown({
    tasks: [{ id: "A", start: "2026-02-30", end: "2026-03-01" }],
    relationships: [],
  }, /有効な YYYY-MM-DD/);
  unknown({
    tasks: [{ id: "A", start: "2026-01-01", end: "2026-01-02", durationDays: 2 }],
    relationships: [],
  }, /どちらか一方/);
});

test("循環を構成する作業だけを報告し、循環下流は循環作業に含めない", () => {
  const result = unknown({
    tasks: [
      { id: "upstream", durationDays: 1 },
      { id: "cycle-a", durationDays: 1 },
      { id: "cycle-b", durationDays: 1 },
      { id: "downstream", durationDays: 1 },
    ],
    relationships: [
      { predecessorId: "upstream", successorId: "cycle-a", type: "FS", lagDays: 0 },
      { predecessorId: "cycle-a", successorId: "cycle-b", type: "FS", lagDays: 0 },
      { predecessorId: "cycle-b", successorId: "cycle-a", type: "FS", lagDays: 0 },
      { predecessorId: "cycle-b", successorId: "downstream", type: "FS", lagDays: 0 },
    ],
  }, /循環があります/);

  assert.equal(result.status, "UNKNOWN");
  if (result.status === "UNKNOWN") assert.deepEqual(result.cycleTaskIds, ["cycle-a", "cycle-b"]);
});

test("不正な工期・lag・ID 重複は理由付き UNKNOWN とする", () => {
  unknown({ tasks: [{ id: "A" }], relationships: [] }, /start\/end の両方または durationDays/);
  unknown({ tasks: [{ id: "A", durationDays: -1 }], relationships: [] }, /0 以上の安全な整数/);
  unknown({
    tasks: [{ id: "A", durationDays: 0 }, { id: "B", durationDays: 0 }],
    relationships: [{ predecessorId: "A", successorId: "B", type: "FS", lagDays: 0.5 }],
  }, /lagDays は安全な整数/);
  const duplicate: CriticalPathTask[] = [{ id: "A", durationDays: 0 }, { id: "A", durationDays: 1 }];
  unknown({ tasks: duplicate, relationships: [] }, /重複しています/);
});
