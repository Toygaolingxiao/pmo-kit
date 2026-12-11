import assert from "node:assert/strict";
import test from "node:test";
import {
  GOVERNANCE_DIMENSION_IDS, parseGovernancePolicy, resolveGovernancePolicy, toTraceableGovernanceInput,
  type GovernancePolicyDocument,
} from "./governance-policy.ts";
import { aggregateGovernance, type GovernanceDimension } from "./traceable-control.ts";

const confirmed = { state: "confirmed" as const, declaredBy: "担当者の申告", date: "2026-12-11" };
const configuredDimension = {
  id: "progress" as const,
  applicability: "applicable" as const,
  freshness: { state: "configured" as const, value: { maxAgeHours: 0, boundary: "inclusive" as const } },
  threshold: {
    state: "configured" as const,
    value: { metric: "進捗差", unit: "percentage_points" as const, direction: "lower_is_worse" as const, boundary: "inclusive" as const, amber: 0, red: -100 },
  },
};
function document(): GovernancePolicyDocument {
  return {
    format: "pmo-kit-governance-policy", formatVersion: 1,
    basePolicies: [{
      version: "base-v1", confirmation: { ...confirmed }, aggregation: "worst_of",
      dimensions: [structuredClone(configuredDimension), ...GOVERNANCE_DIMENSION_IDS.slice(1).map((id) => ({ id, applicability: "not_applicable" as const }))],
    }],
    organizationPolicies: [],
  };
}
const json = (value: unknown) => JSON.stringify(value);

test("確認済みの明示的な方針だけを準備完了とし、版と各次元の出典を残す", () => {
  const text = json(document());
  const result = resolveGovernancePolicy(text, "base-v1");
  assert.equal(result.ready, true);
  assert.equal(result.baseVersion, "base-v1");
  assert.equal(result.organization, null);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.dimensions.length, 5);
  assert.ok(result.dimensions.every((item) => item.source === "base"));
  assert.deepEqual(parseGovernancePolicy(text), document());
});

test("組織版は明示した次元全体だけを置換し、他の次元を継承する", () => {
  const doc = document();
  doc.organizationPolicies.push({
    version: "org-v1", organizationId: "org-a", baseVersion: "base-v1", confirmation: { ...confirmed },
    dimensions: [{ id: "progress", applicability: "applicable", freshness: { state: "unknown" }, threshold: { state: "missing" } }],
  });
  const text = json(doc);
  const result = resolveGovernancePolicy(text, "base-v1", "org-a", "org-v1");
  assert.equal(result.ready, false);
  assert.deepEqual(result.organization, { id: "org-a", version: "org-v1", confirmation: confirmed });
  assert.deepEqual(result.dimensions[0].policy, doc.organizationPolicies[0].dimensions[0]);
  assert.equal(result.dimensions[0].source, "organization");
  assert.equal(result.dimensions[1].source, "base");
  assert.ok(result.reasons.some((reason) => reason.includes("時効が不明")));
  assert.ok(result.reasons.some((reason) => reason.includes("閾値が未入力")));
  assert.equal(resolveGovernancePolicy(text, "base-v1").ready, true);
  assert.throws(() => resolveGovernancePolicy(text, "base-v1", "org-b", "org-v1"), /組織/);
  assert.throws(() => resolveGovernancePolicy(text, "base-v1", "org-a"), /両方/);
  doc.basePolicies.push({ ...structuredClone(doc.basePolicies[0]), version: "base-v2" });
  assert.throws(() => resolveGovernancePolicy(json(doc), "base-v2", "org-a", "org-v1"), /一致/);
});

test("未入力、不明、非適用を区別し、未確認または空の方針から緑を許さない", () => {
  const doc = document();
  doc.basePolicies[0].dimensions = [
    { id: "progress", applicability: "unknown" },
    { id: "decisions", applicability: "missing" },
    { id: "issues", applicability: "not_applicable" },
  ];
  doc.basePolicies[0].confirmation = { state: "unconfirmed" };
  const result = resolveGovernancePolicy(json(doc), "base-v1");
  assert.equal(result.ready, false);
  assert.equal(result.dimensions[0].policy.applicability, "unknown");
  assert.equal(result.dimensions[1].policy.applicability, "missing");
  assert.equal(result.dimensions[2].policy.applicability, "not_applicable");
  assert.equal(result.dimensions[3].source, "missing");
  assert.ok(result.reasons.some((reason) => reason.includes("未確認")));
  assert.ok(result.reasons.some((reason) => reason.includes("適用する次元がありません")));
  doc.basePolicies[0].dimensions = [{ id: "progress", applicability: "applicable", freshness: { state: "missing" }, threshold: { state: "unknown" } }];
  const next = resolveGovernancePolicy(json(doc), "base-v1");
  assert.ok(next.reasons.some((reason) => reason.includes("時効が未入力")));
  assert.ok(next.reasons.some((reason) => reason.includes("閾値が不明")));
  const raw = json(doc).replace(',"freshness":{"state":"missing"}', "").replace(',"threshold":{"state":"unknown"}', "");
  const policy = parseGovernancePolicy(raw).basePolicies[0].dimensions[0];
  assert.deepEqual(policy, { id: "progress", applicability: "applicable", freshness: { state: "missing" }, threshold: { state: "missing" } });
});

test("組織版と基本版の両方の確認が必要で、確認宣言の欠落や矛盾を拒否する", () => {
  const doc = document();
  doc.organizationPolicies.push({ version: "org-v1", organizationId: "org-a", baseVersion: "base-v1", confirmation: { state: "unconfirmed" }, dimensions: [] });
  assert.equal(resolveGovernancePolicy(json(doc), "base-v1", "org-a", "org-v1").ready, false);
  doc.organizationPolicies[0].confirmation = { ...confirmed };
  doc.basePolicies[0].confirmation = { state: "unconfirmed" };
  assert.equal(resolveGovernancePolicy(json(doc), "base-v1", "org-a", "org-v1").ready, false);
  for (const bad of [
    { state: "confirmed" }, { state: "confirmed", declaredBy: "", date: "2026-12-11" },
    { state: "confirmed", declaredBy: "申告", date: "2026-02-29" },
    { state: "unconfirmed", declaredBy: "申告", date: "2026-12-11" },
  ]) {
    const raw = JSON.parse(json(document()));
    raw.basePolicies[0].confirmation = bad;
    assert.throws(() => parseGovernancePolicy(json(raw)), /不正/);
  }
});

test("未知項目、未知次元、方針版重複、参照切れと競合を拒否する", () => {
  for (const mutate of [
    (x: any) => { x.extra = true; },
    (x: any) => { x.basePolicies[0].dimensions[0].unexpected = true; },
    (x: any) => { x.basePolicies[0].dimensions[0].id = "other"; },
    (x: any) => { x.basePolicies[0].aggregation = "expression"; },
    (x: any) => { x.basePolicies[0].dimensions.push(x.basePolicies[0].dimensions[0]); },
    (x: any) => { x.basePolicies.push(x.basePolicies[0]); },
    (x: any) => { x.organizationPolicies.push({ version: "base-v1", organizationId: "o", baseVersion: "base-v1", confirmation: confirmed, dimensions: [] }); },
    (x: any) => { x.organizationPolicies.push({ version: "org", organizationId: "o", baseVersion: "absent", confirmation: confirmed, dimensions: [] }); },
    (x: any) => { x.basePolicies[0].dimensions[1].threshold = { state: "unknown" }; },
    (x: any) => { x.basePolicies[0].dimensions[0].threshold = { state: "unknown", value: 1 }; },
    (x: any) => { x.formatVersion = 2; },
  ]) {
    const raw = JSON.parse(json(document()));
    mutate(raw);
    assert.throws(() => parseGovernancePolicy(json(raw)), /不正/);
  }
  assert.throws(() => resolveGovernancePolicy(json(document()), "absent"), /ありません/);
});

test("時効、閾値の有限性・整数性・範囲・順序と境界を検証する", () => {
  for (const invalid of [-1, 0.1, Number.MAX_SAFE_INTEGER + 1, null, "1"]) {
    const raw = JSON.parse(json(document()));
    raw.basePolicies[0].dimensions[0].freshness.value.maxAgeHours = invalid;
    assert.throws(() => parseGovernancePolicy(json(raw)), /不正/);
  }
  for (const [unit, direction, amber, red] of [
    ["count", "higher_is_worse", 1, 1], ["count", "higher_is_worse", -1, 2],
    ["days", "higher_is_worse", 0.5, 2], ["percent", "higher_is_worse", 0, 101],
    ["percentage_points", "lower_is_worse", 0, -101], ["percent", "lower_is_worse", 1, 2],
    ["percent", "higher_is_worse", null, 2], ["count", "higher_is_worse", 0, Number.MAX_SAFE_INTEGER + 1],
  ]) {
    const raw = JSON.parse(json(document()));
    Object.assign(raw.basePolicies[0].dimensions[0].threshold.value, { unit, direction, amber, red });
    assert.throws(() => parseGovernancePolicy(json(raw)), /不正/);
  }
  for (const [unit, direction, amber, red] of [
    ["count", "higher_is_worse", 0, 1], ["days", "higher_is_worse", 0, Number.MAX_SAFE_INTEGER],
    ["percent", "higher_is_worse", 0, 100], ["percentage_points", "lower_is_worse", 100, -100],
  ]) {
    const raw = JSON.parse(json(document()));
    Object.assign(raw.basePolicies[0].dimensions[0].threshold.value, { unit, direction, amber, red });
    assert.equal(resolveGovernancePolicy(json(raw), "base-v1").ready, true);
  }
  assert.throws(() => parseGovernancePolicy(json(document()).replace('"amber":0', '"amber":1e999')), /有限/);
  const invalidBoundary = JSON.parse(json(document()));
  invalidBoundary.basePolicies[0].dimensions[0].freshness.value.boundary = "exclusive";
  assert.throws(() => parseGovernancePolicy(json(invalidBoundary)), /境界/);
  invalidBoundary.basePolicies[0].dimensions[0].freshness.value.maxAgeHours = 1;
  invalidBoundary.basePolicies[0].dimensions[0].threshold.value.boundary = "exclusive";
  assert.equal(resolveGovernancePolicy(json(invalidBoundary), "base-v1").ready, true);
});

test("非 JSON、重複キー、危険なキーおよび深すぎる入力を安全に拒否する", () => {
  for (const text of [
    "", "null trailing", "{bad}", '{"x":NaN}', '{"x":Infinity}', '{"x":1,}', "[1,]",
    json(document()).replace('"format":', '"format":"別", "format":'),
    json(document()).replace('"format":', '"__proto__":{"polluted":true},"format":'),
    json(document()).replace('"format":', '"constructor":{},"format":'),
    json(document()).replace('"format":', '"pro\\u0074otype":{},"format":'),
    "[".repeat(66) + "0" + "]".repeat(66),
  ]) assert.throws(() => parseGovernancePolicy(text), /不正/);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined);
});

test("入力を変更せず、結果同士の共有変更も起こさない", () => {
  const input = document();
  Object.freeze(input);
  const text = json(input);
  const before = structuredClone(input);
  const first = resolveGovernancePolicy(text, "base-v1");
  const second = resolveGovernancePolicy(text, "base-v1");
  first.dimensions[0].policy.id = "issues";
  assert.equal(second.dimensions[0].policy.id, "progress");
  assert.deepEqual(input, before);
  assert.deepEqual(parseGovernancePolicy(text), before);
});

test("指標名は文字列として保持し、式として実行しない", () => {
  const raw = JSON.parse(json(document()));
  const metric = "globalThis.不正な操作 = true";
  raw.basePolicies[0].dimensions[0].threshold.value.metric = metric;
  const parsed = parseGovernancePolicy(json(raw));
  const policy = parsed.basePolicies[0].dimensions[0];
  assert.equal(policy.applicability, "applicable");
  if (policy.applicability !== "applicable" || policy.threshold.state !== "configured") throw new Error("閾値を確認できません");
  assert.equal(policy.threshold.value.metric, metric);
  assert.equal((globalThis as Record<string, unknown>)["不正な操作"], undefined);
});

const greenEvidence: GovernanceDimension = {
  id: "progress", applicability: "applicable", completeness: "complete", freshness: "current",
  population: "present", status: "GREEN", reasons: [],
};

test("解決済み方針を実際の集約に渡し、必須次元と適用・非適用を保持する", () => {
  const resolved = resolveGovernancePolicy(json(document()), "base-v1");
  const input = toTraceableGovernanceInput(resolved, ["progress", "issues"], [greenEvidence]);
  assert.deepEqual(input.policy, { confirmation: "confirmed", version: "base-v1", requiredDimensions: ["progress", "issues"] });
  assert.equal(input.dimensions.find((item) => item.id === "progress")?.applicability, "applicable");
  assert.equal(input.dimensions.find((item) => item.id === "issues")?.applicability, "not_applicable");
  assert.equal(aggregateGovernance(input.dimensions, input.policy).status, "GREEN");
  const absent = toTraceableGovernanceInput(resolved, ["progress"], []);
  assert.equal(aggregateGovernance(absent.dimensions, absent.policy).status, "UNKNOWN");
});

test("組織と基本の確認を両方保持し、未確認時には非適用で既知の赤を隠さない", () => {
  const doc = document();
  doc.organizationPolicies.push({
    version: "org-v1", organizationId: "org-a", baseVersion: "base-v1",
    confirmation: { state: "unconfirmed" }, dimensions: [],
  });
  const red: GovernanceDimension = { ...greenEvidence, id: "issues", applicability: "not_applicable", status: "RED", reasons: ["既知の危険"] };
  const resolved = resolveGovernancePolicy(json(doc), "base-v1", "org-a", "org-v1");
  const input = toTraceableGovernanceInput(resolved, ["progress"], [greenEvidence, red]);
  assert.equal(input.policy.confirmation, "unconfirmed");
  assert.equal(input.policy.version, "base:base-v1;organization:org-a@org-v1");
  const result = aggregateGovernance(input.dimensions, input.policy);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.dimensions.find((item) => item.id === "issues")?.applicability, "unknown");
  assert.deepEqual(result.knownRisks, [{ id: "issues", status: "RED", reasons: ["既知の危険"] }]);
  doc.organizationPolicies[0].confirmation = { ...confirmed };
  doc.basePolicies[0].confirmation = { state: "unconfirmed" };
  const baseUnconfirmed = toTraceableGovernanceInput(resolveGovernancePolicy(json(doc), "base-v1", "org-a", "org-v1"), ["progress"], [greenEvidence]);
  assert.equal(aggregateGovernance(baseUnconfirmed.dimensions, baseUnconfirmed.policy).status, "UNKNOWN");
  doc.basePolicies[0].confirmation = { ...confirmed };
  const bothConfirmed = toTraceableGovernanceInput(resolveGovernancePolicy(json(doc), "base-v1", "org-a", "org-v1"), ["progress"], [greenEvidence]);
  assert.equal(aggregateGovernance(bothConfirmed.dimensions, bothConfirmed.policy).status, "GREEN");
});

test("不明な適用性と未完成方針は未判定となり、既知の赤を保持する", () => {
  for (const applicability of ["unknown", "missing"] as const) {
    const doc = document();
    doc.basePolicies[0].dimensions[1] = { id: "decisions", applicability };
    const red = { ...greenEvidence, status: "RED" as const, reasons: ["遅延"] };
    const input = toTraceableGovernanceInput(resolveGovernancePolicy(json(doc), "base-v1"), ["progress", "decisions"], [red]);
    const result = aggregateGovernance(input.dimensions, input.policy);
    assert.equal(result.status, "UNKNOWN");
    assert.equal(input.dimensions[1].applicability, "unknown");
    assert.equal(result.knownRisks[0].status, "RED");
    assert.deepEqual(result.knownRisks[0].reasons, ["遅延"]);
  }
  const doc = document();
  doc.basePolicies[0].dimensions[0] = { ...configuredDimension, threshold: { state: "unknown" } };
  const input = toTraceableGovernanceInput(resolveGovernancePolicy(json(doc), "base-v1"), ["progress"], [greenEvidence]);
  assert.equal(aggregateGovernance(input.dimensions, input.policy).status, "UNKNOWN");
});

test("確認済み方針でも根拠不足を緑にせず、確定した赤は集約する", () => {
  const resolved = resolveGovernancePolicy(json(document()), "base-v1");
  const red = { ...greenEvidence, status: "RED" as const, reasons: ["遅延"] };
  const input = toTraceableGovernanceInput(resolved, ["progress"], [red]);
  assert.equal(aggregateGovernance(input.dimensions, input.policy).status, "RED");
  red.reasons.push("変更");
  assert.deepEqual(input.dimensions[0].reasons, ["遅延"]);
  const uncertain = toTraceableGovernanceInput(resolved, ["progress"], [{ ...greenEvidence, applicability: "unknown" }]);
  assert.equal(aggregateGovernance(uncertain.dimensions, uncertain.policy).status, "UNKNOWN");
  const incomplete = toTraceableGovernanceInput(resolved, ["progress"], [{ ...greenEvidence, completeness: "incomplete", status: "RED" }]);
  const result = aggregateGovernance(incomplete.dimensions, incomplete.policy);
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.knownRisks[0].status, "RED");
});

test("必須次元の省略・重複や根拠と方針の矛盾を拒否する", () => {
  const resolved = resolveGovernancePolicy(json(document()), "base-v1");
  assert.throws(() => toTraceableGovernanceInput(resolved, [], [greenEvidence]), /必須次元/);
  assert.throws(() => toTraceableGovernanceInput(resolved, ["progress", "progress"], [greenEvidence]), /重複/);
  assert.throws(() => toTraceableGovernanceInput(resolved, ["progress"], [greenEvidence, greenEvidence]), /重複/);
  assert.throws(() => toTraceableGovernanceInput(resolved, ["progress"], [{ ...greenEvidence, applicability: "not_applicable" }]), /一致/);
  assert.throws(() => toTraceableGovernanceInput(resolved, ["progress"], [{ ...greenEvidence, status: "BAD" } as unknown as GovernanceDimension]), /不正/);
  resolved.ready = true;
  resolved.dimensions[0].policy = { id: "progress", applicability: "unknown" };
  const input = toTraceableGovernanceInput(resolved, ["progress"], [greenEvidence]);
  assert.equal(aggregateGovernance(input.dimensions, input.policy).status, "UNKNOWN");
});
