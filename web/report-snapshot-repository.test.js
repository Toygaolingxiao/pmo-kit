import assert from "node:assert/strict";
import test from "node:test";
import { createLocalBackup, verifyLocalBackup } from "../src/domain/local-backup.ts";
import { createReportSnapshot, getReportBytes, verifyReportSnapshot } from "../src/domain/report-snapshot.ts";
import { createReportSnapshotRepository } from "./report-snapshot-repository.js";

const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("週報\r\n")]);
const input = {
  reportBytes: bytes,
  mimeType: "text/html; charset=utf-8",
  generatedAt: "2026-12-11T16:30:00+09:00",
  timeZone: "Asia/Tokyo",
  statusDate: "2026-12-11",
  period: { start: "2026-12-05", end: "2026-12-11" },
  project: { id: "project-1", revision: "rev-1", baselineId: null },
  versions: { template: "v1", calculationRules: "v1" },
  inputSnapshot: { plan: { title: "計画" } },
};

function memoryAdapter() {
  const records = new Map();
  return {
    records,
    async append(record) {
      if (records.has(record.id)) return { status: "exists" };
      records.set(record.id, structuredClone(record));
      return { status: "inserted" };
    },
    async get(id) {
      return records.has(id) ? structuredClone(records.get(id)) : null;
    },
    async list() {
      return structuredClone([...records].map(([key, record]) => ({ key, record })));
    },
  };
}

function repository(adapter) {
  return createReportSnapshotRepository({ adapter, verifyReportSnapshot });
}

test("注入を必須とし暗黙の保存先を利用しない", () => {
  assert.throws(() => createReportSnapshotRepository(), /アダプター/);
  assert.throws(() => createReportSnapshotRepository({ adapter: memoryAdapter() }), /検証関数/);
});

test("安定 ID に追加し、JSON を往復して元の全バイトと参照を保持する", async () => {
  const adapter = memoryAdapter();
  const repo = repository(adapter);
  const snapshot = await createReportSnapshot(input);
  const added = await repo.append({ id: "snapshot-1", projectId: "project-1", snapshot });
  assert.equal(added.id, "snapshot-1");
  assert.deepEqual(await getReportBytes(added.snapshot), bytes);
  assert.deepEqual(await getReportBytes((await repo.get("snapshot-1")).snapshot), bytes);
  assert.equal(await repo.get("missing"), null);
  assert.deepEqual((await repo.list()).map(({ ok, id, projectId }) => ({ ok, id, projectId })),
    [{ ok: true, id: "snapshot-1", projectId: "project-1" }]);
  assert.equal(JSON.parse(adapter.records.get("snapshot-1").snapshotJson).report.bytesBase64, snapshot.report.bytesBase64);
});

test("競合する追加は一件だけ成功し、既存データを上書きしない", async () => {
  const adapter = memoryAdapter();
  const repo = repository(adapter);
  const snapshot = await createReportSnapshot(input);
  const results = await Promise.allSettled([
    repo.append({ id: "same", projectId: "project-1", snapshot }),
    repo.append({ id: "same", projectId: "project-1", snapshot }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.match(results.find((result) => result.status === "rejected").reason.message, /上書きしません/);
  assert.deepEqual(await getReportBytes((await repo.get("same")).snapshot), bytes);
});

test("検証済みスナップショットは参照付きバックアップの JSON データとして保持できる", async () => {
  const repo = repository(memoryAdapter());
  const item = await repo.append({ id: "report-1", projectId: "project-1", snapshot: await createReportSnapshot(input) });
  const backupInput = {
    generatedAt: input.generatedAt,
    productVersion: "2.0.0",
    projects: [{ id: "project-1", plan: input.inputSnapshot.plan }],
    reportSnapshots: [{ id: item.id, projectId: item.projectId, data: item.snapshot }],
  };
  const restored = await verifyLocalBackup(JSON.parse(JSON.stringify(await createLocalBackup(backupInput))));
  assert.deepEqual(await getReportBytes(restored.reportSnapshots[0].data), bytes);
  await assert.rejects(createLocalBackup({ ...backupInput, projects: [{ id: "other", plan: {} }] }), /参照先が見つかりません/);
});

test("不正な入力、参照不一致、サイズ超過は書き込まない", async () => {
  const adapter = memoryAdapter();
  const repo = repository(adapter);
  const snapshot = await createReportSnapshot(input);
  await assert.rejects(repo.append({ id: " x ", projectId: "project-1", snapshot }), /スナップショット ID/);
  await assert.rejects(repo.append({ id: "x", projectId: "other", snapshot }), /プロジェクト ID/);
  await assert.rejects(repo.append({ id: "x", projectId: "project-1", snapshot: { ...snapshot, statusDate: "2026-12-10" } }), /検証/);
  const oversized = await createReportSnapshot({ ...input, inputSnapshot: { text: "あ".repeat(2 * 1024 * 1024) } });
  await assert.rejects(repo.append({ id: "x", projectId: "project-1", snapshot: oversized }), /5 MiB/);
  assert.equal(adapter.records.size, 0);
});

test("個々の破損、ID 不一致、参照不一致と重複を検出する", async () => {
  const adapter = memoryAdapter();
  const repo = repository(adapter);
  await repo.append({ id: "good", projectId: "project-1", snapshot: await createReportSnapshot(input) });
  const good = adapter.records.get("good");
  adapter.records.set("json", { ...good, id: "json", snapshotJson: "{" });
  adapter.records.set("digest", { ...good, id: "digest", snapshotJson: good.snapshotJson.replace("2026-12-11", "2026-12-10") });
  adapter.records.set("project", { ...good, id: "project", projectId: "other" });
  adapter.records.set("wrong-key", { ...good, id: "other-key" });
  for (const id of ["json", "digest", "project", "wrong-key"]) {
    await assert.rejects(repo.get(id), /破損しているか検証できません/);
  }
  const list = await repo.list();
  assert.equal(list.filter((item) => item.ok).length, 1);
  assert.deepEqual(list.filter((item) => !item.ok).map((item) => item.id), ["json", "digest", "project", "wrong-key"]);
  assert.match(list.find((item) => item.id === "json").error.message, /JSON/);
  assert.match(list.find((item) => item.id === "project").error.message, /プロジェクト ID/);
  adapter.list = async () => [{ key: "good", record: good }, { key: "good", record: good }, undefined];
  const duplicates = await repo.list();
  assert.deepEqual(duplicates.map((item) => item.ok), [true, false, false]);
  assert.match(duplicates[1].error.message, /重複/);
});

test("保存失敗、容量超過、未確定応答、読み戻し失敗を成功としない", async () => {
  const snapshot = await createReportSnapshot(input);
  const make = () => ({ id: "id-1", projectId: "project-1", snapshot });
  for (const [error, pattern] of [
    [Object.assign(new Error("quota"), { name: "QuotaExceededError" }), /保存容量/],
    [new Error("abort"), /保存結果が不明/],
  ]) {
    const adapter = memoryAdapter();
    adapter.append = async () => { throw error; };
    await assert.rejects(repository(adapter).append(make()), pattern);
  }
  const unknown = memoryAdapter();
  unknown.append = async () => undefined;
  await assert.rejects(repository(unknown).append(make()), /完了を確認できません/);
  const readFailure = memoryAdapter();
  readFailure.get = async () => { throw new Error("read"); };
  await assert.rejects(repository(readFailure).append(make()), /保存結果が不明/);
  assert.equal(readFailure.records.size, 1);
  const changed = memoryAdapter();
  changed.get = async () => ({ id: "id-1", projectId: "project-1", snapshotJson: "{}" });
  await assert.rejects(repository(changed).append(make()), /保存済みの可能性/);
  assert.equal(changed.records.size, 1);
});

test("読み込み・一覧の例外や未確定応答は空結果にしない", async () => {
  const adapter = memoryAdapter();
  const repo = repository(adapter);
  adapter.get = async () => { throw new Error("failed"); };
  adapter.list = async () => { throw new Error("failed"); };
  await assert.rejects(repo.get("x"), /読み込みできません/);
  await assert.rejects(repo.list(), /一覧取得できません/);
  adapter.get = async () => undefined;
  adapter.list = async () => undefined;
  await assert.rejects(repo.get("x"), /破損しているか検証できません/);
  await assert.rejects(repo.list(), /取得結果が不正/);
});
