import { openProjectStoreIdb } from "./project-store-idb.js";

const output = document.querySelector("#result");
const prefix = `test-${crypto.randomUUID()}`;
const names = [`${prefix}-a`, `${prefix}-b`];
const connections = [];
const checks = [];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function equal(actual, expected, message) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)}`);
}
async function rejects(promise, code) {
  try { await promise; } catch (error) {
    assert(error.code === code, `エラーコードが異なります: ${error.code} / ${code}`);
    return;
  }
  throw new Error(`失敗するべき操作が成功しました: ${code}`);
}
async function check(name, run) {
  await run();
  checks.push(name);
}
function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(`pmo-kit-project-store:${name}`);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("検証用データベースを削除できません。"));
  });
}
function upgrade(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`pmo-kit-project-store:${name}`, 2);
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("更新がブロックされました。"));
  });
}

try {
  await check("明示的な設定と JSON の検証", async () => {
    await rejects(openProjectStoreIdb(), "invalid");
    await rejects(openProjectStoreIdb({ indexedDB, namespace: " a " }), "invalid");
  });
  const a = await openProjectStoreIdb({ indexedDB, namespace: names[0] });
  const a2 = await openProjectStoreIdb({ indexedDB, namespace: names[0] });
  const b = await openProjectStoreIdb({ indexedDB, namespace: names[1] });
  connections.push(a, a2, b);
  await check("複数案件と名前空間の分離", async () => {
    const input = { name: "検証用 A", tasks: [1, 2] };
    const pending = a.create("same", input);
    input.name = "変更後";
    await pending;
    await a.create("other", { name: "検証用 B" });
    await b.create("same", { name: "別の名前空間" });
    equal((await a.get("same")).plan.name, "検証用 A", "入力の固定");
    equal((await b.get("same")).plan.name, "別の名前空間", "名前空間");
    equal((await a.list()).map((item) => item.id), ["other", "same"], "案件一覧");
    equal(await a.get("missing"), null, "存在しない案件");
    await rejects(a.create("same", { name: "上書き" }), "exists");
    await rejects(a.update("missing", 1, {}), "not-found");
    await rejects(a.create(" x ", {}), "invalid");
    await rejects(a.create("bad", { n: undefined }), "invalid");
    await rejects(a.create("bad", { n: NaN }), "invalid");
    const sparse = [1, 2]; delete sparse[0]; sparse.extra = 3;
    await rejects(a.create("bad", { sparse }), "invalid");
    await rejects(a.update("same", 0, {}), "invalid");
    equal((await a.get("same")).revision, 1, "不正操作後の修訂");
  });
  await check("別接続での同時条件付き更新", async () => {
    const results = await Promise.allSettled([
      a.update("same", 1, { name: "更新 1" }),
      a2.update("same", 1, { name: "更新 2" }),
    ]);
    assert(results.filter((item) => item.status === "fulfilled").length === 1, "成功は一件です。");
    const failed = results.find((item) => item.status === "rejected");
    equal(failed.reason.code, "conflict", "競合");
    const saved = await a.get("same");
    equal(saved.revision, 2, "修訂番号");
    equal(saved.plan, results.find((item) => item.status === "fulfilled").value.plan, "勝者の値");
    equal((await a.get("other")).plan.name, "検証用 B", "他案件の保持");
    equal((await b.get("same")).revision, 1, "他名前空間の保持");
  });
  await check("別接続での同時作成と再接続後の読み込み", async () => {
    const results = await Promise.allSettled([
      a.create("concurrent", { name: "作成 1" }),
      a2.create("concurrent", { name: "作成 2" }),
    ]);
    assert(results.filter((item) => item.status === "fulfilled").length === 1, "作成成功は一件です。");
    equal(results.find((item) => item.status === "rejected").reason.code, "exists", "重複");
    const winner = results.find((item) => item.status === "fulfilled").value;
    const reopened = await openProjectStoreIdb({ indexedDB, namespace: names[0] });
    connections.push(reopened);
    equal(await reopened.get("concurrent"), winner, "再接続後の内容");
    const loaded = await reopened.get("same");
    loaded.plan.name = "読み出し後の変更";
    assert((await a.get("same")).plan.name !== loaded.plan.name, "読み出し値の変更が保存されています。");
    reopened.close();
  });
  await check("容量例外の注入は失敗し元データを保持", async () => {
    const original = IDBObjectStore.prototype.put;
    try {
      IDBObjectStore.prototype.put = function () { throw new DOMException("検証用", "QuotaExceededError"); };
      await rejects(a.update("same", 2, { name: "保存不可" }), "quota");
    } finally { IDBObjectStore.prototype.put = original; }
    equal((await a.get("same")).revision, 2, "容量例外後");
  });
  await check("書き込み要求成功後の中止を成功扱いしない", async () => {
    const original = IDBObjectStore.prototype.put;
    try {
      IDBObjectStore.prototype.put = function (...args) {
        const request = original.apply(this, args);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      };
      await rejects(a.update("same", 2, { name: "中止" }), "storage");
    } finally { IDBObjectStore.prototype.put = original; }
    equal((await a.get("same")).revision, 2, "中止後");
  });
  await check("close は進行中の処理を中止し再利用を拒否", async () => {
    const pending = a2.update("same", 2, { name: "接続終了" });
    a2.close();
    await rejects(pending, "storage");
    await rejects(a2.get("same"), "closed");
    equal((await a.get("same")).revision, 2, "接続終了後");
  });
  await check("versionchange で接続を閉じる", async () => {
    await upgrade(names[0]);
    await rejects(a.get("same"), "closed");
    await rejects(openProjectStoreIdb({ indexedDB, namespace: names[0] }), "storage");
  });
  output.textContent = `成功: ${checks.length} 件\n${checks.join("\n")}`;
  document.documentElement.dataset.result = "passed";
} catch (error) {
  output.textContent = `失敗: ${error.stack || error}`;
  document.documentElement.dataset.result = "failed";
} finally {
  for (const connection of connections) connection.close();
  try {
    await Promise.all(names.map(deleteDatabase));
  } catch (error) {
    output.textContent += `\n後片付け失敗: ${error.message}`;
    document.documentElement.dataset.result = "failed";
  }
}
