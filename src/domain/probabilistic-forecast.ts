export type DiscreteDurationOutcome = {
  remainingWorkdays: number;
  probability: number;
};

export type ProbabilisticForecastTask = {
  id: string;
  remainingDuration: readonly DiscreteDurationOutcome[];
};

export type ProbabilisticForecastRelationship = {
  predecessorId: string;
  successorId: string;
  type: string;
  lagDays: number;
};

export type ProbabilisticForecastCalendar = {
  weekendDays: readonly number[];
  holidays: readonly string[];
};

export type ProbabilisticForecastInput = {
  tasks: readonly ProbabilisticForecastTask[];
  relationships: readonly ProbabilisticForecastRelationship[];
  milestoneId: string;
  stateDate: string;
  targetDate: string;
  calendar: ProbabilisticForecastCalendar;
  seed: number;
  trials: number;
};

export type ProbabilisticForecastResult =
  | {
      status: "KNOWN";
      milestoneId: string;
      stateDate: string;
      targetDate: string;
      seed: number;
      trials: number;
      simulatedTaskIds: string[];
      p50: string;
      p80: string;
      targetSuccessCount: number;
      targetProbability: number;
      milestoneDateDistribution: Array<{
        date: string;
        count: number;
        probability: number;
      }>;
      durationDistributions: Array<{
        taskId: string;
        outcomes: Array<DiscreteDurationOutcome>;
      }>;
      calendarPolicy: {
        weekendDays: number[];
        holidays: string[];
      };
      assumptions: string[];
      forecastNotice: string;
    }
  | {
      status: "UNKNOWN";
      reasons: string[];
    };

export const PROBABILISTIC_FORECAST_LIMITS = {
  maxTasks: 500,
  maxRelationships: 10_000,
  maxOutcomesPerTask: 100,
  maxTrials: 10_000,
  maxTaskTrialOperations: 1_000_000,
  maxForecastHorizonDays: 36_525,
  maxHolidays: 10_000,
} as const;

const DAY_MS = 86_400_000;
const PROBABILITY_TOLERANCE = 1e-12;
const MAX_ISO_DAY = Math.floor(Date.parse("9999-12-31T00:00:00.000Z") / DAY_MS);

type ParsedTask = {
  id: string;
  outcomes: DiscreteDurationOutcome[];
};

type ParsedInput = {
  tasks: ParsedTask[];
  relationships: ProbabilisticForecastRelationship[];
  milestoneId: string;
  stateDate: string;
  stateDay: number;
  targetDate: string;
  targetDay: number;
  weekendDays: number[];
  holidays: string[];
  holidaySet: Set<string>;
  seed: number;
  trials: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00.000Z`) / DAY_MS);
}

function dateFromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function unknown(reasons: string[]): ProbabilisticForecastResult {
  return { status: "UNKNOWN", reasons: [...new Set(reasons)] };
}

function parseInput(value: unknown): { parsed?: ParsedInput; reasons: string[] } {
  const reasons: string[] = [];
  if (!isRecord(value)) return { reasons: ["入力全体がオブジェクトではありません。"] };

  const tasks: ParsedTask[] = [];
  const taskIds = new Set<string>();
  if (!Array.isArray(value.tasks) || value.tasks.length === 0) {
    reasons.push("作業一覧が未入力、または空です。");
  } else if (value.tasks.length > PROBABILISTIC_FORECAST_LIMITS.maxTasks) {
    reasons.push(`作業数が安全上限 ${PROBABILISTIC_FORECAST_LIMITS.maxTasks} 件を超えています。`);
  } else {
    value.tasks.forEach((entry, index) => {
      const label = `作業 ${index + 1}`;
      if (!isRecord(entry)) {
        reasons.push(`${label}の定義がオブジェクトではありません。`);
        return;
      }
      if (typeof entry.id !== "string" || entry.id.trim() === "") {
        reasons.push(`${label}の ID が未入力、または不正です。`);
        return;
      }
      if (taskIds.has(entry.id)) {
        reasons.push(`作業 ID「${entry.id}」が重複しています。`);
        return;
      }
      taskIds.add(entry.id);
      if (!Array.isArray(entry.remainingDuration) || entry.remainingDuration.length === 0) {
        reasons.push(`作業「${entry.id}」の残工期分布が未入力です。`);
        return;
      }
      if (entry.remainingDuration.length > PROBABILISTIC_FORECAST_LIMITS.maxOutcomesPerTask) {
        reasons.push(`作業「${entry.id}」の分布数が安全上限 ${PROBABILISTIC_FORECAST_LIMITS.maxOutcomesPerTask} 件を超えています。`);
        return;
      }

      const outcomes: DiscreteDurationOutcome[] = [];
      let totalProbability = 0;
      entry.remainingDuration.forEach((outcome, outcomeIndex) => {
        const outcomeLabel = `作業「${entry.id}」の分布 ${outcomeIndex + 1}`;
        if (!isRecord(outcome)) {
          reasons.push(`${outcomeLabel}がオブジェクトではありません。`);
          return;
        }
        const duration = outcome.remainingWorkdays;
        const probability = outcome.probability;
        if (!Number.isSafeInteger(duration) || (duration as number) < 0) {
          reasons.push(`${outcomeLabel}の残工期は安全な非負整数で指定してください。`);
          return;
        }
        if (typeof probability !== "number" || !Number.isFinite(probability) || probability <= 0 || probability > 1) {
          reasons.push(`${outcomeLabel}の確率は 0 より大きく 1 以下の有限数で指定してください。`);
          return;
        }
        outcomes.push({ remainingWorkdays: duration as number, probability });
        totalProbability += probability;
      });
      if (outcomes.length === entry.remainingDuration.length
        && Math.abs(totalProbability - 1) > PROBABILITY_TOLERANCE) {
        reasons.push(`作業「${entry.id}」の確率合計は 1 でなければなりません（入力値: ${totalProbability}）。`);
      }
      if (outcomes.length === entry.remainingDuration.length) tasks.push({ id: entry.id, outcomes });
    });
  }

  const relationships: ProbabilisticForecastRelationship[] = [];
  if (!Array.isArray(value.relationships)) {
    reasons.push("依存関係一覧が未入力です。依存がない場合も空配列を指定してください。");
  } else if (value.relationships.length > PROBABILISTIC_FORECAST_LIMITS.maxRelationships) {
    reasons.push(`依存関係数が安全上限 ${PROBABILISTIC_FORECAST_LIMITS.maxRelationships} 件を超えています。`);
  } else {
    const seenEdges = new Set<string>();
    value.relationships.forEach((entry, index) => {
      const label = `依存関係 ${index + 1}`;
      if (!isRecord(entry)) {
        reasons.push(`${label}の定義がオブジェクトではありません。`);
        return;
      }
      if (entry.type !== "FS") {
        reasons.push(`${label}は単純な FS 関係のみ対応しています（入力値: ${String(entry.type)}）。`);
      }
      if (!Number.isSafeInteger(entry.lagDays)) {
        reasons.push(`${label}の lag は明示した整数で指定してください。`);
      } else if (entry.lagDays !== 0) {
        reasons.push(`${label}の lag は 0 日のみ対応しています。`);
      }
      if (typeof entry.predecessorId !== "string" || !taskIds.has(entry.predecessorId)) {
        reasons.push(`${label}の先行作業が未入力、または作業一覧にありません。`);
      }
      if (typeof entry.successorId !== "string" || !taskIds.has(entry.successorId)) {
        reasons.push(`${label}の後続作業が未入力、または作業一覧にありません。`);
      }
      if (typeof entry.predecessorId === "string" && typeof entry.successorId === "string") {
        const edge = `${entry.predecessorId}\u0000${entry.successorId}`;
        if (seenEdges.has(edge)) reasons.push(`${label}は重複した依存関係です。`);
        seenEdges.add(edge);
      }
      relationships.push({
        predecessorId: typeof entry.predecessorId === "string" ? entry.predecessorId : "",
        successorId: typeof entry.successorId === "string" ? entry.successorId : "",
        type: typeof entry.type === "string" ? entry.type : "",
        lagDays: typeof entry.lagDays === "number" ? entry.lagDays : Number.NaN,
      });
    });
  }

  if (typeof value.milestoneId !== "string" || !taskIds.has(value.milestoneId)) {
    reasons.push("予測対象の里程標 ID が未入力、または作業一覧にありません。");
  }
  if (!validDate(value.stateDate)) reasons.push("状態日は有効な YYYY-MM-DD 形式で指定してください。");
  if (!validDate(value.targetDate)) reasons.push("目標日は有効な YYYY-MM-DD 形式で指定してください。");
  if (validDate(value.stateDate) && validDate(value.targetDate) && value.targetDate < value.stateDate) {
    reasons.push("目標日は状態日以降の日付を指定してください。");
  }

  const weekendDays: number[] = [];
  if (!isRecord(value.calendar)) {
    reasons.push("週末・休日ポリシーが未入力です。");
  } else {
    if (!Array.isArray(value.calendar.weekendDays)) {
      reasons.push("週末曜日を明示してください（0=日曜、6=土曜）。");
    } else {
      const seenWeekdays = new Set<number>();
      value.calendar.weekendDays.forEach((day) => {
        if (!Number.isInteger(day) || (day as number) < 0 || (day as number) > 6) {
          reasons.push("週末曜日は 0（日曜）から 6（土曜）の整数で指定してください。");
        } else if (seenWeekdays.has(day as number)) {
          reasons.push(`週末曜日 ${day} が重複しています。`);
        } else {
          seenWeekdays.add(day as number);
          weekendDays.push(day as number);
        }
      });
    }

    if (!Array.isArray(value.calendar.holidays)) {
      reasons.push("休日一覧を明示してください。休日がない場合も空配列を指定してください。");
    } else if (value.calendar.holidays.length > PROBABILISTIC_FORECAST_LIMITS.maxHolidays) {
      reasons.push(`休日数が安全上限 ${PROBABILISTIC_FORECAST_LIMITS.maxHolidays} 日を超えています。`);
    } else {
      value.calendar.holidays.forEach((holiday) => {
        if (!validDate(holiday)) reasons.push(`休日「${String(holiday)}」は有効な YYYY-MM-DD 形式ではありません。`);
      });
    }
  }

  if (!Number.isSafeInteger(value.seed) || (value.seed as number) < 0 || (value.seed as number) > 0xffff_ffff) {
    reasons.push("乱数種は 0 以上 2^32-1 以下の整数で指定してください。");
  }
  if (!Number.isSafeInteger(value.trials) || (value.trials as number) < 1
    || (value.trials as number) > PROBABILISTIC_FORECAST_LIMITS.maxTrials) {
    reasons.push(`試行回数は 1 以上 ${PROBABILISTIC_FORECAST_LIMITS.maxTrials} 以下の整数で指定してください。`);
  }
  if (reasons.length > 0) return { reasons };

  const holidays = (value.calendar as Record<string, unknown>).holidays as string[];
  const stateDate = value.stateDate as string;
  const targetDate = value.targetDate as string;
  return {
    reasons,
    parsed: {
      tasks,
      relationships,
      milestoneId: value.milestoneId as string,
      stateDate,
      stateDay: dayNumber(stateDate),
      targetDate,
      targetDay: dayNumber(targetDate),
      weekendDays,
      holidays: [...new Set(holidays)].sort(),
      holidaySet: new Set(holidays),
      seed: value.seed as number,
      trials: value.trials as number,
    },
  };
}

function topologicalOrder(
  tasks: ParsedTask[],
  relationships: ProbabilisticForecastRelationship[],
): { order?: number[]; reasons: string[] } {
  const indexById = new Map(tasks.map((task, index) => [task.id, index]));
  const successors = tasks.map(() => [] as number[]);
  const indegree = tasks.map(() => 0);
  for (const relationship of relationships) {
    const predecessor = indexById.get(relationship.predecessorId);
    const successor = indexById.get(relationship.successorId);
    if (predecessor === undefined || successor === undefined) continue;
    successors[predecessor]!.push(successor);
    indegree[successor] = indegree[successor]! + 1;
  }

  const ready: number[] = [];
  indegree.forEach((count, index) => {
    if (count === 0) ready.push(index);
  });
  const order: number[] = [];
  for (let cursor = 0; cursor < ready.length; cursor += 1) {
    const taskIndex = ready[cursor]!;
    order.push(taskIndex);
    for (const successor of successors[taskIndex]!) {
      indegree[successor] = indegree[successor]! - 1;
      if (indegree[successor] === 0) ready.push(successor);
    }
  }
  if (order.length !== tasks.length) {
    return { reasons: ["依存関係に循環があります。循環を解消するまで予測できません。"] };
  }
  return { order, reasons: [] };
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function sampleDuration(outcomes: DiscreteDurationOutcome[], random: () => number): number {
  const draw = random();
  let cumulative = 0;
  for (const outcome of outcomes) {
    cumulative += outcome.probability;
    if (draw < cumulative) return outcome.remainingWorkdays;
  }
  return outcomes[outcomes.length - 1]!.remainingWorkdays;
}

function lowerBound(values: number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (values[middle]! < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function nearestRank(sortedDays: number[], percentile: number): number {
  return sortedDays[Math.ceil(percentile * sortedDays.length) - 1]!;
}

export function forecastMilestone(input: unknown): ProbabilisticForecastResult {
  const { parsed, reasons } = parseInput(input);
  if (!parsed) return unknown(reasons);

  const graph = topologicalOrder(parsed.tasks, parsed.relationships);
  if (!graph.order) return unknown(graph.reasons);

  const indexById = new Map(parsed.tasks.map((task, index) => [task.id, index]));
  const predecessors = parsed.tasks.map(() => [] as number[]);
  for (const relationship of parsed.relationships) {
    const predecessor = indexById.get(relationship.predecessorId);
    const successor = indexById.get(relationship.successorId);
    if (predecessor !== undefined && successor !== undefined) predecessors[successor]!.push(predecessor);
  }

  const milestoneIndex = indexById.get(parsed.milestoneId)!;
  const closure = new Set<number>([milestoneIndex]);
  const pending = [milestoneIndex];
  for (let cursor = 0; cursor < pending.length; cursor += 1) {
    for (const predecessor of predecessors[pending[cursor]!]!) {
      if (closure.has(predecessor)) continue;
      closure.add(predecessor);
      pending.push(predecessor);
    }
  }

  const simulatedTasks = parsed.tasks.filter((_, index) => closure.has(index));
  if (simulatedTasks.length * parsed.trials > PROBABILISTIC_FORECAST_LIMITS.maxTaskTrialOperations) {
    return unknown([
      `対象里程標と先行作業の作業数・試行回数の積が安全上限 ${PROBABILISTIC_FORECAST_LIMITS.maxTaskTrialOperations} を超えています。`,
    ]);
  }
  const simulatedTaskIds = new Set(simulatedTasks.map((task) => task.id));
  const simulatedRelationships = parsed.relationships.filter(
    (relationship) => simulatedTaskIds.has(relationship.predecessorId)
      && simulatedTaskIds.has(relationship.successorId),
  );
  const simulatedGraph = topologicalOrder(simulatedTasks, simulatedRelationships);
  if (!simulatedGraph.order) return unknown(simulatedGraph.reasons);

  const weekendSet = new Set(parsed.weekendDays);
  const workingDays: number[] = [];
  const horizon = Math.min(
    PROBABILISTIC_FORECAST_LIMITS.maxForecastHorizonDays,
    MAX_ISO_DAY - parsed.stateDay,
  );
  for (let offset = 0; offset <= horizon; offset += 1) {
    const day = parsed.stateDay + offset;
    const weekday = new Date(day * DAY_MS).getUTCDay();
    const date = dateFromDay(day);
    if (!weekendSet.has(weekday) && !parsed.holidaySet.has(date)) workingDays.push(offset);
  }

  const simulatedIndexById = new Map(simulatedTasks.map((task, index) => [task.id, index]));
  const incoming = simulatedTasks.map(() => [] as number[]);
  for (const relationship of simulatedRelationships) {
    const successor = simulatedIndexById.get(relationship.successorId);
    const predecessor = simulatedIndexById.get(relationship.predecessorId);
    if (successor !== undefined && predecessor !== undefined) incoming[successor]!.push(predecessor);
  }
  const simulatedMilestoneIndex = simulatedIndexById.get(parsed.milestoneId)!;
  const random = createRandom(parsed.seed);
  const milestoneDates: number[] = [];
  let limitExceeded = false;

  for (let trial = 0; trial < parsed.trials; trial += 1) {
    const durations = simulatedTasks.map((task) => sampleDuration(task.outcomes, random));
    const finishOffsets = simulatedTasks.map(() => 0);
    for (const taskIndex of simulatedGraph.order) {
      const predecessors = incoming[taskIndex]!;
      let releaseOffset = 0;
      if (predecessors.length > 0) {
        let earliestRelease = 0;
        for (const predecessor of predecessors) {
          earliestRelease = Math.max(earliestRelease, finishOffsets[predecessor]! + 1);
        }
        const workdayIndex = lowerBound(workingDays, earliestRelease);
        if (workdayIndex >= workingDays.length) {
          limitExceeded = true;
          break;
        }
        releaseOffset = workingDays[workdayIndex]!;
      }

      const duration = durations[taskIndex]!;
      if (duration === 0) {
        finishOffsets[taskIndex] = releaseOffset;
        continue;
      }

      const firstWorkdayIndex = lowerBound(workingDays, releaseOffset);
      const finishWorkdayIndex = firstWorkdayIndex + duration - 1;
      if (finishWorkdayIndex >= workingDays.length) {
        limitExceeded = true;
        break;
      }
      finishOffsets[taskIndex] = workingDays[finishWorkdayIndex]!;
    }
    if (limitExceeded) break;
    milestoneDates.push(parsed.stateDay + finishOffsets[simulatedMilestoneIndex]!);
  }

  if (limitExceeded) {
    return unknown([
      `予測が状態日から ${PROBABILISTIC_FORECAST_LIMITS.maxForecastHorizonDays} 暦日の安全上限、または西暦 9999 年の上限を超えました。`,
    ]);
  }

  const sortedDays = [...milestoneDates].sort((left, right) => left - right);
  const counts = new Map<number, number>();
  for (const day of milestoneDates) counts.set(day, (counts.get(day) ?? 0) + 1);
  const milestoneDateDistribution = [...counts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([day, count]) => ({
      date: dateFromDay(day),
      count,
      probability: count / parsed.trials,
    }));
  const targetSuccessCount = milestoneDates.filter((day) => day <= parsed.targetDay).length;

  return {
    status: "KNOWN",
    milestoneId: parsed.milestoneId,
    stateDate: parsed.stateDate,
    targetDate: parsed.targetDate,
    seed: parsed.seed,
    trials: parsed.trials,
    simulatedTaskIds: simulatedGraph.order.map((index) => simulatedTasks[index]!.id),
    p50: dateFromDay(nearestRank(sortedDays, 0.5)),
    p80: dateFromDay(nearestRank(sortedDays, 0.8)),
    targetSuccessCount,
    targetProbability: targetSuccessCount / parsed.trials,
    milestoneDateDistribution,
    durationDistributions: simulatedGraph.order.map((index) => {
      const task = simulatedTasks[index]!;
      return {
        taskId: task.id,
        outcomes: task.outcomes.map((outcome) => ({ ...outcome })),
      };
    }),
    calendarPolicy: {
      weekendDays: [...parsed.weekendDays],
      holidays: parsed.holidays,
    },
    assumptions: [
      "全作業の定義・工期分布・依存関係とネットワーク全体の非循環性を検証します。乱数試行、演算量上限、予測期間上限は対象里程標とその先行閉包のみに適用します。",
      "各作業の離散残工期は相互に独立し、作業単位で指定した確率を使用します。",
      "すべての作業は状態日から未着手として扱い、状態日当日は作業可能日の場合に工期へ含めます。",
      "FS・lag 0 の後続作業は先行作業の完了日の翌日以降に開始し、休日は次の作業可能日まで繰り越します。",
      "0 工日の作業は工期を消費せず、開始可能日に完了します。先行関係のない 0 工日の作業は状態日に完了します。",
      "同一先行作業を持たない作業は並行可能で、資源制約や作業間相関はモデル化しません。",
      "土日等の非稼働曜日と指定休日は工期に含めず、休日の重複は 1 日として扱います。",
      "P50・P80 は昇順標本の nearest-rank（順位 ceil(p × 試行回数)）です。",
      "目標達成確率は里程標完了日が目標日当日以前となった試行数を全試行数で割った値です。",
      "乱数生成器と試行順序は固定され、同一入力・同一種子で結果を再現します。",
    ],
    forecastNotice: "これは指定した入力と仮定に基づく確率予測であり、納期の約束・保証ではありません。",
  };
}
