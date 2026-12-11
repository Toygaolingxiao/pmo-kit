export { serializePreparedProjectPlan } from "./prepared-plan-json.ts";

export const REPORT_SNAPSHOT_FORMAT = "pmo-kit-report-snapshot";
export const REPORT_SNAPSHOT_VERSION = 1;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type ReportSnapshotInput = {
  reportBytes: Uint8Array;
  mimeType: string;
  generatedAt: string;
  timeZone: string;
  statusDate: string;
  period: { start: string; end: string };
  project: { id: string; revision: string; baselineId: string | null };
  versions: { template: string; calculationRules: string };
  inputSnapshot: JsonValue;
};

export type ReportSnapshot = {
  format: typeof REPORT_SNAPSHOT_FORMAT;
  formatVersion: typeof REPORT_SNAPSHOT_VERSION;
  report: {
    bytesBase64: string;
    mimeType: string;
    encoding: "utf-8";
  };
  generatedAt: string;
  timeZone: string;
  statusDate: string;
  period: { start: string; end: string };
  project: { id: string; revision: string; baselineId: string | null };
  versions: { template: string; calculationRules: string };
  inputSnapshot: JsonValue;
  integrity: { algorithm: "SHA-256"; digest: string };
};

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const TOKEN = "[!#$%&'*+\\-.^_`|~0-9A-Za-z]+";
const MIME_TYPE = new RegExp(`^${TOKEN}\\/${TOKEN}(?: *; *${TOKEN} *= *(?:${TOKEN}|"(?:[^"\\\\\\x00-\\x1f\\x7f]|\\\\.)*"))*$`);
const MIME_PARAMETER = new RegExp(`; *(${TOKEN}) *= *(?:(${TOKEN})|"((?:[^"\\\\\\x00-\\x1f\\x7f]|\\\\.)*)")`, "g");
const MAX_MIME_TYPE_LENGTH = 256;
const MAX_MIME_TYPE_SPACES = 8;
const DATE_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/;

function fail(path: string, reason: string): never {
  throw new Error(`レポートスナップショットの ${path} が不正です: ${reason}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function requireRecord(value: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) fail(path, "オブジェクトを指定してください");
  const actual = Reflect.ownKeys(value);
  if (actual.some((key) => typeof key !== "string") || actual.length !== keys.length
    || keys.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    fail(path, "項目の欠落または未対応の項目があります");
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) fail(`${path}.${key}`, "通常の値を指定してください");
  }
  return value;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) fail(path, "空でない文字列を指定してください");
  return value;
}

function validDate(value: unknown, path: string): string {
  const date = requireString(value, path);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(path, "YYYY-MM-DD 形式で指定してください");
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    fail(path, "実在する日付を指定してください");
  }
  return date;
}

function validateGeneratedAt(value: unknown): string {
  const generatedAt = requireString(value, "generatedAt");
  const match = DATE_TIME_PATTERN.exec(generatedAt);
  if (!match || !validDate(match[1], "generatedAt")) {
    fail("generatedAt", "タイムゾーン付きの有効な日時を指定してください");
  }
  if (match[2].startsWith("+") || match[2].startsWith("-")) {
    const [hours, minutes] = match[2].slice(1).split(":").map(Number);
    if (hours > 14 || minutes > 59 || hours === 14 && minutes !== 0) {
      fail("generatedAt", "有効な UTC オフセットを指定してください");
    }
    if (match[2] === "-00:00") fail("generatedAt", "確定した UTC オフセットを指定してください");
  }
  if (!Number.isFinite(Date.parse(generatedAt))) fail("generatedAt", "有効な日時を指定してください");
  return generatedAt;
}

function validateTimeZone(value: unknown): string {
  const timeZone = requireString(value, "timeZone");
  const normalized = timeZone.toLowerCase();
  const fixedAliases = new Set([
    "utc", "gmt", "ut", "uct", "universal", "zulu", "greenwich",
    "etc/utc", "etc/gmt", "etc/uct", "etc/universal", "etc/zulu", "etc/greenwich", "etc/gmt0",
    "gmt0", "gmt+0", "gmt-0", "utc+0", "utc-0",
  ]);
  if (fixedAliases.has(normalized)
    || /^(?:[+-]\d{1,2}(?::?\d{2})?|(?:utc|gmt)[+-]\d{1,2}(?::?\d{2})?|etc\/(?:gmt|utc)(?:[+-]\d{1,2})?)$/i.test(timeZone)) {
    fail("timeZone", "固定オフセットではなく IANA 地域タイムゾーンを指定してください");
  }
  try {
    new Intl.DateTimeFormat("ja-JP", { timeZone }).format(0);
  } catch {
    fail("timeZone", "有効な IANA タイムゾーンを指定してください");
  }
  return timeZone;
}

function validateMimeType(value: unknown): string {
  const mimeType = requireString(value, "report.mimeType");
  const spaces = mimeType.match(/ /g)?.length ?? 0;
  if (mimeType.length > MAX_MIME_TYPE_LENGTH || spaces > MAX_MIME_TYPE_SPACES
    || !/^[\x20-\x7e]+$/.test(mimeType) || mimeType.startsWith(" ") || mimeType.endsWith(" ")
    || / {2}/.test(mimeType) || !MIME_TYPE.test(mimeType)) {
    fail("report.mimeType", "空白を制限内にした有効な MIME タイプを指定してください");
  }
  MIME_PARAMETER.lastIndex = 0;
  let match: RegExpExecArray | null;
  let charset: string | null = null;
  while ((match = MIME_PARAMETER.exec(mimeType)) !== null) {
    if (match[1].toLowerCase() !== "charset") continue;
    const value = (match[2] ?? match[3]?.replace(/\\(.)/g, "$1") ?? "").toLowerCase();
    if (value !== "utf-8" || charset !== null && charset !== value) {
      fail("report.mimeType", "charset は UTF-8 と一致させてください");
    }
    charset = value;
  }
  return mimeType;
}

function cloneJsonValue(value: unknown, path: string, ancestors = new Set<object>()): JsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) fail(path, "JSON で同じ値を保持できる数値を指定してください");
    return value;
  }
  if (Array.isArray(value)) {
    if (ancestors.has(value)) fail(path, "循環参照は使用できません");
    ancestors.add(value);
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.length !== value.length + 1 || ownKeys.some((key) =>
      key !== "length" && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) {
      fail(path, "欠落値や追加プロパティのない配列を指定してください");
    }
    const cloned = Array.from({ length: value.length }, (_, index) => {
      if (!Object.prototype.hasOwnProperty.call(value, index)) fail(`${path}[${index}]`, "欠落値は使用できません");
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor)) fail(`${path}[${index}]`, "通常の値を指定してください");
      return cloneJsonValue(descriptor.value, `${path}[${index}]`, ancestors);
    });
    ancestors.delete(value);
    return cloned;
  }
  if (!isRecord(value)) fail(path, "JSON で損失なく表現できる値を指定してください");
  if (ancestors.has(value)) fail(path, "循環参照は使用できません");
  ancestors.add(value);
  const cloned: { [key: string]: JsonValue } = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fail(path, "シンボルキーは使用できません");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      fail(`${path}.${key}`, "通常の列挙可能な値を指定してください");
    }
    Object.defineProperty(cloned, key, {
      value: cloneJsonValue(descriptor.value, `${path}.${key}`, ancestors),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  ancestors.delete(value);
  return cloned;
}

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function encodeBase64(bytes: Uint8Array): string {
  let encoded = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const hasSecond = index + 1 < bytes.length;
    const hasThird = index + 2 < bytes.length;
    const second = hasSecond ? bytes[index + 1] : 0;
    const third = hasThird ? bytes[index + 2] : 0;
    encoded += BASE64[first >> 2];
    encoded += BASE64[(first & 3) << 4 | second >> 4];
    encoded += hasSecond ? BASE64[(second & 15) << 2 | third >> 6] : "=";
    encoded += hasThird ? BASE64[third & 63] : "=";
  }
  return encoded;
}

function decodeBase64(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    fail("report.bytesBase64", "破損していない Base64 データを指定してください");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const output = new Uint8Array(value.length / 4 * 3 - padding);
  let outputIndex = 0;
  for (let index = 0; index < value.length; index += 4) {
    const first = BASE64.indexOf(value[index]);
    const second = BASE64.indexOf(value[index + 1]);
    const third = value[index + 2] === "=" ? 0 : BASE64.indexOf(value[index + 2]);
    const fourth = value[index + 3] === "=" ? 0 : BASE64.indexOf(value[index + 3]);
    const combined = first << 18 | second << 12 | third << 6 | fourth;
    if (outputIndex < output.length) output[outputIndex++] = combined >> 16 & 255;
    if (outputIndex < output.length) output[outputIndex++] = combined >> 8 & 255;
    if (outputIndex < output.length) output[outputIndex++] = combined & 255;
  }
  if (encodeBase64(output) !== value) fail("report.bytesBase64", "正規の Base64 データを指定してください");
  return output;
}

function validateUtf8(bytes: Uint8Array): void {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    fail("report.bytesBase64", "レポートの UTF-8 データが破損しています");
  }
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto SHA-256 を利用できません");
  return subtle;
}

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(cloneJsonValue(value, "snapshot")));
  const hash = new Uint8Array(await getSubtleCrypto().digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validateBody(value: unknown): Omit<ReportSnapshot, "integrity"> {
  const body = requireRecord(value, "snapshot", [
    "format", "formatVersion", "report", "generatedAt", "timeZone", "statusDate", "period", "project", "versions", "inputSnapshot",
  ]);
  if (body.format !== REPORT_SNAPSHOT_FORMAT) fail("format", "未対応の形式です");
  if (typeof body.formatVersion !== "number" || !Number.isInteger(body.formatVersion)) fail("formatVersion", "整数を指定してください");
  if (body.formatVersion > REPORT_SNAPSHOT_VERSION) fail("formatVersion", "未来の形式バージョンには対応していません");
  if (body.formatVersion !== REPORT_SNAPSHOT_VERSION) fail("formatVersion", "未対応の形式バージョンです");

  const report = requireRecord(body.report, "report", ["bytesBase64", "mimeType", "encoding"]);
  if (report.encoding !== "utf-8") fail("report.encoding", "utf-8 のみ対応しています");
  const bytesBase64 = report.bytesBase64;
  const reportBytes = decodeBase64(bytesBase64);
  validateUtf8(reportBytes);

  const period = requireRecord(body.period, "period", ["start", "end"]);
  const start = validDate(period.start, "period.start");
  const end = validDate(period.end, "period.end");
  if (start > end) fail("period", "終了日は開始日以降を指定してください");

  const project = requireRecord(body.project, "project", ["id", "revision", "baselineId"]);
  const versions = requireRecord(body.versions, "versions", ["template", "calculationRules"]);
  const baselineId = project.baselineId === null ? null : requireString(project.baselineId, "project.baselineId");

  return {
    format: REPORT_SNAPSHOT_FORMAT,
    formatVersion: REPORT_SNAPSHOT_VERSION,
    report: { bytesBase64: requireString(bytesBase64, "report.bytesBase64"), mimeType: validateMimeType(report.mimeType), encoding: "utf-8" },
    generatedAt: validateGeneratedAt(body.generatedAt),
    timeZone: validateTimeZone(body.timeZone),
    statusDate: validDate(body.statusDate, "statusDate"),
    period: { start, end },
    project: {
      id: requireString(project.id, "project.id"),
      revision: requireString(project.revision, "project.revision"),
      baselineId,
    },
    versions: {
      template: requireString(versions.template, "versions.template"),
      calculationRules: requireString(versions.calculationRules, "versions.calculationRules"),
    },
    inputSnapshot: cloneJsonValue(body.inputSnapshot, "inputSnapshot"),
  };
}

/**
 * SHA-256 は意図しない破損の検出に使い、発行者の認証や攻撃者への耐性は保証しません。
 */
export async function createReportSnapshot(input: ReportSnapshotInput): Promise<ReportSnapshot> {
  if (!input || typeof input !== "object") fail("input", "スナップショット入力オブジェクトを指定してください");
  if (!(input.reportBytes instanceof Uint8Array)) fail("reportBytes", "UTF-8 の Uint8Array を指定してください");
  const bytes = new Uint8Array(input.reportBytes);
  validateUtf8(bytes);
  const body = validateBody({
    format: REPORT_SNAPSHOT_FORMAT,
    formatVersion: REPORT_SNAPSHOT_VERSION,
    report: { bytesBase64: encodeBase64(bytes), mimeType: input.mimeType, encoding: "utf-8" },
    generatedAt: input.generatedAt,
    timeZone: input.timeZone,
    statusDate: input.statusDate,
    period: input.period,
    project: input.project,
    versions: input.versions,
    inputSnapshot: input.inputSnapshot,
  });
  return { ...body, integrity: { algorithm: "SHA-256", digest: await digest(body) } };
}

/**
 * 構造、対応バージョン、UTF-8 出力、入力 JSON の保持性と SHA-256 を検証します。
 */
export async function verifyReportSnapshot(value: unknown): Promise<ReportSnapshot> {
  const snapshot = requireRecord(value, "snapshot", [
    "format", "formatVersion", "report", "generatedAt", "timeZone", "statusDate", "period", "project", "versions", "inputSnapshot", "integrity",
  ]);
  const body = validateBody({
    format: snapshot.format,
    formatVersion: snapshot.formatVersion,
    report: snapshot.report,
    generatedAt: snapshot.generatedAt,
    timeZone: snapshot.timeZone,
    statusDate: snapshot.statusDate,
    period: snapshot.period,
    project: snapshot.project,
    versions: snapshot.versions,
    inputSnapshot: snapshot.inputSnapshot,
  });
  const integrity = requireRecord(snapshot.integrity, "integrity", ["algorithm", "digest"]);
  if (integrity.algorithm !== "SHA-256") fail("integrity.algorithm", "SHA-256 のみ対応しています");
  if (typeof integrity.digest !== "string" || !/^[0-9a-f]{64}$/.test(integrity.digest)) {
    fail("integrity.digest", "64 桁の小文字 16 進数を指定してください");
  }
  const expected = await digest(body);
  if (integrity.digest !== expected) fail("integrity.digest", "内容の SHA-256 と一致しません");
  return { ...body, integrity: { algorithm: "SHA-256", digest: integrity.digest } };
}

/** 検証済みスナップショットに保存されたレポートの元バイトを返します。 */
export async function getReportBytes(snapshot: unknown): Promise<Uint8Array> {
  const verified = await verifyReportSnapshot(snapshot);
  return decodeBase64(verified.report.bytesBase64);
}

/** オブジェクトキーを安定順序にした JSON 文字列を返します。 */
export function serializeReportSnapshot(snapshot: ReportSnapshot): string {
  return canonicalJson(cloneJsonValue(snapshot, "snapshot"));
}
