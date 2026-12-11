export type StageGateDeclarer = {
  name: string;
  declaration: "local-self-declared";
};

export type StageGateCriterion = {
  id: string;
  description: string;
};

export type StageGateEvidence = {
  id: string;
  criterionId: string;
  description: string;
  reference: string;
  recordedAt: string;
  declaredBy: StageGateDeclarer;
};

export type StageGateDecision = {
  outcome: "approved" | "rejected" | "exception";
  reason: string;
  recordedAt: string;
  declaredBy: StageGateDeclarer;
};

export type StageGate = {
  id: string;
  name: string;
  owner: string | null;
  criteria: StageGateCriterion[];
  evidence: StageGateEvidence[];
  decision: StageGateDecision | null;
};

export type StageGateRecord = {
  version: 1;
  identityVerification: "not-performed";
  project: {
    id: string;
    name: string;
    objective: string;
    scope: string;
    owner: string | null;
  };
  createdBy: StageGateDeclarer;
  createdAt: string;
  stages: StageGate[];
};

export type StageGateCreationInput = {
  project: {
    id: string;
    name: string;
    objective: string;
    scope: string;
    owner: string | null;
  };
  stages: Array<{
    id: string;
    name: string;
    owner: string | null;
    criteria: StageGateCriterion[];
  }>;
  declaredBy: StageGateDeclarer;
  recordedAt: string;
};

export type StageGateEvidenceInput = {
  stageId: string;
  evidence: {
    id: string;
    criterionId: string;
    description: string;
    reference: string;
    recordedAt: string;
    declaredBy: StageGateDeclarer;
  };
};

export type StageGateDecisionInput = {
  stageId: string;
  outcome: StageGateDecision["outcome"];
  reason: string;
  recordedAt: string;
  declaredBy: StageGateDeclarer;
};

const IDENTITY_NOTICE = "ローカルの自己申告であり、本人確認・認証は行っていません";
const TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;

function fail(message: string): never {
  throw new Error(message);
}

function object(value: unknown, keys: string[], label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    return fail(`${label}は通常のオブジェクトで指定してください`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some((key) =>
    typeof key !== "string" || !keys.includes(key)
      || !descriptors[key].enumerable || !("value" in descriptors[key]))) {
    return fail(`${label}の項目が不正です`);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    return fail(`${label}は通常の配列で指定してください`);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).length !== value.length + 1) return fail(`${label}の配列が不正です`);
  const result: unknown[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      return fail(`${label}の配列が不正です`);
    }
    result.push(descriptor.value);
  }
  return result;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) return fail(`${label}を入力してください`);
  return value;
}

function nullableText(value: unknown, label: string): string | null {
  return value === null ? null : text(value, label);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthLengths = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= monthLengths[month - 1];
}

function timestamp(value: unknown, label: string): number {
  if (typeof value !== "string") return fail(`${label}はタイムゾーン付きで入力してください`);
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match || !validDate(match[1])) return fail(`${label}は実在する日付を含むタイムゾーン付き時刻で入力してください`);
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  const offsetHours = Number(match[8] ?? 0);
  const offsetMinutes = Number(match[9] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59 || offsetHours > 14
    || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0) || match[6] === "-00:00") {
    return fail(`${label}の時刻またはUTCオフセットが不正です`);
  }
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return fail(`${label}が不正です`);
  return instant;
}

function declarer(value: unknown, label: string): StageGateDeclarer {
  const item = object(value, ["name", "declaration"], label);
  if (item.declaration !== "local-self-declared") {
    return fail(`${label}はローカル自己申告として明示してください`);
  }
  return { name: text(item.name, `${label}名`), declaration: "local-self-declared" };
}

function criterion(value: unknown, label: string): StageGateCriterion {
  const item = object(value, ["id", "description"], label);
  return {
    id: text(item.id, `${label} ID`),
    description: text(item.description, `${label}の内容`),
  };
}

function evidence(value: unknown, label: string): StageGateEvidence {
  const item = object(value, ["id", "criterionId", "description", "reference", "recordedAt", "declaredBy"], label);
  timestamp(item.recordedAt, `${label}の記録時刻`);
  return {
    id: text(item.id, `${label} ID`),
    criterionId: text(item.criterionId, `${label}の受入条件 ID`),
    description: text(item.description, `${label}の説明`),
    reference: text(item.reference, `${label}の参照先`),
    recordedAt: item.recordedAt as string,
    declaredBy: declarer(item.declaredBy, `${label}の記録者`),
  };
}

function decision(value: unknown, label: string): StageGateDecision {
  const item = object(value, ["outcome", "reason", "recordedAt", "declaredBy"], label);
  if (item.outcome !== "approved" && item.outcome !== "rejected" && item.outcome !== "exception") {
    return fail(`${label}の決議が不正です`);
  }
  timestamp(item.recordedAt, `${label}の記録時刻`);
  return {
    outcome: item.outcome,
    reason: text(item.reason, `${label}の理由`),
    recordedAt: item.recordedAt as string,
    declaredBy: declarer(item.declaredBy, `${label}の決議者`),
  };
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function parseRecord(value: unknown): StageGateRecord {
  const item = object(value, ["version", "identityVerification", "project", "createdBy", "createdAt", "stages"], "立項記録");
  if (item.version !== 1 || item.identityVerification !== "not-performed") {
    return fail("立項記録のバージョンまたは本人確認状態が不正です");
  }
  const projectInput = object(item.project, ["id", "name", "objective", "scope", "owner"], "立項情報");
  const project = {
    id: text(projectInput.id, "プロジェクト ID"),
    name: text(projectInput.name, "プロジェクト名"),
    objective: text(projectInput.objective, "プロジェクトの目的"),
    scope: text(projectInput.scope, "プロジェクトの範囲"),
    owner: nullableText(projectInput.owner, "プロジェクト責任者"),
  };
  const createdBy = declarer(item.createdBy, "立項記録者");
  const createdAt = item.createdAt;
  const createdInstant = timestamp(createdAt, "立項記録時刻");
  const stageInputs = list(item.stages, "段階");
  if (stageInputs.length === 0) return fail("受入条件を設定した段階を1件以上指定してください");
  const stageIds = new Set<string>();
  const evidenceIds = new Set<string>();
  let latestInstant = createdInstant;
  let previousDecision: StageGateDecision["outcome"] | null = null;
  let foundUndecided = false;
  const stages = stageInputs.map((stageValue, stageIndex): StageGate => {
    const stageInput = object(stageValue, ["id", "name", "owner", "criteria", "evidence", "decision"], `段階${stageIndex + 1}`);
    const id = text(stageInput.id, `段階${stageIndex + 1} ID`);
    if (stageIds.has(id)) return fail(`段階 ID「${id}」が重複しています`);
    stageIds.add(id);
    const criteria = list(stageInput.criteria, `段階「${id}」の受入条件`)
      .map((entry, index) => criterion(entry, `段階「${id}」の受入条件${index + 1}`));
    if (criteria.length === 0) return fail(`段階「${id}」に明示的な受入条件を1件以上設定してください`);
    const criterionIds = new Set<string>();
    for (const entry of criteria) {
      if (criterionIds.has(entry.id)) return fail(`段階「${id}」の受入条件 ID「${entry.id}」が重複しています`);
      criterionIds.add(entry.id);
    }
    const evidences = list(stageInput.evidence, `段階「${id}」の証拠`).map((entry, index) =>
      evidence(entry, `段階「${id}」の証拠${index + 1}`));
    for (const entry of evidences) {
      if (evidenceIds.has(entry.id)) return fail(`証拠 ID「${entry.id}」が重複しています`);
      evidenceIds.add(entry.id);
      if (!criterionIds.has(entry.criterionId)) return fail(`証拠「${entry.id}」の受入条件が存在しません`);
      const eventInstant = timestamp(entry.recordedAt, `証拠「${entry.id}」の記録時刻`);
      if (eventInstant < latestInstant) {
        return fail(`証拠「${entry.id}」の記録時刻がそれ以前の記録より前です`);
      }
      latestInstant = eventInstant;
    }
    const parsedDecision = stageInput.decision === null
      ? null
      : decision(stageInput.decision, `段階「${id}」の決議`);
    if (parsedDecision === null) {
      foundUndecided = true;
    } else {
      if (foundUndecided) return fail(`段階「${id}」の決議が順序を飛び越えています`);
      if (stageIndex > 0 && previousDecision !== "approved" && previousDecision !== "exception") {
        return fail(`段階「${id}」の前段階が承認または理由付き例外で完了していません`);
      }
      const decisionInstant = timestamp(parsedDecision.recordedAt, `段階「${id}」の決議時刻`);
      if (decisionInstant < latestInstant) {
        return fail(`段階「${id}」の決議時刻がそれ以前の記録より前です`);
      }
      if (evidences.some((entry) => timestamp(entry.recordedAt, "証拠の記録時刻") > decisionInstant)) {
        return fail(`段階「${id}」の決議後に証拠が記録されています`);
      }
      if (parsedDecision.outcome === "approved") {
        if (project.owner === null || nullableText(stageInput.owner, `段階「${id}」の責任者`) === null) {
          return fail(`責任者が未設定の段階「${id}」は承認できません`);
        }
        const evidencedCriteria = new Set(evidences.map((entry) => entry.criterionId));
        if (criteria.some((entry) => !evidencedCriteria.has(entry.id))) {
          return fail(`受入条件の証拠が不足している段階「${id}」は承認できません`);
        }
      }
      previousDecision = parsedDecision.outcome;
      latestInstant = decisionInstant;
    }
    return {
      id,
      name: text(stageInput.name, `段階「${id}」名`),
      owner: nullableText(stageInput.owner, `段階「${id}」の責任者`),
      criteria,
      evidence: evidences,
      decision: parsedDecision,
    };
  });
  return {
    version: 1,
    identityVerification: "not-performed",
    project,
    createdBy,
    createdAt: createdAt as string,
    stages,
  };
}

function immutableRecord(value: unknown): StageGateRecord {
  return freeze(parseRecord(value));
}

function lastRecordedInstant(record: StageGateRecord): number {
  return Math.max(
    timestamp(record.createdAt, "立項記録時刻"),
    ...record.stages.flatMap((stage) => [
      ...stage.evidence.map((entry) => timestamp(entry.recordedAt, "証拠の記録時刻")),
      ...(stage.decision ? [timestamp(stage.decision.recordedAt, "決議時刻")] : []),
    ]),
  );
}

export function createStageGate(input: StageGateCreationInput): StageGateRecord {
  const item = object(input, ["project", "stages", "declaredBy", "recordedAt"], "立項入力");
  const projectInput = object(item.project, ["id", "name", "objective", "scope", "owner"], "立項情報");
  const stageInputs = list(item.stages, "段階");
  const record = {
    version: 1 as const,
    identityVerification: "not-performed" as const,
    project: {
      id: text(projectInput.id, "プロジェクト ID"),
      name: text(projectInput.name, "プロジェクト名"),
      objective: text(projectInput.objective, "プロジェクトの目的"),
      scope: text(projectInput.scope, "プロジェクトの範囲"),
      owner: nullableText(projectInput.owner, "プロジェクト責任者"),
    },
    createdBy: declarer(item.declaredBy, "立項記録者"),
    createdAt: item.recordedAt,
    stages: stageInputs.map((stageValue, index) => {
      const stage = object(stageValue, ["id", "name", "owner", "criteria"], `段階${index + 1}`);
      return {
        id: text(stage.id, `段階${index + 1} ID`),
        name: text(stage.name, `段階${index + 1}名`),
        owner: nullableText(stage.owner, `段階${index + 1}の責任者`),
        criteria: list(stage.criteria, `段階${index + 1}の受入条件`)
          .map((entry, criterionIndex) => criterion(entry, `段階${index + 1}の受入条件${criterionIndex + 1}`)),
        evidence: [],
        decision: null,
      };
    }),
  };
  return immutableRecord(record);
}

export function recordStageGateEvidence(
  current: StageGateRecord,
  input: StageGateEvidenceInput,
): StageGateRecord {
  const record = immutableRecord(current);
  const item = object(input, ["stageId", "evidence"], "証拠入力");
  const stageId = text(item.stageId, "段階 ID");
  const stageIndex = record.stages.findIndex((stage) => stage.id === stageId);
  if (stageIndex < 0) return fail(`段階「${stageId}」が存在しません`);
  const entry = evidence(item.evidence, "証拠");
  const stage = record.stages[stageIndex];
  if (stage.decision !== null) return fail(`決議済みの段階「${stageId}」に証拠を追加できません`);
  if (!stage.criteria.some((criterionEntry) => criterionEntry.id === entry.criterionId)) {
    return fail(`証拠「${entry.id}」が参照する受入条件は段階「${stageId}」にありません`);
  }
  if (record.stages.some((candidate) => candidate.evidence.some((existing) => existing.id === entry.id))) {
    return fail(`証拠 ID「${entry.id}」は既に使用されています`);
  }
  if (timestamp(entry.recordedAt, "証拠の記録時刻") < lastRecordedInstant(record)) {
    return fail("証拠の記録時刻を既存の記録より前に戻せません");
  }
  const stages = record.stages.map((candidate, index) => index === stageIndex
    ? { ...candidate, evidence: [...candidate.evidence, entry] }
    : candidate);
  return immutableRecord({ ...record, stages });
}

export function decideStageGate(current: StageGateRecord, input: StageGateDecisionInput): StageGateRecord {
  const record = immutableRecord(current);
  const item = object(input, ["stageId", "outcome", "reason", "recordedAt", "declaredBy"], "決議入力");
  const stageId = text(item.stageId, "段階 ID");
  const stageIndex = record.stages.findIndex((stage) => stage.id === stageId);
  if (stageIndex < 0) return fail(`段階「${stageId}」が存在しません`);
  const outcome = item.outcome;
  if (outcome !== "approved" && outcome !== "rejected" && outcome !== "exception") {
    return fail("決議は承認・却下・例外のいずれかを指定してください");
  }
  const stage = record.stages[stageIndex];
  if (stage.decision !== null) return fail(`段階「${stageId}」は既に決議済みです`);
  const firstUndecided = record.stages.findIndex((candidate) => candidate.decision === null);
  if (stageIndex !== firstUndecided) return fail(`段階「${stageId}」は前段階の決議後に処理してください`);
  if (stageIndex > 0) {
    const prior = record.stages[stageIndex - 1].decision?.outcome;
    if (prior !== "approved" && prior !== "exception") {
      return fail(`段階「${stageId}」の前段階が承認または理由付き例外で完了していません`);
    }
  }
  const reason = text(item.reason, "決議理由");
  const recordedAt = item.recordedAt;
  if (timestamp(recordedAt, "決議時刻") < lastRecordedInstant(record)) {
    return fail("決議時刻を既存の記録より前に戻せません");
  }
  const declaredBy = declarer(item.declaredBy, "決議者");
  if (outcome === "approved") {
    if (record.project.owner === null || stage.owner === null) {
      return fail(`責任者が未設定の段階「${stageId}」は承認できません`);
    }
    const evidencedCriteria = new Set(stage.evidence.map((entry) => entry.criterionId));
    const missing = stage.criteria.filter((criterionEntry) => !evidencedCriteria.has(criterionEntry.id));
    if (missing.length > 0) {
      return fail(`段階「${stageId}」は受入条件「${missing.map((entry) => entry.id).join("、")}」の証拠が不足しています`);
    }
  }
  const stages = record.stages.map((candidate, index) => index === stageIndex
    ? {
      ...candidate,
      decision: { outcome, reason, recordedAt: recordedAt as string, declaredBy },
    }
    : candidate);
  return immutableRecord({ ...record, stages });
}

export const stageGateIdentityNotice = IDENTITY_NOTICE;
