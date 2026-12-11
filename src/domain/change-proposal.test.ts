import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareProjectPlan } from "./project-plan.ts";
import {
  applyChangeProposal,
  reviewChangeItem,
  serializePreparedProjectPlan,
  submitChangeProposal,
  withdrawChangeProposal,
  type ChangeProposal,
  type DeclaredIdentity,
  type JsonValue,
  type ProposalSubmission,
} from "./change-proposal.ts";

const human: DeclaredIdentity = { kind: "human", name: "申告担当者" };
const ai: DeclaredIdentity = { kind: "ai", name: "ローカル提案生成器" };
const time = "2026-12-11T10:00:00+09:00";

function submission(overrides: Partial<ProposalSubmission> = {}): ProposalSubmission {
  return {
    id: "proposal-1",
    title: "担当者変更",
    origin: "human",
    declaredBy: human,
    planRevision: "revision-7",
    submittedAt: time,
    items: [{
      id: "item-1",
      targetId: "task-1",
      path: ["wbs", "0", "owner"],
      before: { exists: true, value: "山田" },
      after: { exists: true, value: "佐藤" },
      reason: "担当変更の申請",
      impact: { summary: "作業責任者が変わる", affectedAreas: ["WBS", "要員"] },
      evidence: [{ id: "evidence-1", type: "meeting-note", description: "担当変更の議事録" }],
    }],
    ...overrides,
  };
}

function submitted(input = submission()): ChangeProposal {
  const result = submitChangeProposal(input);
  if ("errors" in result) throw new Error(result.errors.join("、"));
  return result.value;
}

function approved(proposal = submitted()): ChangeProposal {
  const result = reviewChangeItem(proposal, {
    itemId: "item-1",
    decision: "approved",
    reviewer: { kind: "human", name: "申告審査者" },
    at: time,
    reason: "根拠を確認して承認",
  });
  if ("errors" in result) throw new Error(result.errors.join("、"));
  return result.value;
}

function currentPlan(): JsonValue {
  return { wbs: [{ id: "task-1", owner: "山田" }] };
}

test("必須 identity、evidence、revision、前後値、reason、impact を欠く申請を日本語で拒否する", () => {
  const cases: Array<[Partial<ProposalSubmission>, RegExp]> = [
    [{ declaredBy: undefined as never }, /申請者/],
    [{ planRevision: "" }, /revision/],
    [{ items: [{ ...submission().items[0], evidence: [] }] }, /根拠/],
    [{ items: [{ ...submission().items[0], reason: " " }] }, /変更理由/],
    [{ items: [{ ...submission().items[0], impact: { summary: "", affectedAreas: [] } }] }, /影響/],
    [{ items: [{ ...submission().items[0], before: { exists: true } as never }] }, /変更前/],
    [{ items: [{ ...submission().items[0], after: { exists: true, value: "山田" } }] }, /同一/],
  ];
  for (const [changes, expected] of cases) {
    const result = submitChangeProposal(submission(changes));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.errors.join("、"), expected);
  }

  const missingEvidence = submitChangeProposal(submission({
    items: [{ ...submission().items[0], evidence: [] }],
  }));
  assert.equal(missingEvidence.ok, false);
  if (!missingEvidence.ok) assert.match(missingEvidence.errors[0], /根拠/);
});

test("人または AI の申告身份を記録し、AI 生成の提案も自動承認しない", () => {
  const aiProposal = submitted(submission({ origin: "ai", declaredBy: ai }));
  assert.equal(aiProposal.origin, "ai");
  assert.deepEqual(aiProposal.declaredBy, ai);
  assert.equal(aiProposal.items[0].status, "pending");
  assert.equal(aiProposal.status, "submitted");
  const autoApproval = reviewChangeItem(aiProposal, {
    itemId: "item-1",
    decision: "approved",
    reviewer: ai,
    at: time,
    reason: "自動判定",
  });
  assert.equal(autoApproval.ok, false);
  if (!autoApproval.ok) assert.match(autoApproval.errors.join("、"), /AI/);
});

test("逐項の人手承認後だけ approved になり、拒否を含む申請は適用できない", () => {
  const twoItems = submission({
    items: [
      ...submission().items,
      {
        ...submission().items[0],
        id: "item-2",
        targetId: "task-2",
        path: ["wbs", "0", "id"],
        before: { exists: true, value: "task-1" },
        after: { exists: true, value: "task-2" },
      },
    ],
  });
  let proposal = submitted(twoItems);
  let result = reviewChangeItem(proposal, {
    itemId: "item-1", decision: "approved", reviewer: human, at: time, reason: "確認済み",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  proposal = result.value;
  assert.equal(proposal.status, "submitted");
  result = reviewChangeItem(proposal, {
    itemId: "item-2", decision: "rejected", reviewer: human, at: time, reason: "影響範囲が未確認",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  proposal = result.value;
  assert.equal(proposal.status, "rejected");
  assert.equal(proposal.items[1].review?.decision, "rejected");
  const refusedApply = applyChangeProposal(proposal, {
    currentPlan: currentPlan(), currentPlanRevision: "revision-7", nextPlanRevision: "revision-8", at: time, actor: human,
  });
  assert.equal(refusedApply.ok, false);
  if (!refusedApply.ok) assert.match(refusedApply.errors.join("、"), /承認/);

  const unapprovedApply = applyChangeProposal(submitted(), {
    currentPlan: currentPlan(), currentPlanRevision: "revision-7", nextPlanRevision: "revision-8", at: time, actor: human,
  });
  assert.equal(unapprovedApply.ok, false);
  if (!unapprovedApply.ok) assert.match(unapprovedApply.errors.join("、"), /承認/);

  const forged = submitted();
  forged.status = "approved";
  forged.items[0].status = "approved";
  forged.items[0].review = { decision: "approved", reviewer: ai, at: time, reason: "AI による判断" };
  const aiApprovalApply = applyChangeProposal(forged, {
    currentPlan: currentPlan(), currentPlanRevision: "revision-7", nextPlanRevision: "revision-8", at: time, actor: human,
  });
  assert.equal(aiApprovalApply.ok, false);
  if (!aiApprovalApply.ok) assert.match(aiApprovalApply.errors.join("、"), /承認記録/);
});

test("撤回は明示 identity、時間、理由を要求し、終端状態からは遷移しない", () => {
  const proposal = submitted();
  const missingActor = withdrawChangeProposal(proposal, { actor: undefined as never, at: time, reason: "取消" });
  assert.equal(missingActor.ok, false);
  if (!missingActor.ok) assert.match(missingActor.errors.join("、"), /撤回者/);
  const withdrawn = withdrawChangeProposal(proposal, { actor: human, at: time, reason: "申請内容を再整理" });
  assert.equal(withdrawn.ok, true);
  if (!withdrawn.ok) return;
  assert.equal(withdrawn.value.status, "withdrawn");
  assert.equal(withdrawn.logs[0].type, "proposal.withdrawn");
  const again = withdrawChangeProposal(withdrawn.value, { actor: human, at: time, reason: "再撤回" });
  assert.equal(again.ok, false);
});

test("古い plan revision は stale を記録し、計画を変更せず適用を拒否する", () => {
  const result = applyChangeProposal(approved(), {
    currentPlan: currentPlan(),
    currentPlanRevision: "revision-8",
    nextPlanRevision: "revision-9",
    at: time,
    actor: human,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.applied, false);
  assert.equal(result.value.proposal.status, "stale");
  assert.equal(result.value.planRevision, "revision-8");
  assert.equal((result.value.plan as { wbs: Array<{ owner: string }> }).wbs[0].owner, "山田");
  assert.equal(result.logs[0].type, "proposal.stale");
});

test("同一 revision でも変更前値が異なる場合は conflict として原子的に拒否する", () => {
  const proposal = submitted(submission({
    items: [
      submission().items[0],
      {
        ...submission().items[0],
        id: "item-2",
        targetId: "task-1",
        path: ["wbs", "0", "id"],
        before: { exists: true, value: "not-current-id" },
        after: { exists: true, value: "changed-id" },
      },
    ],
  }));
  const firstApproval = reviewChangeItem(proposal, {
    itemId: "item-1", decision: "approved", reviewer: human, at: time, reason: "承認",
  });
  assert.equal(firstApproval.ok, true);
  if (!firstApproval.ok) return;
  const secondApproval = reviewChangeItem(firstApproval.value, {
    itemId: "item-2", decision: "approved", reviewer: human, at: time, reason: "承認",
  });
  assert.equal(secondApproval.ok, true);
  if (!secondApproval.ok) return;
  const original = currentPlan();
  const result = applyChangeProposal(secondApproval.value, {
    currentPlan: original,
    currentPlanRevision: "revision-7",
    nextPlanRevision: "revision-8",
    at: time,
    actor: human,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.applied, false);
  assert.equal(result.value.proposal.status, "conflicted");
  assert.deepEqual(result.value.plan, original);
  assert.equal(result.logs[0].type, "proposal.conflicted");
});

test("全フローは新しい plan にのみ反映し、入力を変えず、再適用を拒否する", () => {
  const input = submission();
  const plan = currentPlan();
  const inputBefore = structuredClone(input);
  const planBefore = structuredClone(plan);
  const request = submitChangeProposal(input);
  assert.equal(request.ok, true);
  if (!request.ok) return;
  const review = reviewChangeItem(request.value, {
    itemId: "item-1", decision: "approved", reviewer: human, at: time, reason: "証拠確認済み",
  });
  assert.equal(review.ok, true);
  if (!review.ok) return;
  const applied = applyChangeProposal(review.value, {
    currentPlan: plan,
    currentPlanRevision: "revision-7",
    nextPlanRevision: "revision-8",
    at: time,
    actor: human,
  });
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(applied.value.applied, true);
  assert.equal(applied.value.proposal.status, "applied");
  assert.equal(applied.value.planRevision, "revision-8");
  assert.equal((applied.value.plan as { wbs: Array<{ owner: string }> }).wbs[0].owner, "佐藤");
  assert.notEqual(applied.value.plan, plan);
  assert.deepEqual(input, inputBefore);
  assert.deepEqual(plan, planBefore);
  assert.equal(applied.logs[0].type, "proposal.applied");
  assert.equal(applied.logs[0].identityTrust, "declared-unverified");
  assert.match(applied.logs[0].detail, /外部操作は行っていません/);

  const twice = applyChangeProposal(applied.value.proposal, {
    currentPlan: applied.value.plan,
    currentPlanRevision: "revision-8",
    nextPlanRevision: "revision-9",
    at: time,
    actor: human,
  });
  assert.equal(twice.ok, false);
  if (!twice.ok) assert.match(twice.errors.join("、"), /承認/);
});

test("危険なオブジェクトキー、危険なパス、暗黙時刻と不正 revision を拒否する", () => {
  const unsafe = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  const dangerousValue = submitChangeProposal(submission({
    items: [{
      ...submission().items[0],
      after: { exists: true, value: unsafe as never },
    }],
  }));
  assert.equal(dangerousValue.ok, false);
  if (!dangerousValue.ok) assert.match(dangerousValue.errors.join("、"), /オブジェクトキー/);

  const dangerousPath = submitChangeProposal(submission({
    items: [{ ...submission().items[0], path: ["wbs", "__proto__", "owner"] }],
  }));
  assert.equal(dangerousPath.ok, false);
  if (!dangerousPath.ok) assert.match(dangerousPath.errors.join("、"), /パス要素/);

  const invalidTime = submitChangeProposal(submission({ submittedAt: "2026-02-31T10:00:00+09:00" }));
  assert.equal(invalidTime.ok, false);

  const noTime = reviewChangeItem(submitted(), {
    itemId: "item-1", decision: "approved", reviewer: human, at: "", reason: "確認",
  });
  assert.equal(noTime.ok, false);
  if (!noTime.ok) assert.match(noTime.errors.join("、"), /日時/);
  assert.equal(Object.prototype.hasOwnProperty.call({}, "polluted"), false);
});

test("同一パスの重複提案と審査済み項目の再審査を拒否する", () => {
  const duplicate = submitChangeProposal(submission({
    items: [submission().items[0], { ...submission().items[0], id: "item-2" }],
  }));
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.match(duplicate.errors.join("、"), /重複|包含/);

  const once = approved();
  const twice = reviewChangeItem(once, {
    itemId: "item-1", decision: "rejected", reviewer: human, at: time, reason: "変更",
  });
  assert.equal(twice.ok, false);
  if (!twice.ok) assert.match(twice.errors.join("、"), /申請中|審査済み/);
});

test("実例の準備済み計画を明示境界で JSON 化し、変更以外の項目と元入力を保持する", () => {
    for (const example of ["development", "showcase"]) {
      const raw = JSON.parse(readFileSync(new URL(`../../examples/${example}/project-plan.json`, import.meta.url), "utf8"));
      const prepared = prepareProjectPlan(raw);
      const serialized = serializePreparedProjectPlan(prepared, raw);
      const task = prepared.plan.wbs[0];
      const request = submission({
        items: [{
          ...submission().items[0],
          targetId: task.id,
          path: ["wbs", "0", "name"],
          before: { exists: true, value: task.name },
          after: { exists: true, value: `${task.name}（変更）` },
        }],
      });
      const planBefore = structuredClone(serialized.plan);
      const result = applyChangeProposal(approved(submitted(request)), {
        currentPlan: serialized.plan, currentPlanRevision: "revision-7", nextPlanRevision: "revision-8", at: time, actor: human,
      });
      assert.equal(result.ok, true);
      if (!result.ok) continue;
      assert.equal(result.value.applied, true);
      const expected = structuredClone(planBefore) as { wbs: Array<{ name: string }> };
      expected.wbs[0].name = `${task.name}（変更）`;
      assert.deepEqual(result.value.plan, expected);
      assert.deepEqual(serialized.plan, planBefore);
      assert.deepEqual(serialized.before, raw);
    }
  });

test("通常の計画値では不正な undefined や JSON 外の値を引き続き拒否する", () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    const circular: any = {};
    circular.self = circular;
    const accessor = Object.defineProperty({}, "x", { enumerable: true, get() { throw new Error("実行禁止"); } });
    for (const currentPlan of [{ x: undefined }, { x: NaN }, sparse, circular, accessor]) {
      const result = applyChangeProposal(approved(), {
        currentPlan: currentPlan as JsonValue, currentPlanRevision: "revision-7", nextPlanRevision: "revision-8", at: time, actor: human,
      });
      assert.equal(result.ok, false);
    }
  });
