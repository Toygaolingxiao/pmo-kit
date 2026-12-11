import assert from "node:assert/strict";
import test from "node:test";
import {
  createStageGate,
  decideStageGate,
  recordStageGateEvidence,
  stageGateIdentityNotice,
  type StageGateCreationInput,
  type StageGateDeclarer,
  type StageGateRecord,
} from "./stage-gate.ts";

const operator: StageGateDeclarer = { name: "申告担当者", declaration: "local-self-declared" };
const start = "2026-12-01T09:00:00+09:00";

function creation(overrides: Partial<StageGateCreationInput> = {}): StageGateCreationInput {
  return {
    project: { id: "project-1", name: "合成プロジェクト", objective: "目的", scope: "対象範囲", owner: "責任者" },
    stages: [
      {
        id: "initiation",
        name: "立ち上げ",
        owner: "段階責任者A",
        criteria: [
          { id: "charter", description: "合意済みの憲章を確認" },
          { id: "funding", description: "予算根拠を確認" },
        ],
      },
      {
        id: "planning",
        name: "計画",
        owner: "段階責任者B",
        criteria: [{ id: "plan", description: "計画根拠を確認" }],
      },
    ],
    declaredBy: operator,
    recordedAt: start,
    ...overrides,
  };
}

function evidence(overrides: Record<string, unknown> = {}) {
  return {
    id: "evidence-1",
    criterionId: "charter",
    description: "合成の確認記録",
    reference: "local://evidence/charter",
    recordedAt: "2026-12-01T10:00:00+09:00",
    declaredBy: operator,
    ...overrides,
  };
}

function decision(
  stageId: string,
  recordedAt: string,
  outcome: "approved" | "rejected" | "exception" = "approved",
  reason = "根拠を確認して判断",
) {
  return { stageId, outcome, reason, recordedAt, declaredBy: operator };
}

function withEvidence(record: StageGateRecord, criterionId: string, id: string, at: string): StageGateRecord {
  return recordStageGateEvidence(record, {
    stageId: "initiation",
    evidence: evidence({
      id,
      criterionId,
      recordedAt: at,
    }),
  });
}

test("明示設定した条件・ローカル申告者と全証拠を記録し、ライフサイクルを完了する", () => {
  let record = createStageGate(creation());
  assert.equal(record.identityVerification, "not-performed");
  assert.match(stageGateIdentityNotice, /本人確認・認証は行っていません/);
  assert.equal(record.stages[0].decision, null);

  record = withEvidence(record, "charter", "evidence-1", "2026-12-01T10:00:00+09:00");
  record = withEvidence(record, "funding", "evidence-2", "2026-12-01T10:01:00+09:00");
  record = decideStageGate(record, decision("initiation", "2026-12-01T10:02:00+09:00"));
  assert.equal(record.stages[0].decision?.outcome, "approved");
  assert.equal(record.stages[1].decision, null);

  record = recordStageGateEvidence(record, {
    stageId: "planning",
    evidence: evidence({
      id: "evidence-3",
      criterionId: "plan",
      recordedAt: "2026-12-01T10:03:00+09:00",
    }),
  });
  record = decideStageGate(record, decision("planning", "2026-12-01T10:04:00+09:00"));
  assert.equal(record.stages[1].decision?.outcome, "approved");
  assert.equal(record.project.owner, "責任者");
  assert.equal("plan" in record, false);
  assert.equal("actual" in record, false);
});

test("未完了条件・証拠不足・責任者不在・空条件構成では承認しない", () => {
  const emptyCriteria = creation();
  emptyCriteria.stages[0].criteria = [];
  assert.throws(() => createStageGate(emptyCriteria), /明示的な受入条件/);

  const missingEvidence = createStageGate(creation());
  assert.throws(
    () => decideStageGate(missingEvidence, decision("initiation", "2026-12-01T09:01:00+09:00")),
    /証拠が不足/,
  );

  const missingProjectOwner = createStageGate(creation({
    project: { ...creation().project, owner: null },
    stages: [creation().stages[0]],
  }));
  let complete = withEvidence(missingProjectOwner, "charter", "owner-evidence-1", "2026-12-01T10:00:00+09:00");
  complete = withEvidence(complete, "funding", "owner-evidence-2", "2026-12-01T10:01:00+09:00");
  assert.throws(
    () => decideStageGate(complete, decision("initiation", "2026-12-01T10:02:00+09:00")),
    /責任者が未設定/,
  );

  const missingStageOwner = creation();
  missingStageOwner.stages[0].owner = null;
  const noStageOwner = createStageGate(missingStageOwner);
  let stageComplete = withEvidence(noStageOwner, "charter", "stage-evidence-1", "2026-12-01T10:00:00+09:00");
  stageComplete = withEvidence(stageComplete, "funding", "stage-evidence-2", "2026-12-01T10:01:00+09:00");
  assert.throws(
    () => decideStageGate(stageComplete, decision("initiation", "2026-12-01T10:02:00+09:00")),
    /責任者が未設定/,
  );
});

test("理由付き例外を明示し、証拠のない例外は理由なしで記録できない", () => {
  const record = createStageGate(creation());
  assert.throws(
    () => decideStageGate(record, decision("initiation", "2026-12-01T09:01:00+09:00", "exception", " ")),
    /決議理由/,
  );
  const exception = decideStageGate(
    record,
    decision("initiation", "2026-12-01T09:01:00+09:00", "exception", "予算証拠は後日提出する条件付き例外"),
  );
  assert.equal(exception.stages[0].evidence.length, 0);
  assert.equal(exception.stages[0].decision?.outcome, "exception");
  assert.equal(exception.stages[0].decision?.reason, "予算証拠は後日提出する条件付き例外");
  const next = decideStageGate(exception, decision("planning", "2026-12-01T09:02:00+09:00", "rejected", "計画の範囲が未確定"));
  assert.equal(next.stages[1].decision?.outcome, "rejected");
  assert.throws(
    () => decideStageGate(next, decision("planning", "2026-12-01T09:03:00+09:00")),
    /既に決議済み/,
  );
  assert.throws(
    () => decideStageGate(next, decision("initiation", "2026-12-01T09:03:00+09:00")),
    /既に決議済み/,
  );
});

test("重複決議、段階飛ばし、却下後の決議、不正な証拠参照と記録時刻逆行を拒否する", () => {
  const record = createStageGate(creation());
  assert.throws(
    () => decideStageGate(record, decision("planning", "2026-12-01T09:01:00+09:00")),
    /前段階の決議後/,
  );
  assert.throws(
    () => recordStageGateEvidence(record, { stageId: "initiation", evidence: evidence({ criterionId: "unknown" }) }),
    /受入条件/,
  );
  const rejected = decideStageGate(
    record,
    decision("initiation", "2026-12-01T09:01:00+09:00", "rejected", "目的を再確認する必要がある"),
  );
  assert.throws(
    () => decideStageGate(rejected, decision("planning", "2026-12-01T09:02:00+09:00")),
    /前段階が承認または理由付き例外/,
  );
  assert.throws(
    () => recordStageGateEvidence(record, {
      stageId: "initiation",
      evidence: evidence({ recordedAt: "2026-12-01T08:59:59+09:00" }),
    }),
    /既存の記録より前/,
  );
  assert.throws(
    () => decideStageGate(record, decision("initiation", "2026-12-01T08:59:59+09:00")),
    /既存の記録より前/,
  );
});

test("改ざんされた既存履歴で後続操作を拒否し、全段階の証拠と決議の時刻順を検証する", () => {
  let valid = createStageGate(creation());
  valid = withEvidence(valid, "charter", "ordered-evidence-1", "2026-12-01T10:00:00+09:00");
  valid = withEvidence(valid, "funding", "ordered-evidence-2", "2026-12-01T10:01:00+09:00");
  valid = decideStageGate(valid, decision("initiation", "2026-12-01T10:01:00Z"));
  valid = recordStageGateEvidence(valid, {
    stageId: "planning",
    evidence: evidence({
      id: "ordered-evidence-3",
      criterionId: "plan",
      recordedAt: "2026-12-01T10:02:00Z",
    }),
  });
  valid = decideStageGate(valid, decision("planning", "2026-12-01T10:03:00Z"));

  const tampered = JSON.parse(JSON.stringify(valid)) as StageGateRecord;
  tampered.stages[1].decision!.recordedAt = "2026-12-01T09:40:00Z";
  assert.throws(
    () => decideStageGate(tampered, decision("planning", "2026-12-01T10:05:00Z")),
    /時刻がそれ以前の記録より前/,
  );
  assert.throws(
    () => recordStageGateEvidence(tampered, {
      stageId: "planning",
      evidence: evidence({
        id: "after-tampering",
        criterionId: "plan",
        recordedAt: "2026-12-01T10:05:00Z",
      }),
    }),
    /時刻がそれ以前の記録より前/,
  );

  const earlyEvidence = JSON.parse(JSON.stringify(valid)) as StageGateRecord;
  earlyEvidence.stages[1].evidence[0].recordedAt = "2026-12-01T09:20:00Z";
  assert.throws(
    () => decideStageGate(earlyEvidence, decision("planning", "2026-12-01T10:05:00Z")),
    /時刻がそれ以前の記録より前/,
  );
});

test("すべての操作時刻を厳密に検証し、タイムゾーンなし・実在しない日付・範囲外を拒否する", () => {
  for (const recordedAt of [
    "2026-02-30T09:00:00+09:00",
    "2026-12-01T09:00:00",
    "2026-12-01T24:00:00+09:00",
    "2026-12-01T09:00:00-00:00",
    "2026-12-01T09:00:00+14:01",
  ]) {
    assert.throws(() => createStageGate(creation({ recordedAt })));
  }
  const record = createStageGate(creation());
  assert.throws(
    () => recordStageGateEvidence(record, {
      stageId: "initiation",
      evidence: evidence({ recordedAt: "2026-12-01T10:00:00" }),
    }),
  );
  assert.throws(
    () => decideStageGate(record, decision("initiation", "2026-02-30T09:00:00+09:00")),
  );
  assert.throws(() => createStageGate(creation({ recordedAt: undefined as never })));
});

test("立項・証拠・決議の入力別名から分離し、返却記録を再利用時にも検証する", () => {
  const input = creation();
  const record = createStageGate(input);
  input.project.name = "書き換え後";
  input.stages[0].criteria[0].description = "書き換え後";
  input.stages.push(input.stages[0]);
  assert.equal(record.project.name, "合成プロジェクト");
  assert.equal(record.stages.length, 2);
  assert.equal(record.stages[0].criteria[0].description, "合意済みの憲章を確認");
  assert.ok(Object.isFrozen(record.stages[0].criteria[0]));
  assert.throws(() => { (record.stages[0].criteria[0] as { description: string }).description = "改ざん"; });

  const sourceEvidence = evidence();
  const withEvidenceRecord = recordStageGateEvidence(record, { stageId: "initiation", evidence: sourceEvidence });
  sourceEvidence.description = "書き換え後";
  assert.equal(withEvidenceRecord.stages[0].evidence[0].description, "合成の確認記録");
  assert.equal(record.stages[0].evidence.length, 0);

  let complete = withEvidence(record, "charter", "complete-1", "2026-12-01T10:00:00+09:00");
  complete = withEvidence(complete, "funding", "complete-2", "2026-12-01T10:01:00+09:00");
  const decided = decideStageGate(complete, decision("initiation", "2026-12-01T10:02:00+09:00"));
  assert.equal(decided.stages[0].decision?.reason, "根拠を確認して判断");
  assert.equal(record.stages[0].decision, null);
  assert.throws(() => decideStageGate({ ...decided, stages: [...decided.stages] }, decision("initiation", "2026-12-01T10:03:00+09:00")));
});

test("余分な項目、アクセサー、改ざんした状態と未申告操作者を拒否する", () => {
  const record = createStageGate(creation());
  assert.throws(() => createStageGate({ ...creation(), guessedCriteria: ["自動生成"] } as never), /項目が不正/);
  assert.throws(
    () => recordStageGateEvidence(record, {
      stageId: "initiation",
      evidence: evidence({ declaredBy: { name: "担当", declaration: "authenticated" } }),
    }),
    /自己申告/,
  );
  assert.throws(() => decideStageGate({ ...record, plan: {} } as StageGateRecord, decision("initiation", "2026-12-01T09:01:00+09:00")), /項目が不正/);

  let getterCalled = false;
  const accessor = Object.defineProperty({ ...creation() }, "recordedAt", {
    enumerable: true,
    get() {
      getterCalled = true;
      return start;
    },
  });
  assert.throws(() => createStageGate(accessor), /項目が不正/);
  assert.equal(getterCalled, false);
});
