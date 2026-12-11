import type { GovernanceDimension, GovernancePolicy } from "./traceable-control.ts";

export const GOVERNANCE_POLICY_FORMAT = "pmo-kit-governance-policy" as const;
export const GOVERNANCE_POLICY_FORMAT_VERSION = 1 as const;
export const GOVERNANCE_DIMENSION_IDS = ["progress", "decisions", "issues", "scope_change", "data_quality"] as const;

export type GovernanceDimensionId = typeof GOVERNANCE_DIMENSION_IDS[number];
export type PolicyConfirmation = { state: "unconfirmed" } | { state: "confirmed"; declaredBy: string; date: string };
export type PolicyValue<T> = { state: "missing" | "unknown" } | { state: "configured"; value: T };
// 基準時刻とデータ更新時刻の経過時間。inclusive は上限を含む。
export type FreshnessRule = {
  maxAgeHours: number;
  boundary: "inclusive" | "exclusive";
};
// 悪化方向に対する境界。inclusive は注意・危険の各閾値を含む。
// metric は説明用の文字列であり、式や実行可能な判定ルールではない。
export type Threshold = {
  metric: string;
  unit: "count" | "days" | "percent" | "percentage_points";
  direction: "higher_is_worse" | "lower_is_worse";
  boundary: "inclusive" | "exclusive";
  amber: number;
  red: number;
};
export type DimensionPolicy =
  | { id: GovernanceDimensionId; applicability: "missing" | "unknown" | "not_applicable" }
  | { id: GovernanceDimensionId; applicability: "applicable"; freshness: PolicyValue<FreshnessRule>; threshold: PolicyValue<Threshold> };
export type BasePolicy = {
  version: string;
  confirmation: PolicyConfirmation;
  aggregation: "worst_of";
  dimensions: DimensionPolicy[];
};
export type OrganizationPolicy = {
  version: string;
  organizationId: string;
  baseVersion: string;
  confirmation: PolicyConfirmation;
  dimensions: DimensionPolicy[];
};
export type GovernancePolicyDocument = {
  format: typeof GOVERNANCE_POLICY_FORMAT;
  formatVersion: typeof GOVERNANCE_POLICY_FORMAT_VERSION;
  basePolicies: BasePolicy[];
  organizationPolicies: OrganizationPolicy[];
};
export type ResolvedGovernancePolicy = {
  baseVersion: string;
  baseConfirmation: PolicyConfirmation;
  aggregation: "worst_of";
  organization: { id: string; version: string; confirmation: PolicyConfirmation } | null;
  dimensions: Array<{ policy: DimensionPolicy; source: "base" | "organization" | "missing" }>;
  // 入力と確認の充足を示すだけで、判定結果や計算器の対応を保証しない。
  ready: boolean;
  reasons: string[];
};

function fail(path: string, reason: string): never {
  throw new Error(`治理方針の ${path} が不正です: ${reason}`);
}

// JSON の重複キーを黙って上書きしないため、構文解析時に検出する。
function parseJson(text: string): unknown {
  if (typeof text !== "string" || text.length > 1_000_000) fail("入力", "100 万文字以下の JSON 文字列を指定してください");
  let pos = 0;
  const whitespace = () => { while (pos < text.length && /[\x20\t\r\n]/.test(text[pos])) pos++; };
  const string = (): string => {
    const start = pos++;
    while (pos < text.length) {
      const ch = text[pos++];
      if (ch === "\\") { if (pos >= text.length) fail("入力", "JSON 文字列が不正です"); pos++; }
      else if (ch === '"') {
        try { return JSON.parse(text.slice(start, pos)); } catch { return fail("入力", "JSON 文字列が不正です"); }
      }
    }
    return fail("入力", "JSON 文字列が閉じられていません");
  };
  const value = (depth: number): unknown => {
    if (depth > 64) fail("入力", "JSON の階層が深すぎます");
    whitespace();
    if (text[pos] === '"') return string();
    if (text[pos] === "{") {
      pos++;
      const result: Record<string, unknown> = Object.create(null);
      const seen = new Set<string>();
      whitespace();
      if (text[pos] === "}") { pos++; return result; }
      while (true) {
        whitespace();
        if (text[pos] !== '"') fail("入力", "JSON の項目名が不正です");
        const key = string();
        if (seen.has(key)) fail("入力", `JSON の項目名が重複しています: ${key}`);
        seen.add(key);
        whitespace();
        if (text[pos++] !== ":") fail("入力", "JSON の区切りが不正です");
        result[key] = value(depth + 1);
        whitespace();
        const separator = text[pos++];
        if (separator === "}") return result;
        if (separator !== ",") fail("入力", "JSON の区切りが不正です");
      }
    }
    if (text[pos] === "[") {
      pos++;
      const result: unknown[] = [];
      whitespace();
      if (text[pos] === "]") { pos++; return result; }
      while (true) {
        result.push(value(depth + 1));
        whitespace();
        const separator = text[pos++];
        if (separator === "]") return result;
        if (separator !== ",") fail("入力", "JSON の区切りが不正です");
      }
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(pos));
    if (!token) fail("入力", "JSON の値が不正です");
    pos += token[0].length;
    return JSON.parse(token[0]);
  };
  const result = value(0);
  whitespace();
  if (pos !== text.length) fail("入力", "JSON の末尾が不正です");
  return result;
}

function record(value: unknown, path: string, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(path, "オブジェクトを指定してください");
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) if (!required.includes(key) && !optional.includes(key)) fail(path, `未対応の項目があります: ${key}`);
  for (const key of required) if (!Object.hasOwn(obj, key)) fail(path, `必須項目がありません: ${key}`);
  return obj;
}
function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "配列を指定してください");
  return value;
}
function identifier(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)
    || value === "constructor" || value === "prototype") fail(path, "有効な識別子を指定してください");
  return value;
}
function choice<T extends string>(value: unknown, path: string, choices: readonly T[]): T {
  if (typeof value !== "string" || !choices.includes(value as T)) fail(path, "未対応の値です");
  return value as T;
}
function confirmation(value: unknown, path: string): PolicyConfirmation {
  const obj = record(value, path, ["state"], ["declaredBy", "date"]);
  const state = choice(obj.state, `${path}.state`, ["confirmed", "unconfirmed"] as const);
  if (state === "unconfirmed") {
    record(value, path, ["state"]);
    return { state };
  }
  record(value, path, ["state", "declaredBy", "date"]);
  if (typeof obj.declaredBy !== "string" || !obj.declaredBy.trim() || obj.declaredBy.length > 200) fail(`${path}.declaredBy`, "宣言者を指定してください");
  if (typeof obj.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(obj.date)) fail(`${path}.date`, "日付を YYYY-MM-DD で指定してください");
  const date = new Date(`${obj.date}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== obj.date) fail(`${path}.date`, "実在する日付を指定してください");
  return { state, declaredBy: obj.declaredBy, date: obj.date };
}
function configured<T>(value: unknown, path: string, parse: (value: unknown, path: string) => T): PolicyValue<T> {
  if (value === undefined) return { state: "missing" };
  const obj = record(value, path, ["state"], ["value"]);
  const state = choice(obj.state, `${path}.state`, ["missing", "unknown", "configured"] as const);
  if (state !== "configured") {
    record(value, path, ["state"]);
    return { state };
  }
  record(value, path, ["state", "value"]);
  return { state, value: parse(obj.value, `${path}.value`) };
}
function freshness(value: unknown, path: string): FreshnessRule {
  const obj = record(value, path, ["maxAgeHours", "boundary"]);
  const n = obj.maxAgeHours;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) fail(`${path}.maxAgeHours`, "0 以上の安全な整数時間を指定してください");
  const boundary = choice(obj.boundary, `${path}.boundary`, ["inclusive", "exclusive"] as const);
  if (n === 0 && boundary === "exclusive") fail(path, "0 時間の境界を含まない時効は指定できません");
  return { maxAgeHours: n, boundary };
}
function threshold(value: unknown, path: string): Threshold {
  const obj = record(value, path, ["metric", "unit", "direction", "boundary", "amber", "red"]);
  if (typeof obj.metric !== "string" || !obj.metric.trim() || obj.metric.length > 200) fail(`${path}.metric`, "指標名を指定してください");
  const unit = choice(obj.unit, `${path}.unit`, ["count", "days", "percent", "percentage_points"] as const);
  const direction = choice(obj.direction, `${path}.direction`, ["higher_is_worse", "lower_is_worse"] as const);
  const boundary = choice(obj.boundary, `${path}.boundary`, ["inclusive", "exclusive"] as const);
  for (const name of ["amber", "red"] as const) {
    const n = obj[name];
    if (typeof n !== "number" || !Number.isFinite(n)) fail(`${path}.${name}`, "有限の数値を指定してください");
    if ((unit === "count" || unit === "days") && (!Number.isSafeInteger(n) || n < 0)) fail(`${path}.${name}`, "0 以上の安全な整数を指定してください");
    if (unit === "percent" && (n < 0 || n > 100) || unit === "percentage_points" && (n < -100 || n > 100)) fail(`${path}.${name}`, "単位の範囲外です");
  }
  const amber = obj.amber as number;
  const red = obj.red as number;
  if (direction === "higher_is_worse" ? red <= amber : red >= amber) fail(path, "注意と危険の閾値が競合しています");
  return { metric: obj.metric, unit, direction, boundary, amber, red };
}
function dimension(value: unknown, path: string): DimensionPolicy {
  const obj = record(value, path, ["id"], ["applicability", "freshness", "threshold"]);
  const id = choice(obj.id, `${path}.id`, GOVERNANCE_DIMENSION_IDS);
  const applicability = obj.applicability === undefined ? "missing" : choice(obj.applicability, `${path}.applicability`, ["missing", "unknown", "not_applicable", "applicable"] as const);
  if (applicability !== "applicable") {
    record(value, path, ["id"], ["applicability"]);
    return { id, applicability };
  }
  return { id, applicability, freshness: configured(obj.freshness, `${path}.freshness`, freshness), threshold: configured(obj.threshold, `${path}.threshold`, threshold) };
}
function dimensions(value: unknown, path: string): DimensionPolicy[] {
  const seen = new Set<string>();
  return array(value, path).map((item, index) => {
    const result = dimension(item, `${path}[${index}]`);
    if (seen.has(result.id)) fail(path, `次元が重複しています: ${result.id}`);
    seen.add(result.id);
    return result;
  });
}

export function parseGovernancePolicy(text: string): GovernancePolicyDocument {
  const root = record(parseJson(text), "文書", ["format", "formatVersion", "basePolicies", "organizationPolicies"]);
  if (root.format !== GOVERNANCE_POLICY_FORMAT || root.formatVersion !== GOVERNANCE_POLICY_FORMAT_VERSION) fail("文書", "形式または形式版に対応していません");
  const versions = new Set<string>();
  const addVersion = (value: unknown, path: string) => {
    const version = identifier(value, path);
    if (versions.has(version)) fail(path, `方針版が重複しています: ${version}`);
    versions.add(version);
    return version;
  };
  const basePolicies = array(root.basePolicies, "basePolicies").map((item, index): BasePolicy => {
    const path = `basePolicies[${index}]`;
    const obj = record(item, path, ["version", "confirmation", "aggregation", "dimensions"]);
    return { version: addVersion(obj.version, `${path}.version`), confirmation: confirmation(obj.confirmation, `${path}.confirmation`), aggregation: choice(obj.aggregation, `${path}.aggregation`, ["worst_of"] as const), dimensions: dimensions(obj.dimensions, `${path}.dimensions`) };
  });
  const baseVersions = new Set(basePolicies.map((policy) => policy.version));
  const organizationPolicies = array(root.organizationPolicies, "organizationPolicies").map((item, index): OrganizationPolicy => {
    const path = `organizationPolicies[${index}]`;
    const obj = record(item, path, ["version", "organizationId", "baseVersion", "confirmation", "dimensions"]);
    const version = addVersion(obj.version, `${path}.version`);
    const organizationId = identifier(obj.organizationId, `${path}.organizationId`);
    const baseVersion = identifier(obj.baseVersion, `${path}.baseVersion`);
    if (!baseVersions.has(baseVersion)) fail(`${path}.baseVersion`, "参照先の基本方針版がありません");
    return { version, organizationId, baseVersion, confirmation: confirmation(obj.confirmation, `${path}.confirmation`), dimensions: dimensions(obj.dimensions, `${path}.dimensions`) };
  });
  return { format: GOVERNANCE_POLICY_FORMAT, formatVersion: GOVERNANCE_POLICY_FORMAT_VERSION, basePolicies, organizationPolicies };
}

// 方針の準備状態のみを返す。状態の判定や閾値の実行は行わない。
// 組織方針は指定した次元全体を置換し、未指定次元だけを基本方針から継承する。
export function resolveGovernancePolicy(text: string, baseVersion: string, organizationId?: string, organizationVersion?: string): ResolvedGovernancePolicy {
  const doc = parseGovernancePolicy(text);
  identifier(baseVersion, "基本方針版");
  if ((organizationId === undefined) !== (organizationVersion === undefined)) fail("組織方針版", "組織と方針版を両方指定してください");
  if (organizationId !== undefined) identifier(organizationId, "組織");
  if (organizationVersion !== undefined) identifier(organizationVersion, "組織方針版");
  const base = doc.basePolicies.find((item) => item.version === baseVersion);
  if (!base) fail("基本方針版", "指定された版がありません");
  const org = organizationId === undefined ? undefined : doc.organizationPolicies.find((item) => item.version === organizationVersion && item.organizationId === organizationId);
  if (organizationId !== undefined && (!org || org.baseVersion !== base.version)) fail("組織方針版", "組織または基本方針版が一致しません");
  const reasons: string[] = [];
  if (base.confirmation.state !== "confirmed") reasons.push("基本方針が未確認です");
  if (org && org.confirmation.state !== "confirmed") reasons.push("組織方針が未確認です");
  const resolved = GOVERNANCE_DIMENSION_IDS.map((id): ResolvedGovernancePolicy["dimensions"][number] => {
    const override = org?.dimensions.find((item) => item.id === id);
    const original = base.dimensions.find((item) => item.id === id);
    const policy: DimensionPolicy = override ?? original ?? { id, applicability: "missing" };
    const source = override ? "organization" : original ? "base" : "missing";
    if (policy.applicability === "missing") reasons.push(`${id}: 適用性が未入力です`);
    else if (policy.applicability === "unknown") reasons.push(`${id}: 適用性が不明です`);
    else if (policy.applicability === "applicable") {
      if (policy.freshness.state !== "configured") reasons.push(`${id}: データ時効が${policy.freshness.state === "missing" ? "未入力" : "不明"}です`);
      if (policy.threshold.state !== "configured") reasons.push(`${id}: 閾値が${policy.threshold.state === "missing" ? "未入力" : "不明"}です`);
    }
    return { policy, source };
  });
  if (!resolved.some((item) => item.policy.applicability === "applicable")) reasons.push("適用する次元がありません");
  return {
    baseVersion: base.version, baseConfirmation: base.confirmation, aggregation: base.aggregation,
    organization: org ? { id: org.organizationId, version: org.version, confirmation: org.confirmation } : null,
    dimensions: resolved, ready: reasons.length === 0, reasons,
  };
}

// 次元の状態・鮮度などは、呼び出し側がこの方針に基づき別途判定した根拠を渡す。
// 閾値や時効の計算は行わず、必須次元も暗黙に推定しない。
export function toTraceableGovernanceInput(
  resolved: ResolvedGovernancePolicy,
  requiredDimensions: readonly GovernanceDimensionId[],
  evidence: readonly GovernanceDimension[],
): { policy: GovernancePolicy; dimensions: GovernanceDimension[] } {
  identifier(resolved.baseVersion, "基本方針版");
  const baseConfirmation = confirmation(resolved.baseConfirmation, "基本方針の確認");
  if (resolved.aggregation !== "worst_of") fail("集約方法", "未対応の集約方法です");
  const org = resolved.organization;
  if (org) {
    identifier(org.id, "組織");
    identifier(org.version, "組織方針版");
  }
  const orgConfirmation = org ? confirmation(org.confirmation, "組織方針の確認") : null;
  const confirmed = baseConfirmation.state === "confirmed" && (!orgConfirmation || orgConfirmation.state === "confirmed");
  if (!Array.isArray(requiredDimensions) || !requiredDimensions.length) fail("必須次元", "必須次元を明示してください");
  const required = requiredDimensions.map((id) => choice(id, "必須次元", GOVERNANCE_DIMENSION_IDS));
  if (new Set(required).size !== required.length) fail("必須次元", "次元が重複しています");
  if (!Array.isArray(resolved.dimensions) || resolved.dimensions.length !== GOVERNANCE_DIMENSION_IDS.length) fail("次元", "全次元を指定してください");
  const policies = new Map<GovernanceDimensionId, DimensionPolicy>();
  for (const entry of resolved.dimensions) {
    const parsed = dimension(entry.policy, "次元方針");
    if (policies.has(parsed.id)) fail("次元方針", `次元が重複しています: ${parsed.id}`);
    if (!["base", "organization", "missing"].includes(entry.source)
      || entry.source === "organization" && !org
      || entry.source === "missing" && parsed.applicability !== "missing") fail("次元方針", "出典が不正です");
    policies.set(parsed.id, parsed);
  }
  const byId = new Map<GovernanceDimensionId, GovernanceDimension>();
  if (!Array.isArray(evidence)) fail("次元の根拠", "配列を指定してください");
  for (const item of evidence) {
    const id = choice(item.id, "次元の根拠 ID", GOVERNANCE_DIMENSION_IDS);
    if (byId.has(id)) fail("次元の根拠", `次元が重複しています: ${id}`);
    choice(item.applicability, `${id}.applicability`, ["applicable", "not_applicable", "unknown"] as const);
    choice(item.completeness, `${id}.completeness`, ["complete", "incomplete", "unknown"] as const);
    choice(item.freshness, `${id}.freshness`, ["current", "stale", "unknown"] as const);
    choice(item.population, `${id}.population`, ["present", "confirmed_empty", "unconfirmed_empty", "unknown"] as const);
    choice(item.status, `${id}.status`, ["GREEN", "AMBER", "RED", "UNKNOWN"] as const);
    if (!Array.isArray(item.reasons) || item.reasons.some((reason) => typeof reason !== "string")) fail(`${id}.reasons`, "理由の配列を指定してください");
    byId.set(id, item);
  }
  const complete = [...policies.values()].every((item) =>
    item.applicability === "not_applicable" || item.applicability === "applicable"
      && item.freshness.state === "configured" && item.threshold.state === "configured")
    && [...policies.values()].some((item) => item.applicability === "applicable");
  const dimensions: GovernanceDimension[] = GOVERNANCE_DIMENSION_IDS.map((id) => {
    const policy = policies.get(id)!;
    const item = byId.get(id);
    const policyApplicability = policy.applicability === "missing" ? "unknown" : policy.applicability;
    if (confirmed && item && policyApplicability !== "unknown" && item.applicability !== "unknown"
      && policyApplicability !== item.applicability) fail(`${id}.applicability`, "方針と根拠の適用性が一致しません");
    const applicability = confirmed && policyApplicability !== "unknown" && (!item || item.applicability === policyApplicability)
      ? policyApplicability : "unknown";
    return {
      id, applicability,
      completeness: item?.completeness ?? "unknown",
      freshness: item?.freshness ?? "unknown",
      population: item?.population ?? "unknown",
      status: item?.status ?? "UNKNOWN",
      reasons: item ? [...item.reasons] : ["次元の判定根拠がありません"],
    };
  });
  return {
    policy: {
      confirmation: confirmed && resolved.ready === true && complete ? "confirmed" : "unconfirmed",
      version: org ? `base:${resolved.baseVersion};organization:${org.id}@${org.version}` : resolved.baseVersion,
      requiredDimensions: [...required],
    },
    dimensions,
  };
}
