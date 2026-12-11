import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { link as createHardLink, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const cliPath = path.join(root, "src", "report-snapshot-cli.ts");
const createOptions = [
  "--generated-at", "2026-12-11T16:30:00+09:00",
  "--time-zone", "Asia/Tokyo",
  "--status-date", "2026-12-11",
  "--period-start", "2026-12-05",
  "--period-end", "2026-12-11",
  "--project-id", "project-from-caller",
  "--revision", "revision-from-caller",
  "--baseline-id", "baseline-9",
  "--template-version", "weekly-v3",
  "--rules-version", "rules-v2",
];

function runCli(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cliPath, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

async function temporaryDirectory(t: test.TestContext): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "pmo snapshot 日本語 "));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeValidPlan(planPath: string): Promise<Record<string, unknown>> {
  const plan = JSON.parse(await readFile(path.join(root, "examples", "development", "project-plan.json"), "utf8"));
  plan.meta.snapshotTestMarker = ["計画全体", "検証済み"];
  await writeFile(planPath, JSON.stringify(plan), "utf8");
  return plan;
}

async function createSnapshot(directory: string) {
  const reportPath = path.join(directory, "report 原本.html");
  const planPath = path.join(directory, "plan.json");
  const snapshotPath = path.join(directory, "snapshot.json");
  const reportBytes = Buffer.from("<p>原本</p>\r\n", "utf8");
  await writeFile(reportPath, reportBytes);
  const plan = await writeValidPlan(planPath);
  assertSuccess(["create", "--report", reportPath, "--plan", planPath, "--out", snapshotPath, ...createOptions]);
  return { reportPath, planPath, snapshotPath, reportBytes, plan };
}

function assertSuccess(args: string[]): string {
  const result = runCli(args);
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function assertFailure(args: string[]): string {
  const result = runCli(args);
  assert.equal(result.error, undefined, result.error?.message);
  assert.notEqual(result.status, 0, result.stdout);
  return result.stderr;
}

function withoutOption(args: string[], option: string): string[] {
  return args.filter((value, index) => value !== option && args[index - 1] !== option);
}

test("実プロセスで生成・検証・復元し、日本語パスでも元レポートの全バイトを保つ", async (t) => {
  const directory = await temporaryDirectory(t);
  const reportPath = path.join(directory, "週報 原本.html");
  const planPath = path.join(directory, "計画.json");
  const snapshotPath = path.join(directory, "週報 スナップショット.json");
  const restoredPath = path.join(directory, "復元 週報.html");
  const reportBytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from("<h1>週報 — 完了</h1>\r\n", "utf8"),
  ]);
  await writeFile(reportPath, reportBytes);
  const plan = await writeValidPlan(planPath);

  assert.match(assertSuccess([
    "create", "--report", reportPath, "--plan", planPath, "--out", snapshotPath, ...createOptions,
  ]), /スナップショットを保存しました/);
  const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
  assert.equal(snapshot.project.id, "project-from-caller");
  assert.equal(snapshot.project.revision, "revision-from-caller");
  assert.equal(snapshot.project.baselineId, "baseline-9");
  assert.deepEqual(snapshot.inputSnapshot, plan);
  assert.equal(snapshot.generatedAt, "2026-12-11T16:30:00+09:00");
  assert.equal(snapshot.timeZone, "Asia/Tokyo");
  assert.match(assertSuccess(["verify", "--in", snapshotPath]), /SHA-256/);

  assert.match(assertSuccess(["restore", "--in", snapshotPath, "--out", restoredPath]), /元のレポートバイト/);
  assert.deepEqual(await readFile(restoredPath), reportBytes);
});

test("生成時に既存スナップショットを拒否し、内容を変更しない", async (t) => {
  const directory = await temporaryDirectory(t);
  const reportPath = path.join(directory, "report.html");
  const planPath = path.join(directory, "plan.json");
  const snapshotPath = path.join(directory, "existing.snapshot.json");
  const previous = Buffer.from("既存内容を保護", "utf8");
  await writeFile(reportPath, "<p>report</p>", "utf8");
  await writeValidPlan(planPath);
  await writeFile(snapshotPath, previous);

  assert.match(assertFailure([
    "create", "--report", reportPath, "--plan", planPath, "--out", snapshotPath, ...createOptions,
  ]), /既に存在します。上書きしません/);
  assert.deepEqual(await readFile(snapshotPath), previous);
  assert.deepEqual((await readdir(directory)).filter((name) => name.endsWith(".tmp")), []);
});

test("スナップショット公開の失敗では保存先と一時ファイルを残さない", async (t) => {
  const directory = await temporaryDirectory(t);
  const reportPath = path.join(directory, "report.html");
  const planPath = path.join(directory, "plan.json");
  const outputDirectory = path.join(directory, "existing-output-directory");
  await writeFile(reportPath, "<p>report</p>", "utf8");
  await writeValidPlan(planPath);
  await mkdir(outputDirectory);

  assert.match(assertFailure([
    "create", "--report", reportPath, "--plan", planPath, "--out", outputDirectory, ...createOptions,
  ]), /スナップショット保存先または同じファイルへの別名が既に存在します/);
  assert.deepEqual(await readdir(outputDirectory), []);
  assert.deepEqual((await readdir(directory)).filter((name) => name.endsWith(".tmp")), []);
});

test("復元は既存ファイルを常に拒否し、内容を変更しない", async (t) => {
  const directory = await temporaryDirectory(t);
  const { snapshotPath, reportBytes } = await createSnapshot(directory);
  const restoredPath = path.join(directory, "restored.html");
  const oldBytes = Buffer.from("上書き前の内容", "utf8");
  await writeFile(restoredPath, oldBytes);

  assert.match(assertFailure(["restore", "--in", snapshotPath, "--out", restoredPath]), /上書きしません/);
  assert.deepEqual(await readFile(restoredPath), oldBytes);
  assert.match(assertFailure([
    "restore", "--in", snapshotPath, "--out", restoredPath, "--confirm-overwrite",
  ]), /未対応の引数/);
  assert.deepEqual(await readFile(restoredPath), oldBytes);
});

test("破損したスナップショットの検証と復元を拒否する", async (t) => {
  const directory = await temporaryDirectory(t);
  const { snapshotPath: originalSnapshotPath } = await createSnapshot(directory);
  const snapshotPath = path.join(directory, "corrupt.snapshot.json");
  const restoredPath = path.join(directory, "must-not-exist.html");
  const snapshot = JSON.parse(await readFile(originalSnapshotPath, "utf8"));
  snapshot.statusDate = "2026-12-10";
  await writeFile(snapshotPath, JSON.stringify(snapshot), "utf8");
  assert.match(assertFailure(["verify", "--in", snapshotPath]), /SHA-256 と一致しません/);
  assert.match(assertFailure(["restore", "--in", snapshotPath, "--out", restoredPath]), /SHA-256 と一致しません/);
});

test("必須引数の欠落やプロジェクト改訂の省略を失敗として返す", async (t) => {
  const directory = await temporaryDirectory(t);
  const reportPath = path.join(directory, "report.html");
  const planPath = path.join(directory, "plan.json");
  const snapshotPath = path.join(directory, "snapshot.json");
  await writeFile(reportPath, "<p>report</p>", "utf8");
  await writeValidPlan(planPath);

  assert.match(assertFailure(["create"]), /必須引数 --report/);
  for (const [option, expected] of [
    ["--project-id", "--project-id"],
    ["--revision", "--revision"],
    ["--baseline-id", "--baseline-id"],
  ]) {
    assert.match(assertFailure([
      "create", "--report", reportPath, "--plan", planPath, "--out", snapshotPath, ...withoutOption(createOptions, option),
    ]), new RegExp(`必須引数 ${expected}`));
  }
  assert.match(assertFailure(["restore", "--in", snapshotPath]), /必須引数 --out/);
});

test("壊れた UTF-8 のレポートはスナップショット化しない", async (t) => {
  const directory = await temporaryDirectory(t);
  const reportPath = path.join(directory, "invalid-utf8.html");
  const planPath = path.join(directory, "plan.json");
  const snapshotPath = path.join(directory, "must-not-exist.json");
  await writeFile(reportPath, Buffer.from([0xc3, 0x28]));
  await writeValidPlan(planPath);

  assert.match(assertFailure([
    "create", "--report", reportPath, "--plan", planPath, "--out", snapshotPath, ...createOptions,
  ]), /UTF-8 データが破損しています/);
  await assert.rejects(readFile(snapshotPath), { code: "ENOENT" });
});

test("復元先がスナップショット自身または同じ inode の別名なら拒否する", async (t) => {
  const directory = await temporaryDirectory(t);
  const { snapshotPath } = await createSnapshot(directory);
  const snapshotBefore = await readFile(snapshotPath);
  const aliasPath = path.join(directory, "snapshot-hardlink.json");
  await createHardLink(snapshotPath, aliasPath);

  assert.match(assertFailure([
    "restore", "--in", snapshotPath, "--out", snapshotPath,
  ]), /既に存在します。上書きしません/);
  assert.match(assertFailure([
    "restore", "--in", snapshotPath, "--out", aliasPath,
  ]), /既に存在します。上書きしません/);
  assert.deepEqual(await readFile(snapshotPath), snapshotBefore);
  assert.deepEqual(await readFile(aliasPath), snapshotBefore);
  assert.equal((await readdir(directory)).filter((name) => name.endsWith(".tmp")).length, 0);
});

test("復元先のシンボリックリンクを置き換えず拒否する", async (t) => {
  const directory = await temporaryDirectory(t);
  const { snapshotPath } = await createSnapshot(directory);
  const targetPath = path.join(directory, "protected-target.html");
  const symlinkPath = path.join(directory, "restore-symlink.html");
  const protectedBytes = Buffer.from("保護対象の既存ファイル", "utf8");
  await writeFile(targetPath, protectedBytes);

  try {
    await symlink(targetPath, symlinkPath);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    if (["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP"].includes(code)) {
      t.skip("この環境ではシンボリックリンクを作成できません");
      return;
    }
    throw error;
  }

  assert.match(assertFailure([
    "restore", "--in", snapshotPath, "--out", symlinkPath,
  ]), /既に存在します。上書きしません/);
  assert.deepEqual(await readFile(targetPath), protectedBytes);
  assert.equal((await lstat(symlinkPath)).isSymbolicLink(), true);
  assert.equal((await readdir(directory)).filter((name) => name.endsWith(".tmp")).length, 0);
});

test("スナップショットは計画として受け付けず、不正な計画からスナップショットを生成しない", async (t) => {
  const directory = await temporaryDirectory(t);
  const { snapshotPath } = await createSnapshot(directory);
  const reportPath = path.join(directory, "other-report.html");
  const invalidOutputPath = path.join(directory, "invalid-plan.snapshot.json");
  await writeFile(reportPath, "<p>report</p>", "utf8");

  assert.match(assertFailure([
    "create", "--report", reportPath, "--plan", snapshotPath, "--out", invalidOutputPath, ...createOptions,
  ]), /計画データの/);
  await assert.rejects(readFile(invalidOutputPath), { code: "ENOENT" });
});

test("拒否された復元では不正データを出力先へ書き込まない", async (t) => {
  const directory = await temporaryDirectory(t);
  const invalidSnapshot = path.join(directory, "invalid.json");
  const restoredPath = path.join(directory, "not-written.html");
  await writeFile(invalidSnapshot, JSON.stringify({ format: "unknown" }), "utf8");

  assert.match(assertFailure([
    "restore", "--in", invalidSnapshot, "--out", restoredPath,
  ]), /スナップショット/);
  await assert.rejects(readFile(restoredPath), { code: "ENOENT" });
});
