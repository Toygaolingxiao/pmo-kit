import assert from "node:assert/strict";
import test from "node:test";
import {
  compareProjectPlans,
  PLAN_DIFF_COMPARISON_VERSION,
  PLAN_DIFF_RULE_VERSION,
} from "./plan-diff.ts";
import type { ProjectPlan } from "./project-plan.ts";

function task(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `作業 ${id}`,
    level: 1,
    type: "task",
    status: "todo",
    pct: 0,
    owner: "担当A",
    sprint: "SP-1",
    start: "2026-01-01",
    end: "2026-01-02",
    effortDays: 2,
    dependsOn: [],
    deliverable: "",
    checklistRef: "",
    ...overrides,
  };
}

function plan(
  wbs: Array<Record<string, unknown>> = [],
  milestones: Array<Record<string, unknown>> = [],
): ProjectPlan {
  return {
    schemaVersion: 1,
    meta: {
      projectName: "差分テスト",
      planStart: "2026-01-01",
      planEnd: "2026-12-31",
      dataDate: "2026-01-01",
    },
    milestones,
    sprints: [],
    roles: [],
    raci: [],
    raid: [],
    tickets: [],
    wbs,
  } as unknown as ProjectPlan;
}

test("安定 ID を使い追加・削除・変更・未変更を分類し、値と比較版を返す", () => {
  const result = compareProjectPlans(
    plan(
      [task("keep"), task("remove")],
      [{ id: "m-keep", name: "門", date: "2026-01-01", status: "todo", exitCriteria: "" }],
    ),
    plan(
      [task("keep", { owner: "担当B", pct: 25 }), task("add")],
      [
        { id: "m-keep", name: "門", date: "2026-01-01", status: "todo", exitCriteria: "" },
        { id: "m-add", name: "新しい門", date: "2026-02-01", status: "planned", exitCriteria: "" },
      ],
    ),
  );

  assert.equal(result.ruleVersion, PLAN_DIFF_RULE_VERSION);
  assert.equal(result.comparisonVersion, PLAN_DIFF_COMPARISON_VERSION);
  assert.deepEqual(result.entries.map(({ entity, id, change }) => [entity, id, change]), [
    ["wbs", "add", "added"],
    ["wbs", "keep", "changed"],
    ["wbs", "remove", "removed"],
    ["milestone", "m-add", "added"],
    ["milestone", "m-keep", "unchanged"],
  ]);
  const changedTask = result.entries.find(({ id }) => id === "keep");
  assert.ok(changedTask);
  assert.deepEqual(changedTask.fields, [
    { field: "owner", approved: { kind: "scalar", value: "担当A" }, fact: { kind: "scalar", value: "担当B" } },
    { field: "pct", approved: { kind: "scalar", value: 0 }, fact: { kind: "scalar", value: 25 } },
  ]);
  assert.deepEqual(result.entries.find(({ id }) => id === "remove")?.approved, {
    kind: "object",
    value: {
      checklistRef: { kind: "scalar", value: "" },
      deliverable: { kind: "scalar", value: "" },
      dependsOn: { kind: "array", value: [] },
      effortDays: { kind: "scalar", value: 2 },
      end: { kind: "scalar", value: "2026-01-02" },
      level: { kind: "scalar", value: 1 },
      name: { kind: "scalar", value: "作業 remove" },
      owner: { kind: "scalar", value: "担当A" },
      pct: { kind: "scalar", value: 0 },
      sprint: { kind: "scalar", value: "SP-1" },
      start: { kind: "scalar", value: "2026-01-01" },
      status: { kind: "scalar", value: "todo" },
      type: { kind: "scalar", value: "task" },
    },
  });
});

test("入力順序と依存リスト順序は安定した出力や意味上の差分を変えない", () => {
  const first = plan([
    task("2", {
      dependsOn: ["unknown", "1"],
      relations: [
        { predecessorId: "1", type: "FS", lagDays: 0 },
        { predecessorId: "unknown", type: "SS", lagDays: 2 },
      ],
    }),
    task("1"),
  ]);
  const reordered = plan([
    task("1"),
    task("2", {
      dependsOn: ["1", "unknown"],
      relations: [
        { predecessorId: "unknown", type: "SS", lagDays: 2 },
        { predecessorId: "1", type: "FS", lagDays: 0 },
      ],
    }),
  ]);
  const result = compareProjectPlans(first, reordered);
  assert.deepEqual(result.entries.map(({ id, change, fields }) => [id, change, fields]), [
    ["1", "unchanged", []],
    ["2", "unchanged", []],
  ]);
});

test("依存関係・期間・担当・進捗の変更を個別に示し、未知の参照 ID も保持する", () => {
  const result = compareProjectPlans(
    plan([task("1", {
      start: "2026-01-01",
      end: "2026-01-02",
      effortDays: 2,
      dependsOn: ["missing-task"],
      relations: [{ predecessorId: "missing-task", type: "FS", lagDays: 0 }],
    })]),
    plan([task("1", {
      start: "2026-01-02",
      end: "2026-01-05",
      effortDays: 4,
      owner: "担当B",
      pct: 50,
      dependsOn: ["missing-task", "other-missing-task"],
      relations: [{ predecessorId: "missing-task", type: "SS", lagDays: 1 }],
    })]),
  );
  assert.equal(result.entries[0].change, "changed");
  assert.deepEqual(result.entries[0].fields.map(({ field }) => field), [
    "dependsOn",
    "effortDays",
    "end",
    "owner",
    "pct",
    "relations",
    "start",
  ]);
});

test("欠落属性、明示的な undefined と null は異なる値として扱う", () => {
  const result = compareProjectPlans(
    plan([task("1")]),
    plan([
      task("1", {
        acceptance: null,
        evidence: undefined,
      }),
    ]),
  );
  assert.deepEqual(result.entries[0].fields, [
    { field: "acceptance", approved: { kind: "missing" }, fact: { kind: "null" } },
    { field: "evidence", approved: { kind: "missing" }, fact: { kind: "undefined" } },
  ]);
});

test("未知の領域フィールドとネスト値を比較し、出力と入力の参照を分離する", () => {
  const nested = { labels: ["A", { code: 2 }] };
  const approved = plan([task("1", { extension: nested })]);
  const fact = plan([task("1", { extension: { labels: ["A", { code: 3 }] } })]);
  const before = structuredClone(approved);
  const factBefore = structuredClone(fact);
  const result = compareProjectPlans(approved, fact);
  assert.deepEqual(approved, before);
  assert.deepEqual(fact, factBefore);
  assert.equal(result.entries[0].fields[0].field, "extension");
  nested.labels[1] = { code: 9 };
  assert.deepEqual(result.entries[0].fields[0].approved, {
    kind: "object",
    value: {
      labels: {
        kind: "array",
        value: [
          { kind: "scalar", value: "A" },
          { kind: "object", value: { code: { kind: "scalar", value: 2 } } },
        ],
      },
    },
  });
});

test("WBS とマイルストーンの欠落 ID・重複 ID を明示的に拒否する", () => {
  assert.throws(() => compareProjectPlans(plan([task("")]), plan()), /wbs\[0\]\.id.*ID/);
  assert.throws(() => compareProjectPlans(plan([task("1"), task("1")]), plan()), /重複 ID/);
  assert.throws(
    () => compareProjectPlans(plan([], [{ name: "門" }]), plan()),
    /milestones\[0\]\.id.*ID/,
  );
  assert.throws(
    () => compareProjectPlans(
      plan([], [{ id: "m1" }, { id: "m1" }]),
      plan(),
    ),
    /重複 ID/,
  );
});

test("比較対象の循環値を再帰で破綻させず明示的に拒否する", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  assert.throws(
    () => compareProjectPlans(plan([task("1", { extension: cycle })]), plan()),
    /循環参照/,
  );

  const unrelatedCycle = plan([task("1")]);
  (unrelatedCycle.meta as Record<string, unknown>).ignoredCycle = cycle;
  assert.equal(compareProjectPlans(unrelatedCycle, plan([task("1")])).entries[0].change, "unchanged");
});

test("疎な配列を曖昧な値として扱わず明示的に拒否する", () => {
  const sparse: unknown[] = [];
  sparse.length = 1;
  assert.throws(
    () => compareProjectPlans(plan([task("1", { extension: sparse })]), plan()),
    /疎な配列/,
  );
});
