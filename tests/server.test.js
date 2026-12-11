import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createServer } from "../server.js";

async function start(root) {
  const server = createServer(root ? { root } : undefined);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

function request(server, requestPath, { method = "GET", body = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: requestPath,
      method,
    }, (res) => {
      if (!body) {
        res.destroy();
        resolve({ status: res.statusCode, headers: res.headers });
        return;
      }
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

async function close(server) {
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}

test("画面と依存モジュール、Excel、表示データを配信する", async (t) => {
  const server = await start();
  t.after(() => close(server));

  for (const url of ["/", "/web", "/web/", "/web/index.html?version=1"]) {
    const response = await request(server, url, { body: true });
    assert.equal(response.status, 200, url);
    assert.match(response.body, /<html/);
    assert.match(response.headers["content-type"], /^text\/html/);
    assert.equal(response.headers["x-content-type-options"], "nosniff");
  }

  // 画面の静的 import を再帰的にたどり、許可リストの不足を検出する。
  const pending = ["/web/app.js"];
  const seen = new Set();
  while (pending.length) {
    const url = pending.pop();
    if (seen.has(url)) continue;
    seen.add(url);
    const response = await request(server, url, { body: true });
    assert.equal(response.status, 200, url);
    assert.match(response.headers["content-type"], /^application\/javascript/);
    for (const match of response.body.matchAll(/(?:\bfrom\s*|\bimport\s*)["'](\.[^"']+)["']/g)) {
      pending.push(new URL(match[1], `http://localhost${url}`).pathname);
    }
  }
  assert.ok(seen.has("/web/js/domain/project-plan.js"));
  assert.ok(seen.has("/web/js/domain/project-control.js"));
  assert.ok(seen.has("/web/js/domain/traceable-control.js"));
  assert.ok(seen.has("/web/baseline-import.js"));
  assert.ok(seen.has("/web/js/components/meeting-adapter.js"));
  assert.ok(seen.has("/web/js/domain/meeting-recurrence.js"));
  const baselineModule = await request(server, "/web/js/domain/baseline-protection.js", { body: true });
  assert.equal(baselineModule.status, 200);
  assert.match(baselineModule.headers["content-type"], /^application\/javascript/);
  assert.match(baselineModule.body, /checkBaselineProtection/);

  for (const [url, type] of [
    ["/web/styles.css", /^text\/css/],
    ["/node_modules/exceljs/dist/exceljs.min.js", /^application\/javascript/],
    ["/examples/development/project-plan.json", /^application\/json/],
    ["/examples/showcase/project-plan.json", /^application\/json/],
    ["/VERSION", /^application\/octet-stream/],
  ]) {
    const response = await request(server, url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers["content-type"], type);
  }
  assert.equal((await request(server, "/web/%61pp.js")).status, 200);
  assert.equal((await request(server, "/web/app.js", { method: "HEAD" })).status, 200);
  assert.equal((await request(server, "/web/app.js", { method: "POST" })).status, 405);
});

test("非公開、エンコード、不正なパスを遮断する", async (t) => {
  const fixture = fs.mkdtempSync(path.join(process.cwd(), ".server-fixture-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  fs.mkdirSync(path.join(fixture, "web"), { recursive: true });
  fs.mkdirSync(path.join(fixture, ".git"));
  fs.mkdirSync(path.join(fixture, "inputs", "private"), { recursive: true });
  fs.writeFileSync(path.join(fixture, "web", "index.html"), "fixture");
  fs.writeFileSync(path.join(fixture, ".git", "config"), "fixture");
  fs.writeFileSync(path.join(fixture, "inputs", "private", "data.json"), "fixture");
  const server = await start(fixture);
  t.after(() => close(server));

  for (const url of [
    "/.git/config", "/%2egit/config", "/inputs/private/data.json",
    "/inputs%2fprivate%2fdata.json", "/web/%2e%2e/.git/config",
    "/web/%2E%2E%2finputs/private/data.json", "/web%5c..%5c.git%5cconfig",
    "/web/%252e%252e/.git/config", "/web/index.html%00",
    "/web/index.html.", "/WEB/index.html", "/web/index.html:stream",
    "/node_modules/exceljs/package.json", "/web/js/control.test.js",
    "/examples/development/out/plan.html", "/web/js/", "/server.js",
  ]) {
    assert.notEqual((await request(server, url)).status, 200, url);
  }
  assert.equal((await request(server, "/web/%ZZ")).status, 400);
});

test("実パスが非公開またはルート外のディレクトリリンクを遮断する", async (t) => {
  const fixture = fs.mkdtempSync(path.join(process.cwd(), ".server-fixture-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const root = path.join(fixture, "root");
  const js = path.join(root, "web", "js");
  const privateDir = path.join(root, "inputs", "private");
  const outsideDir = path.join(fixture, "root-sibling");
  fs.mkdirSync(js, { recursive: true });
  fs.mkdirSync(privateDir, { recursive: true });
  fs.mkdirSync(outsideDir);
  fs.writeFileSync(path.join(privateDir, "project-plan.js"), "fixture");
  fs.writeFileSync(path.join(outsideDir, "project-plan.js"), "fixture");
  const link = path.join(js, "domain");
  const server = await start(root);
  t.after(() => close(server));

  for (const target of [privateDir, outsideDir]) {
    fs.symlinkSync(target, link, "junction");
    assert.equal((await request(server, "/web/js/domain/project-plan.js")).status, 404);
    fs.unlinkSync(link);
  }
  fs.mkdirSync(link);
  fs.mkdirSync(path.join(link, "project-plan.js"));
  fs.writeFileSync(path.join(link, "project-plan.js", "index.html"), "fixture");
  assert.equal((await request(server, "/web/js/domain/project-plan.js")).status, 404);
});
