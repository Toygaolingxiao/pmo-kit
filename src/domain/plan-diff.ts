import type { ProjectPlan } from "./project-plan.ts";

export const PLAN_DIFF_RULE_VERSION = "plan-diff-rules-v1";
export const PLAN_DIFF_COMPARISON_VERSION = "project-plan-wbs-milestones-v1";

export type PlanDiffValue =
  | { kind: "missing" }
  | { kind: "undefined" }
  | { kind: "null" }
  | { kind: "scalar"; value: string | number | boolean }
  | { kind: "array"; value: PlanDiffValue[] }
  | { kind: "object"; value: Record<string, PlanDiffValue> };

export type PlanDiffChangeKind = "added" | "removed" | "changed" | "unchanged";
export type PlanDiffEntityKind = "wbs" | "milestone";

export type PlanDiffFieldChange = {
  field: string;
  approved: PlanDiffValue;
  fact: PlanDiffValue;
};

export type PlanDiffEntry = {
  entity: PlanDiffEntityKind;
  id: string;
  change: PlanDiffChangeKind;
  approved: PlanDiffValue;
  fact: PlanDiffValue;
  fields: PlanDiffFieldChange[];
};

export type ProjectPlanDiff = {
  ruleVersion: string;
  comparisonVersion: string;
  entries: PlanDiffEntry[];
};

type EntitySnapshot = {
  id: string;
  fields: Record<string, PlanDiffValue>;
};

type EntityMap = Map<string, EntitySnapshot>;

const MISSING: PlanDiffValue = Object.freeze({ kind: "missing" });
const UNDEFINED: PlanDiffValue = Object.freeze({ kind: "undefined" });
const NULL: PlanDiffValue = Object.freeze({ kind: "null" });

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function valueNode(value: unknown, path: string, ancestors: Set<object>): PlanDiffValue {
  if (value === undefined) return UNDEFINED;
  if (value === null) return NULL;
  if (typeof value === "string" || typeof value === "boolean") return { kind: "scalar", value };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path}: 有限の数値を指定してください`);
    return { kind: "scalar", value };
  }
  if (typeof value !== "object") throw new Error(`${path}: 比較できない値です`);
  if (ancestors.has(value)) throw new Error(`${path}: 循環参照を含む値は比較できません`);

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: PlanDiffValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.hasOwn(value, index)) {
          throw new Error(`${path}[${index}]: 疎な配列は比較できません`);
        }
        items.push(valueNode(value[index], `${path}[${index}]`, ancestors));
      }
      return {
        kind: "array",
        value: items,
      };
    }
    if (!isRecord(value)) throw new Error(`${path}: 通常のオブジェクトまたは配列を指定してください`);
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${path}: シンボルキーを含む値は比較できません`);
    }
    const keys = Object.keys(value).sort(compareText);
    const fields = Object.fromEntries(
      keys.map((key) => [key, valueNode(value[key], `${path}.${key}`, ancestors)]),
    ) as Record<string, PlanDiffValue>;
    return { kind: "object", value: fields };
  } finally {
    ancestors.delete(value);
  }
}

function normalizeFieldValue(
  entity: PlanDiffEntityKind,
  field: string,
  value: unknown,
  path: string,
): PlanDiffValue {
  const node = valueNode(value, path, new Set());
  if (
    entity !== "wbs" ||
    (field !== "dependsOn" && field !== "relations") ||
    node.kind !== "array"
  ) {
    return node;
  }
  return { kind: "array", value: [...node.value].sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b))) };
}

function readEntities(
  plan: ProjectPlan,
  entity: PlanDiffEntityKind,
): EntityMap {
  if (!isRecord(plan)) throw new Error("plan: オブジェクトを指定してください");
  const collectionName = entity === "wbs" ? "wbs" : "milestones";
  const collection = plan[collectionName];
  if (!Array.isArray(collection)) throw new Error(`${collectionName}: 配列を指定してください`);

  const entities: EntityMap = new Map();
  for (let index = 0; index < collection.length; index += 1) {
    if (!Object.hasOwn(collection, index)) {
      throw new Error(`${collectionName}[${index}]: 疎な配列は比較できません`);
    }
    const value = collection[index];
    const path = `${collectionName}[${index}]`;
    if (!isRecord(value)) throw new Error(`${path}: オブジェクトを指定してください`);
    const id = value.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new Error(`${path}.id: 空でない文字列 ID が必要です`);
    }
    if (entities.has(id)) throw new Error(`${path}.id: 重複 ID「${id}」です`);
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${path}: シンボルキーを含む値は比較できません`);
    }

    const fields = Object.fromEntries(
      Object.keys(value)
        .filter((key) => key !== "id")
        .sort(compareText)
        .map((key) => [key, normalizeFieldValue(entity, key, value[key], `${path}.${key}`)]),
    ) as Record<string, PlanDiffValue>;
    entities.set(id, { id, fields });
  }
  return entities;
}

function sameValue(left: PlanDiffValue, right: PlanDiffValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function entityNode(fields: Record<string, PlanDiffValue>): PlanDiffValue {
  return { kind: "object", value: fields };
}

function compareEntity(
  entity: PlanDiffEntityKind,
  id: string,
  approved: EntitySnapshot | undefined,
  fact: EntitySnapshot | undefined,
): PlanDiffEntry {
  const oldFields = approved?.fields ?? {};
  const newFields = fact?.fields ?? {};
  const fieldNames = [...new Set([...Object.keys(oldFields), ...Object.keys(newFields)])].sort(compareText);
  const fields = fieldNames
    .map((field) => {
      const oldValue = Object.hasOwn(oldFields, field) ? oldFields[field] : MISSING;
      const newValue = Object.hasOwn(newFields, field) ? newFields[field] : MISSING;
      return { field, approved: oldValue, fact: newValue };
    })
    .filter(({ approved: oldValue, fact: newValue }) => !sameValue(oldValue, newValue));
  const change: PlanDiffChangeKind = !approved
    ? "added"
    : !fact
      ? "removed"
      : fields.length > 0
        ? "changed"
        : "unchanged";

  return {
    entity,
    id,
    change,
    approved: approved ? entityNode(oldFields) : MISSING,
    fact: fact ? entityNode(newFields) : MISSING,
    fields,
  };
}

/**
 * WBS とマイルストーンの own enumerable fields を比較する。その他の ProjectPlan セクション、
 * 計画全体の遅延理由・因果関係、および依存先の妥当性は判定しない。
 */
export function compareProjectPlans(approved: ProjectPlan, fact: ProjectPlan): ProjectPlanDiff {
  const approvedWbs = readEntities(approved, "wbs");
  const factWbs = readEntities(fact, "wbs");
  const approvedMilestones = readEntities(approved, "milestone");
  const factMilestones = readEntities(fact, "milestone");

  const compareMaps = (
    entity: PlanDiffEntityKind,
    oldEntities: EntityMap,
    newEntities: EntityMap,
  ): PlanDiffEntry[] =>
    [...new Set([...oldEntities.keys(), ...newEntities.keys()])]
      .sort(compareText)
      .map((id) => compareEntity(entity, id, oldEntities.get(id), newEntities.get(id)));

  return {
    ruleVersion: PLAN_DIFF_RULE_VERSION,
    comparisonVersion: PLAN_DIFF_COMPARISON_VERSION,
    entries: [
      ...compareMaps("wbs", approvedWbs, factWbs),
      ...compareMaps("milestone", approvedMilestones, factMilestones),
    ],
  };
}
