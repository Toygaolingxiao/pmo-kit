import assert from "node:assert/strict";
import test from "node:test";
import { calculateEarnedValue, type EarnedValueInput, type Result } from "./earned-value.ts";

function sample(): EarnedValueInput {
  return {
    baseline: {
      id: "approved-v1",
      approved: true,
      startDate: "2026-01-01",
      workPackages: [
        {
          id: "A", unit: "JPY", budget: 100, confirmedCompletion: 0.6,
          cumulativeBudget: [{ date: "2026-01-11", cumulative: 40 }, { date: "2026-01-21", cumulative: 100 }],
        },
        {
          id: "B", unit: "JPY", budget: 200, confirmedCompletion: 0.25,
          cumulativeBudget: [{ date: "2026-01-06", cumulative: 50 }, { date: "2026-01-21", cumulative: 200 }],
        },
      ],
    },
    statusDate: "2026-01-11",
  };
}

function value<T>(result: Result<T>): T {
  assert.equal(result.status, "KNOWN", JSON.stringify(result));
  if (result.status !== "KNOWN") throw new Error("計算結果が未判定です");
  return result.value;
}

function reason<T>(result: Result<T>, pattern: RegExp): void {
  assert.equal(result.status, "UNKNOWN", JSON.stringify(result));
  if (result.status === "UNKNOWN") assert.match(result.reasons.join("、"), pattern);
}

test("異なる時相を合算し、手計算の PV・EV・SPI と ES を出典付きで返す", () => {
  const input = sample();
  const before = structuredClone(input);
  const result = calculateEarnedValue(input);
  // 10 日目: PV = 40 + 100 = 140、EV = 100×0.6 + 200×0.25 = 110。
  assert.equal(value(result.pv), 140);
  assert.equal(value(result.ev), 110);
  assert.equal(value(result.spi), 110 / 140);
  // 5 日目の合計 PV は 20 + 50 = 70、10 日目は 140。
  // ES = 5 + (110 - 70)/(140 - 70)×5 = 55/7 日。
  const es = value(result.earnedSchedule);
  assert.ok(Math.abs(es.elapsedDays - 55 / 7) < 1e-12);
  assert.equal(es.lower.date, "2026-01-06");
  assert.equal(es.upper.date, "2026-01-11");
  assert.equal(es.fraction, 4 / 7);
  assert.deepEqual(result.source.cumulativePvCurve.map((p) => p.cumulative), [0, 70, 140, 300]);
  assert.deepEqual(result.source.workPackages.map((p) => [p.id, p.plannedValue, p.earnedValue]), [
    ["A", 40, 60], ["B", 100, 50],
  ]);
  assert.equal(result.baselineId, "approved-v1");
  assert.equal(result.unit, "JPY");
  assert.match(result.source.formulas.ev, /完成割合/);
  assert.deepEqual(input, before);
  result.source.workPackages[0].cumulativeBudget[0].cumulative = 999;
  assert.deepEqual(input, before);
});

test("状態日を開始前・開始日・中間日・完了日・完了後で評価する", () => {
  for (const [statusDate, expected] of [
    ["2025-12-31", 0], ["2026-01-01", 0], ["2026-01-03", 28],
    ["2026-01-21", 300], ["2027-01-01", 300],
  ] as const) {
    const input = sample();
    input.statusDate = statusDate;
    const result = calculateEarnedValue(input);
    assert.equal(value(result.pv), expected, statusDate);
    assert.equal(value(result.ev), 110);
    if (expected === 0) reason(result.spi, /PV が 0/);
  }
});

test("ES は曲線の両端と正確な中間点を返し、100% 以上は作らない", () => {
  const input = sample();
  const items = input.baseline.workPackages;
  items[0].confirmedCompletion = 0;
  items[1].confirmedCompletion = 0;
  assert.equal(value(calculateEarnedValue(input).earnedSchedule).elapsedDays, 0);
  items[0].confirmedCompletion = 0.7;
  assert.equal(value(calculateEarnedValue(input).earnedSchedule).elapsedDays, 5);
  items[0].confirmedCompletion = 1;
  items[1].confirmedCompletion = 1;
  assert.equal(value(calculateEarnedValue(input).earnedSchedule).elapsedDays, 20);
  items[1].confirmedCompletion = 1.01;
  reason(calculateEarnedValue(input).earnedSchedule, /完成割合/);
});

test("平坦区間の多解と開始・終了の平坦部を未判定とする", () => {
  const input = sample();
  input.baseline.workPackages = [{
    id: "A", unit: "時間", budget: 100, confirmedCompletion: 0.5,
    cumulativeBudget: [
      { date: "2026-01-06", cumulative: 50 },
      { date: "2026-01-11", cumulative: 50 },
      { date: "2026-01-21", cumulative: 100 },
    ],
  }];
  const item = input.baseline.workPackages[0];
  reason(calculateEarnedValue(input).earnedSchedule, /平坦|一意/);
  item.confirmedCompletion = 0.75;
  assert.equal(value(calculateEarnedValue(input).earnedSchedule).elapsedDays, 15);
  item.cumulativeBudget = [
    { date: "2026-01-06", cumulative: 0 },
    { date: "2026-01-11", cumulative: 100 },
    { date: "2026-01-21", cumulative: 100 },
  ];
  item.confirmedCompletion = 0;
  reason(calculateEarnedValue(input).earnedSchedule, /平坦|一意/);
  item.confirmedCompletion = 1;
  reason(calculateEarnedValue(input).earnedSchedule, /平坦|一意/);
});

test("単位を明示したゼロ予算は PV・EV を返し、分母と ES は未判定", () => {
  const input = sample();
  input.baseline.workPackages = [{
    id: "zero", unit: "時間", budget: 0, confirmedCompletion: 1,
    cumulativeBudget: [{ date: "2026-01-11", cumulative: 0 }],
  }];
  const result = calculateEarnedValue(input);
  assert.equal(value(result.pv), 0);
  assert.equal(value(result.ev), 0);
  reason(result.spi, /PV が 0/);
  reason(result.earnedSchedule, /総予算が 0/);
});

test("完成割合の欠落や不正は PV を残して EV 系を未判定とする", () => {
  for (const completion of [null, undefined, -0.01, 1.01, NaN, Infinity, "0.5"]) {
    const input = sample();
    input.baseline.workPackages[0].confirmedCompletion = completion as number | null;
    const result = calculateEarnedValue(input);
    assert.equal(value(result.pv), 140);
    reason(result.ev, /完成割合/);
    reason(result.spi, /完成割合/);
    reason(result.earnedSchedule, /完成割合/);
    assert.equal(result.source.workPackages[0].earnedValue, null);
  }
});

test("基準計画と状態日の欠落・不正を拒否する", () => {
  const cases: Array<[string, (input: EarnedValueInput) => void, RegExp]> = [
    ["承認", (x) => { x.baseline.approved = false; }, /承認/],
    ["基準 ID", (x) => { x.baseline.id = " "; }, /基準計画 ID/],
    ["基準日", (x) => { x.baseline.startDate = "2026-02-29"; }, /基準開始日/],
    ["状態日", (x) => { x.statusDate = "2026-13-01"; }, /状態日/],
    ["空配列", (x) => { x.baseline.workPackages = []; }, /パッケージ/],
    ["配列欠落", (x) => { x.baseline.workPackages = null as never; }, /パッケージ/],
    ["重複 ID", (x) => { x.baseline.workPackages[1].id = "A"; }, /重複/],
    ["空 ID", (x) => { x.baseline.workPackages[0].id = ""; }, /ID/],
    ["空白付き ID", (x) => { x.baseline.workPackages[0].id = " A"; }, /ID/],
    ["通貨混合", (x) => { x.baseline.workPackages[1].unit = "USD"; }, /単位|通貨/],
    ["単位欠落", (x) => { x.baseline.workPackages[0].unit = ""; }, /単位/],
    ["空白付き単位", (x) => { x.baseline.workPackages[0].unit = " JPY"; }, /単位/],
  ];
  for (const [name, mutate, pattern] of cases) {
    const input = sample();
    mutate(input);
    const result = calculateEarnedValue(input);
    for (const metric of [result.pv, result.ev, result.spi, result.earnedSchedule]) {
      assert.equal(metric.status, "UNKNOWN", name);
      reason(metric, pattern);
    }
  }
  reason(calculateEarnedValue(null as never).pv, /基準計画/);
});

test("予算、累計値、時相の日付や順序、最終値を検証する", () => {
  const mutations: Array<[(input: EarnedValueInput) => void, RegExp]> = [
    [(x) => { x.baseline.workPackages[0].budget = -1; }, /予算/],
    [(x) => { x.baseline.workPackages[0].budget = NaN; }, /予算/],
    [(x) => { x.baseline.workPackages[0].budget = Infinity; }, /予算/],
    [(x) => { x.baseline.workPackages[0].budget = null as never; }, /予算/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget = []; }, /時相化/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget = null as never; }, /時相化/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].date = "2026-02-29"; }, /時相日付/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].date = "2026-01-01"; }, /時相日付/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].date = "2026-01-21"; }, /時相日付/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].date = "2026-01-22"; }, /時相日付/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].cumulative = -1; }, /累計予算/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].cumulative = Infinity; }, /累計予算/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].cumulative = NaN; }, /累計予算/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[0].cumulative = 101; }, /非減少/],
    [(x) => { x.baseline.workPackages[0].cumulativeBudget[1].cumulative = 99; }, /最終累計/],
  ];
  for (const [mutate, pattern] of mutations) {
    const input = sample();
    mutate(input);
    const result = calculateEarnedValue(input);
    reason(result.pv, pattern);
    reason(result.ev, pattern);
    reason(result.earnedSchedule, pattern);
  }
});

test("うるう日と暦日補間を扱い、日付形式を厳密に検証する", () => {
  const input = sample();
  input.baseline.startDate = "2024-02-28";
  input.baseline.workPackages = [{
    id: "A", unit: "JPY", budget: 100, confirmedCompletion: 0.5,
    cumulativeBudget: [{ date: "2024-03-01", cumulative: 100 }],
  }];
  input.statusDate = "2024-02-29";
  const result = calculateEarnedValue(input);
  assert.equal(value(result.pv), 50);
  assert.equal(value(result.earnedSchedule).elapsedDays, 1);
  for (const date of ["2024-2-29", "2024-02-30", "2024-02-29T00:00:00Z", ""]) {
    input.statusDate = date;
    reason(calculateEarnedValue(input).pv, /状態日/);
  }
});

test("数値の表現範囲と非常に近接する曲線点を安全に扱う", () => {
  const input = sample();
  input.baseline.workPackages = [
    { id: "A", unit: "JPY", budget: Number.MAX_VALUE, confirmedCompletion: 1,
      cumulativeBudget: [{ date: "2026-01-02", cumulative: Number.MAX_VALUE }] },
    { id: "B", unit: "JPY", budget: Number.MAX_VALUE, confirmedCompletion: 1,
      cumulativeBudget: [{ date: "2026-01-02", cumulative: Number.MAX_VALUE }] },
  ];
  reason(calculateEarnedValue(input).pv, /表現範囲/);
  input.baseline.workPackages = [{
    id: "A", unit: "JPY", budget: 100, confirmedCompletion: 0,
    cumulativeBudget: [
      { date: "2026-01-02", cumulative: 1e-11 },
      { date: "2026-01-03", cumulative: 100 },
    ],
  }];
  reason(calculateEarnedValue(input).earnedSchedule, /精度|一意/);
  input.baseline.workPackages = [{
    id: "A", unit: "JPY", budget: 100, confirmedCompletion: 1e-13,
    cumulativeBudget: [{ date: "2026-01-03", cumulative: 100 }],
  }];
  reason(calculateEarnedValue(input).earnedSchedule, /精度/);
  input.baseline.workPackages = [{
    id: "A", unit: "JPY", budget: Number.MIN_VALUE, confirmedCompletion: 0.5,
    cumulativeBudget: [{ date: "2026-01-02", cumulative: Number.MIN_VALUE }],
  }];
  reason(calculateEarnedValue(input).ev, /精度/);
  input.baseline.workPackages = [
    { id: "A", unit: "JPY", budget: 1e20, confirmedCompletion: 1,
      cumulativeBudget: [{ date: "2026-01-02", cumulative: 1e20 }] },
    { id: "B", unit: "JPY", budget: 1, confirmedCompletion: 1,
      cumulativeBudget: [{ date: "2026-01-02", cumulative: 1 }] },
  ];
  reason(calculateEarnedValue(input).pv, /精度/);
});
