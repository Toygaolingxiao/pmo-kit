import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareProjectPlan, SCHEMA_VERSION } from "./project-plan.ts";

function oldPlan() {
  return {
    meta: {
      projectName: "旧計画",
      planStart: "2026-09-01",
      planEnd: "2026-09-30",
      dataDate: "2026-09-14",
    },
    wbs: [{
      id: "1",
      name: "作業",
      level: 1,
      type: "task",
      status: "todo",
      pct: 0,
      owner: "",
      start: "2026-09-01",
      end: "2026-09-02",
      effortDays: 1,
      dependsOn: [],
      deliverable: "",
      evidence: "ログ",
      forecastEnd: "2026-09-03",
      actualStart: "2026-09-01",
    }],
  };
}

test("schemaVersion のない計画は 1 に上げ、空の配列だけ足す", () => {
  const source = oldPlan();
  const prepared = prepareProjectPlan(source);
  assert.equal(prepared.migrated, true);
  assert.equal(prepared.plan.schemaVersion, SCHEMA_VERSION);
  assert.equal(prepared.before.schemaVersion, undefined);
  assert.deepEqual(prepared.plan.decisions, []);
  assert.deepEqual(prepared.plan.baselines, []);
  assert.equal(prepared.plan.wbs[0].name, "作業");
  assert.equal(prepared.plan.wbs[0].evidence, "ログ");
  assert.equal(prepared.plan.wbs[0].forecastEnd, "2026-09-03");
  assert.equal(prepared.plan.wbs[0].actualStart, "2026-09-01");
  assert.equal(prepared.plan.wbs[0].deliverable, "");
  assert.equal(source.schemaVersion, undefined);
});

test("読めない日付はパス付きで拒否し、元のオブジェクトは変えない", () => {
  const source = oldPlan();
  source.wbs[0].end = "";
  assert.throws(() => prepareProjectPlan(source), /wbs\[0\]\.end/);
  assert.equal(source.wbs[0].end, "");
  assert.equal(source.schemaVersion, undefined);
});

test("このツールより新しい schemaVersion は開かない", () => {
  assert.throws(() => prepareProjectPlan({ ...oldPlan(), schemaVersion: SCHEMA_VERSION + 1 }), /schemaVersion/);
});

test("実在しない暦日は受け付けない", () => {
  const source = oldPlan();
  source.wbs[0].end = "2026-02-30";
  assert.throws(() => prepareProjectPlan(source), /wbs\[0\]\.end/);
});

test("WBS の重複 ID と不明な依存先を拒否する", () => {
  const duplicate = oldPlan();
  duplicate.wbs.push({ ...duplicate.wbs[0] });
  assert.throws(() => prepareProjectPlan(duplicate), /重複/);

  const unknownDependency = oldPlan();
  unknownDependency.wbs[0].dependsOn = ["9"];
  assert.throws(() => prepareProjectPlan(unknownDependency), /参照先の作業/);
});

test("WBS の依存循環と状態・進捗の不整合を拒否する", () => {
  const cycle = oldPlan();
  cycle.wbs[0].dependsOn = ["2"];
  cycle.wbs.push({
    ...cycle.wbs[0],
    id: "2",
    level: 1,
    dependsOn: ["1"],
  });
  assert.throws(() => prepareProjectPlan(cycle), /依存関係が循環/);

  const inconsistent = oldPlan();
  inconsistent.wbs[0].status = "done";
  assert.throws(() => prepareProjectPlan(inconsistent), /完了した作業の進捗率/);
});

test("開発サンプルは移行せずに検証を通る", () => {
  const sample = JSON.parse(readFileSync(new URL("../../examples/development/project-plan.json", import.meta.url), "utf8"));
  const prepared = prepareProjectPlan(sample);
  assert.equal(prepared.migrated, false);
  assert.equal(prepared.plan.wbs.length, sample.wbs.length);
  assert.equal(prepared.plan.tickets[0].title, sample.tickets[0].title);
  assert.equal(prepared.plan.calendar?.holidays?.[0].date, "2026-09-21");
});


test("番号と階層の不整合を日本語の理由付きで拒否する", () => {
  const source = oldPlan();
  source.wbs[0].level = 3;
  assert.throws(() => prepareProjectPlan(source), /wbs\[0\]\.level.*WBS 番号の階層/);
  assert.equal(source.wbs[0].level, 3);
});
