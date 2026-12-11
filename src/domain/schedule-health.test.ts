import assert from "node:assert/strict";
import test from "node:test";
import { assessScheduleHealth, type ScheduleCheckCode, type ScheduleTask } from "./schedule-health.ts";

const threshold = { longDurationThresholdDays: 10 };

function task(id: string, patch: Partial<ScheduleTask> = {}): ScheduleTask {
  return {
    id,
    status: "in_progress",
    start: "2026-09-01",
    end: "2026-09-02",
    dependsOn: [],
    ...patch,
  };
}

function check(result: ReturnType<typeof assessScheduleHealth>, code: ScheduleCheckCode) {
  return result.checks.find((item) => item.code === code)!;
}

test("必須明示する長工期しきい値を検証する", () => {
  assert.throws(() => assessScheduleHealth([task("1")], undefined as never), /しきい値/);
  assert.throws(() => assessScheduleHealth([task("1")], { longDurationThresholdDays: Number.NaN }), /しきい値/);
  assert.throws(() => assessScheduleHealth([task("1")], { longDurationThresholdDays: -1 }), /しきい値/);
  assert.equal(assessScheduleHealth([task("1")], { longDurationThresholdDays: 0 }).checks.length > 0, true);
});

test("すべて・開放の作業定義分母を示し、終端状態だけを開放から除く", () => {
  const result = assessScheduleHealth([
    task("1", { status: "done" }),
    task("2", { status: "closed" }),
    task("3", { status: "deferred" }),
    task("4", { status: "todo" }),
    task("5", { status: undefined }),
  ], threshold);

  assert.equal(result.denominator.allTaskDefinitionCount, 5);
  assert.deepEqual(result.denominator.allTaskDefinitionIds, ["1", "2", "3", "4", "5"]);
  assert.equal(result.denominator.openTaskDefinitionCount, 2);
  assert.deepEqual(result.denominator.openTaskDefinitionIds, ["4", "5"]);
  assert.equal(check(result, "missing-predecessor").denominator, 2);
  assert.equal(check(result, "cycle").denominator, 5);
  assert.ok(check(result, "incomplete-data").findings.some((item) => item.taskIds.includes("5")));
  assert.equal(result.complete, false);
});

test("前置・後続不足を示し、孤立作業を重複なく説明する", () => {
  const result = assessScheduleHealth([
    task("start"),
    task("middle", { dependsOn: ["start"] }),
    task("end", { status: "todo", dependsOn: ["middle"] }),
    task("alone", { status: "todo" }),
  ], threshold);

  assert.deepEqual(check(result, "missing-predecessor").findings.map((item) => item.taskIds[0]), ["start", "alone"]);
  assert.deepEqual(check(result, "missing-successor").findings.map((item) => item.taskIds[0]), ["end", "alone"]);
  assert.deepEqual(check(result, "isolated-task").findings.map((item) => item.taskIds[0]), ["alone"]);
  assert.match(check(result, "missing-predecessor").findings[0].description, /開始点か要確認/);
});

test("無効・欠落依存を区別し、dependsOn と四種関係の前置方向を統合する", () => {
  const result = assessScheduleHealth([
    task("A"),
    task("B", { dependsOn: ["A", "absent", "B"] }),
    task("C", {
      dependsOn: [],
      relations: [
        { predecessorId: "A", type: "FS", lagDays: 0 },
        { predecessorId: "A", type: "SS", lagDays: 1 },
        { predecessorId: "A", type: "FF", lagDays: -1 },
        { predecessorId: "A", type: "SF", lagDays: 2 },
      ],
    }),
  ], threshold);

  assert.deepEqual(check(result, "missing-dependency").findings.map((item) => item.relatedTaskIds[0]), ["absent"]);
  assert.deepEqual(check(result, "invalid-dependency").findings.map((item) => item.relatedTaskIds[0]), ["B"]);
  assert.equal(check(result, "missing-successor").findings.some((item) => item.taskIds[0] === "A"), false);
  assert.deepEqual(check(result, "missing-predecessor").findings.map((item) => item.taskIds[0]), ["A"]);
  assert.equal(result.complete, false);
});

test("relations 非空時は dependsOn を無視し、差分を報告して循環グラフへ混入させない", () => {
  const result = assessScheduleHealth([
    task("A", {
      dependsOn: ["C"],
      relations: [{ predecessorId: "B", type: "FS", lagDays: 0 }],
    }),
    task("B", {
      dependsOn: ["D"],
      relations: [{ predecessorId: "A", type: "SS", lagDays: 0 }],
    }),
    task("C", {
      dependsOn: [],
      relations: [{ predecessorId: "A", type: "FF", lagDays: 0 }],
    }),
    task("D"),
    task("E", { dependsOn: ["C"] }),
  ], threshold);

  assert.deepEqual(check(result, "cycle").findings.map((item) => item.taskIds), [["A", "B"]]);
  assert.deepEqual(
    check(result, "cycle-blocked").findings.map((item) => item.taskIds[0]).sort(),
    ["C", "E"],
  );
  assert.equal(check(result, "cycle-blocked").findings.some((item) => item.taskIds[0] === "D"), false);
  assert.deepEqual(
    check(result, "ignored-dependency-conflict").findings.map((item) => [item.taskIds[0], item.relatedTaskIds]),
    [["A", ["B", "C"]], ["B", ["A", "D"]], ["C", ["A"]]],
  );
  assert.equal(result.complete, false);
});

test("未定義依存、重複 ID、自己参照を診断し、曖昧な辺で循環を作らない", () => {
  const result = assessScheduleHealth([
    task("dup", { dependsOn: ["dup"] }),
    task("dup"),
    task("orphan", { dependsOn: undefined }),
    task("invalid", { dependsOn: ["dup"] }),
  ], threshold);

  assert.ok(check(result, "incomplete-data").findings.some((item) => item.description.includes("重複")));
  assert.ok(check(result, "incomplete-data").findings.some((item) => item.description.includes("dependsOn")));
  assert.ok(check(result, "invalid-dependency").findings.some((item) => item.description.includes("自身")));
  assert.ok(check(result, "invalid-dependency").findings.some((item) => item.description.includes("重複")));
  assert.equal(check(result, "cycle").findings.length, 0);
  assert.equal(result.complete, false);
});

test("実績終了が開始より前の矛盾と、actualStart 欠落を別々に扱う", () => {
  const result = assessScheduleHealth([
    task("contradiction", { actualStart: "2026-09-10", actualEnd: "2026-09-09" }),
    task("incomplete", { actualEnd: "2026-09-11" }),
    task("in-progress", { actualStart: "2026-09-11" }),
  ], threshold);

  assert.deepEqual(check(result, "actual-date-contradiction").findings.map((item) => item.taskIds[0]), ["contradiction"]);
  assert.ok(check(result, "incomplete-data").findings.some((item) => item.taskIds[0] === "incomplete"));
  assert.equal(check(result, "actual-date-contradiction").findings.some((item) => item.taskIds[0] === "incomplete"), false);
});

test("暦日を両端含みで数え、明示しきい値を超えた計画期間のみ報告する", () => {
  const result = assessScheduleHealth([
    task("equal", { start: "2026-09-01", end: "2026-09-10" }),
    task("long", { start: "2026-09-01", end: "2026-09-11" }),
    task("bad-date", { start: "2026-02-30", end: "2026-09-11" }),
    task("missing-date", { start: undefined }),
  ], threshold);

  assert.deepEqual(check(result, "long-duration").findings.map((item) => item.taskIds[0]), ["long"]);
  assert.match(check(result, "long-duration").findings[0].description, /11 暦日.*しきい値 10 日/);
  assert.equal(check(result, "long-duration").findings.some((item) => item.taskIds[0] === "bad-date"), false);
  assert.equal(result.complete, false);
});

test("循環 SCC と循環で順序を確定できない全下流を ID 付きで示す", () => {
  const result = assessScheduleHealth([
    task("A", { dependsOn: ["B"] }),
    task("B", { dependsOn: ["A"] }),
    task("C", { dependsOn: ["B"] }),
    task("D", { dependsOn: ["C"] }),
    task("E"),
  ], threshold);

  assert.deepEqual(check(result, "cycle").findings.map((item) => item.taskIds), [["A", "B"]]);
  assert.deepEqual(check(result, "cycle-blocked").findings.map((item) => item.taskIds[0]).sort(), ["C", "D"]);
  assert.ok(check(result, "cycle-blocked").findings.every((item) => item.relatedTaskIds.join(",") === "A,B"));
  assert.equal(result.complete, true);
});

test("循環群を一つにまとめ、複数循環からの下流到達を重複報告しない", () => {
  const result = assessScheduleHealth([
    task("A", { dependsOn: ["B"] }),
    task("B", { dependsOn: ["A"] }),
    task("X", { dependsOn: ["Y"] }),
    task("Y", { dependsOn: ["X"] }),
    task("join", { dependsOn: ["B", "Y"] }),
  ], threshold);

  assert.equal(check(result, "cycle").findings.length, 2);
  assert.equal(check(result, "cycle-blocked").findings.length, 1);
  assert.deepEqual(check(result, "cycle-blocked").findings[0].relatedTaskIds, ["A", "B", "X", "Y"]);
});

test("不正日付、日付範囲の矛盾、空計画を緑扱いせず保守的に扱う", () => {
  const invalid = assessScheduleHealth([
    task("bad-range", { start: "2026-09-10", end: "2026-09-01" }),
    task("bad-actual", { actualStart: "2026-02-30" }),
  ], threshold);
  assert.equal(invalid.complete, false);
  assert.equal(check(invalid, "long-duration").findings.length, 0);
  assert.equal(check(invalid, "incomplete-data").findings.length > 0, true);

  const empty = assessScheduleHealth([], threshold);
  assert.equal(empty.complete, false);
  assert.equal(empty.denominator.allTaskDefinitionCount, 0);
  assert.equal(check(empty, "incomplete-data").findings[0].taskIds.length, 0);
});

test("元の入力データを変更しない", () => {
  const source = [task("A"), task("B", {
    dependsOn: ["A"],
    relations: [{ predecessorId: "A", type: "FS", lagDays: 0 }],
  })];
  const before = structuredClone(source);
  assessScheduleHealth(source, threshold);
  assert.deepEqual(source, before);
});
