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

test("基線の申告時刻と状態日を検証し、旧形式と新形式を保持する", () => {
  const task = { id: "1", start: "2026-09-01", end: "2026-09-02" };
  const legacy = { id: "旧", frozenAt: "日時不明", author: "旧担当", note: "旧備考", tasks: [task] };
  const baseline = { id: "新", frozenAt: "2026-09-14T16:00:00.000Z", statusDate: "2026-09-14",
    timeZone: "Asia/Tokyo", author: "申告者", retrospectiveReason: "承認待ち", note: "備考", tasks: [task] };
  const source = { ...oldPlan(), baselines: [legacy, baseline] };
  const prepared = prepareProjectPlan(source).plan;
  assert.equal(prepared.baselines?.[0].note, "旧備考");
  assert.deepEqual(prepared.baselines?.[1], { ...baseline, tasks: [{ ...task, effortDays: undefined }] });
  assert.deepEqual(prepareProjectPlan(JSON.parse(JSON.stringify(prepared))).plan.baselines, prepared.baselines);
  for (const [change, path] of [
    [{ retrospectiveReason: "  " }, /retrospectiveReason/],
    [{ author: " " }, /author/],
    [{ statusDate: "2026-02-30" }, /statusDate/],
    [{ frozenAt: "2026-09-14T25:00:00.000Z" }, /frozenAt/],
    [{ timeZone: "Invalid/Zone" }, /timeZone/],
  ] as const) {
    assert.throws(() => prepareProjectPlan({ ...source, baselines: [{ ...baseline, ...change }] }), path);
  }
  assert.doesNotThrow(() => prepareProjectPlan({ ...source, baselines: [{ ...baseline, statusDate: "2026-09-15", retrospectiveReason: "" }] }));
  assert.throws(() => prepareProjectPlan({ ...source, baselines: [{ ...baseline, timeZone: "UTC", retrospectiveReason: "", statusDate: "2026-09-13" }] }), /retrospectiveReason/);
});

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

test("旧状態を変更せず、新しい手入力履歴を検証して保持する", () => {
  const legacy = { ...oldPlan(), meta: { ...oldPlan().meta, overallStatus: "GREEN", overallStatusNote: "従来の補足" } };
  const old = prepareProjectPlan(legacy).plan;
  assert.equal(old.meta.overallStatus, "GREEN");
  assert.equal(old.meta.overallStatusNote, "従来の補足");
  assert.equal(old.manualStatusHistory, undefined);
  const entry = {
    status: "RED", reason: "課題が残存", declaredBy: "担当者",
    effectiveFrom: "2026-09-10", effectiveUntil: "2026-09-20", recordedAt: "2026-09-10T01:00:00Z",
    extension: "保持",
  };
  const source = { ...legacy, manualStatusHistory: [entry] };
  const prepared = prepareProjectPlan(source).plan;
  assert.deepEqual(prepared.manualStatusHistory, [entry]);
  assert.equal(prepared.meta.overallStatus, "GREEN");
  assert.deepEqual(source.manualStatusHistory, [entry]);
});

test("不正な手入力履歴は元データを変更せず拒否する", () => {
  const entry = {
    status: "AMBER", reason: "理由", declaredBy: "申告者",
    effectiveFrom: "2026-09-10", effectiveUntil: "2026-09-20", recordedAt: "2026-09-10T01:00:00Z",
  };
  for (const invalid of [
    { reason: " " }, { declaredBy: "" }, { status: "UNKNOWN" }, { effectiveFrom: "2026-02-30" },
    { effectiveUntil: "2026-09-01" }, { recordedAt: "2026-09-10" }, { reason: null },
  ]) {
    const source = { ...oldPlan(), manualStatusHistory: [{ ...entry, ...invalid }] };
    const before = structuredClone(source);
    assert.throws(() => prepareProjectPlan(source), /manualStatusHistory\[0\]/);
    assert.deepEqual(source, before);
  }
  assert.throws(() => prepareProjectPlan({ ...oldPlan(), manualStatusHistory: {} }), /manualStatusHistory/);
});
