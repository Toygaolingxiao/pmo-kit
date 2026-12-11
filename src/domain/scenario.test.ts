import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  cancelScenarioSandbox,
  compareScenarioSandbox,
  createScenarioProposal,
  createScenarioProposalSubmission,
  createScenarioSandbox,
  replaceScenarioCandidate,
  serializeScenarioProposal,
} from "./scenario.ts";
import {
  applyChangeProposal,
  reviewChangeItem,
  serializePreparedProjectPlan,
  submitChangeProposal,
  type JsonValue,
} from "./change-proposal.ts";
import { compareProjectPlans } from "./plan-diff.ts";
import { prepareProjectPlan, type ProjectPlan } from "./project-plan.ts";

function plan(): ProjectPlan {
  return {
    schemaVersion: 1,
    meta: {
      projectName: "検証用プロジェクト",
      planStart: "2026-01-01",
      planEnd: "2026-12-31",
      dataDate: "2026-01-01",
      labels: ["基準"],
    },
    milestones: [],
    sprints: [],
    roles: [],
    raci: [],
    raid: [],
    tickets: [],
    wbs: [{
      id: "1",
      name: "作業",
      level: 1,
      type: "task",
      status: "todo",
      pct: 0,
      owner: "",
      sprint: "SP-1",
      start: "2026-01-01",
      end: "2026-01-02",
      effortDays: 2,
      dependsOn: [],
      deliverable: "",
      checklistRef: "",
    }],
  };
}

function labels(input: ProjectPlan): string[] {
  const value = input.meta.labels;
  assert.ok(Array.isArray(value));
  return value;
}

function sandbox(sourcePlan = plan()) {
  return createScenarioSandbox({
    sourceRevision: "rev-12",
    sourcePlan,
    metadata: { name: "日程案", description: "作業期間を変更した場合" },
  });
}

function changedPlan(source = plan()): ProjectPlan {
  const candidate = structuredClone(source);
  candidate.wbs[0].end = "2026-01-05";
  labels(candidate).push("候補");
  return candidate;
}

test("作成時に入力計画・メタデータ・候補を完全に分離する", () => {
  const source = plan();
  const metadata = { name: "日程案", description: "変更内容" };
  const isolated = createScenarioSandbox({
    sourceRevision: "rev-12",
    sourcePlan: source,
    metadata,
  });

  source.meta.projectName = "外部から変更";
  labels(source)[0] = "外部から変更";
  metadata.name = "外部から変更";

  assert.equal(isolated.basePlan.meta.projectName, "検証用プロジェクト");
  assert.deepEqual(labels(isolated.basePlan), ["基準"]);
  assert.equal(isolated.metadata.name, "日程案");
  assert.notStrictEqual(isolated.basePlan, isolated.candidatePlan);
  assert.notStrictEqual(isolated.basePlan.wbs[0], isolated.candidatePlan.wbs[0]);
  assert.ok(Object.isFrozen(labels(isolated.basePlan)));
});

test("完全な候補計画だけを受け取り、候補変更・取消・不正計画で基準を変えない", () => {
  const original = plan();
  const initial = sandbox(original);
  const candidateInput = changedPlan(original);
  const updated = replaceScenarioCandidate(initial, candidateInput);

  labels(candidateInput).push("外部変更");
  assert.equal(initial.candidatePlan.wbs[0].end, "2026-01-02");
  assert.equal(updated.candidatePlan.wbs[0].end, "2026-01-05");
  assert.deepEqual(labels(updated.basePlan), ["基準"]);
  assert.deepEqual(labels(original), ["基準"]);

  const cancelled = cancelScenarioSandbox(updated);
  assert.equal(cancelled.status, "cancelled");
  assert.throws(() => replaceScenarioCandidate(cancelled, plan()), /取消済み/);
  assert.throws(() => compareScenarioSandbox(cancelled, (base) => base), /取消済み/);

  const invalid = changedPlan(original);
  invalid.wbs[0].end = "2026-02-30";
  assert.throws(
    () => replaceScenarioCandidate(initial, invalid),
    /計画データの wbs\[0\]\.end が不正です/,
  );
  assert.deepEqual(labels(initial.basePlan), ["基準"]);
  assert.equal(initial.basePlan.wbs[0].end, "2026-01-02");
});

test("サンドボックスは直接変更できず、比較関数には独立した読み取り専用計画を渡す", () => {
  const updated = replaceScenarioCandidate(sandbox(), changedPlan());
  assert.throws(() => {
    updated.basePlan.wbs[0].name = "直接変更";
  }, TypeError);
  assert.throws(() => {
    labels(updated.candidatePlan).push("直接変更");
  }, TypeError);

  const result = compareScenarioSandbox(updated, (base, candidate) => {
    assert.ok(Object.isFrozen(base));
    assert.ok(Object.isFrozen(candidate));
    assert.notStrictEqual(base.wbs[0], candidate.wbs[0]);
    return { before: base.wbs[0].end, after: candidate.wbs[0].end };
  });
  assert.deepEqual(result, { before: "2026-01-02", after: "2026-01-05" });
  assert.equal(updated.basePlan.wbs[0].end, "2026-01-02");
});

test("修訂競合、候補の基線削除、未確認時は提案を作らない", () => {
  const active = replaceScenarioCandidate(sandbox(), changedPlan());

  assert.throws(
    () => createScenarioProposal({
      sandbox: active,
      currentRevision: "rev-13",
      currentPlan: plan(),
      confirmed: true,
    }),
    /基準修訂と一致しません/,
  );

  const currentWithBaseline = {
    ...plan(),
    baselines: [{ id: "b1", frozenAt: "2026-01-01", tasks: [] }],
  };
  const candidateWithoutBaseline = { ...currentWithBaseline, baselines: [] };
  const sandboxWithRemovedBaseline = replaceScenarioCandidate(
    sandbox(currentWithBaseline),
    candidateWithoutBaseline,
  );
  assert.throws(
    () => createScenarioProposal({
      sandbox: sandboxWithRemovedBaseline,
      currentRevision: "rev-12",
      currentPlan: currentWithBaseline,
      confirmed: true,
    }),
    /提案候補が現在の計画の基線保護チェックを通過していません/,
  );
  assert.throws(
    () => createScenarioProposal({
      sandbox: active,
      currentRevision: "rev-12",
      currentPlan: plan(),
      confirmed: false,
    }),
    /明示的に確認/,
  );
});

test("基線チェックを通過した明示確認済み提案を JSON 化し、適用や保存はしない", () => {
  const active = replaceScenarioCandidate(sandbox(), changedPlan());
  const proposal = createScenarioProposal({
    sandbox: active,
    currentRevision: "rev-12",
    currentPlan: plan(),
    confirmed: true,
  });

  assert.deepEqual(proposal.checks, {
    currentRevisionMatchesBase: true,
    currentPlanBaselineProtected: true,
    explicitlyConfirmed: true,
  });
  assert.equal(proposal.kind, "plan-change-proposal");
  assert.equal(proposal.plan.wbs[0].end, "2026-01-05");
  const json = serializeScenarioProposal(proposal);
  assert.deepEqual(JSON.parse(json), proposal);
  assert.equal(active.basePlan.wbs[0].end, "2026-01-02");
  assert.equal(active.candidatePlan.wbs[0].end, "2026-01-05");
});

const applicant = { kind: "ai" as const, name: "提案支援" };
const reviewer = { kind: "human" as const, name: "審査担当者" };
const timestamp = "2026-12-11T10:00:00+09:00";

function submissionFor(candidate: ProjectPlan, source = plan()) {
  return createScenarioProposalSubmission({
    sandbox: replaceScenarioCandidate(sandbox(source), candidate),
    currentRevision: "rev-12",
    currentPlan: source,
    confirmed: true,
    id: "scenario-1",
    title: "日程変更",
    origin: "ai",
    declaredBy: applicant,
    submittedAt: timestamp,
    reason: "作業期間の見直し",
    impact: { summary: "終了日を変更", affectedAreas: ["WBS"] },
    evidence: [{ id: "e1", type: "議事録", description: "日程確認" }],
  });
}

test("基準と差分から実際の申請・人手承認・適用までを実行する", () => {
  const source = plan();
  const candidate = structuredClone(source);
  candidate.wbs[0].end = "2026-01-05";
  candidate.wbs[0].owner = "担当者";
  const active = replaceScenarioCandidate(sandbox(source), candidate);
  const diff = compareScenarioSandbox(active, compareProjectPlans);
  assert.deepEqual(diff.entries[0].fields.map((field) => field.field), ["end", "owner"]);

  const submission = submissionFor(candidate, source);
  assert.equal(submission.planRevision, "rev-12");
  assert.deepEqual(submission.items.map((item) => item.path), [
    ["wbs", "0", "owner"], ["wbs", "0", "end"],
  ]);
  const submitted = submitChangeProposal(submission);
  assert.ok(submitted.ok);
  assert.equal(submitted.value.status, "submitted");
  assert.ok(submitted.value.items.every((item) => item.status === "pending"));
  const premature = applyChangeProposal(submitted.value, {
    currentPlan: source as unknown as JsonValue, currentPlanRevision: "rev-12",
    nextPlanRevision: "rev-13", at: timestamp, actor: reviewer,
  });
  assert.equal(premature.ok, false);

  let approved = submitted.value;
  for (const item of approved.items) {
    const result = reviewChangeItem(approved, {
      itemId: item.id, decision: "approved", reviewer, at: timestamp, reason: "根拠と影響を確認",
    });
    assert.ok(result.ok);
    approved = result.value;
  }
  assert.equal(approved.status, "approved");
  const applied = applyChangeProposal(approved, {
    currentPlan: source as unknown as JsonValue, currentPlanRevision: "rev-12",
    nextPlanRevision: "rev-13", at: timestamp, actor: reviewer,
  });
  assert.ok(applied.ok);
  assert.equal(applied.value.applied, true);
  assert.equal(applied.value.planRevision, "rev-13");
  assert.deepEqual(applied.value.plan, candidate);
  assert.equal(source.wbs[0].end, "2026-01-02");
});

test("申請後の同一修訂の値競合と修訂変更を実際の適用で拒否する", () => {
  const source = plan();
  const candidate = structuredClone(source);
  candidate.wbs[0].end = "2026-01-05";
  const submitted = submitChangeProposal(submissionFor(candidate, source));
  assert.ok(submitted.ok);
  const reviewed = reviewChangeItem(submitted.value, {
    itemId: submitted.value.items[0].id, decision: "approved", reviewer, at: timestamp, reason: "確認済み",
  });
  assert.ok(reviewed.ok);
  const conflictPlan = structuredClone(source);
  conflictPlan.wbs[0].end = "2026-01-03";
  const wrongTarget = structuredClone(source);
  wrongTarget.wbs[0].id = "別の作業";
  for (const [currentPlan, currentPlanRevision, status] of [
    [conflictPlan, "rev-12", "conflicted"],
    [wrongTarget, "rev-12", "conflicted"],
    [source, "rev-13", "stale"],
  ] as const) {
    const result = applyChangeProposal(reviewed.value, {
      currentPlan: currentPlan as unknown as JsonValue, currentPlanRevision,
      nextPlanRevision: "rev-14", at: timestamp, actor: reviewer,
    });
    assert.ok(result.ok);
    assert.equal(result.value.applied, false);
    assert.equal(result.value.proposal.status, status);
    assert.deepEqual(result.value.plan, currentPlan);
  }
});

test("変換できない差分や基準計画の不一致を省略せず拒否する", () => {
  const source = plan();
  const cases: Array<[ProjectPlan, RegExp]> = [];
  const addedTask = structuredClone(source);
  addedTask.wbs.push({ ...addedTask.wbs[0], id: "2" });
  cases.push([addedTask, /配列の追加・削除/]);
  const removedTask = structuredClone(source);
  removedTask.wbs.pop();
  cases.push([removedTask, /配列の追加・削除/]);
  const changedLabels = changedPlan(source);
  cases.push([changedLabels, /meta.*変換できません/]);
  const newBaseline = structuredClone(source);
  newBaseline.baselines = [{ id: "b1", frozenAt: "2026-01-01", tasks: [] }];
  cases.push([newBaseline, /baselines.*変換できません/]);
  for (const [candidate, expected] of cases) {
    assert.throws(() => submissionFor(candidate, source), expected);
  }
  const sourceWithDependencyTarget = structuredClone(source);
  sourceWithDependencyTarget.wbs.push({ ...sourceWithDependencyTarget.wbs[0], id: "2", dependsOn: [] });
  const addedDependency = structuredClone(sourceWithDependencyTarget);
  addedDependency.wbs[0].dependsOn.push("2");
  assert.throws(() => submissionFor(addedDependency, sourceWithDependencyTarget), /配列の追加・削除/);
  const reordered = structuredClone(sourceWithDependencyTarget);
  reordered.wbs.reverse();
  assert.throws(() => submissionFor(reordered, sourceWithDependencyTarget), /並べ替え/);
  assert.throws(() => submissionFor(source, source), /変更項目を 1 件以上/);
  const active = replaceScenarioCandidate(sandbox(source), { ...source, wbs: [{ ...source.wbs[0], end: "2026-01-05" }] });
  const divergent = structuredClone(source);
  divergent.wbs[0].owner = "別の担当者";
  assert.throws(() => createScenarioProposal({
    sandbox: active, currentRevision: "rev-12", currentPlan: divergent, confirmed: true,
  }), /基準計画と一致しません/);
});

test("申請に必要な根拠や本人情報を勝手に補わない", () => {
  const source = plan();
  const candidate = structuredClone(source);
  candidate.wbs[0].end = "2026-01-05";
  const input = {
    sandbox: replaceScenarioCandidate(sandbox(source), candidate),
    currentRevision: "rev-12", currentPlan: source, confirmed: true,
    id: "scenario-2", title: "変更", origin: "ai" as const, declaredBy: applicant,
    submittedAt: timestamp, reason: "理由",
    impact: { summary: "影響", affectedAreas: ["WBS"] },
    evidence: [] as Array<{ id: string; type: string; description: string }>,
  };
  assert.throws(() => createScenarioProposalSubmission(input), /根拠/);
  assert.throws(() => createScenarioProposalSubmission({
    ...input, evidence: [{ id: "e", type: "議事録", description: "記録" }],
    declaredBy: reviewer,
  }), /一致しません/);
});

test("実例の準備済み計画を JSON 境界で直列化し、シナリオから承認済み変更を適用する", () => {
  for (const example of ["development", "showcase"]) {
    const raw = JSON.parse(readFileSync(new URL(`../../examples/${example}/project-plan.json`, import.meta.url), "utf8"));
    const prepared = prepareProjectPlan(raw);
    const serialized = serializePreparedProjectPlan(prepared, raw);
    const candidate = structuredClone(prepared.plan);
    candidate.wbs[0].name += "（変更案）";
    const submitted = submitChangeProposal(submissionFor(candidate, prepared.plan));
    assert.ok(submitted.ok);
    assert.equal(submitted.value.items.length, 1);
    const reviewed = reviewChangeItem(submitted.value, {
      itemId: submitted.value.items[0].id, decision: "approved", reviewer, at: timestamp, reason: "確認済み",
    });
    assert.ok(reviewed.ok);
    const applied = applyChangeProposal(reviewed.value, {
      currentPlan: serialized.plan, currentPlanRevision: "rev-12",
      nextPlanRevision: "rev-13", at: timestamp, actor: reviewer,
    });
    assert.ok(applied.ok);
    assert.equal(applied.value.applied, true);
    const expected = structuredClone(serialized.plan) as { wbs: Array<{ name: string }> };
    expected.wbs[0].name += "（変更案）";
    assert.deepEqual(applied.value.plan, expected);
    assert.deepEqual(serialized.before, raw);
  }
});
