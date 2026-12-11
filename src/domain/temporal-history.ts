/**
 * 限定的な履歴再生の試作。完全な双時態、認証、改ざん防止や永続化ではない。
 * 明示的な起点以降、全量スナップショットだけを扱う。削除・取消も呼出元が
 * 新しい全量スナップショットを作る。遡及訂正と未来日付の適用は扱わない。
 *
 * 時刻は全て同じ固定 UTC オフセットを使い、その表記上の日付を記録時の
 * 業務日とする。各スナップショットの有効日はこの記録日と一致しなければ
 * ならない。DST やタイムゾーン変更をまたぐ履歴には使用できない。
 * 計画は不透明な JSON 値で、計画スキーマの妥当性や声明人の本人性は検証しない。
 * coverage は呼出元が独立に管理する範囲の宣言であり、形式を満たす改ざん、
 * 書込み経路の迂回、宣言より後の末尾欠落をこの関数だけでは検出できない。
 */

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface SnapshotEvent {
  version: 1;
  sequence: number;
  recordedAt: string;
  effectiveDate: string;
  declaredBy: string;
  plan: JsonValue;
}

export interface TemporalHistory {
  version: 1;
  enabled: true;
  origin: SnapshotEvent;
  events: SnapshotEvent[];
  coverage: {
    lastSequence: number;
    recordedThrough: string;
    businessThrough: string;
  };
}

export interface ReplayQuery {
  recordedAt: string;
  businessDate: string;
}

export interface ReplayResult {
  sequence: number;
  recordedAt: string;
  effectiveDate: string;
  declaredBy: string;
  plan: JsonValue;
}

function fail(message: string): never {
  throw new Error(message);
}

function record(value: unknown, keys: string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    return fail(`${label} は JSON オブジェクトである必要があります`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some((key) =>
    typeof key !== "string" || !keys.includes(key)
      || !descriptors[key].enumerable || !("value" in descriptors[key]))) {
    return fail(`${label} の項目が不正です`);
  }
  return value as Record<string, unknown>;
}

function date(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return fail(`${label} は YYYY-MM-DD で指定してください`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
    return fail(`${label} は実在する日付で指定してください`);
  }
  return value;
}

function timestamp(value: unknown, label: string): { instant: number; day: string; offset: number } {
  if (typeof value !== "string") return fail(`${label} はタイムゾーン付き時刻で指定してください`);
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return fail(`${label} はタイムゾーン付き時刻で指定してください`);
  const day = date(match[1], label);
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  const offsetHours = Number(match[8] ?? 0);
  const offsetMinutes = Number(match[9] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59 || offsetHours > 14
    || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0) || match[6] === "-00:00") {
    return fail(`${label} の時刻または UTC オフセットが不正です`);
  }
  const offset = (match[7] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes);
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return fail(`${label} の時刻が不正です`);
  return { instant, day, offset };
}

function cloneJson(value: unknown, label: string, ancestors = new Set<object>()): JsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) return value;
  if (typeof value !== "object" || ancestors.has(value)) return fail(`${label} は損失のない JSON 値である必要があります`);
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value) ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
    return fail(`${label} は損失のない JSON 値である必要があります`);
  }
  ancestors.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Array.isArray(value)) {
      if (Reflect.ownKeys(value).length !== value.length + 1) return fail(`${label} の配列が不正です`);
      const result: JsonValue[] = [];
      for (let i = 0; i < value.length; i++) {
        const descriptor = descriptors[String(i)];
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return fail(`${label} の配列が不正です`);
        result.push(cloneJson(descriptor.value, label, ancestors));
      }
      return result;
    }
    const result: { [key: string]: JsonValue } = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") return fail(`${label} の項目が不正です`);
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !("value" in descriptor)) return fail(`${label} の項目が不正です`);
      Object.defineProperty(result, key, {
        value: cloneJson(descriptor.value, label, ancestors), enumerable: true, writable: true, configurable: true,
      });
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function sequence(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    return fail(`${label} は負でない安全な整数で指定してください`);
  }
  return value;
}

function event(value: unknown, expected: number, offset?: number): { snapshot: ReplayResult; instant: number; offset: number; day: string } {
  const item = record(value, ["version", "sequence", "recordedAt", "effectiveDate", "declaredBy", "plan"], "スナップショット");
  if (item.version !== 1) return fail("未対応のスナップショットバージョンです");
  if (sequence(item.sequence, "序号") !== expected) return fail("序号の欠落、重複または順序不正があります");
  const time = timestamp(item.recordedAt, "記録時刻");
  if (offset !== undefined && time.offset !== offset) return fail("UTC オフセットが一致しません");
  const effectiveDate = date(item.effectiveDate, "業務日");
  if (effectiveDate > time.day) return fail("未来の業務日には対応していません");
  if (effectiveDate < time.day) return fail("記録日より前の業務日への遡及訂正には対応していません");
  if (typeof item.declaredBy !== "string" || item.declaredBy.trim() === "") return fail("声明人を指定してください");
  return {
    snapshot: {
      sequence: expected, recordedAt: item.recordedAt as string, effectiveDate,
      declaredBy: item.declaredBy, plan: cloneJson(item.plan, "計画"),
    },
    instant: time.instant, offset: time.offset, day: time.day,
  };
}

/**
 * 全履歴を先に検証し、宣言された範囲内のみ再生する。
 * 両条件は各々包含し、同時刻は序号順。入力や返却値は共有しない。
 */
export function replayTemporalHistory(input: unknown, query: unknown): ReplayResult {
  const history = record(input, ["version", "enabled", "origin", "events", "coverage"], "履歴");
  if (history.version !== 1) return fail("未対応の履歴バージョンです");
  if (history.enabled !== true) return fail("履歴は明示的に有効化されていません");
  const origin = event(history.origin, 0);
  const coverage = record(history.coverage, ["lastSequence", "recordedThrough", "businessThrough"], "対象範囲");
  const lastSequence = sequence(coverage.lastSequence, "最終序号");
  const through = timestamp(coverage.recordedThrough, "記録対象の終了時刻");
  const businessThrough = date(coverage.businessThrough, "業務対象の終了日");
  if (through.offset !== origin.offset) return fail("UTC オフセットが一致しません");
  if (through.instant < origin.instant || businessThrough < origin.snapshot.effectiveDate || businessThrough > through.day) {
    return fail("対象範囲が不正です");
  }
  if (!Array.isArray(history.events) || Object.getPrototypeOf(history.events) !== Array.prototype
    || Reflect.ownKeys(history.events).length !== history.events.length + 1
    || history.events.length !== lastSequence) {
    return fail("イベントの欠落または配列の破損があります");
  }
  const requested = record(query, ["recordedAt", "businessDate"], "再生条件");
  const cutoff = timestamp(requested.recordedAt, "記録截止時刻");
  const businessDate = date(requested.businessDate, "再生業務日");
  if (cutoff.offset !== origin.offset) return fail("UTC オフセットが一致しません");
  if (cutoff.instant < origin.instant || cutoff.instant > through.instant
    || businessDate < origin.snapshot.effectiveDate || businessDate > businessThrough || businessDate > cutoff.day) {
    return fail("再生条件が対象範囲外です");
  }
  let selected = origin.snapshot;
  let previousTime = origin.instant;
  let previousDate = origin.snapshot.effectiveDate;
  for (let i = 0; i < history.events.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(history.events, String(i));
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return fail("イベント配列が破損しています");
    const current = event(descriptor.value, i + 1, origin.offset);
    if (current.instant < previousTime) return fail("記録時刻が単調ではありません");
    if (current.snapshot.effectiveDate < previousDate) return fail("遡及訂正には対応していません");
    if (current.instant > through.instant || current.snapshot.effectiveDate > businessThrough) return fail("イベントが対象範囲外です");
    if (current.instant <= cutoff.instant && current.snapshot.effectiveDate <= businessDate) selected = current.snapshot;
    previousTime = current.instant;
    previousDate = current.snapshot.effectiveDate;
  }
  return selected;
}
