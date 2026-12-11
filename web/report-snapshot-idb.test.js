import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const browser = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
].find((candidate) => candidate && existsSync(candidate));

test("分離したブラウザーコンテキストの IndexedDB でコミットと失敗を検証する", {
  skip: !browser ? "ブラウザーが見つかりません。CHROME_PATH を指定してください。"
    : typeof WebSocket === "undefined" ? "この Node.js ではテスト用 WebSocket が利用できません。" : false,
  timeout: 60000,
}, async () => {
  const profile = path.join(process.cwd(), `.report-snapshot-browser-${randomUUID()}`);
  const source = await readFile(fileURLToPath(new URL("./report-snapshot-idb.js", import.meta.url)));
  const repository = await readFile(fileURLToPath(new URL("./report-snapshot-repository.js", import.meta.url)));
  const server = http.createServer((request, response) => {
    if (request.url === "/adapter.js" || request.url === "/repository.js") {
      response.writeHead(200, { "Content-Type": "text/javascript" });
      response.end(request.url === "/adapter.js" ? source : repository);
    } else {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<!doctype html><title>IndexedDB test</title>");
    }
  });
  let child;
  let socket;
  try {
    await mkdir(profile);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    child = spawn(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
      "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const endpoint = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("テスト用ブラウザーが起動しませんでした。")), 15000);
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("テスト用ブラウザーが終了しました。")); });
      child.stderr.on("data", (chunk) => {
        output += chunk.toString();
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let nextId = 0;
    const waiting = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (!waiting.has(message.id)) return;
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    function send(method, params = {}, sessionId) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    }
    const { browserContextId } = await send("Target.createBrowserContext", { disposeOnDetach: true });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const { targetId } = await send("Target.createTarget", { url: `${origin}/`, browserContextId });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Runtime.enable", {}, sessionId);
    let ready = false;
    for (let i = 0; i < 100; i++) {
      const result = await send("Runtime.evaluate", { expression: "location.href", returnByValue: true }, sessionId);
      if (result.result.value === `${origin}/`) { ready = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(ready, "テストページが読み込まれませんでした。");

    const evaluation = await send("Runtime.evaluate", {
      expression: `(${async function () {
        const { openReportSnapshotIdb } = await import("/adapter.js");
        const { createReportSnapshotRepository } = await import("/repository.js");
        const name = `report-snapshot-test-${crypto.randomUUID()}`;
        const open = () => openReportSnapshotIdb({ indexedDB, databaseName: name });
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const rejects = async (promise) => {
          try { await promise; } catch { return; }
          throw new Error("失敗すべき操作が成功しました。");
        };
        await rejects(openReportSnapshotIdb());
        const a = await open();
        const b = await open();
        const first = { id: "one", projectId: "p", snapshotJson: "first" };
        const other = { ...first, snapshotJson: "other" };
        const concurrent = await Promise.all([a.append(first), b.append(other)]);
        check(concurrent.filter((item) => item.status === "inserted").length === 1, "追加競合");
        check(concurrent.filter((item) => item.status === "exists").length === 1, "重複判定");
        const stored = await a.get("one");
        check(["first", "other"].includes(stored.snapshotJson), "保存内容");
        check((await b.append({ ...first, snapshotJson: "replacement" })).status === "exists", "上書き禁止");
        check((await b.get("one")).snapshotJson === stored.snapshotJson, "既存値の保持");
        check(await a.get("missing") === null, "存在しないキー");
        await a.append({ ...first, id: "two" });
        const list = await a.list();
        check(list.length === 2 && list[0].key === "one" && list[1].key === "two", "主キー付き一覧");
        const repo = createReportSnapshotRepository({ adapter: b, verifyReportSnapshot: async (value) => value });
        const snapshot = { project: { id: "p" }, report: "テスト" };
        await repo.append({ id: "repo", projectId: "p", snapshot });
        check((await repo.get("repo")).snapshot.report === "テスト", "リポジトリ連携");
        check((await repo.list()).some((item) => item.ok && item.id === "repo"), "リポジトリ一覧");

        const originalAdd = IDBObjectStore.prototype.add;
        try {
          IDBObjectStore.prototype.add = function (...args) {
            const request = originalAdd.apply(this, args);
            request.addEventListener("success", () => this.transaction.abort());
            return request;
          };
          await rejects(a.append({ ...first, id: "aborted" }));
        } finally {
          IDBObjectStore.prototype.add = originalAdd;
        }
        check(await a.get("aborted") === null, "中止した追加が残っています");
        await rejects(a.append({ ...first, id: undefined }));
        try {
          IDBObjectStore.prototype.add = function (...args) {
            const request = originalAdd.apply(this, args);
            request.addEventListener("error", () => this.transaction.abort());
            return request;
          };
          await rejects(a.append(first));
        } finally {
          IDBObjectStore.prototype.add = originalAdd;
        }
        for (const method of ["get", "getAll"]) {
          const original = IDBObjectStore.prototype[method];
          try {
            IDBObjectStore.prototype[method] = function (...args) {
              const request = original.apply(this, args);
              request.addEventListener("success", () => this.transaction.abort());
              return request;
            };
            await rejects(method === "get" ? a.get("one") : a.list());
          } finally {
            IDBObjectStore.prototype[method] = original;
          }
        }
        try {
          IDBObjectStore.prototype.add = function (...args) {
            const request = originalAdd.apply(this, args);
            request.addEventListener("success", () => a.close());
            return request;
          };
          await rejects(a.append({ ...first, id: "closed-before-commit" }));
        } finally {
          IDBObjectStore.prototype.add = originalAdd;
        }
        check(await b.get("closed-before-commit") === null, "閉じた操作が保存されました");
        a.close();
        a.close();
        await rejects(a.get("one"));
        await rejects(a.list());
        await rejects(a.append(first));

        const upgraded = indexedDB.open(name, 2);
        const upgrade = new Promise((resolve, reject) => {
          upgraded.onsuccess = () => resolve(upgraded.result);
          upgraded.onerror = () => reject(upgraded.error);
          upgraded.onblocked = () => reject(new Error("バージョン更新がブロックされました。"));
        });
        const db = await upgrade;
        await rejects(b.get("one"));
        await rejects(open());
        db.close();
        await new Promise((resolve, reject) => {
          const deletion = indexedDB.deleteDatabase(name);
          deletion.onsuccess = resolve;
          deletion.onerror = () => reject(deletion.error);
          deletion.onblocked = () => reject(new Error("削除がブロックされました。"));
        });
        return "ok";
      }.toString()})()`,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    assert.equal(evaluation.exceptionDetails, undefined, JSON.stringify(evaluation.exceptionDetails));
    assert.equal(evaluation.result.value, "ok");
    await send("Target.disposeBrowserContext", { browserContextId });
  } finally {
    if (socket) socket.close();
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once("exit", resolve);
      });
    }
    await new Promise((resolve) => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
