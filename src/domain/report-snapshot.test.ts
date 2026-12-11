import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareProjectPlan } from "./project-plan.ts";
import {
  createReportSnapshot,
  getReportBytes,
  serializePreparedProjectPlan,
  serializeReportSnapshot,
  verifyReportSnapshot,
  type ReportSnapshotInput,
} from "./report-snapshot.ts";

const report = new TextEncoder().encode("<p>レポート</p>\r\n");
const input: ReportSnapshotInput = {
  reportBytes: report,
  mimeType: "text/html; charset=utf-8",
  generatedAt: "2026-12-11T16:30:00+09:00",
  timeZone: "Asia/Tokyo",
  statusDate: "2026-12-11",
  period: { start: "2026-12-05", end: "2026-12-11" },
  project: { id: "project-1", revision: "rev-42", baselineId: "baseline-3" },
  versions: { template: "weekly-v2", calculationRules: "health-v1" },
  inputSnapshot: { plan: { title: "計画", tasks: [{ id: "1", pct: 50 }] }, sourceCount: 1 },
};

test("UTF-8 の元バイトと完全な文脈を保持し、JSON 往復後も検証できる", async () => {
  const snapshot = await createReportSnapshot(input);
  const restored = await verifyReportSnapshot(JSON.parse(serializeReportSnapshot(snapshot)));

  assert.deepEqual(await getReportBytes(restored), report);
  assert.equal(restored.report.mimeType, "text/html; charset=utf-8");
  assert.equal(restored.report.encoding, "utf-8");
  assert.equal(restored.generatedAt, input.generatedAt);
  assert.equal(restored.timeZone, input.timeZone);
  assert.equal(restored.statusDate, input.statusDate);
  assert.deepEqual(restored.period, input.period);
  assert.deepEqual(restored.project, input.project);
  assert.deepEqual(restored.versions, input.versions);
  assert.deepEqual(restored.inputSnapshot, input.inputSnapshot);
  assert.equal(restored.integrity.algorithm, "SHA-256");
  assert.match(restored.integrity.digest, /^[0-9a-f]{64}$/);
  assert.equal(serializeReportSnapshot(restored), serializeReportSnapshot(snapshot));
});

test("入力のプロパティ順序が違っても同じハッシュになる", async () => {
  const first = await createReportSnapshot({ ...input, inputSnapshot: { b: 2, a: 1 } });
  const second = await createReportSnapshot({ ...input, inputSnapshot: { a: 1, b: 2 } });
  assert.equal(first.integrity.digest, second.integrity.digest);
});

test("メタデータ、元バイト、入力の変更はハッシュ不一致として拒否する", async () => {
  const snapshot = await createReportSnapshot(input);
  await assert.rejects(verifyReportSnapshot({ ...snapshot, statusDate: "2026-12-10" }), /SHA-256 と一致しません/);
  await assert.rejects(getReportBytes({ ...snapshot, statusDate: "2026-12-10" }), /SHA-256 と一致しません/);
  await assert.rejects(verifyReportSnapshot({
    ...snapshot,
    report: { ...snapshot.report, bytesBase64: "PHAgdGVzdD4=" },
  }), /SHA-256 と一致しません/);
  await assert.rejects(verifyReportSnapshot({
    ...snapshot,
    inputSnapshot: { plan: { title: "変更", tasks: [{ id: "1", pct: 50 }] }, sourceCount: 1 },
  }), /SHA-256 と一致しません/);
});

test("未来形式、未対応形式、未知項目、形式不正を拒否する", async () => {
  const snapshot = await createReportSnapshot(input);
  await assert.rejects(verifyReportSnapshot({ ...snapshot, formatVersion: 2 }), /未来の形式バージョン/);
  await assert.rejects(verifyReportSnapshot({ ...snapshot, formatVersion: 0 }), /未対応の形式バージョン/);
  await assert.rejects(verifyReportSnapshot({ ...snapshot, unexpected: true }), /未対応の項目/);
  await assert.rejects(verifyReportSnapshot({ ...snapshot, integrity: { ...snapshot.integrity, digest: "bad" } }), /64 桁/);
  await assert.rejects(verifyReportSnapshot({
    ...snapshot,
    report: { ...snapshot.report, bytesBase64: "not-base64" },
  }), /Base64/);
  await assert.rejects(verifyReportSnapshot({
    ...snapshot,
    report: { ...snapshot.report, bytesBase64: "wyg=" },
  }), /UTF-8 データが破損/);
});

test("必須時刻、IANA タイムゾーン、期間、MIME、UTF-8 を厳密に検証する", async () => {
  const update = (patch: Partial<ReportSnapshotInput>) => createReportSnapshot({ ...input, ...patch });
  await assert.rejects(update({ generatedAt: "2026-12-11T16:30:00" }), /タイムゾーン付き/);
  await assert.rejects(update({ generatedAt: "2026-12-11T16:30:00-00:00" }), /確定した UTC オフセット/);
  await assert.rejects(update({ generatedAt: "2026-02-30T16:30:00Z" }), /実在する日付/);
  await assert.rejects(update({ timeZone: "Not/A_Zone" }), /IANA タイムゾーン/);
  for (const timeZone of ["UTC", "GMT", "+05:00", "-0530", "Etc/GMT+5", "GMT0"]) {
    await assert.rejects(update({ timeZone }), /固定オフセット/);
  }
  await assert.rejects(update({ period: { start: "2026-12-12", end: "2026-12-11" } }), /終了日は開始日以降/);
  await assert.rejects(update({ mimeType: "text/html\r\nX-Injected: yes" }), /MIME タイプ/);
  await assert.rejects(update({ mimeType: "text/html\n" }), /MIME タイプ/);
  await assert.rejects(update({ mimeType: "text/html\t;charset=utf-8" }), /MIME タイプ/);
  await assert.rejects(update({ mimeType: "text/html\u00a0;charset=utf-8" }), /MIME タイプ/);
  await assert.rejects(update({ mimeType: "text/html; charset=utf-8;charset=iso-8859-1" }), /charset は UTF-8/);
  await assert.rejects(update({ mimeType: "text/html; charset=iso-8859-1" }), /charset は UTF-8/);
  await assert.rejects(update({ mimeType: "text/html; charset" }), /MIME タイプ/);
  await assert.rejects(update({ mimeType: `text/html;${" ".repeat(9)}charset=utf-8` }), /空白を制限内/);
  await assert.rejects(update({ mimeType: `text/${"a".repeat(252)}` }), /空白を制限内/);
  assert.equal((await createReportSnapshot({ ...input, mimeType: "text/html;charset=UTF-8; charset=\"utf-8\"" })).report.mimeType,
    "text/html;charset=UTF-8; charset=\"utf-8\"");
  await assert.rejects(update({ reportBytes: new Uint8Array([0xc3, 0x28]) }), /UTF-8 データが破損/);
});

test("JSON 化で値が変わる入力スナップショットを拒否する", async () => {
  const sparse: unknown[] = [];
  sparse.length = 1;
  const circular: { self?: unknown } = {};
  circular.self = circular;
  const invalidValues: unknown[] = [
    { missing: undefined },
    { notFinite: Number.NaN },
    { negativeZero: -0 },
    { date: new Date("2026-12-11T00:00:00Z") },
    sparse,
    circular,
  ];
  for (const inputSnapshot of invalidValues) {
    await assert.rejects(
      createReportSnapshot({ ...input, inputSnapshot: inputSnapshot as ReportSnapshotInput["inputSnapshot"] }),
      /inputSnapshot/,
    );
  }
});

test("実例の準備済み計画と正規化前の全項目をレポートに保持する", async () => {
  for (const example of ["development", "showcase"]) {
    const raw = JSON.parse(readFileSync(new URL(`../../examples/${example}/project-plan.json`, import.meta.url), "utf8"));
    raw.extraSnapshotField = { retained: "正規化前の追加項目" };
    raw.wbs[0].customField = "正規化前の作業項目";
    const prepared = prepareProjectPlan(raw);
    await assert.rejects(createReportSnapshot({
      ...input, inputSnapshot: prepared.plan as unknown as ReportSnapshotInput["inputSnapshot"],
    }), /inputSnapshot/);
    const serialized = serializePreparedProjectPlan(prepared, raw);
    assert.deepEqual(serialized.before, raw);
    assert.deepEqual(serialized.plan, JSON.parse(JSON.stringify(prepared.plan)));
    assert.equal((serialized.plan as any).wbs[0].customField, undefined);
    assert.equal((serialized.before as any).wbs[0].customField, "正規化前の作業項目");
    const snapshot = await createReportSnapshot({ ...input, inputSnapshot: serialized });
    const restored = await verifyReportSnapshot(JSON.parse(serializeReportSnapshot(snapshot)));
    assert.deepEqual(restored.inputSnapshot, serialized);
    assert.deepEqual(await getReportBytes(restored), report);
  }
});

test("計画境界は元入力や準備後の任意の不正値を省略せず拒否する", () => {
  const raw = JSON.parse(readFileSync(new URL("../../examples/development/project-plan.json", import.meta.url), "utf8"));
  const withUndefined = structuredClone(raw);
  withUndefined.arbitrary = undefined;
  assert.throws(() => serializePreparedProjectPlan(prepareProjectPlan(withUndefined), withUndefined), /元入力/);

  const withAccessor = structuredClone(raw);
  let getterCalls = 0;
  Object.defineProperty(withAccessor, "extra", { enumerable: true, get() { getterCalls++; return "値"; } });
  const accessorPrepared = prepareProjectPlan(withAccessor);
  assert.throws(() => serializePreparedProjectPlan(accessorPrepared, withAccessor), /元入力/);
  assert.equal(getterCalls, 1);
  const mismatched = structuredClone(raw);
  mismatched.wbs[0].name += "変更";
  assert.throws(() => serializePreparedProjectPlan(prepareProjectPlan(raw), mismatched), /before/);

  const mutations: Array<(prepared: ReturnType<typeof prepareProjectPlan>) => void> = [
    (prepared) => { (prepared.plan as any).arbitrary = undefined; },
    (prepared) => { (prepared.plan.wbs[0] as any).name = undefined; },
    (prepared) => { (prepared.plan.wbs[0] as any).extra = undefined; },
    (prepared) => { (prepared.plan as any).extra = Number.NaN; },
    (prepared) => { delete prepared.plan.wbs[0]; },
    (prepared) => { (prepared.plan as any).extra = prepared.plan; },
    (prepared) => { Object.defineProperty(prepared.plan.wbs[0], "name", { enumerable: true, get() { throw new Error("実行禁止"); } }); },
  ];
  for (const mutate of mutations) {
    const prepared = prepareProjectPlan(raw);
    mutate(prepared);
    assert.throws(() => serializePreparedProjectPlan(prepared, raw), /準備結果/);
  }
});
