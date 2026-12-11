import assert from "node:assert/strict";
import test from "node:test";
import { createProjectRepository } from "./repository.js";
import { prepareProjectPlan } from "./js/domain/project-plan.js";

const currentKey = "pmo-kit-wbs-project-v4";
const legacyKey = "pmo-kit-wbs-draft";
const oldPlan = {
  meta: { projectName: "旧計画", planStart: "2026-09-01", planEnd: "2026-09-30", dataDate: "2026-09-14" },
  wbs: [{
    id: "1", name: "作業", level: 1, type: "task", status: "todo", pct: 0,
    owner: "", start: "2026-09-01", end: "2026-09-02", effortDays: 1,
    dependsOn: [], deliverable: "",
  }],
};

function storage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key) => entries.has(key) ? entries.get(key) : null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
    entries,
  };
}

test("どちらのキーもなければ保存済み計画はない", () => {
  globalThis.localStorage = storage();
  assert.equal(createProjectRepository().load(), null);
});

test("v4 は旧キーより優先し、空文字も保存済みデータとして扱う", () => {
  globalThis.localStorage = storage({ [currentKey]: "", [legacyKey]: JSON.stringify(oldPlan) });
  const repo = createProjectRepository();
  assert.deepEqual(repo.load(), { key: currentKey, raw: "", legacy: false });
  assert.equal(localStorage.entries.size, 2);
});

test("旧キーの計画を検証後にバックアップし、元データを残して移行する", () => {
  const raw = JSON.stringify(oldPlan, null, 2);
  globalThis.localStorage = storage({ [legacyKey]: raw, [`${legacyKey}.backup.1`]: "以前の退避" });
  const repo = createProjectRepository();
  const snapshot = repo.load();
  const prepared = prepareProjectPlan(JSON.parse(snapshot.raw));
  assert.equal(prepared.migrated, true);
  repo.replace(snapshot, prepared.plan);
  assert.equal(localStorage.getItem(legacyKey), raw);
  assert.equal(localStorage.getItem(`${legacyKey}.backup.1`), "以前の退避");
  assert.equal(localStorage.getItem(`${legacyKey}.backup.2`), raw);
  assert.equal(JSON.parse(localStorage.getItem(currentKey)).schemaVersion, 1);
});

test("破損 JSON と不正な計画は読み出し時に変更せず、検証で拒否する", () => {
  for (const raw of ["{", "null", JSON.stringify({ ...oldPlan, wbs: "不正" })]) {
    globalThis.localStorage = storage({ [currentKey]: raw, [legacyKey]: JSON.stringify(oldPlan) });
    const snapshot = createProjectRepository().load();
    assert.throws(() => prepareProjectPlan(JSON.parse(snapshot.raw)));
    assert.equal(localStorage.getItem(currentKey), raw);
    assert.equal(localStorage.entries.size, 2);
  }
});

test("復元時は破損データをそのままバックアップしてから新計画を保存する", () => {
  const raw = "{ broken";
  globalThis.localStorage = storage({ [currentKey]: raw });
  const repo = createProjectRepository();
  const snapshot = repo.load();
  prepareProjectPlan(oldPlan);
  repo.replace(snapshot, oldPlan);
  assert.equal(localStorage.getItem(`${currentKey}.backup.1`), raw);
  assert.deepEqual(JSON.parse(localStorage.getItem(currentKey)), oldPlan);
});

test("バックアップ容量不足や検証失敗では元データを変更しない", () => {
  const raw = "{broken";
  globalThis.localStorage = storage({ [currentKey]: raw });
  localStorage.setItem = () => { throw Object.assign(new Error("quota"), { name: "QuotaExceededError" }); };
  const repo = createProjectRepository();
  assert.throws(() => repo.replace(repo.load(), oldPlan));
  assert.equal(localStorage.getItem(currentKey), raw);

  globalThis.localStorage = storage({ [currentKey]: raw });
  const set = localStorage.setItem;
  localStorage.setItem = (key, value) => set(key, key.includes(".backup.") ? "不一致" : value);
  assert.throws(() => repo.replace(repo.load(), oldPlan), /バックアップ/);
  assert.equal(localStorage.getItem(currentKey), raw);
});

test("別画面で変更された元データや新しい v4 を上書きしない", () => {
  const raw = JSON.stringify(oldPlan);
  globalThis.localStorage = storage({ [legacyKey]: raw });
  const repo = createProjectRepository();
  const snapshot = repo.load();
  localStorage.setItem(currentKey, "新しい計画");
  assert.throws(() => repo.replace(snapshot, oldPlan), /別の画面/);
  assert.equal(localStorage.getItem(currentKey), "新しい計画");
  localStorage.removeItem(currentKey);
  localStorage.setItem(legacyKey, "変更後");
  assert.throws(() => repo.replace(snapshot, oldPlan), /別の画面/);
  assert.equal(localStorage.getItem(legacyKey), "変更後");
});

test("保存先への書き込み失敗時もバックアップと元データを残す", () => {
  const raw = "{broken";
  globalThis.localStorage = storage({ [currentKey]: raw });
  const set = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    if (key === currentKey) throw Object.assign(new Error("quota"), { name: "QuotaExceededError" });
    set(key, value);
  };
  const repo = createProjectRepository();
  assert.throws(() => repo.replace(repo.load(), oldPlan), /保存容量/);
  assert.equal(localStorage.getItem(currentKey), raw);
  assert.equal(localStorage.getItem(`${currentKey}.backup.1`), raw);
});

test("バックアップ中に別画面が保存した計画を上書きしない", () => {
  const raw = JSON.stringify(oldPlan);
  globalThis.localStorage = storage({ [legacyKey]: raw });
  const set = localStorage.setItem;
  localStorage.setItem = (key, value) => {
    set(key, value);
    if (key.includes(".backup.")) set(currentKey, "別画面の計画");
  };
  const repo = createProjectRepository();
  assert.throws(() => repo.replace(repo.load(), oldPlan), /別の画面/);
  assert.equal(localStorage.getItem(currentKey), "別画面の計画");
  assert.equal(localStorage.getItem(legacyKey), raw);
  assert.equal(localStorage.getItem(`${legacyKey}.backup.1`), raw);
});

test("保存領域を読めないときは日本語で起動を止める", () => {
  globalThis.localStorage = storage();
  localStorage.getItem = () => { throw new Error("blocked"); };
  assert.throws(() => createProjectRepository().load(), /保存データを読み込めません/);
});
