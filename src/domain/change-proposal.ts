export { serializePreparedProjectPlan } from "./prepared-plan-json.ts";

export type DeclaredIdentity = {
  kind: "human" | "ai";
  name: string;
};

export type EvidenceReference = {
  id: string;
  type: string;
  description: string;
};

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type FieldSnapshot =
  | { exists: false }
  | { exists: true; value: JsonValue };

export type ChangeReview = {
  decision: "approved" | "rejected";
  reviewer: DeclaredIdentity;
  at: string;
  reason: string;
};

export type ChangeItem = {
  id: string;
  targetId: string;
  path: string[];
  before: FieldSnapshot;
  after: FieldSnapshot;
  reason: string;
  impact: {
    summary: string;
    affectedAreas: string[];
  };
  evidence: EvidenceReference[];
  status: "pending" | "approved" | "rejected";
  review?: ChangeReview;
};

export type ChangeProposalStatus =
  | "submitted"
  | "approved"
  | "rejected"
  | "withdrawn"
  | "stale"
  | "conflicted"
  | "applied";

export type ChangeProposal = {
  id: string;
  title: string;
  origin: "human" | "ai";
  declaredBy: DeclaredIdentity;
  planRevision: string;
  submittedAt: string;
  items: ChangeItem[];
  status: ChangeProposalStatus;
};

export type ProposalLog = {
  type: "proposal.submitted" | "item.reviewed" | "proposal.withdrawn" | "proposal.stale" | "proposal.conflicted" | "proposal.applied";
  proposalId: string;
  at: string;
  actor: DeclaredIdentity;
  identityTrust: "declared-unverified";
  itemId?: string;
  detail: string;
  fromRevision?: string;
  toRevision?: string;
};

export type Outcome<T> =
  | { ok: true; value: T; logs: ProposalLog[] }
  | { ok: false; errors: string[]; logs: [] };

export type ProposalSubmission = {
  id: string;
  title: string;
  origin: "human" | "ai";
  declaredBy: DeclaredIdentity;
  planRevision: string;
  submittedAt: string;
  items: Array<{
    id: string;
    targetId: string;
    path: string[];
    before: FieldSnapshot;
    after: FieldSnapshot;
    reason: string;
    impact: {
      summary: string;
      affectedAreas: string[];
    };
    evidence: EvidenceReference[];
  }>;
};

type JsonRecord = { [key: string]: JsonValue };

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;
export const CHANGE_PROPOSAL_TRUST_NOTICE_JA =
  "申告された本人情報は本人確認・権限確認済みではありません。根拠参照の実在性も検証せず、改ざん防止や永続化、外部操作を提供しません。";

function failure<T>(...errors: string[]): Outcome<T> {
  return { ok: false, errors, logs: [] };
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone, offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(`${yearText}-${monthText}-${dayText}T00:00:00.000Z`);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    && Number(hourText) <= 23
    && Number(minuteText) <= 59
    && Number(secondText) <= 59
    && (zone === "Z" || (Number(offsetHourText) <= 23 && Number(offsetMinuteText) <= 59))
    && Number.isFinite(Date.parse(value));
}

function validIdentity(value: unknown): value is DeclaredIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    cloneJson(value, "申告者");
  } catch {
    return false;
  }
  if (!Object.hasOwn(value, "kind") || !Object.hasOwn(value, "name")) return false;
  const identity = value as Record<string, unknown>;
  return (identity.kind === "human" || identity.kind === "ai") && nonEmptyString(identity.name);
}

function safeKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_KEYS.has(key);
}

function isPlainRecord(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJson(value: unknown, path = "値", seen = new WeakSet<object>()): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value as JsonPrimitive;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!value || typeof value !== "object") throw new Error(`${path}: JSON 値を指定してください`);
  if (seen.has(value)) throw new Error(`${path}: 循環参照は使用できません`);
  seen.add(value);

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error(`${path}: 通常の配列を指定してください`);
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== "string" || (key !== "length" && !/^(0|[1-9]\d*)$/.test(key)))) {
      throw new Error(`${path}: 配列に不正なプロパティがあります`);
    }
    const result: JsonValue[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new Error(`${path}[${index}]: 配列要素が欠落または不正です`);
      }
      result.push(cloneJson(descriptor.value, `${path}[${index}]`, seen));
    }
    seen.delete(value);
    return result;
  }

  if (!isPlainRecord(value)) throw new Error(`${path}: 通常のオブジェクトを指定してください`);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string")) throw new Error(`${path}: シンボルキーは使用できません`);
  const result: JsonRecord = {};
  for (const key of ownKeys as string[]) {
    if (!safeKey(key)) throw new Error(`${path}: 使用できないオブジェクトキーです`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new Error(`${path}.${key}: データプロパティを指定してください`);
    }
    Object.defineProperty(result, key, {
      value: cloneJson(descriptor.value, `${path}.${key}`, seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  seen.delete(value);
  return result;
}

function snapshotsEqual(left: FieldSnapshot, right: FieldSnapshot): boolean {
  if (left.exists !== right.exists) return false;
  if (!left.exists || !right.exists) return true;
  return jsonEqual(left.value, right.value);
}

function jsonEqual(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => jsonEqual(value, right[index]));
  }
  const leftRecord = left as JsonRecord;
  const rightRecord = right as JsonRecord;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && jsonEqual(leftRecord[key], rightRecord[key]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validateSnapshot(value: unknown, label: string): FieldSnapshot {
  if (!isRecord(value) || typeof value.exists !== "boolean") {
    throw new Error(`${label}: 前後値の有無を明示してください`);
  }
  if (!value.exists) {
    if (Object.hasOwn(value, "value")) throw new Error(`${label}: 値が存在しない場合は value を指定できません`);
    return { exists: false };
  }
  if (!Object.hasOwn(value, "value")) throw new Error(`${label}: 存在する値を指定してください`);
  return { exists: true, value: cloneJson(value.value, label) };
}

function validatePath(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${label}: 空でないパスを指定してください`);
  const path = value.map((segment) => {
    if (typeof segment !== "string" || !safeKey(segment)) {
      throw new Error(`${label}: 使用できないパス要素です`);
    }
    return segment;
  });
  return path;
}

function normalizeSubmission(input: ProposalSubmission): ChangeProposal {
  if (!isRecord(input)) throw new Error("提案データをオブジェクトで指定してください");
  if (!nonEmptyString(input.id)) throw new Error("提案 ID を入力してください");
  if (!nonEmptyString(input.title)) throw new Error("提案タイトルを入力してください");
  if (input.origin !== "human" && input.origin !== "ai") throw new Error("提案元を人または AI で指定してください");
  if (!validIdentity(input.declaredBy)) throw new Error("申請者の宣言された本人情報を入力してください");
  if (input.declaredBy.kind !== input.origin) throw new Error("提案元と申請者の申告された本人情報が一致しません");
  if (!nonEmptyString(input.planRevision)) throw new Error("計画 revision を入力してください");
  if (!validTimestamp(input.submittedAt)) throw new Error("申請日時をタイムゾーン付きで明示してください");
  if (!Array.isArray(input.items) || input.items.length === 0) throw new Error("変更項目を 1 件以上指定してください");

  const itemIds = new Set<string>();
  const paths: string[][] = [];
  const items = input.items.map((raw, index): ChangeItem => {
    const label = `変更項目 ${index + 1}`;
    if (!isRecord(raw)) throw new Error(`${label}: オブジェクトを指定してください`);
    if (!nonEmptyString(raw.id) || itemIds.has(raw.id)) throw new Error(`${label}: 項目 ID が空または重複しています`);
    itemIds.add(raw.id);
    if (!nonEmptyString(raw.targetId)) throw new Error(`${label}: 対象 ID を入力してください`);
    const path = validatePath(raw.path, `${label} の対象パス`);
    if (paths.some((existing) => isPathPrefix(existing, path) || isPathPrefix(path, existing))) {
      throw new Error(`${label}: 対象パスが重複または包含しています`);
    }
    paths.push(path);

    const before = validateSnapshot(raw.before, `${label} の変更前`);
    const after = validateSnapshot(raw.after, `${label} の変更後`);
    if (snapshotsEqual(before, after)) throw new Error(`${label}: 変更前後の値が同一です`);
    if (!nonEmptyString(raw.reason)) throw new Error(`${label}: 変更理由を入力してください`);
    if (!isRecord(raw.impact) || !nonEmptyString(raw.impact.summary)
      || !Array.isArray(raw.impact.affectedAreas)
      || raw.impact.affectedAreas.length === 0
      || !raw.impact.affectedAreas.every(nonEmptyString)) {
      throw new Error(`${label}: 影響の概要と対象領域を入力してください`);
    }
    if (!Array.isArray(raw.evidence) || raw.evidence.length === 0) {
      throw new Error(`${label}: 根拠参照を 1 件以上指定してください`);
    }
    const evidenceIds = new Set<string>();
    const evidence = raw.evidence.map((entry, evidenceIndex): EvidenceReference => {
      const evidenceLabel = `${label} の根拠 ${evidenceIndex + 1}`;
      if (!isRecord(entry) || !nonEmptyString(entry.id) || !nonEmptyString(entry.type)
        || !nonEmptyString(entry.description)) {
        throw new Error(`${evidenceLabel}: ID、種類、説明を入力してください`);
      }
      if (evidenceIds.has(entry.id)) throw new Error(`${evidenceLabel}: 根拠 ID が重複しています`);
      evidenceIds.add(entry.id);
      return { id: entry.id, type: entry.type, description: entry.description };
    });
    return {
      id: raw.id,
      targetId: raw.targetId,
      path,
      before,
      after,
      reason: raw.reason,
      impact: {
        summary: raw.impact.summary,
        affectedAreas: [...raw.impact.affectedAreas],
      },
      evidence,
      status: "pending",
    };
  });

  return {
    id: input.id,
    title: input.title,
    origin: input.origin,
    declaredBy: { ...input.declaredBy },
    planRevision: input.planRevision,
    submittedAt: input.submittedAt,
    items,
    status: "submitted",
  };
}

export function submitChangeProposal(input: ProposalSubmission): Outcome<ChangeProposal> {
  try {
    const proposal = normalizeSubmission(input);
    return {
      ok: true,
      value: proposal,
      logs: [{
        type: "proposal.submitted",
        proposalId: proposal.id,
        at: proposal.submittedAt,
        actor: { ...proposal.declaredBy },
        identityTrust: "declared-unverified",
        detail: "提案を申請しました。本人確認済みであることを示すものではありません。",
        fromRevision: proposal.planRevision,
      }],
    };
  } catch (error) {
    return failure(error instanceof Error ? error.message : "提案を検証できません");
  }
}

export function reviewChangeItem(
  proposal: ChangeProposal,
  input: { itemId: string; decision: "approved" | "rejected"; reviewer: DeclaredIdentity; at: string; reason: string },
): Outcome<ChangeProposal> {
  if (!isRecord(input)) return failure("審査情報を指定してください");
  if (!validIdentity(input.reviewer) || input.reviewer.kind !== "human") {
    return failure("人による申告者情報を指定してください。AI は項目を承認または拒否できません");
  }
  if (!validTimestamp(input.at)) return failure("審査日時をタイムゾーン付きで明示してください");
  if (!nonEmptyString(input.reason)) return failure("審査理由を入力してください");
  if (input.decision !== "approved" && input.decision !== "rejected") return failure("承認または拒否を指定してください");
  let safeProposal: ChangeProposal;
  try {
    safeProposal = cloneProposal(proposal);
  } catch (error) {
    return failure(error instanceof Error ? error.message : "提案データが不正です");
  }
  if (!isRecord(safeProposal) || safeProposal.status !== "submitted") return failure("申請中の提案だけを審査できます");
  if (!Array.isArray(safeProposal.items)) return failure("提案の変更項目が不正です");

  const index = safeProposal.items.findIndex((item) => item.id === input.itemId);
  if (index < 0) return failure("審査対象の変更項目が見つかりません");
  if (safeProposal.items[index].status !== "pending") return failure("審査済みの変更項目は再審査できません");

  const items = safeProposal.items.map((item, itemIndex): ChangeItem => itemIndex === index
    ? {
      ...item,
      status: input.decision,
      review: {
        decision: input.decision,
        reviewer: { ...input.reviewer },
        at: input.at,
        reason: input.reason,
      },
    }
    : { ...item });
  const status: ChangeProposalStatus = items.some((item) => item.status === "pending")
    ? "submitted"
    : items.every((item) => item.status === "approved") ? "approved" : "rejected";
  const next = { ...safeProposal, items, status };
  return {
    ok: true,
    value: next,
    logs: [{
      type: "item.reviewed",
      proposalId: proposal.id,
      itemId: input.itemId,
      at: input.at,
      actor: { ...input.reviewer },
      identityTrust: "declared-unverified",
      detail: input.decision === "approved" ? "変更項目を承認しました。" : "変更項目を拒否しました。",
      fromRevision: proposal.planRevision,
    }],
  };
}

export function withdrawChangeProposal(
  proposal: ChangeProposal,
  input: { actor: DeclaredIdentity; at: string; reason: string },
): Outcome<ChangeProposal> {
  if (!isRecord(input)) return failure("撤回情報を指定してください");
  if (!validIdentity(input.actor)) return failure("撤回者の宣言された本人情報を入力してください");
  if (!validTimestamp(input.at)) return failure("撤回日時をタイムゾーン付きで明示してください");
  if (!nonEmptyString(input.reason)) return failure("撤回理由を入力してください");
  let safeProposal: ChangeProposal;
  try {
    safeProposal = cloneProposal(proposal);
  } catch (error) {
    return failure(error instanceof Error ? error.message : "提案データが不正です");
  }
  if (!isRecord(safeProposal) || (safeProposal.status !== "submitted" && safeProposal.status !== "approved")) {
    return failure("申請中または承認済みの提案だけを撤回できます");
  }
  return {
    ok: true,
    value: { ...safeProposal, status: "withdrawn" },
    logs: [{
      type: "proposal.withdrawn",
      proposalId: proposal.id,
      at: input.at,
      actor: { ...input.actor },
      identityTrust: "declared-unverified",
      detail: input.reason,
      fromRevision: proposal.planRevision,
    }],
  };
}

function getParentAt(root: JsonValue, path: string[]): JsonValue {
  let current = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index];
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= current.length) {
        throw new Error("対象パスの配列要素が見つかりません");
      }
      current = current[Number(key)];
    } else if (current !== null && typeof current === "object" && Object.hasOwn(current, key)) {
      current = current[key];
    } else {
      throw new Error("対象パスの親が見つかりません");
    }
  }
  return current;
}

function isPathPrefix(prefix: string[], path: string[]): boolean {
  return prefix.length <= path.length && prefix.every((part, index) => part === path[index]);
}

function getSnapshotAt(root: JsonValue, path: string[]): FieldSnapshot {
  const current = getParentAt(root, path);
  const key = path[path.length - 1];
  if (Array.isArray(current)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= current.length) {
      throw new Error("配列要素の追加または削除はこの提議では扱えません");
    }
    return { exists: true, value: current[Number(key)] };
  }
  if (current !== null && typeof current === "object" && Object.hasOwn(current, key)) {
    return { exists: true, value: current[key] };
  }
  if (current !== null && typeof current === "object" && !Array.isArray(current)) return { exists: false };
  throw new Error("対象パスの親がオブジェクトではありません");
}

function targetMatchesAt(root: JsonValue, path: string[], targetId: string): boolean {
  const target = getParentAt(root, path);
  return target !== null && typeof target === "object" && !Array.isArray(target)
    && Object.hasOwn(target, "id") && target.id === targetId;
}

function setSnapshotAt(root: JsonValue, path: string[], snapshot: FieldSnapshot): void {
  let current = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index];
    current = Array.isArray(current) ? current[Number(key)] : (current as JsonRecord)[key];
  }
  const key = path[path.length - 1];
  if (Array.isArray(current)) {
    if (!snapshot.exists) throw new Error("配列要素の削除はこの提議では扱えません");
    current[Number(key)] = snapshot.value;
  } else if (snapshot.exists) {
    Object.defineProperty(current, key, {
      value: snapshot.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    delete (current as JsonRecord)[key];
  }
}

function cloneProposal(proposal: ChangeProposal): ChangeProposal {
  return cloneJson(proposal, "提案") as ChangeProposal;
}

export function applyChangeProposal(
  proposal: ChangeProposal,
  input: {
    currentPlan: JsonValue;
    currentPlanRevision: string;
    nextPlanRevision: string;
    at: string;
    actor: DeclaredIdentity;
  },
): Outcome<{
  proposal: ChangeProposal;
  plan: JsonValue;
  planRevision: string;
  applied: boolean;
}> {
  if (!isRecord(input)) return failure("適用情報を指定してください");
  if (!validIdentity(input.actor) || input.actor.kind !== "human") {
    return failure("適用操作を行う人の申告者情報を入力してください");
  }
  if (!validTimestamp(input.at)) return failure("適用日時をタイムゾーン付きで明示してください");
  if (!nonEmptyString(input.currentPlanRevision) || !nonEmptyString(input.nextPlanRevision)) {
    return failure("現在と次の計画 revision を明示してください");
  }
  let safeProposal: ChangeProposal;
  try {
    safeProposal = cloneProposal(proposal);
  } catch (error) {
    return failure(error instanceof Error ? error.message : "提案データが不正です");
  }
  if (!isRecord(safeProposal) || safeProposal.status !== "approved") return failure("全項目が人により承認された提案だけを適用できます");

  let plan: JsonValue;
  try {
    plan = cloneJson(input.currentPlan, "計画");
  } catch (error) {
    return failure(error instanceof Error ? error.message : "計画データが不正です");
  }

  if (input.currentPlanRevision !== safeProposal.planRevision) {
    const stale = { ...safeProposal, status: "stale" as const };
    return {
      ok: true,
      value: { proposal: stale, plan, planRevision: input.currentPlanRevision, applied: false },
      logs: [{
        type: "proposal.stale",
        proposalId: safeProposal.id,
        at: input.at,
        actor: { ...input.actor },
        identityTrust: "declared-unverified",
        detail: "申請後に計画 revision が変わったため適用しませんでした。",
        fromRevision: safeProposal.planRevision,
        toRevision: input.currentPlanRevision,
      }],
    };
  }
  if (input.nextPlanRevision === input.currentPlanRevision) return failure("適用後の計画 revision は現在と異なる値を指定してください");

  const prepared: Array<{ path: string[]; after: FieldSnapshot }> = [];
  try {
    const appliedPaths: string[][] = [];
    for (const item of safeProposal.items) {
      if (item.status !== "approved" || !item.review || item.review.decision !== "approved"
        || !validIdentity(item.review.reviewer) || item.review.reviewer.kind !== "human"
        || !validTimestamp(item.review.at) || !nonEmptyString(item.review.reason)) {
        return failure("承認記録のない変更項目は適用できません");
      }
      const path = validatePath(item.path, `変更項目 ${item.id} の対象パス`);
      if (appliedPaths.some((existing) => isPathPrefix(existing, path) || isPathPrefix(path, existing))) {
        return failure("対象パスが重複または包含している提案は適用できません");
      }
      appliedPaths.push(path);
      if (!targetMatchesAt(plan, path, item.targetId)) {
        const conflicted = { ...safeProposal, status: "conflicted" as const };
        return {
          ok: true,
          value: { proposal: conflicted, plan, planRevision: input.currentPlanRevision, applied: false },
          logs: [{
            type: "proposal.conflicted",
            proposalId: safeProposal.id,
            at: input.at,
            actor: { ...input.actor },
            identityTrust: "declared-unverified",
            detail: `変更項目 ${item.id} の対象 ID が申請内容と一致しません。`,
            fromRevision: safeProposal.planRevision,
            toRevision: input.currentPlanRevision,
          }],
        };
      }
      const current = getSnapshotAt(plan, path);
      const expected = validateSnapshot(item.before, `変更項目 ${item.id} の変更前`);
      if (!snapshotsEqual(current, expected)) {
        const conflicted = { ...safeProposal, status: "conflicted" as const };
        return {
          ok: true,
          value: { proposal: conflicted, plan, planRevision: input.currentPlanRevision, applied: false },
          logs: [{
            type: "proposal.conflicted",
            proposalId: safeProposal.id,
            at: input.at,
            actor: { ...input.actor },
            identityTrust: "declared-unverified",
            detail: `変更項目 ${item.id} の現在値が申請時の変更前値と一致しません。`,
            fromRevision: safeProposal.planRevision,
            toRevision: input.currentPlanRevision,
          }],
        };
      }
      const after = validateSnapshot(item.after, `変更項目 ${item.id} の変更後`);
      prepared.push({ path, after });
    }
  } catch (error) {
    return failure(error instanceof Error ? error.message : "適用対象を検証できません");
  }

  for (const change of prepared) setSnapshotAt(plan, change.path, change.after);
  const appliedProposal = { ...safeProposal, status: "applied" as const };
  return {
    ok: true,
    value: { proposal: appliedProposal, plan, planRevision: input.nextPlanRevision, applied: true },
    logs: [{
      type: "proposal.applied",
      proposalId: safeProposal.id,
      at: input.at,
      actor: { ...input.actor },
      identityTrust: "declared-unverified",
      detail: "承認済み変更を新しいインメモリ計画値に反映しました。保存や外部操作は行っていません。",
      fromRevision: input.currentPlanRevision,
      toRevision: input.nextPlanRevision,
    }],
  };
}
