import { prepareProjectPlan, type ProjectPlan } from "./project-plan.ts";
import { checkBaselineProtection } from "./baseline-protection.ts";
import {
  submitChangeProposal,
  type DeclaredIdentity,
  type EvidenceReference,
  type FieldSnapshot,
  type JsonValue,
  type ProposalSubmission,
} from "./change-proposal.ts";

export type ScenarioMetadata = {
  name: string;
  description: string;
};

export type ScenarioSandbox = {
  sourceRevision: string;
  metadata: ScenarioMetadata;
  basePlan: ProjectPlan;
  candidatePlan: ProjectPlan;
  status: "active" | "cancelled";
};

export type ScenarioComparator<Result> = (
  basePlan: ProjectPlan,
  candidatePlan: ProjectPlan,
) => Result;

export type ScenarioProposal = {
  kind: "plan-change-proposal";
  sourceRevision: string;
  metadata: ScenarioMetadata;
  checks: {
    currentRevisionMatchesBase: true;
    currentPlanBaselineProtected: true;
    explicitlyConfirmed: true;
  };
  plan: ProjectPlan;
};

function cloneJsonValue<T>(value: T, ancestors = new Set<object>(), path = "$"): T {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${path}: JSON にできない数値です`);
    return value;
  }
  if (typeof value !== "object") throw new Error(`${path}: JSON にできない値です`);
  if (ancestors.has(value)) throw new Error(`${path}: 循環参照を含む値は使えません`);

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item, index) => {
        if (item === undefined) throw new Error(`${path}[${index}]: JSON にできない値です`);
        return cloneJsonValue(item, ancestors, `${path}[${index}]`);
      }) as T;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error(`${path}: 通常のオブジェクトを指定してください`);
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error(`${path}: シンボルキーを含む値は使えません`);
    }

    const fields: Array<[string, unknown]> = [];
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor)) {
        throw new Error(`${path}.${key}: アクセサープロパティは使えません`);
      }
      if (descriptor.value !== undefined) {
        fields.push([key, cloneJsonValue(descriptor.value, ancestors, `${path}.${key}`)]);
      }
    }
    return Object.fromEntries(fields) as T;
  } finally {
    ancestors.delete(value);
  }
}

function freezeDeep<T>(value: T, visited = new Set<object>()): T {
  if (!value || typeof value !== "object" || visited.has(value)) return value;
  visited.add(value);
  for (const child of Object.values(value)) freezeDeep(child, visited);
  return Object.freeze(value);
}

function validatedPlan(input: unknown): ProjectPlan {
  return cloneJsonValue(prepareProjectPlan(input).plan);
}

function requireText(value: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field}: 空でない文字列を指定してください`);
  }
  return value.trim();
}

function snapshotSandbox(sandbox: ScenarioSandbox): ScenarioSandbox {
  if (sandbox.status !== "active" && sandbox.status !== "cancelled") {
    throw new Error("シナリオの状態が不正です");
  }
  return {
    sourceRevision: requireText(sandbox.sourceRevision, "sourceRevision"),
    metadata: {
      name: requireText(sandbox.metadata?.name, "metadata.name"),
      description: requireText(sandbox.metadata?.description, "metadata.description"),
    },
    basePlan: validatedPlan(sandbox.basePlan),
    candidatePlan: validatedPlan(sandbox.candidatePlan),
    status: sandbox.status,
  };
}

function requireActive(sandbox: ScenarioSandbox): void {
  if (sandbox.status !== "active") throw new Error("取消済みのシナリオは変更または比較できません");
}

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameJson(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  return keys.length === Object.keys(rightRecord).length
    && keys.every((key) => Object.hasOwn(rightRecord, key) && sameJson(leftRecord[key], rightRecord[key]));
}

function rejectArrayStructureChange(before: unknown, after: unknown, path: string): void {
  if (Array.isArray(before) || Array.isArray(after)) {
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) {
      throw new Error(`${path}: 配列の追加・削除は変更申請に変換できません`);
    }
    before.forEach((value, index) => rejectArrayStructureChange(value, after[index], `${path}[${index}]`));
  } else if ((before && typeof before === "object") || (after && typeof after === "object")) {
    const oldRecord = before && typeof before === "object" ? before as Record<string, unknown> : {};
    const newRecord = after && typeof after === "object" ? after as Record<string, unknown> : {};
    for (const key of new Set([...Object.keys(oldRecord), ...Object.keys(newRecord)])) {
      rejectArrayStructureChange(oldRecord[key], newRecord[key], `${path}.${key}`);
    }
  }
}

/**
 * 修訂と計画を独立して複製し、読み取り専用のシナリオ初期状態を返す。
 */
export function createScenarioSandbox(input: {
  sourceRevision: string;
  sourcePlan: ProjectPlan;
  metadata: ScenarioMetadata;
}): ScenarioSandbox {
  const basePlan = validatedPlan(input.sourcePlan);
  return freezeDeep({
    sourceRevision: requireText(input.sourceRevision, "sourceRevision"),
    metadata: {
      name: requireText(input.metadata?.name, "metadata.name"),
      description: requireText(input.metadata?.description, "metadata.description"),
    },
    basePlan,
    candidatePlan: cloneJsonValue(basePlan),
    status: "active",
  });
}

/**
 * 完全な候補計画で置き換える。動的パスによる部分書き換えは行わない。
 */
export function replaceScenarioCandidate(
  sandbox: ScenarioSandbox,
  candidatePlan: unknown,
): ScenarioSandbox {
  requireActive(sandbox);
  const snapshot = snapshotSandbox(sandbox);
  return freezeDeep({
    ...snapshot,
    basePlan: cloneJsonValue(snapshot.basePlan),
    candidatePlan: validatedPlan(candidatePlan),
  });
}

export function cancelScenarioSandbox(sandbox: ScenarioSandbox): ScenarioSandbox {
  requireActive(sandbox);
  return freezeDeep({ ...snapshotSandbox(sandbox), status: "cancelled" });
}

/**
 * 差分ルールは呼び出し側が明示的に渡す。コールバックは純粋関数として扱う。
 */
export function compareScenarioSandbox<Result>(
  sandbox: ScenarioSandbox,
  compare: ScenarioComparator<Result>,
): Result {
  requireActive(sandbox);
  if (typeof compare !== "function") throw new Error("比較用の純粋関数を指定してください");
  const snapshot = snapshotSandbox(sandbox);
  return compare(
    freezeDeep(snapshot.basePlan),
    freezeDeep(snapshot.candidatePlan),
  );
}

/**
 * 条件を検証して提案データを作るだけで、計画の適用や保存は行わない。
 */
export function createScenarioProposal(input: {
  sandbox: ScenarioSandbox;
  currentRevision: string;
  currentPlan: ProjectPlan;
  confirmed: boolean;
}): ScenarioProposal {
  requireActive(input.sandbox);
  const snapshot = snapshotSandbox(input.sandbox);
  const currentRevision = requireText(input.currentRevision, "currentRevision");
  if (currentRevision !== snapshot.sourceRevision) {
    throw new Error("現在の計画修訂がシナリオの基準修訂と一致しません");
  }
  if (input.confirmed !== true) throw new Error("提案の作成を明示的に確認してください");

  const currentPlan = freezeDeep(validatedPlan(input.currentPlan));
  const candidatePlan = freezeDeep(validatedPlan(snapshot.candidatePlan));
  if (!sameJson(currentPlan, snapshot.basePlan)) {
    throw new Error("現在の計画がシナリオの基準計画と一致しません");
  }
  if (!checkBaselineProtection(currentPlan, candidatePlan).allowed) {
    throw new Error("提案候補が現在の計画の基線保護チェックを通過していません");
  }

  return freezeDeep({
    kind: "plan-change-proposal",
    sourceRevision: snapshot.sourceRevision,
    metadata: { ...snapshot.metadata },
    checks: {
      currentRevisionMatchesBase: true,
      currentPlanBaselineProtected: true,
      explicitlyConfirmed: true,
    },
    plan: cloneJsonValue(candidatePlan),
  });
}

/**
 * 対象 ID を持つ既存 WBS・マイルストーンの直下フィールドだけを申請に変換する。
 * それ以外の差分は省略せず拒否し、理由・影響・根拠は呼び出し側から受け取る。
 */
export function createScenarioProposalSubmission(input: {
  sandbox: ScenarioSandbox;
  currentRevision: string;
  currentPlan: ProjectPlan;
  confirmed: boolean;
  id: string;
  title: string;
  origin: "human" | "ai";
  declaredBy: DeclaredIdentity;
  submittedAt: string;
  reason: string;
  impact: { summary: string; affectedAreas: string[] };
  evidence: EvidenceReference[];
}): ProposalSubmission {
  const proposal = createScenarioProposal(input);
  const base = validatedPlan(input.currentPlan) as unknown as Record<string, unknown>;
  const candidate = proposal.plan as unknown as Record<string, unknown>;
  const collections = new Set(["wbs", "milestones"]);
  for (const key of new Set([...Object.keys(base), ...Object.keys(candidate)])) {
    if (!collections.has(key) && !sameJson(base[key], candidate[key])) {
      throw new Error(`${key}: この計画領域の変更は変更申請に変換できません`);
    }
  }

  const items: ProposalSubmission["items"] = [];
  for (const collection of ["wbs", "milestones"]) {
    const before = base[collection];
    const after = candidate[collection];
    if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length) {
      throw new Error(`${collection}: 配列の追加・削除は変更申請に変換できません`);
    }
    const ids = new Set<string>();
    for (let index = 0; index < before.length; index += 1) {
      const oldEntity = before[index] as Record<string, unknown>;
      const newEntity = after[index] as Record<string, unknown>;
      if (!oldEntity || !newEntity || typeof oldEntity.id !== "string" || !oldEntity.id.trim()
        || oldEntity.id !== newEntity.id || ids.has(oldEntity.id)) {
        throw new Error(`${collection}[${index}]: 対象 ID の変更・重複・並べ替えは変換できません`);
      }
      ids.add(oldEntity.id);
      for (const field of new Set([...Object.keys(oldEntity), ...Object.keys(newEntity)])) {
        const oldExists = Object.hasOwn(oldEntity, field);
        const newExists = Object.hasOwn(newEntity, field);
        if (oldExists === newExists && sameJson(oldEntity[field], newEntity[field])) continue;
        rejectArrayStructureChange(oldEntity[field], newEntity[field], `${collection}[${index}].${field}`);
        const snapshot = (exists: boolean, value: unknown): FieldSnapshot =>
          exists ? { exists: true, value: cloneJsonValue(value) as JsonValue } : { exists: false };
        items.push({
          id: `${input.id}-item-${items.length + 1}`,
          targetId: oldEntity.id,
          path: [collection, String(index), field],
          before: snapshot(oldExists, oldEntity[field]),
          after: snapshot(newExists, newEntity[field]),
          reason: input.reason,
          impact: cloneJsonValue(input.impact),
          evidence: cloneJsonValue(input.evidence),
        });
      }
    }
  }

  const submission: ProposalSubmission = {
    id: input.id,
    title: input.title,
    origin: input.origin,
    declaredBy: cloneJsonValue(input.declaredBy),
    planRevision: proposal.sourceRevision,
    submittedAt: input.submittedAt,
    items,
  };
  const result = submitChangeProposal(submission);
  if ("errors" in result) throw new Error(`変更申請に変換できません: ${result.errors.join("、")}`);
  return freezeDeep(submission);
}

export function serializeScenarioProposal(proposal: ScenarioProposal): string {
  if (proposal.kind !== "plan-change-proposal") throw new Error("提案データの形式が不正です");
  return JSON.stringify(cloneJsonValue(proposal), null, 2);
}
