import { link, open, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { prepareProjectPlan } from "./domain/project-plan.ts";
import {
  createReportSnapshot,
  getReportBytes,
  serializeReportSnapshot,
  verifyReportSnapshot,
  type JsonValue,
} from "./domain/report-snapshot.ts";

type OptionValue = string | true;

const HELP = `使い方:
  node --import tsx src/report-snapshot-cli.ts create --report <ファイル> --plan <JSON> --out <保存先> --generated-at <日時> --time-zone <IANA地域> --status-date <YYYY-MM-DD> --period-start <YYYY-MM-DD> --period-end <YYYY-MM-DD> --project-id <ID> --revision <改訂> --baseline-id <ID|none> --template-version <版> --rules-version <版> [--mime-type <MIME>]
  node --import tsx src/report-snapshot-cli.ts verify --in <スナップショット>
  node --import tsx src/report-snapshot-cli.ts restore --in <スナップショット> --out <新しい保存先>

create は指定されたレポートの UTF-8 元バイトと検証済み入力計画全体を保存します。時刻・期間・プロジェクト ID・改訂・基線 ID は明示が必要です。基線がない場合は --baseline-id none を指定してください。
verify と restore は SHA-256 を検証します。restore は既存ファイルや同一ファイルへの復元を拒否し、新しい保存先だけに復元します。
restore は同じディレクトリ内で一時ファイルを完成させてから、上書きしない原子的なハードリンク作成で公開します。ハードリンクを使えない保存先では安全性を下げずに失敗します。
この CLI はローカルファイルの作成・検証・復元のみを行い、Web リポジトリや履歴機能を提供するものではありません。`;

function fail(message: string): never {
  throw new Error(message);
}

function parseOptions(args: string[], allowed: readonly string[], booleanOptions: readonly string[] = []): Map<string, OptionValue> {
  const options = new Map<string, OptionValue>();
  const valueOptions = new Set(allowed);
  const flags = new Set(booleanOptions);

  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (!option.startsWith("--") || (!valueOptions.has(option) && !flags.has(option))) {
      fail(`未対応の引数です: ${option}`);
    }
    if (options.has(option)) fail(`同じ引数を重複して指定できません: ${option}`);
    if (flags.has(option)) {
      options.set(option, true);
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) fail(`${option} の値を指定してください`);
    options.set(option, value);
    index += 1;
  }
  return options;
}

function required(options: Map<string, OptionValue>, name: string): string {
  const value = options.get(name);
  if (typeof value !== "string" || value.trim().length === 0) fail(`必須引数 ${name} を指定してください`);
  return value;
}

function optional(options: Map<string, OptionValue>, name: string, fallback: string): string {
  const value = options.get(name);
  return typeof value === "string" ? value : fallback;
}

function isJsonObject(value: unknown): value is { [key: string]: JsonValue } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readInput(path: string, description: string): Promise<Uint8Array> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    fail(`${description}を読み込めません (${path}): ${fileError(error)}`);
  }
}

async function readJson(path: string, description: string): Promise<unknown> {
  const bytes = await readInput(path, description);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail(`${description}は有効な UTF-8 ではありません (${path})`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    fail(`${description}の JSON を解析できません (${path}): ${reason}`);
  }
}

async function create(options: Map<string, OptionValue>): Promise<void> {
  const reportPath = required(options, "--report");
  const planPath = required(options, "--plan");
  const outputPath = required(options, "--out");
  const generatedAt = required(options, "--generated-at");
  const timeZone = required(options, "--time-zone");
  const statusDate = required(options, "--status-date");
  const periodStart = required(options, "--period-start");
  const periodEnd = required(options, "--period-end");
  const projectId = required(options, "--project-id");
  const revision = required(options, "--revision");
  const baseline = required(options, "--baseline-id");
  const templateVersion = required(options, "--template-version");
  const rulesVersion = required(options, "--rules-version");

  const reportBytes = await readInput(reportPath, "レポート");
  const plan = await readJson(planPath, "入力計画");
  if (!isJsonObject(plan)) {
    fail("入力計画の JSON にはオブジェクトを指定してください");
  }
  prepareProjectPlan(plan);

  const snapshot = await createReportSnapshot({
    reportBytes,
    mimeType: optional(options, "--mime-type", "text/html; charset=utf-8"),
    generatedAt,
    timeZone,
    statusDate,
    period: { start: periodStart, end: periodEnd },
    project: {
      id: projectId,
      revision,
      baselineId: baseline === "none" ? null : baseline,
    },
    versions: { template: templateVersion, calculationRules: rulesVersion },
    inputSnapshot: plan,
  });

  await writeNewFileAtomically(
    outputPath,
    new TextEncoder().encode(serializeReportSnapshot(snapshot)),
    "snapshot",
  );
  console.log(`スナップショットを保存しました: ${outputPath}`);
}

async function verify(path: string): Promise<Awaited<ReturnType<typeof verifyReportSnapshot>>> {
  const value = await readJson(path, "スナップショット");
  const snapshot = await verifyReportSnapshot(value);
  console.log(`スナップショットは正常です（SHA-256: ${snapshot.integrity.digest}）`);
  return snapshot;
}

async function restore(options: Map<string, OptionValue>): Promise<void> {
  const inputPath = required(options, "--in");
  const outputPath = required(options, "--out");
  const snapshot = await verify(inputPath);
  const reportBytes = await getReportBytes(snapshot);
  await writeNewFileAtomically(outputPath, reportBytes, "report");
  console.log(`元のレポートバイトを復元しました: ${outputPath}`);
}

async function writeNewFileAtomically(
  outputPath: string,
  bytes: Uint8Array,
  kind: "snapshot" | "report",
): Promise<void> {
  const targetPath = resolve(outputPath);
  const isSnapshot = kind === "snapshot";
  const contentLabel = isSnapshot ? "スナップショット" : "レポート";
  const destinationLabel = isSnapshot ? "スナップショット保存先" : "復元先";
  const successVerb = isSnapshot ? "保存" : "復元";
  const temporaryPath = join(
    dirname(targetPath),
    `.${basename(targetPath)}.${randomUUID()}.tmp`,
  );
  let temporaryCreated = false;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let committed = false;
  let stage = "一時ファイルの作成";
  let failure: unknown;
  let cleanupFailure: unknown;

  try {
    handle = await open(temporaryPath, "wx", 0o600);
    temporaryCreated = true;
    stage = `${contentLabel}の書き込み`;
    await handle.writeFile(bytes);
    stage = "一時ファイルの同期";
    await handle.sync();
    stage = "一時ファイルのクローズ";
    await handle.close();
    handle = undefined;

    stage = "上書きしない原子的な公開";
    await link(temporaryPath, targetPath);
    committed = true;
  } catch (error) {
    failure = error;
  }

  if (handle) {
    try {
      await handle.close();
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (temporaryCreated) {
    try {
      await unlink(temporaryPath);
    } catch (error) {
      cleanupFailure ??= error;
    }
  }

  if (committed && cleanupFailure) {
    fail(`${contentLabel}は新しい保存先へ${successVerb}されましたが、一時ファイルを削除できません (${temporaryPath}): ${fileError(cleanupFailure)}`);
  }
  if (failure && cleanupFailure) {
    fail(`${contentLabel}を安全に${successVerb}できません (${targetPath}): ${fileError(failure)}。作成済み一時ファイルの後処理にも失敗しました: ${fileError(cleanupFailure)}`);
  }
  if (failure) {
    if (isAlreadyExists(failure)) {
      fail(`${destinationLabel}または同じファイルへの別名が既に存在します。上書きしません: ${targetPath}`);
    }
    if (stage === "上書きしない原子的な公開" && isUnsupportedHardLink(failure)) {
      fail(`この保存先では安全なハードリンク作成を利用できないため、${contentLabel}を${successVerb}しません (${targetPath}): ${fileError(failure)}`);
    }
    fail(`${stage}に失敗したため、${contentLabel}を安全に${successVerb}できません (${targetPath}): ${fileError(failure)}`);
  }
  if (cleanupFailure) {
    fail(`${contentLabel}を保存先へ公開せず中止しましたが、一時ファイルの後処理に失敗しました (${temporaryPath}): ${fileError(cleanupFailure)}`);
  }
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

function isUnsupportedHardLink(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return ["EPERM", "EACCES", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"].includes(String(error.code));
}

function fileError(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    switch (error.code) {
      case "ENOENT": return "ファイルまたはディレクトリが見つかりません";
      case "EACCES":
      case "EPERM": return "アクセス権がありません";
      case "EISDIR": return "ファイルではなくディレクトリが指定されています";
      case "ENOTDIR": return "パス上の要素がディレクトリではありません";
      case "ENOSPC": return "保存先の空き容量が不足しています";
    }
  }
  return error instanceof Error ? error.message : String(error);
}

async function main(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (!command || command === "--help" || command === "-h") {
    if (rest.length > 0) fail("ヘルプは単独で指定してください");
    console.log(HELP);
    return;
  }

  if (command === "create") {
    const options = parseOptions(rest, [
      "--report", "--plan", "--out", "--generated-at", "--time-zone", "--status-date",
      "--period-start", "--period-end", "--project-id", "--revision", "--baseline-id",
      "--template-version", "--rules-version", "--mime-type",
    ]);
    await create(options);
    return;
  }

  if (command === "verify") {
    const options = parseOptions(rest, ["--in"]);
    await verify(required(options, "--in"));
    return;
  }

  if (command === "restore") {
    const options = parseOptions(rest, ["--in", "--out"]);
    await restore(options);
    return;
  }

  fail(`コマンドが不明です: ${command}\n${HELP}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`エラー: ${message}`);
    process.exitCode = 1;
  });
}
