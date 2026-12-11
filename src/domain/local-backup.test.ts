import assert from "node:assert/strict";
import test from "node:test";
import {
  createLocalBackup,
  LOCAL_BACKUP_FORMAT,
  LOCAL_BACKUP_VERSION,
  serializeLocalBackup,
  verifyLocalBackup,
  type LocalBackupInput,
} from "./local-backup.ts";

const input: LocalBackupInput = {
  generatedAt: "2026-12-11T16:30:00+09:00",
  productVersion: "2.0.0",
  projects: [
    { id: "project-a", plan: { meta: { projectName: "計画 A" }, wbs: [{ id: "1", pct: 50 }] } },
    { id: "project-b", plan: { meta: { projectName: "計画 B" }, wbs: [] } },
  ],
  reportSnapshots: [
    { id: "report-a", projectId: "project-a", baselineId: "baseline-a", data: { html: "<p>週報</p>" } },
  ],
  baselines: [{ id: "baseline-a", projectId: "project-a", data: { wbs: [{ id: "1" }] } }],
  events: [
    { id: "event-a1", projectId: "project-a", data: { action: "created" } },
    {
      id: "event-a2",
      projectId: "project-a",
      previousEventId: "event-a1",
      reportSnapshotId: "report-a",
      baselineId: "baseline-a",
      data: { action: "updated" },
    },
  ],
};

test("明示した全プロジェクト・任意記録を JSON 往復し、形式と SHA-256 を保持する", async () => {
  const backup = await createLocalBackup(input);
  const serialized = await serializeLocalBackup(backup);
  const restored = await verifyLocalBackup(JSON.parse(serialized));

  assert.equal(restored.format, LOCAL_BACKUP_FORMAT);
  assert.equal(restored.formatVersion, LOCAL_BACKUP_VERSION);
  assert.equal(restored.generatedAt, input.generatedAt);
  assert.equal(restored.productVersion, input.productVersion);
  assert.deepEqual(restored.projects, input.projects);
  assert.deepEqual(restored.reportSnapshots, input.reportSnapshots);
  assert.deepEqual(restored.baselines, input.baselines);
  assert.deepEqual(restored.events, input.events);
  assert.equal(restored.integrity.algorithm, "SHA-256");
  assert.match(restored.integrity.digest, /^[0-9a-f]{64}$/);
  assert.equal(await serializeLocalBackup(restored), serialized);
});

test("プロパティ順序に依存せず、任意記録がない入力も完全に検証できる", async () => {
  const first = await createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: { a: 1, b: 2 } }],
  });
  const second = await createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: { b: 2, a: 1 } }],
  });
  assert.equal(first.integrity.digest, second.integrity.digest);

  const noOptionalRecords = await createLocalBackup({
    generatedAt: input.generatedAt,
    productVersion: input.productVersion,
    projects: [{ id: "project-a", plan: {} }],
  });
  assert.equal(Object.hasOwn(noOptionalRecords, "events"), false);
  assert.deepEqual(await verifyLocalBackup(noOptionalRecords), noOptionalRecords);
});

test("重複 ID と未解決または別プロジェクトの参照を拒否する", async () => {
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [
      { id: "project-a", plan: {} },
      { id: "project-a", plan: {} },
    ],
  }), /重複した ID/);
  await assert.rejects(createLocalBackup({
    ...input,
    reportSnapshots: [{ id: "report-a", projectId: "missing", data: {} }],
  }), /参照先が見つかりません/);
  await assert.rejects(createLocalBackup({
    ...input,
    reportSnapshots: [{ id: "report-a", projectId: "project-a", baselineId: "missing", data: {} }],
  }), /参照先が見つかりません/);
  await assert.rejects(createLocalBackup({
    ...input,
    reportSnapshots: [{ id: "report-a", projectId: "project-b", baselineId: "baseline-a", data: {} }],
  }), /同じプロジェクトの基線/);
  await assert.rejects(createLocalBackup({
    ...input,
    events: [
      { id: "event-a1", projectId: "project-a", data: {} },
      { id: "event-a2", projectId: "project-a", previousEventId: "missing", data: {} },
    ],
  }), /参照先が見つかりません/);
  await assert.rejects(createLocalBackup({
    ...input,
    events: [{
      id: "event-b1",
      projectId: "project-b",
      reportSnapshotId: "report-a",
      data: {},
    }],
  }), /同じプロジェクトのレポート/);
  await assert.rejects(createLocalBackup({
    ...input,
    events: [
      { id: "event-a1", projectId: "project-a", data: {} },
      { id: "event-b1", projectId: "project-b", previousEventId: "event-a1", data: {} },
    ],
  }), /同じプロジェクト/);
  await assert.rejects(createLocalBackup({
    ...input,
    events: [
      { id: "event-a1", projectId: "project-a", previousEventId: "event-a2", data: {} },
      { id: "event-a2", projectId: "project-a", previousEventId: "event-a1", data: {} },
    ],
  }), /循環参照/);
});

test("未来バージョン、不明項目、必須項目欠落、不正な時刻と形式を拒否する", async () => {
  const backup = await createLocalBackup(input);
  await assert.rejects(verifyLocalBackup({ ...backup, formatVersion: LOCAL_BACKUP_VERSION + 1 }), /未来の形式バージョン/);
  await assert.rejects(verifyLocalBackup({ ...backup, formatVersion: 0 }), /未対応の形式バージョン/);
  await assert.rejects(verifyLocalBackup({ ...backup, extra: true }), /未知の項目/);
  const { projects: _projects, ...missingProjects } = backup;
  await assert.rejects(verifyLocalBackup(missingProjects), /必須項目の欠落/);
  await assert.rejects(createLocalBackup({ ...input, generatedAt: "2026-12-11T16:30:00" }), /タイムゾーン付き/);
  await assert.rejects(createLocalBackup({ ...input, generatedAt: "2026-02-30T16:30:00Z" }), /実在する日付/);
  await assert.rejects(createLocalBackup({ ...input, generatedAt: "2026-12-11T16:30:00-00:00" }), /確定した UTC オフセット/);
});

test("構造・JSON 損失・摘要形式の不正や内容の変更を拒否する", async () => {
  const backup = await createLocalBackup(input);
  await assert.rejects(verifyLocalBackup({
    ...backup,
    integrity: { ...backup.integrity, digest: "not-a-digest" },
  }), /小文字 16 進数 64 桁/);
  await assert.rejects(verifyLocalBackup({ ...backup, generatedAt: "2026-12-10T16:30:00+09:00" }), /SHA-256 と一致しません/);
  await assert.rejects(verifyLocalBackup({
    ...backup,
    projects: [{ id: "project-a", plan: { changed: true } }],
  }), /SHA-256 と一致しません/);
  await assert.rejects(verifyLocalBackup({
    ...backup,
    integrity: { algorithm: "SHA-512", digest: backup.integrity.digest },
  }), /SHA-256 を指定/);
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: { unknown: undefined } }],
  }), /JSON で損失なく表現/);
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: { notFinite: Number.NaN } }],
  }), /有限の数値/);
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: { negativeZero: -0 } }],
  }), /有限の数値/);
  const sparse: unknown[] = [];
  sparse.length = 1;
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: sparse as LocalBackupInput["projects"][number]["plan"] }],
  }), /欠落値/);
  const sparseProjects: LocalBackupInput["projects"] = [];
  sparseProjects.length = 1;
  await assert.rejects(createLocalBackup({
    ...input,
    projects: sparseProjects,
  }), /欠落値/);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: circular as LocalBackupInput["projects"][number]["plan"] }],
  }), /循環参照/);
});

test("作成・検証結果は入力と別の深いコピーで、元入力の後続変更に影響されない", async () => {
  const source = structuredClone(input);
  const backup = await createLocalBackup(source);
  (source.projects[0].plan as { meta: { projectName: string } }).meta.projectName = "後から変更";
  (source.events![0].data as { action: string }).action = "後から変更";
  assert.deepEqual(backup.projects[0].plan, input.projects[0].plan);
  assert.deepEqual(backup.events![0].data, input.events![0].data);

  const untrusted = JSON.parse(JSON.stringify(backup));
  const verified = await verifyLocalBackup(untrusted);
  untrusted.projects[0].plan.meta.projectName = "検証後に変更";
  assert.deepEqual(verified.projects[0].plan, input.projects[0].plan);
});

test("JSON 化で不安定なアクセサーと非列挙プロパティを拒否する", async () => {
  const accessor: Record<string, unknown> = {};
  Object.defineProperty(accessor, "name", { enumerable: true, get: () => "値" });
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: accessor as LocalBackupInput["projects"][number]["plan"] }],
  }), /通常の JSON プロパティ/);

  const hidden = { name: "可視" };
  Object.defineProperty(hidden, "hidden", { value: "損失する", enumerable: false });
  await assert.rejects(createLocalBackup({
    ...input,
    projects: [{ id: "project-a", plan: hidden }],
  }), /通常の JSON プロパティ/);
});
