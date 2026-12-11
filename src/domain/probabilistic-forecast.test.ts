import assert from "node:assert/strict";
import test from "node:test";
import {
  forecastMilestone,
  PROBABILISTIC_FORECAST_LIMITS,
  type ProbabilisticForecastInput,
} from "./probabilistic-forecast.ts";

function input(patch: Partial<ProbabilisticForecastInput> = {}): ProbabilisticForecastInput {
  return {
    tasks: [
      { id: "A", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
      { id: "B", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
    ],
    relationships: [{ predecessorId: "A", successorId: "B", type: "FS", lagDays: 0 }],
    milestoneId: "B",
    stateDate: "2026-12-11",
    targetDate: "2026-12-14",
    calendar: { weekendDays: [0, 6], holidays: [] },
    seed: 42,
    trials: 20,
    ...patch,
  };
}

function forecast(value: unknown) {
  const result = forecastMilestone(value);
  if (result.status === "UNKNOWN") throw new Error(result.reasons.join(" "));
  return result;
}

function unknown(value: unknown, reason: RegExp) {
  const result = forecastMilestone(value);
  assert.equal(result.status, "UNKNOWN");
  if (result.status === "UNKNOWN") assert.match(result.reasons.join(" "), reason);
}

test("決定工期の FS ネットワークを手計算し、状態日・休日・0 工日を明示する", () => {
  const result = forecast(input({
    calendar: { weekendDays: [0, 6], holidays: ["2026-12-14"] },
  }));

  assert.equal(result.p50, "2026-12-15");
  assert.equal(result.p80, "2026-12-15");
  assert.equal(result.targetSuccessCount, 0);
  assert.equal(result.targetProbability, 0);
  assert.deepEqual(result.milestoneDateDistribution, [
    { date: "2026-12-15", count: 20, probability: 1 },
  ]);
  assert.match(result.assumptions.join(" "), /状態日当日は作業可能日/);
  assert.match(result.assumptions.join(" "), /0 工日の作業/);
  assert.match(result.forecastNotice, /約束・保証ではありません/);
});

test("並行作業と複数先行の FS 完了日を手計算どおりに求める", () => {
  const result = forecast(input({
    tasks: [
      { id: "A", remainingDuration: [{ remainingWorkdays: 2, probability: 1 }] },
      { id: "B", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
      { id: "C", remainingDuration: [{ remainingWorkdays: 2, probability: 1 }] },
    ],
    relationships: [
      { predecessorId: "A", successorId: "C", type: "FS", lagDays: 0 },
      { predecessorId: "B", successorId: "C", type: "FS", lagDays: 0 },
    ],
    milestoneId: "C",
    stateDate: "2026-12-15",
    targetDate: "2026-12-18",
  }));

  assert.equal(result.p50, "2026-12-18");
  assert.equal(result.p80, "2026-12-18");
  assert.equal(result.targetProbability, 1);
});

test("根の 0 工日作業は状態日に完了し、後続は次の稼働日に開始する", () => {
  const result = forecast(input({
    tasks: [
      { id: "zero", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
      { id: "milestone", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
    ],
    relationships: [{ predecessorId: "zero", successorId: "milestone", type: "FS", lagDays: 0 }],
    milestoneId: "milestone",
    stateDate: "2026-12-13",
    targetDate: "2026-12-14",
  }));

  assert.equal(result.p50, "2026-12-14");
  assert.equal(result.targetProbability, 1);
});

test("同一入力・固定種子で再現し、nearest-rank と P50 ≤ P80 を満たす", () => {
  const parameters = input({
    tasks: [
      {
        id: "A",
        remainingDuration: [
          { remainingWorkdays: 0, probability: 0.25 },
          { remainingWorkdays: 2, probability: 0.75 },
        ],
      },
      {
        id: "milestone",
        remainingDuration: [
          { remainingWorkdays: 1, probability: 0.4 },
          { remainingWorkdays: 3, probability: 0.6 },
        ],
      },
    ],
    relationships: [{ predecessorId: "A", successorId: "milestone", type: "FS", lagDays: 0 }],
    milestoneId: "milestone",
    stateDate: "2026-12-15",
    targetDate: "2026-12-18",
    seed: 0,
    trials: 1_000,
  });
  const first = forecast(parameters);
  const second = forecast(parameters);

  assert.deepEqual(first, second);
  assert.ok(first.p50 <= first.p80);
  assert.equal(first.milestoneDateDistribution.reduce((sum, item) => sum + item.count, 0), parameters.trials);
  assert.equal(first.milestoneDateDistribution.reduce((sum, item) => sum + item.probability, 0), 1);

  const sortedDates = first.milestoneDateDistribution.flatMap((item) =>
    Array.from({ length: item.count }, () => item.date));
  assert.equal(first.p50, sortedDates[Math.ceil(0.5 * parameters.trials) - 1]);
  assert.equal(first.p80, sortedDates[Math.ceil(0.8 * parameters.trials) - 1]);
  assert.equal(first.durationDistributions[0]?.outcomes[1]?.probability, 0.75);
});

test("依存関係は FS・lag 0 のみを受け付け、他の型・非ゼロ lag・欠落値を UNKNOWN にする", () => {
  unknown(input({
    relationships: [{ predecessorId: "A", successorId: "B", type: "SS", lagDays: 0 }],
  }), /FS 関係のみ/);
  unknown(input({
    relationships: [{ predecessorId: "A", successorId: "B", type: "FS", lagDays: 1 }],
  }), /lag は 0 日のみ/);

  const missingLag = input();
  (missingLag.relationships[0] as unknown as Record<string, unknown>).lagDays = undefined;
  unknown(missingLag, /lag は明示/);
});

test("未入力パラメーター、確率合計不正、非整数・負数工期を拒否する", () => {
  const missing: Record<string, unknown> = input();
  delete missing.calendar;
  unknown(missing, /週末・休日ポリシーが未入力/);

  unknown(input({
    tasks: [{ id: "A", remainingDuration: [{ remainingWorkdays: 1, probability: 0.8 }] }],
    relationships: [],
    milestoneId: "A",
  }), /確率合計は 1/);
  unknown(input({
    tasks: [{ id: "A", remainingDuration: [{ remainingWorkdays: 1.5, probability: 1 }] }],
    relationships: [],
    milestoneId: "A",
  }), /非負整数/);
  unknown(input({
    tasks: [{ id: "A", remainingDuration: [{ remainingWorkdays: -1, probability: 1 }] }],
    relationships: [],
    milestoneId: "A",
  }), /非負整数/);
});

test("循環ネットワーク、対象外里程標、無効日付を UNKNOWN にする", () => {
  const cyclic = input({
    tasks: [
      { id: "A", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
      { id: "B", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
    ],
    relationships: [
      { predecessorId: "A", successorId: "B", type: "FS", lagDays: 0 },
      { predecessorId: "B", successorId: "A", type: "FS", lagDays: 0 },
    ],
    milestoneId: "A",
  });
  unknown(cyclic, /循環があります/);
  unknown(input({ milestoneId: "missing" }), /里程標 ID/);
  unknown(input({ stateDate: "2026-02-29" }), /状態日は有効/);
});

test("対象外の長工期作業を試行・期間・演算量の判定から除外し、固定種子の結果を保つ", () => {
  const relevantTask = {
    id: "milestone",
    remainingDuration: [
      { remainingWorkdays: 1, probability: 0.4 },
      { remainingWorkdays: 2, probability: 0.6 },
    ],
  };
  const baseline = input({
    tasks: [relevantTask],
    relationships: [],
    milestoneId: "milestone",
    stateDate: "2026-12-15",
    targetDate: "2026-12-18",
    trials: 3_000,
  });
  const unrelatedTasks = Array.from({ length: 399 }, (_, index) => ({
    id: `unrelated-${index}`,
    remainingDuration: [{
      remainingWorkdays: PROBABILISTIC_FORECAST_LIMITS.maxForecastHorizonDays + 1,
      probability: 1,
    }],
  }));
  const expanded = input({
    ...baseline,
    tasks: [...unrelatedTasks, relevantTask],
  });

  const expected = forecast(baseline);
  const actual = forecast(expanded);
  assert.deepEqual(actual.milestoneDateDistribution, expected.milestoneDateDistribution);
  assert.equal(actual.p50, expected.p50);
  assert.equal(actual.p80, expected.p80);
  assert.equal(actual.targetProbability, expected.targetProbability);
  assert.deepEqual(actual.simulatedTaskIds, ["milestone"]);
  assert.deepEqual(actual.durationDistributions.map((item) => item.taskId), ["milestone"]);
  assert.match(actual.assumptions.join(" "), /予測期間上限は対象里程標とその先行閉包のみに適用/);
});

test("予測対象外でも全作業の分布とネットワーク全体の DAG を検証する", () => {
  const invalidDistribution = input({
    tasks: [
      { id: "milestone", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
      { id: "unrelated", remainingDuration: [{ remainingWorkdays: 1, probability: 0.5 }] },
    ],
    relationships: [],
    milestoneId: "milestone",
  });
  unknown(invalidDistribution, /確率合計は 1/);

  const unrelatedCycle = input({
    tasks: [
      { id: "milestone", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
      { id: "cycle-a", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
      { id: "cycle-b", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
    ],
    relationships: [
      { predecessorId: "cycle-a", successorId: "cycle-b", type: "FS", lagDays: 0 },
      { predecessorId: "cycle-b", successorId: "cycle-a", type: "FS", lagDays: 0 },
    ],
    milestoneId: "milestone",
  });
  unknown(unrelatedCycle, /循環があります/);
});

test("複雑な分岐・合流ネットワークは先行閉包だけを手計算し、下流と孤立作業を除外する", () => {
  const result = forecast(input({
    tasks: [
      { id: "after-milestone", remainingDuration: [{
        remainingWorkdays: PROBABILISTIC_FORECAST_LIMITS.maxForecastHorizonDays + 1,
        probability: 1,
      }] },
      { id: "branch-b", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
      { id: "milestone", remainingDuration: [{ remainingWorkdays: 0, probability: 1 }] },
      { id: "isolated", remainingDuration: [{ remainingWorkdays: 3, probability: 1 }] },
      { id: "branch-a", remainingDuration: [{ remainingWorkdays: 2, probability: 1 }] },
      { id: "branch-d", remainingDuration: [{ remainingWorkdays: 2, probability: 1 }] },
      { id: "branch-c", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
      { id: "root", remainingDuration: [{ remainingWorkdays: 1, probability: 1 }] },
    ],
    relationships: [
      { predecessorId: "branch-c", successorId: "milestone", type: "FS", lagDays: 0 },
      { predecessorId: "branch-b", successorId: "branch-d", type: "FS", lagDays: 0 },
      { predecessorId: "root", successorId: "branch-a", type: "FS", lagDays: 0 },
      { predecessorId: "branch-a", successorId: "branch-c", type: "FS", lagDays: 0 },
      { predecessorId: "root", successorId: "branch-b", type: "FS", lagDays: 0 },
      { predecessorId: "branch-d", successorId: "milestone", type: "FS", lagDays: 0 },
      { predecessorId: "milestone", successorId: "after-milestone", type: "FS", lagDays: 0 },
    ],
    milestoneId: "milestone",
    stateDate: "2026-12-15",
    targetDate: "2026-12-22",
    calendar: { weekendDays: [0, 6], holidays: ["2026-12-17"] },
  }));

  assert.equal(result.p50, "2026-12-22");
  assert.equal(result.p80, "2026-12-22");
  assert.equal(result.targetProbability, 1);
  assert.deepEqual(new Set(result.simulatedTaskIds), new Set([
    "root",
    "branch-a",
    "branch-b",
    "branch-c",
    "branch-d",
    "milestone",
  ]));
  assert.equal(result.simulatedTaskIds.length, 6);
  assert.equal(result.durationDistributions.length, 6);
});

test("試行、総演算量、予測期間の安全上限を超えた入力を拒否する", () => {
  unknown(input({ trials: PROBABILISTIC_FORECAST_LIMITS.maxTrials + 1 }), /試行回数は/);

  const manyTasks = Array.from({ length: 101 }, (_, index) => ({
    id: `T${index}`,
    remainingDuration: [{ remainingWorkdays: 0, probability: 1 }],
  }));
  unknown(input({
    tasks: manyTasks,
    relationships: manyTasks.slice(1).map((task, index) => ({
      predecessorId: `T${index}`,
      successorId: task.id,
      type: "FS",
      lagDays: 0,
    })),
    milestoneId: "T100",
    trials: PROBABILISTIC_FORECAST_LIMITS.maxTrials,
  }), /対象里程標と先行作業の作業数・試行回数の積が安全上限/);

  unknown(input({
    tasks: [{ id: "A", remainingDuration: [{
      remainingWorkdays: PROBABILISTIC_FORECAST_LIMITS.maxForecastHorizonDays + 1,
      probability: 1,
    }] }],
    relationships: [],
    milestoneId: "A",
  }), /安全上限、または西暦 9999 年の上限/);
});
