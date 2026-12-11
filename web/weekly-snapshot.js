/**
 * 週次ダイアログに表示中の Markdown 原文を、レポートスナップショットとして追加保存します。
 * 修訂は schemaVersion と変更履歴の件数であり、トランザクション番号ではありません。
 * 入力は正規化後の計画 JSON です。保存は追記のみで、同じ ID は上書きしません。
 */

import { latestBaseline } from "./js/schedule.js";
import { createReportSnapshot, getReportBytes, verifyReportSnapshot } from "./js/domain/report-snapshot.js";
import { createReportSnapshotRepository } from "./report-snapshot-repository.js";
import { openReportSnapshotIdb } from "./report-snapshot-idb.js";

export const WEEKLY_SNAPSHOT_DATABASE = "pmo-kit-report-snapshots";
const TEMPLATE_VERSION = "weekly-markdown-v1";
const RULE_VERSION = "traceable-control-v1";
const MIME_TYPE = "text/markdown; charset=utf-8";

export function weeklyProjectId(plan) {
  const code = plan?.meta?.projectCode;
  const name = plan?.meta?.projectName;
  if (typeof code === "string" && code.trim()) return code.trim();
  if (typeof name === "string" && name.trim()) return name.trim();
  return "";
}

function revisionLabel(plan) {
  const schema = plan?.schemaVersion ?? "unversioned";
  const changes = Array.isArray(plan?.changeLog) ? plan.changeLog.length : 0;
  return `${schema}:${changes}`;
}

function preparedPlan(plan) {
  let json;
  try {
    json = JSON.stringify(plan);
  } catch (error) {
    throw new Error("週次報告の入力計画を JSON にできません。", { cause: error });
  }
  if (typeof json !== "string") throw new Error("週次報告の入力計画を JSON にできません。");
  return JSON.parse(json);
}

/**
 * 表示中の本文と、その本文を作った報告文脈からスナップショット入力を作ります。
 * id を省略すると新しい ID を割り当てます。
 */
export function weeklySnapshotRequest({ markdown, context, plan, id } = {}) {
  if (typeof markdown !== "string" || markdown.length === 0) {
    throw new Error("保存する週次報告がありません。");
  }
  if (!context || typeof context !== "object") {
    throw new Error("週次報告の状態日と報告期間がありません。");
  }
  const projectId = weeklyProjectId(plan);
  if (!projectId) throw new Error("プロジェクトコードまたはプロジェクト名が必要です。");
  const baseline = latestBaseline(plan);
  const baselineId = typeof baseline?.id === "string" && baseline.id.trim() ? baseline.id : null;
  const snapshotId = id ?? `weekly-${crypto.randomUUID()}`;
  return {
    id: snapshotId,
    projectId,
    input: {
      reportBytes: new TextEncoder().encode(markdown),
      mimeType: MIME_TYPE,
      generatedAt: context.generatedAt,
      timeZone: context.timeZone,
      statusDate: context.statusDate,
      period: { start: context.periodStart, end: context.periodEnd },
      project: { id: projectId, revision: revisionLabel(plan), baselineId },
      versions: { template: TEMPLATE_VERSION, calculationRules: RULE_VERSION },
      inputSnapshot: { kind: "prepared-plan", plan: preparedPlan(plan) },
    },
  };
}

export async function appendWeeklySnapshot({ repository, markdown, context, plan, id } = {}) {
  if (!repository || typeof repository.append !== "function") {
    throw new Error("レポートスナップショットの保存先を指定してください。");
  }
  const request = weeklySnapshotRequest({ markdown, context, plan, id });
  const snapshot = await createReportSnapshot(request.input);
  return repository.append({ id: request.id, projectId: request.projectId, snapshot });
}

async function withRepository(work) {
  if (!globalThis.indexedDB || typeof globalThis.indexedDB.open !== "function") {
    throw new Error("このブラウザでは IndexedDB を利用できないため、スナップショットを保存できません。");
  }
  const database = await openReportSnapshotIdb({
    indexedDB: globalThis.indexedDB,
    databaseName: WEEKLY_SNAPSHOT_DATABASE,
  });
  try {
    const repository = createReportSnapshotRepository({ adapter: database, verifyReportSnapshot });
    return await work(repository);
  } finally {
    database.close();
  }
}

export function saveWeeklySnapshot(args) {
  return withRepository((repository) => appendWeeklySnapshot({ repository, ...args }));
}

export function listWeeklySnapshots() {
  return withRepository((repository) => repository.list());
}

export async function readWeeklySnapshot(id) {
  return withRepository(async (repository) => {
    const record = await repository.get(id);
    if (!record) throw new Error("指定したスナップショットが見つかりません。");
    return {
      id: record.id,
      projectId: record.projectId,
      snapshot: record.snapshot,
      bytes: await getReportBytes(record.snapshot),
      mimeType: record.snapshot.report.mimeType,
    };
  });
}
