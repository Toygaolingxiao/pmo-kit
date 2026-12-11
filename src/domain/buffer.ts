export type BufferQuantity = { value: number; unit: string };
export type BufferAdjustment = {
  id: string;
  effectiveDate: string;
  approved: boolean;
  amount: BufferQuantity;
};

export type FeverInterval = { from: number; to: number; label: string };
export type FeverProgressBand = {
  from: number;
  to: number;
  consumption: readonly FeverInterval[];
};
export type FeverPolicy = { version: string; progress: readonly FeverProgressBand[] };

export type BufferInput = {
  policy: string | null;
  bufferId: string;
  owner: string;
  kind: "project" | "feeding";
  baselineDate: string;
  statusDate: string;
  originalBaseline: BufferQuantity;
  originalRemaining: BufferQuantity;
  consumptionSinceBaseline: BufferQuantity;
  completionPercent: number;
  completionSource: string;
  adjustments: readonly BufferAdjustment[];
  fever: FeverPolicy | null;
};

export type BufferResult<T> =
  | { status: "KNOWN"; value: T }
  | { status: "UNKNOWN"; reasons: string[] };

export type BufferCalculation = {
  unit: string;
  originalBaseline: number;
  originalRemaining: number;
  adjustedBaseline: number;
  remainingBeforeConsumption: number;
  adjustedRemaining: number;
  totalConsumed: number;
  consumptionPercent: number;
  progressPercent: number;
};

export type BufferOutput = {
  input: BufferInput;
  notice: string;
  formulas: string[];
  included: BufferAdjustment[];
  excluded: Array<{ event: BufferAdjustment; reasons: string[] }>;
  calculation: BufferResult<BufferCalculation>;
  fever: BufferResult<{ version: string; label: string; progress: FeverProgressBand; consumption: FeverInterval }>;
};

const notice = "候補口径です。組織による確認が必要であり、業界標準を示すものではありません。";
const formulas = [
  "調整後基準 = 原基準 + 採用した補充量の合計",
  "消費前残量 = 原残量 + 採用した補充量の合計",
  "調整後残量 = 消費前残量 − 基準日以降の明示された消費量",
  "累計消費量 = 調整後基準 − 調整後残量",
  "消費率 = 累計消費量 ÷ 調整後基準 × 100",
  "進捗率 = 明示された確認済み作業完成率",
];

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value === value.trim();
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function date(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function quantity(value: BufferQuantity | null | undefined, unit: string): boolean {
  return !!value && nonnegative(value.value) && text(value.unit) && value.unit === unit;
}

function unknown<T>(...reasons: string[]): BufferResult<T> {
  return { status: "UNKNOWN", reasons };
}

function validIntervals(items: readonly { from: number; to: number }[] | undefined): boolean {
  if (!Array.isArray(items) || items.length === 0) return false;
  let end = 0;
  for (const item of items) {
    if (!item || !nonnegative(item.from) || !nonnegative(item.to)
      || item.from !== end || item.to <= item.from || item.to > 100) return false;
    end = item.to;
  }
  return end === 100;
}

function feverResult(policy: FeverPolicy | null, calculation: BufferResult<BufferCalculation>): BufferOutput["fever"] {
  if (!policy || !text(policy.version) || !validIntervals(policy.progress)
    || policy.progress.some((band) => !validIntervals(band.consumption)
      || band.consumption.some((interval) => !text(interval.label)))) {
    return unknown("Fever Chart の版と、0% から 100% を隙間・重複なく覆う進捗・消費区間が必要です");
  }
  if (calculation.status === "UNKNOWN") return unknown("緩衝または進捗が未判定のため Fever Chart を判定できません");
  const inInterval = (value: number, interval: { from: number; to: number }): boolean =>
    value >= interval.from && (value < interval.to || interval.to === 100 && value === 100);
  const progress = policy.progress.find((band) => inInterval(calculation.value.progressPercent, band))!;
  const consumption = progress.consumption.find((band) => inInterval(calculation.value.consumptionPercent, band))!;
  return { status: "KNOWN", value: { version: policy.version, label: consumption.label, progress: structuredClone(progress), consumption: structuredClone(consumption) } };
}

/**
 * 原残量は基準日時点、消費量はその後から状態日までの追加消費を表す。
 * 区間は下限を含み上限を含まない。ただし 100% は最後の区間に含む。
 */
export function calculateBuffer(input: BufferInput): BufferOutput {
  const snapshot = structuredClone(input);
  const reasons: string[] = [];
  const included: BufferAdjustment[] = [];
  const excluded: BufferOutput["excluded"] = [];
  if (input?.policy !== "approved-adjustments-v1") reasons.push("候補口径 approved-adjustments-v1 の明示が必要です");
  if (!text(input?.bufferId)) reasons.push("緩衝 ID が必要です");
  if (!text(input?.owner)) reasons.push("緩衝の責任者が必要です");
  if (input?.kind !== "project" && input?.kind !== "feeding") reasons.push("緩衝の種類が不正です");
  const baselineDateValid = date(input?.baselineDate);
  const statusDateValid = date(input?.statusDate);
  if (!baselineDateValid || !statusDateValid) reasons.push("基準日と状態日は有効な日付が必要です");
  else if (input.statusDate < input.baselineDate) reasons.push("状態日は基準日以降である必要があります");
  const unit = input?.originalBaseline?.unit;
  if (!text(unit)) reasons.push("原基準の単位が必要です");
  if (!nonnegative(input?.originalBaseline?.value)) reasons.push("原基準は 0 以上の有限数値が必要です");
  else if (input.originalBaseline.value === 0) reasons.push("原基準が 0 のため消費率を判定できません");
  if (!quantity(input?.originalRemaining, unit)) reasons.push("原残量には原基準と同じ単位の 0 以上の有限数値が必要です");
  if (!quantity(input?.consumptionSinceBaseline, unit)) reasons.push("追加消費量には原基準と同じ単位の 0 以上の有限数値が必要です");
  if (nonnegative(input?.originalBaseline?.value) && quantity(input?.originalRemaining, unit)
    && input.originalRemaining.value > input.originalBaseline.value) reasons.push("原残量が原基準を超えています");
  if (!nonnegative(input?.completionPercent) || input.completionPercent > 100) reasons.push("作業完成率は 0 から 100 の有限数値が必要です");
  if (!text(input?.completionSource)) reasons.push("作業完成率の出典が必要です");
  if (!Array.isArray(input?.adjustments)) reasons.push("補充記録の一覧が必要です（補充がない場合は空の一覧）");
  const ids = new Set<string>();
  for (const event of Array.isArray(input?.adjustments) ? input.adjustments : []) {
    if (!event || !text(event.id) || ids.has(event.id)) {
      reasons.push("補充記録には重複しない ID が必要です");
      continue;
    }
    ids.add(event.id);
    if (typeof event.approved !== "boolean" || !date(event.effectiveDate)) {
      reasons.push(`補充「${event.id}」の承認状態または発効日が不正です`);
      continue;
    }
    const exclusion: string[] = [];
    if (!event.approved) exclusion.push("未承認");
    if (statusDateValid && event.effectiveDate > input.statusDate) exclusion.push("状態日より後に発効");
    if (exclusion.length) {
      excluded.push({ event: structuredClone(event), reasons: exclusion });
      continue;
    }
    const validEventDate = !baselineDateValid || event.effectiveDate >= input.baselineDate;
    const validAmount = quantity(event.amount, unit);
    if (!validEventDate) reasons.push(`補充「${event.id}」の発効日が基準日より前です`);
    if (!validAmount) reasons.push(`補充「${event.id}」には原基準と同じ単位の 0 以上の有限数値が必要です`);
    if (validEventDate && validAmount) included.push(structuredClone(event));
  }

  let calculation: BufferResult<BufferCalculation> = unknown(...reasons);
  if (reasons.length === 0) {
    let adjustedBaseline = input.originalBaseline.value;
    let remainingBeforeConsumption = input.originalRemaining.value;
    for (const event of included) {
      const nextBaseline = adjustedBaseline + event.amount.value;
      const nextRemaining = remainingBeforeConsumption + event.amount.value;
      if (!Number.isFinite(nextBaseline) || !Number.isFinite(nextRemaining)
        || event.amount.value > 0 && (nextBaseline === adjustedBaseline || nextRemaining === remainingBeforeConsumption)
        || adjustedBaseline > remainingBeforeConsumption && nextBaseline === nextRemaining) {
        reasons.push("補充の合計が数値精度の範囲外です");
        break;
      }
      adjustedBaseline = nextBaseline;
      remainingBeforeConsumption = nextRemaining;
    }
    const adjustedRemaining = remainingBeforeConsumption - input.consumptionSinceBaseline.value;
    const totalConsumed = adjustedBaseline - adjustedRemaining;
    const consumptionPercent = totalConsumed / adjustedBaseline * 100;
    if (adjustedRemaining < 0 || adjustedRemaining > adjustedBaseline || totalConsumed < 0 || totalConsumed > adjustedBaseline) {
      reasons.push("消費量と残量が矛盾しています");
    } else if (!Number.isFinite(consumptionPercent)
      || input.consumptionSinceBaseline.value > 0 && adjustedRemaining === remainingBeforeConsumption
      || adjustedRemaining > 0 && totalConsumed === adjustedBaseline
      || adjustedRemaining > 0 && consumptionPercent >= 100
      || totalConsumed > 0 && consumptionPercent === 0) {
      reasons.push("消費率を数値精度の範囲内で計算できません");
    }
    if (!reasons.length) {
      calculation = { status: "KNOWN", value: {
        unit, originalBaseline: input.originalBaseline.value, originalRemaining: input.originalRemaining.value,
        adjustedBaseline, remainingBeforeConsumption, adjustedRemaining, totalConsumed, consumptionPercent,
        progressPercent: input.completionPercent,
      } };
    } else calculation = unknown(...reasons);
  }
  return {
    input: snapshot, notice, formulas: [...formulas], included, excluded,
    calculation, fever: feverResult(input?.fever, calculation),
  };
}
