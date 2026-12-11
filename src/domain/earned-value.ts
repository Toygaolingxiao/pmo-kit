/**
 * 独立した出来高計算。金額と工数は呼び出し側が明示する同一単位で扱い、
 * 既存の effortDays や進捗データから予算・完成割合を推定しない。
 *
 * 各点はその日までの累計予算で、開始日の累計は暗黙に 0。
 * 点の間は UTC の暦日数で線形補間し、最終点以降は総予算とする。
 * 累計点は開始日より後、日付昇順、非減少で、最終値は予算と厳密に一致する。
 * ES は各作業の累計曲線を合算した曲線上で EV に対応する経過暦日を逆補間する。
 * 逆補間の定義域は開始日から最終点まで。平坦部分上の値、範囲外、
 * 零予算、数値精度上区別できない値は未判定。
 * 曲線点に対する総予算の 1e-12 以下の差は精度上曖昧とし、
 * 厳密一致する単一点を除いて未判定とする。
 * 日数は開始日を 0 とし、小数日を含む。SPI は無次元。
 * これは完全な EVMS 適合性や実績コストを表すものではない。
 */

export type BudgetPoint = { date: string; cumulative: number };
export type EarnedValueWorkPackage = {
  id: string;
  unit: string;
  budget: number;
  cumulativeBudget: readonly BudgetPoint[];
  /** 状態日に確認済みの完成割合。0 から 1。 */
  confirmedCompletion: number | null;
};
export type EarnedValueInput = {
  baseline: {
    id: string;
    approved: boolean;
    startDate: string;
    workPackages: readonly EarnedValueWorkPackage[];
  };
  statusDate: string;
};

export type UnknownResult = { status: "UNKNOWN"; reasons: string[] };
export type Result<T> = { status: "KNOWN"; value: T } | UnknownResult;
export type CurvePoint = { date: string; elapsedDays: number; cumulative: number };
export type WorkPackageCalculation = {
  id: string;
  unit: string;
  budget: number;
  cumulativeBudget: BudgetPoint[];
  confirmedCompletion: number | null;
  plannedValue: number;
  earnedValue: number | null;
};
export type EarnedValueOutput = {
  baselineId: string | null;
  statusDate: string | null;
  unit: string | null;
  pv: Result<number>;
  ev: Result<number>;
  spi: Result<number>;
  earnedSchedule: Result<{
    elapsedDays: number;
    lower: CurvePoint;
    upper: CurvePoint;
    fraction: number;
  }>;
  source: {
    startDate: string | null;
    formulas: { pv: string; ev: string; spi: string; earnedSchedule: string };
    workPackages: WorkPackageCalculation[];
    cumulativePvCurve: CurvePoint[];
  };
};

const DAY = 86_400_000;
const PRECISION = 1e-12;
const formulas = {
  pv: "各作業の状態日における累計計画予算の合計",
  ev: "各作業の総予算 × 状態日に確認済みの完成割合の合計",
  spi: "EV ÷ PV",
  earnedSchedule: "EV を含む累計 PV 曲線の区間を暦日で線形逆補間",
};

function day(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
    ? date.getTime() / DAY : null;
}

function numberAtLeastZero(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function unknown(...reasons: string[]): UnknownResult {
  return { status: "UNKNOWN", reasons };
}

function known<T>(value: T): Result<T> {
  return { status: "KNOWN", value };
}

function add(a: number, b: number): number {
  const result = a + b;
  return !Number.isFinite(result) || (a > 0 && b > 0 && (result === a || result === b))
    ? Number.NaN : result;
}

function multiply(a: number, b: number): number {
  const result = a * b;
  return !Number.isFinite(result) || (a > 0 && b > 0 && result === 0)
    || (a > 0 && b > 0 && b < 1 && result === a)
    ? Number.NaN : result;
}

function at(points: readonly { time: number; value: number }[], time: number): number {
  if (time <= points[0].time) return points[0].value;
  for (let i = 1; i < points.length; i++) {
    const right = points[i];
    if (time <= right.time) {
      if (time === right.time) return right.value;
      const left = points[i - 1];
      const result = add(left.value, multiply(right.value - left.value, (time - left.time) / (right.time - left.time)));
      return right.value > left.value && (result === left.value || result === right.value)
        ? Number.NaN : result;
    }
  }
  return points[points.length - 1].value;
}

/**
 * 入力全体の欠落や矛盾を部分合計として扱わない。完成割合の欠落は EV 系だけ、
 * 状態日の欠落は PV・EV 系だけを未判定にし、理由をそれぞれ返す。
 */
export function calculateEarnedValue(input: EarnedValueInput): EarnedValueOutput {
  const baseline = input?.baseline;
  const start = day(baseline?.startDate);
  const status = day(input?.statusDate);
  const issues: string[] = [];
  const completionIssues: string[] = [];
  if (!nonempty(baseline?.id)) issues.push("基準計画 ID が必要です");
  if (baseline?.approved !== true) issues.push("承認済みの基準計画が必要です");
  if (start === null) issues.push("基準開始日が有効な日付ではありません");
  if (!Array.isArray(baseline?.workPackages) || baseline.workPackages.length === 0) {
    issues.push("作業パッケージが必要です");
  }
  const packages: readonly EarnedValueWorkPackage[] =
    Array.isArray(baseline?.workPackages) ? baseline.workPackages : [];
  const ids = new Set<string>();
  const units = new Set<string>();
  const dates = new Set<string>();
  let totalBudget = 0;
  for (const [index, item] of packages.entries()) {
    const label = nonempty(item?.id) ? item.id : `${index + 1}`;
    if (!nonempty(item?.id) || item.id !== item.id.trim()) {
      issues.push(`作業「${label}」の ID が無効です`);
    } else if (ids.has(item.id)) {
      issues.push(`作業 ID「${item.id}」が重複しています`);
    } else ids.add(item.id);
    if (!nonempty(item?.unit) || item.unit !== item.unit.trim()) {
      issues.push(`作業「${label}」の単位がありません、または無効です`);
    } else units.add(item.unit);
    if (!numberAtLeastZero(item?.budget)) {
      issues.push(`作業「${label}」の予算は 0 以上の有限数値が必要です`);
    } else {
      totalBudget = add(totalBudget, item.budget);
    }
    if (!numberAtLeastZero(item?.confirmedCompletion) || item.confirmedCompletion > 1) {
      completionIssues.push(`作業「${label}」の確認済み完成割合は 0 から 1 の有限数値が必要です`);
    }
    if (!Array.isArray(item?.cumulativeBudget) || item.cumulativeBudget.length === 0) {
      issues.push(`作業「${label}」の時相化予算が必要です`);
      continue;
    }
    let previousTime = start;
    let previousValue = 0;
    for (const point of item.cumulativeBudget) {
      const time = day(point?.date);
      if (time === null || previousTime === null || time <= previousTime) {
        issues.push(`作業「${label}」の時相日付は開始日より後の有効な昇順日付が必要です`);
      }
      if (!numberAtLeastZero(point?.cumulative) || point.cumulative < previousValue) {
        issues.push(`作業「${label}」の累計予算は 0 以上の有限かつ非減少の数値が必要です`);
      }
      if (time !== null && previousTime !== null && time > previousTime) previousTime = time;
      if (numberAtLeastZero(point?.cumulative)) previousValue = point.cumulative;
      if (time !== null) dates.add(point.date);
    }
    if (item.cumulativeBudget[item.cumulativeBudget.length - 1]?.cumulative !== item.budget) {
      issues.push(`作業「${label}」の最終累計予算は総予算と一致する必要があります`);
    }
  }
  if (units.size > 1) issues.push("作業パッケージの単位または通貨が一致しません");
  if (!Number.isFinite(totalBudget)) issues.push("総予算が数値の表現範囲または精度を超えています");

  const output: EarnedValueOutput = {
    baselineId: nonempty(baseline?.id) ? baseline.id : null,
    statusDate: typeof input?.statusDate === "string" ? input.statusDate : null,
    unit: issues.length === 0 ? [...units][0] : null,
    pv: unknown("計算に必要な入力がありません"),
    ev: unknown("計算に必要な入力がありません"),
    spi: unknown("計算に必要な入力がありません"),
    earnedSchedule: unknown("計算に必要な入力がありません"),
    source: {
      startDate: typeof baseline?.startDate === "string" ? baseline.startDate : null,
      formulas: { ...formulas },
      workPackages: [],
      cumulativePvCurve: [],
    },
  };
  const statusIssues = status === null ? ["状態日が有効な日付ではありません"] : [];
  if (issues.length || statusIssues.length) {
    const reasons = [...issues, ...statusIssues];
    output.pv = unknown(...reasons);
    output.ev = unknown(...reasons, ...completionIssues);
    output.spi = unknown(...reasons, ...completionIssues);
    output.earnedSchedule = unknown(...reasons, ...completionIssues);
    return output;
  }

  const startDay = start!;
  const statusDay = status!;
  const prepared = packages.map((item) => ({
    item,
    points: [
      { time: startDay, value: 0 },
      ...item.cumulativeBudget.map((point) => ({ time: day(point.date)!, value: point.cumulative })),
    ],
  }));
  const allDates = [baseline.startDate, ...[...dates].sort()];
  const curve = allDates.map((date) => {
    const time = day(date)!;
    return {
      date,
      elapsedDays: time - startDay,
      cumulative: prepared.reduce((sum, entry) => add(sum, at(entry.points, time)), 0),
    };
  });
  const calculations = prepared.map(({ item, points }) => ({
    id: item.id,
    unit: item.unit,
    budget: item.budget,
    cumulativeBudget: item.cumulativeBudget.map((point) => ({ ...point })),
    confirmedCompletion: item.confirmedCompletion,
    plannedValue: at(points, statusDay),
    earnedValue: completionIssues.length ? null : multiply(item.budget, item.confirmedCompletion!),
  }));
  const pv = calculations.reduce((sum, item) => add(sum, item.plannedValue), 0);
  const ev = calculations.reduce((sum, item) => add(sum, item.earnedValue ?? 0), 0);
  output.source.workPackages = calculations;
  output.source.cumulativePvCurve = curve;
  if (!Number.isFinite(pv) || !Number.isFinite(ev) || curve.some((point) => !Number.isFinite(point.cumulative))) {
    const failure = unknown("計算結果が数値の表現範囲または精度を超えています");
    output.pv = failure;
    output.ev = failure;
    output.spi = failure;
    output.earnedSchedule = failure;
    return output;
  }
  output.pv = known(pv);
  if (completionIssues.length) {
    output.ev = unknown(...completionIssues);
    output.spi = unknown(...completionIssues);
    output.earnedSchedule = unknown(...completionIssues);
    return output;
  }
  output.ev = known(ev);
  const spi = ev / pv;
  output.spi = pv === 0 ? unknown("PV が 0 のため SPI を計算できません")
    : Number.isFinite(spi) && !(ev > 0 && spi === 0)
      ? known(spi) : unknown("SPI が数値の表現範囲または精度を超えています");

  if (totalBudget === 0) {
    output.earnedSchedule = unknown("総予算が 0 のため Earned Schedule を計算できません");
    return output;
  }
  // 予算に対する相対誤差内の境界は一致候補とし、平坦・近接点の多解を拒否する。
  const tolerance = totalBudget * PRECISION;
  const matches = curve.map((point, index) => ({ point, index }))
    .filter(({ point }) => Math.abs(point.cumulative - ev) <= tolerance);
  if (ev < curve[0].cumulative || ev > curve[curve.length - 1].cumulative) {
    output.earnedSchedule = unknown("EV が累計 PV 曲線の範囲外です");
  } else if (matches.length > 1) {
    output.earnedSchedule = unknown("累計 PV 曲線が平坦または数値精度上区別できず、解が一意ではありません");
  } else if (matches.length === 1 && matches[0].point.cumulative !== ev) {
    output.earnedSchedule = unknown("EV が曲線点に近すぎるため数値精度上判定できません");
  } else if (matches.length === 1) {
    const point = matches[0].point;
    output.earnedSchedule = known({ elapsedDays: point.elapsedDays, lower: point, upper: point, fraction: 0 });
  } else {
    const upperIndex = curve.findIndex((point) => point.cumulative > ev);
    if (upperIndex <= 0) {
      output.earnedSchedule = unknown("累計 PV 曲線を逆補間できません");
    } else {
      const lower = curve[upperIndex - 1];
      const upper = curve[upperIndex];
      const fraction = (ev - lower.cumulative) / (upper.cumulative - lower.cumulative);
      const elapsedDays = lower.elapsedDays + fraction * (upper.elapsedDays - lower.elapsedDays);
      output.earnedSchedule = !Number.isFinite(fraction) || fraction <= 0 || fraction >= 1
        || elapsedDays <= lower.elapsedDays || elapsedDays >= upper.elapsedDays
        ? unknown("Earned Schedule を数値精度上逆補間できません")
        : known({ elapsedDays, lower, upper, fraction });
    }
  }
  return output;
}
