import assert from "node:assert/strict";
import test from "node:test";
import { checkBaselineProtection } from "./baseline-protection.ts";
import type { ProjectPlan } from "./project-plan.ts";

type Plan = Pick<ProjectPlan, "baselines">;

function baseline(id = "B-1"): Record<string, unknown> {
  return {
    id,
    frozenAt: "2026-01-01",
    author: "担当者",
    tasks: [
      { id: "T-1", start: "2026-01-01", end: "2026-01-02", effortDays: 2 },
      { id: "T-2", start: "2026-01-03", end: "2026-01-04" },
    ],
    extra: { z: null, a: [1, { x: true, y: "値" }] },
  };
}

function plan(...baselines: Record<string, unknown>[]): Plan {
  return { baselines } as unknown as Plan;
}

test("全ての既存項目を保護し、変更箇所と代替の一意 ID を示す", () => {
  const mutations: Array<[string, (item: any) => void]> = [
    ["/frozenAt", (item) => { item.frozenAt = "2026-01-02"; }],
    ["/author", (item) => { item.author = "別の担当者"; }],
    ["/tasks/0/id", (item) => { item.tasks[0].id = "T-3"; }],
    ["/tasks/0/start", (item) => { item.tasks[0].start = "2026-01-02"; }],
    ["/tasks/0/end", (item) => { item.tasks[0].end = "2026-01-03"; }],
    ["/tasks/0/effortDays", (item) => { item.tasks[0].effortDays = 3; }],
    ["/extra/a/1/y", (item) => { item.extra.a[1].y = "変更"; }],
    ["/extra/z", (item) => { delete item.extra.z; }],
    ["/extra/new", (item) => { item.extra.new = null; }],
    ["/tasks/1", (item) => { item.tasks.pop(); }],
  ];
  for (const [path, mutate] of mutations) {
    const changed = baseline();
    mutate(changed);
    const result = checkBaselineProtection(plan(baseline()), plan(changed));
    assert.equal(result.allowed, false, path);
    assert.equal(result.issues[0].id, "B-1");
    assert.equal(result.issues[0].code, "changed");
    assert.ok(result.issues[0].paths.includes(path), path);
    assert.match(result.issues[0].reason, /一意の ID/);
  }
});

test("オブジェクトのキー順だけの変更は許可し、配列の順序変更は拒否する", () => {
  const reordered = {
    extra: { a: [1, { y: "値", x: true }], z: null },
    tasks: [
      { effortDays: 2, end: "2026-01-02", start: "2026-01-01", id: "T-1" },
      { end: "2026-01-04", id: "T-2", start: "2026-01-03" },
    ],
    author: "担当者", frozenAt: "2026-01-01", id: "B-1",
  };
  assert.equal(checkBaselineProtection(plan(baseline()), plan(reordered)).allowed, true);
  reordered.tasks.reverse();
  const result = checkBaselineProtection(plan(baseline()), plan(reordered));
  assert.equal(result.allowed, false);
  assert.ok(result.issues[0].paths.includes("/tasks/0/id"));
});

test("追加は許可し、削除、ID 変更、既存・候補の重複 ID は拒否する", () => {
  const original = baseline();
  assert.deepEqual(checkBaselineProtection(plan(original), plan(baseline("B-2"), original)), {
    allowed: true, addedIds: ["B-2"], issues: [],
  });
  const removed = checkBaselineProtection(plan(original), plan());
  assert.equal(removed.issues[0].code, "removed");
  assert.equal(removed.issues[0].id, "B-1");
  const renamed = checkBaselineProtection(plan(original), plan(baseline("B-2")));
  assert.equal(renamed.allowed, false);
  assert.deepEqual(renamed.addedIds, ["B-2"]);
  assert.equal(renamed.issues[0].code, "removed");
  for (const [existing, candidate, side] of [
    [plan(original, baseline()), plan(original), "existing"],
    [plan(original), plan(original, baseline()), "candidate"],
    [plan(), plan(baseline("new"), baseline("new")), "candidate"],
  ] as const) {
    const result = checkBaselineProtection(existing, candidate);
    assert.equal(result.allowed, false);
    assert.ok(result.issues.some((issue) => issue.code === "duplicate-id" && issue.side === side));
  }
});

test("旧データの実項目をそのまま扱い、null、undefined、欠落を区別する", () => {
  const legacy = { id: "old", tasks: [], frozenAt: "旧形式", author: undefined };
  assert.equal(checkBaselineProtection(plan(legacy), plan({ ...legacy })).allowed, true);
  for (const author of [null, "担当"]) {
    const result = checkBaselineProtection(plan(legacy), plan({ ...legacy, author }));
    assert.deepEqual(result.issues[0].paths, ["/author"]);
  }
  const withoutAuthor = { id: "old", tasks: [], frozenAt: "旧形式" };
  assert.deepEqual(checkBaselineProtection(plan(legacy), plan(withoutAuthor)).issues[0].paths, ["/author"]);
  assert.equal(checkBaselineProtection({}, { baselines: undefined }).allowed, true);
  assert.equal(checkBaselineProtection({}, { baselines: null } as unknown as Plan).allowed, false);
});

test("非 JSON、循環参照、疎配列、無効な ID を明示的に拒否する", () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  const badValues = [NaN, Infinity, -0, 1n, Symbol("x"), () => 1, new Date(), cycle, [undefined], new Array(1)];
  for (const value of badValues) {
    const result = checkBaselineProtection(plan(), plan({ id: "bad", value }));
    assert.equal(result.allowed, false, String(value));
    assert.equal(result.issues[0].code, "invalid");
    assert.equal(result.issues[0].id, "bad");
    assert.match(result.issues[0].reason, /JSON/);
  }
  for (const item of [{}, { id: "" }, { id: "  " }, { id: null }]) {
    assert.equal(checkBaselineProtection(plan(), plan(item)).issues[0].code, "invalid");
  }
  const accessor = { id: "bad", get value() { throw new Error("実行不可"); } };
  assert.equal(checkBaselineProtection(plan(), plan(accessor)).issues[0].code, "invalid");
  const symbolKey = { id: "bad", [Symbol("hidden")]: 1 };
  assert.equal(checkBaselineProtection(plan(), plan(symbolKey)).issues[0].code, "invalid");
  const sparseCollection = { baselines: new Array(1) } as Plan;
  assert.equal(checkBaselineProtection(plan(), sparseCollection).issues[0].code, "invalid");
});

test("比較は入力を変更せず、キー順や __proto__ も失わない", () => {
  const original = baseline();
  const next = structuredClone(original);
  Object.defineProperty(next, "__proto__", { value: "新規", enumerable: true });
  const existing = plan(original);
  const candidate = plan(next);
  const oldCopy = structuredClone(existing);
  const newCopy = structuredClone(candidate);
  const result = checkBaselineProtection(existing, candidate);
  assert.deepEqual(result.issues[0].paths, ["/__proto__"]);
  assert.deepEqual(existing, oldCopy);
  assert.deepEqual(candidate, newCopy);
  const special = { id: "special", "a/b~c": 1 };
  assert.deepEqual(checkBaselineProtection(plan(special), plan({ ...special, "a/b~c": 2 })).issues[0].paths, ["/a~1b~0c"]);
  const frozen = Object.freeze({ id: "frozen", tasks: Object.freeze([]) });
  assert.equal(checkBaselineProtection(plan(frozen), plan(frozen)).allowed, true);
});
