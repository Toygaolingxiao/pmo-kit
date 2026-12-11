import assert from "node:assert/strict";
import test from "node:test";
import { calculateBuffer, type BufferInput, type BufferResult, type FeverPolicy } from "./buffer.ts";

function fever(): FeverPolicy {
  return {
    version: "candidate-1",
    progress: [
      { from: 0, to: 50, consumption: [
        { from: 0, to: 25, label: "低" },
        { from: 25, to: 100, label: "高" },
      ] },
      { from: 50, to: 100, consumption: [
        { from: 0, to: 60, label: "通常" },
        { from: 60, to: 100, label: "注意" },
      ] },
    ],
  };
}

function sample(): BufferInput {
  return {
    policy: "approved-adjustments-v1",
    bufferId: "B1",
    owner: "責任者",
    kind: "project",
    baselineDate: "2026-01-01",
    statusDate: "2026-01-10",
    originalBaseline: { value: 10, unit: "日" },
    originalRemaining: { value: 8, unit: "日" },
    consumptionSinceBaseline: { value: 3, unit: "日" },
    completionPercent: 50,
    completionSource: "確認済み作業進捗",
    adjustments: [],
    fever: fever(),
  };
}

function value<T>(result: BufferResult<T>): T {
  assert.equal(result.status, "KNOWN", JSON.stringify(result));
  if (result.status !== "KNOWN") throw new Error("計算結果が未判定です");
  return result.value;
}

function reason<T>(result: BufferResult<T>, pattern: RegExp): void {
  assert.equal(result.status, "UNKNOWN", JSON.stringify(result));
  if (result.status === "UNKNOWN") assert.match(result.reasons.join("、"), pattern);
}

test("原残量に含まれる過去消費と追加消費を手計算でき、入力と出力の根拠が独立する", () => {
  const input = sample();
  const before = structuredClone(input);
  const result = calculateBuffer(input);
  assert.deepEqual(value(result.calculation), {
    unit: "日", originalBaseline: 10, originalRemaining: 8, adjustedBaseline: 10,
    remainingBeforeConsumption: 8, adjustedRemaining: 5, totalConsumed: 5,
    consumptionPercent: 50, progressPercent: 50,
  });
  assert.equal(value(result.fever).label, "通常");
  assert.match(result.notice, /候補口径.*組織.*業界標準/);
  assert.match(result.formulas.join(" "), /原残量/);
  assert.deepEqual(result.input, before);
  result.input.originalBaseline.value = 999;
  assert.deepEqual(input, before);
});

test("承認済みかつ状態日までに発効した補充のみ基準と残量へ同額加算する", () => {
  const input = sample();
  input.adjustments = [
    { id: "採用", approved: true, effectiveDate: "2026-01-10", amount: { value: 5, unit: "日" } },
    { id: "未承認", approved: false, effectiveDate: "2026-01-05", amount: { value: 20, unit: "日" } },
    { id: "将来", approved: true, effectiveDate: "2026-01-11", amount: { value: 30, unit: "日" } },
    { id: "両方", approved: false, effectiveDate: "2026-01-11", amount: { value: 40, unit: "日" } },
  ];
  const before = structuredClone(input);
  const output = calculateBuffer(input);
  const result = value(output.calculation);
  assert.equal(result.adjustedBaseline, 15);
  assert.equal(result.remainingBeforeConsumption, 13);
  assert.equal(result.adjustedRemaining, 10);
  assert.equal(result.totalConsumed, 5);
  assert.equal(result.consumptionPercent, 5 / 15 * 100);
  assert.deepEqual(output.included.map((event) => event.id), ["採用"]);
  assert.deepEqual(output.excluded.map((item) => item.reasons), [
    ["未承認"], ["状態日より後に発効"], ["未承認", "状態日より後に発効"],
  ]);
  output.included[0].amount.value = 100;
  output.excluded[0].event.amount.value = 100;
  assert.deepEqual(input, before);
});

test("候補口径の明示、ゼロ基準、欠落および単位を検証する", () => {
  const input = sample();
  input.policy = null;
  reason(calculateBuffer(input).calculation, /口径/);
  input.policy = "other";
  reason(calculateBuffer(input).calculation, /口径/);
  input.policy = "approved-adjustments-v1";
  input.originalBaseline.value = 0;
  input.originalRemaining.value = 0;
  input.adjustments = [{ id: "A", approved: true, effectiveDate: "2026-01-02", amount: { value: 5, unit: "日" } }];
  reason(calculateBuffer(input).calculation, /原基準が 0/);
  input.originalBaseline.value = 10;
  input.originalRemaining = undefined as never;
  reason(calculateBuffer(input).calculation, /原残量/);
  input.originalRemaining = { value: 2, unit: "時間" };
  reason(calculateBuffer(input).calculation, /同じ単位/);
  input.originalRemaining.unit = "日";
  input.adjustments = undefined as never;
  reason(calculateBuffer(input).calculation, /補充記録の一覧/);
  input.adjustments = [];
  input.completionSource = "";
  reason(calculateBuffer(input).calculation, /出典/);
});

test("残量超過、過剰消費、有限でない数値と負数を未判定にする", () => {
  const input = sample();
  input.originalRemaining.value = 11;
  reason(calculateBuffer(input).calculation, /原残量.*超え/);
  input.originalRemaining.value = 8;
  input.consumptionSinceBaseline.value = 9;
  reason(calculateBuffer(input).calculation, /矛盾/);
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const bad = sample();
    bad.originalBaseline.value = invalid;
    reason(calculateBuffer(bad).calculation, /有限数値/);
    bad.originalBaseline.value = 10;
    bad.consumptionSinceBaseline.value = invalid;
    reason(calculateBuffer(bad).calculation, /有限数値/);
    bad.consumptionSinceBaseline.value = 0;
    bad.completionPercent = invalid;
    reason(calculateBuffer(bad).calculation, /完成率/);
  }
  input.consumptionSinceBaseline.value = 8;
  const exhausted = value(calculateBuffer(input).calculation);
  assert.equal(exhausted.adjustedRemaining, 0);
  assert.equal(exhausted.consumptionPercent, 100);
  input.completionPercent = 101;
  reason(calculateBuffer(input).calculation, /完成率/);
});

test("不正日付、基準日前の発効、単位不一致、重複および不明な承認状態を検出する", () => {
  const input = sample();
  input.statusDate = "2026-02-30";
  reason(calculateBuffer(input).calculation, /日付/);
  input.statusDate = "2025-12-31";
  reason(calculateBuffer(input).calculation, /基準日以降/);
  input.statusDate = "2026-01-10";
  input.adjustments = [{ id: "A", approved: true, effectiveDate: "2025-12-31", amount: { value: 1, unit: "時間" } }];
  reason(calculateBuffer(input).calculation, /基準日より前/);
  reason(calculateBuffer(input).calculation, /同じ単位/);
  assert.deepEqual(calculateBuffer(input).included, []);
  input.adjustments = [
    { id: "A", approved: true, effectiveDate: "2026-01-02", amount: { value: 1, unit: "日" } },
    { id: "A", approved: true, effectiveDate: "2026-01-03", amount: { value: 1, unit: "日" } },
  ];
  reason(calculateBuffer(input).calculation, /重複/);
  input.adjustments = [{ id: "B", approved: undefined as never, effectiveDate: "2026-01-02", amount: { value: 1, unit: "日" } }];
  reason(calculateBuffer(input).calculation, /承認状態/);
});

test("Fever Chart の下限を含み上限を含まず、100% は最後に含む", () => {
  for (const [progress, consumed, expected] of [
    [0, 0, "低"], [49, 24, "低"], [49, 25, "高"],
    [50, 59, "通常"], [50, 60, "注意"], [100, 100, "注意"],
  ] as const) {
    const input = sample();
    input.originalBaseline.value = 100;
    input.originalRemaining.value = 100;
    input.consumptionSinceBaseline.value = consumed;
    input.completionPercent = progress;
    const actual = value(calculateBuffer(input).fever);
    assert.equal(actual.label, expected);
    assert.equal(actual.version, "candidate-1");
  }
});

test("未設定、欠落、隙間、重複、範囲外、不明ラベルの Fever 規則は未判定", () => {
  const input = sample();
  input.fever = null;
  assert.equal(value(calculateBuffer(input).calculation).consumptionPercent, 50);
  reason(calculateBuffer(input).fever, /区間/);
  const invalidPolicies: FeverPolicy[] = [
    { version: "", progress: fever().progress },
    { version: "v", progress: [] },
    { version: "v", progress: [{ from: 1, to: 100, consumption: [{ from: 0, to: 100, label: "A" }] }] },
    { version: "v", progress: [{ from: 0, to: 101, consumption: [{ from: 0, to: 100, label: "A" }] }] },
    { version: "v", progress: [{ from: 0, to: 60, consumption: [] }, { from: 50, to: 100, consumption: [] }] },
    { version: "v", progress: [{ from: 0, to: 100, consumption: [{ from: 0, to: 40, label: "A" }, { from: 50, to: 100, label: "B" }] }] },
    { version: "v", progress: [{ from: 0, to: 100, consumption: [{ from: 0, to: 100, label: "" }] }] },
  ];
  for (const policy of invalidPolicies) {
    input.fever = policy;
    reason(calculateBuffer(input).fever, /区間/);
  }
  input.fever = fever();
  input.policy = null;
  reason(calculateBuffer(input).fever, /未判定/);
});

test("数値のオーバーフローや丸めで消費が失われる場合は未判定", () => {
  const input = sample();
  input.originalBaseline.value = Number.MAX_VALUE;
  input.originalRemaining.value = Number.MAX_VALUE;
  input.adjustments = [{ id: "A", approved: true, effectiveDate: "2026-01-02", amount: { value: Number.MAX_VALUE, unit: "日" } }];
  reason(calculateBuffer(input).calculation, /数値精度/);
  input.adjustments = [];
  input.consumptionSinceBaseline.value = 1;
  reason(calculateBuffer(input).calculation, /数値精度/);
  input.originalBaseline.value = 10_000_000_000_000_000;
  input.originalRemaining.value = 9_999_999_999_999_998;
  input.consumptionSinceBaseline.value = 0;
  input.adjustments = [{ id: "B", approved: true, effectiveDate: "2026-01-02", amount: { value: 10_000_000_000_000_000, unit: "日" } }];
  reason(calculateBuffer(input).calculation, /数値精度/);
});
