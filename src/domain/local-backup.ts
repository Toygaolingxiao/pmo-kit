/**
 * オフラインバックアップ包の形式・JSON 保真性・参照・偶発的な破損を検証する純粋な領域コア。
 * ハッシュは改ざん防止を保証せず、このコアは完全なバックアップ機能、リポジトリ、
 * トランザクション、上書き、復元書き込みを実装しない。
 */

export const LOCAL_BACKUP_FORMAT = "pmo-kit-local-backup";
export const LOCAL_BACKUP_VERSION = 1;

export type BackupJsonValue =
  | null
  | boolean
  | number
  | string
  | BackupJsonValue[]
  | { [key: string]: BackupJsonValue };

export type LocalBackupProject = {
  id: string;
  plan: BackupJsonValue;
};

export type LocalBackupRecord = {
  id: string;
  projectId: string;
  data: BackupJsonValue;
};

export type LocalBackupReportSnapshot = LocalBackupRecord & {
  baselineId?: string | null;
};

export type LocalBackupEvent = LocalBackupRecord & {
  baselineId?: string | null;
  reportSnapshotId?: string | null;
  previousEventId?: string | null;
};

export type LocalBackupInput = {
  generatedAt: string;
  productVersion: string;
  projects: LocalBackupProject[];
  reportSnapshots?: LocalBackupReportSnapshot[];
  baselines?: LocalBackupRecord[];
  events?: LocalBackupEvent[];
};

export type LocalBackup = {
  format: typeof LOCAL_BACKUP_FORMAT;
  formatVersion: typeof LOCAL_BACKUP_VERSION;
  generatedAt: string;
  productVersion: string;
  projects: LocalBackupProject[];
  reportSnapshots?: LocalBackupReportSnapshot[];
  baselines?: LocalBackupRecord[];
  events?: LocalBackupEvent[];
  integrity: {
    algorithm: "SHA-256";
    digest: string;
  };
};

type JsonRecord = Record<string, unknown>;

function fail(path: string, reason: string): never {
  throw new Error(`ローカルバックアップの ${path} が不正です: ${reason}`);
}

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function requireRecord(
  value: unknown,
  path: string,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): JsonRecord {
  if (!isRecord(value)) fail(path, "オブジェクトを指定してください");
  const actualKeys = Reflect.ownKeys(value);
  const allowedKeys = new Set([...requiredKeys, ...optionalKeys]);
  if (actualKeys.some((key) => typeof key !== "string" || !allowedKeys.has(key))
    || requiredKeys.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    fail(path, "未知の項目または必須項目の欠落があります");
  }
  for (const key of actualKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      fail(`${path}.${String(key)}`, "通常の JSON プロパティを指定してください");
    }
  }
  return value;
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    fail(path, "空白でない前後に余分な空白のない文字列を指定してください");
  }
  return value;
}

function validateGeneratedAt(value: unknown): string {
  const generatedAt = requireString(value, "generatedAt");
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(generatedAt);
  if (!match) fail("generatedAt", "タイムゾーン付きの日時を指定してください");
  const date = new Date(`${match[1]}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== match[1]) {
    fail("generatedAt", "実在する日付を指定してください");
  }
  if (match[2] === "-00:00") fail("generatedAt", "確定した UTC オフセットを指定してください");
  if (match[2] !== "Z") {
    const [hours, minutes] = match[2].slice(1).split(":").map(Number);
    if (hours > 14 || minutes > 59 || hours === 14 && minutes !== 0) {
      fail("generatedAt", "有効な UTC オフセットを指定してください");
    }
  }
  return generatedAt;
}

function cloneJson(value: unknown, path: string, ancestors = new Set<object>()): BackupJsonValue {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      fail(path, "JSON 往復で値が変わらない有限の数値を指定してください");
    }
    return value;
  }
  if (typeof value !== "object") fail(path, "JSON で損失なく表現できる値を指定してください");
  if (ancestors.has(value)) fail(path, "循環参照は使用できません");
  ancestors.add(value);

  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) fail(path, "通常の配列を指定してください");
    const keys = Reflect.ownKeys(value);
    if (keys.length !== value.length + 1
      || keys.some((key) => key !== "length"
        && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) {
      fail(path, "欠落値や追加プロパティのない配列を指定してください");
    }
    const copy = Array.from({ length: value.length }, (_, index) => {
      if (!Object.prototype.hasOwnProperty.call(value, index)) fail(`${path}[${index}]`, "欠落値は使用できません");
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
        fail(`${path}[${index}]`, "通常の JSON 値を指定してください");
      }
      return cloneJson(descriptor.value, `${path}[${index}]`, ancestors);
    });
    ancestors.delete(value);
    return copy;
  }

  if (!isRecord(value)) fail(path, "通常の JSON オブジェクトを指定してください");
  const copy: { [key: string]: BackupJsonValue } = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fail(path, "シンボルキーは使用できません");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      fail(`${path}.${key}`, "通常の JSON プロパティを指定してください");
    }
    Object.defineProperty(copy, key, {
      value: cloneJson(descriptor.value, `${path}.${key}`, ancestors),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  ancestors.delete(value);
  return copy;
}

function copyProject(value: unknown, index: number): LocalBackupProject {
  const path = `projects[${index}]`;
  const item = requireRecord(value, path, ["id", "plan"]);
  return {
    id: requireString(item.id, `${path}.id`),
    plan: cloneJson(item.plan, `${path}.plan`),
  };
}

function copyRecord(
  value: unknown,
  collection: "reportSnapshots" | "baselines" | "events",
  index: number,
): LocalBackupRecord | LocalBackupReportSnapshot | LocalBackupEvent {
  const path = `${collection}[${index}]`;
  const optionalKeys = collection === "reportSnapshots"
    ? ["baselineId"]
    : collection === "events"
      ? ["baselineId", "reportSnapshotId", "previousEventId"]
      : [];
  const item = requireRecord(value, path, ["id", "projectId", "data"], optionalKeys);
  const copied: LocalBackupRecord = {
    id: requireString(item.id, `${path}.id`),
    projectId: requireString(item.projectId, `${path}.projectId`),
    data: cloneJson(item.data, `${path}.data`),
  };
  for (const key of optionalKeys) {
    if (Object.prototype.hasOwnProperty.call(item, key)) {
      const reference = item[key];
      if (reference !== null) requireString(reference, `${path}.${key}`);
      Object.defineProperty(copied, key, {
        value: reference,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  return copied;
}

function copyRecordArray(
  value: unknown,
  collection: "reportSnapshots" | "baselines" | "events",
): Array<LocalBackupRecord | LocalBackupReportSnapshot | LocalBackupEvent> {
  return readArray(value, collection).map((item, index) => copyRecord(item, collection, index));
}

function copyProjectArray(value: unknown): LocalBackupProject[] {
  return readArray(value, "projects").map(copyProject);
}

function readArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    fail(path, "通常の配列を指定してください");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1
    || keys.some((key) => key !== "length"
      && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) {
    fail(path, "欠落値や追加プロパティのない配列を指定してください");
  }
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
      fail(`${path}[${index}]`, "通常の JSON 値を指定してください");
    }
    return descriptor.value;
  });
}

function assertUniqueIds<T extends { id: string }>(items: readonly T[], path: string): Set<string> {
  const ids = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (ids.has(item.id)) fail(`${path}[${index}].id`, `重複した ID です: ${item.id}`);
    ids.add(item.id);
  }
  return ids;
}

function requireKnownReference(
  reference: string | null | undefined,
  ids: ReadonlySet<string>,
  path: string,
): void {
  if (reference !== undefined && reference !== null && !ids.has(reference)) {
    fail(path, `参照先が見つかりません: ${reference}`);
  }
}

function validateReferences(
  projects: LocalBackupProject[],
  reportSnapshots: LocalBackupReportSnapshot[] | undefined,
  baselines: LocalBackupRecord[] | undefined,
  events: LocalBackupEvent[] | undefined,
): void {
  const projectIds = assertUniqueIds(projects, "projects");
  const reportSnapshotIds = assertUniqueIds(reportSnapshots ?? [], "reportSnapshots");
  const baselineIds = assertUniqueIds(baselines ?? [], "baselines");
  const eventIds = assertUniqueIds(events ?? [], "events");
  const baselineById = new Map((baselines ?? []).map((baseline) => [baseline.id, baseline]));
  const reportSnapshotById = new Map((reportSnapshots ?? []).map((snapshot) => [snapshot.id, snapshot]));

  for (const [index, item] of (reportSnapshots ?? []).entries()) {
    requireKnownReference(item.projectId, projectIds, `reportSnapshots[${index}].projectId`);
    requireKnownReference(item.baselineId, baselineIds, `reportSnapshots[${index}].baselineId`);
    if (item.baselineId && baselineById.get(item.baselineId)?.projectId !== item.projectId) {
      fail(`reportSnapshots[${index}].baselineId`, "同じプロジェクトの基線を指定してください");
    }
  }
  for (const [index, item] of (baselines ?? []).entries()) {
    requireKnownReference(item.projectId, projectIds, `baselines[${index}].projectId`);
  }
  const eventById = new Map((events ?? []).map((event) => [event.id, event]));
  for (const [index, item] of (events ?? []).entries()) {
    const path = `events[${index}]`;
    requireKnownReference(item.projectId, projectIds, `${path}.projectId`);
    requireKnownReference(item.baselineId, baselineIds, `${path}.baselineId`);
    requireKnownReference(item.reportSnapshotId, reportSnapshotIds, `${path}.reportSnapshotId`);
    requireKnownReference(item.previousEventId, eventIds, `${path}.previousEventId`);
    if (item.baselineId && baselineById.get(item.baselineId)?.projectId !== item.projectId) {
      fail(`${path}.baselineId`, "同じプロジェクトの基線を指定してください");
    }
    if (item.reportSnapshotId && reportSnapshotById.get(item.reportSnapshotId)?.projectId !== item.projectId) {
      fail(`${path}.reportSnapshotId`, "同じプロジェクトのレポートを指定してください");
    }
    if (item.previousEventId) {
      const previous = eventById.get(item.previousEventId);
      if (previous?.projectId !== item.projectId) {
        fail(`${path}.previousEventId`, "同じプロジェクトのイベントを指定してください");
      }
      if (previous.id === item.id) fail(`${path}.previousEventId`, "自分自身は参照できません");
    }
  }

  const visited = new Set<string>();
  for (const event of events ?? []) {
    let current: LocalBackupEvent | undefined = event;
    const chain = new Set<string>();
    while (current?.previousEventId) {
      if (chain.has(current.id)) fail("events.previousEventId", "イベント履歴に循環参照があります");
      if (visited.has(current.id)) break;
      chain.add(current.id);
      current = eventById.get(current.previousEventId);
    }
    for (const id of chain) visited.add(id);
  }
}

function copyPayload(
  value: unknown,
  includeIntegrity: boolean,
): Omit<LocalBackup, "integrity"> | LocalBackup {
  const requiredKeys = ["format", "formatVersion", "generatedAt", "productVersion", "projects"];
  const optionalKeys = ["reportSnapshots", "baselines", "events"];
  const allowed = includeIntegrity ? [...optionalKeys, "integrity"] : optionalKeys;
  const item = requireRecord(value, "backup", requiredKeys, allowed);
  if (item.format !== LOCAL_BACKUP_FORMAT) fail("format", "未対応の形式です");
  if (typeof item.formatVersion !== "number" || !Number.isInteger(item.formatVersion)) {
    fail("formatVersion", "整数を指定してください");
  }
  if (item.formatVersion > LOCAL_BACKUP_VERSION) {
    fail("formatVersion", `未来の形式バージョンには対応していません: ${item.formatVersion}`);
  }
  if (item.formatVersion < LOCAL_BACKUP_VERSION) {
    fail("formatVersion", `未対応の形式バージョンです: ${item.formatVersion}`);
  }

  const projects = copyProjectArray(item.projects);
  const reportSnapshots = Object.prototype.hasOwnProperty.call(item, "reportSnapshots")
    ? copyRecordArray(item.reportSnapshots, "reportSnapshots") as LocalBackupReportSnapshot[]
    : undefined;
  const baselines = Object.prototype.hasOwnProperty.call(item, "baselines")
    ? copyRecordArray(item.baselines, "baselines") as LocalBackupRecord[]
    : undefined;
  const events = Object.prototype.hasOwnProperty.call(item, "events")
    ? copyRecordArray(item.events, "events") as LocalBackupEvent[]
    : undefined;

  validateReferences(projects, reportSnapshots, baselines, events);

  const payload: Omit<LocalBackup, "integrity"> = {
    format: LOCAL_BACKUP_FORMAT,
    formatVersion: LOCAL_BACKUP_VERSION,
    generatedAt: validateGeneratedAt(item.generatedAt),
    productVersion: requireString(item.productVersion, "productVersion"),
    projects,
  };
  if (reportSnapshots !== undefined) payload.reportSnapshots = reportSnapshots;
  if (baselines !== undefined) payload.baselines = baselines;
  if (events !== undefined) payload.events = events;
  if (includeIntegrity) {
    const integrity = requireRecord(item.integrity, "integrity", ["algorithm", "digest"]);
    if (integrity.algorithm !== "SHA-256") fail("integrity.algorithm", "SHA-256 を指定してください");
    if (typeof integrity.digest !== "string" || !/^[0-9a-f]{64}$/.test(integrity.digest)) {
      fail("integrity.digest", "小文字 16 進数 64 桁を指定してください");
    }
    return { ...payload, integrity: { algorithm: "SHA-256", digest: integrity.digest } };
  }
  return payload;
}

function canonicalJson(value: BackupJsonValue | Omit<LocalBackup, "integrity">): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function digest(payload: Omit<LocalBackup, "integrity">): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("ローカルバックアップの SHA-256 計算に Web Crypto を利用できません");
  }
  const bytes = new TextEncoder().encode(canonicalJson(payload));
  return hex(await globalThis.crypto.subtle.digest("SHA-256", bytes));
}

/**
 * 入力を JSON 往復可能な独立コピーにし、SHA-256 摘要付きの包を作成する。
 * 摘要は偶発的な破損検出用であり、真正性や改ざん防止を保証しない。
 */
export async function createLocalBackup(input: LocalBackupInput): Promise<LocalBackup> {
  const source = requireRecord(input, "input", [
    "generatedAt",
    "productVersion",
    "projects",
  ], ["reportSnapshots", "baselines", "events"]);
  const raw: JsonRecord = {
    format: LOCAL_BACKUP_FORMAT,
    formatVersion: LOCAL_BACKUP_VERSION,
    generatedAt: source.generatedAt,
    productVersion: source.productVersion,
    projects: source.projects,
  };
  for (const key of ["reportSnapshots", "baselines", "events"]) {
    if (Object.prototype.hasOwnProperty.call(source, key)) raw[key] = source[key];
  }
  const payload = copyPayload(raw, false) as Omit<LocalBackup, "integrity">;
  return {
    ...payload,
    integrity: { algorithm: "SHA-256", digest: await digest(payload) },
  };
}

/**
 * 形式・参照・摘要を検証し、呼び出し元の入力と共有しない深いコピーを返す。
 */
export async function verifyLocalBackup(value: unknown): Promise<LocalBackup> {
  const copied = copyPayload(value, true) as LocalBackup;
  const { integrity, ...payload } = copied;
  if (await digest(payload) !== integrity.digest) {
    fail("integrity.digest", "SHA-256 と一致しません");
  }
  return copied;
}

/**
 * 検証済み包だけを JSON 文字列化する。書き込みや復元は行わない。
 */
export async function serializeLocalBackup(value: unknown): Promise<string> {
  return JSON.stringify(await verifyLocalBackup(value));
}
