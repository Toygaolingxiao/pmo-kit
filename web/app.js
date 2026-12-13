/**
 * pmo-kit - PMO プロジェクト管理ワークベンチ
 * A TAKAE PRODUCTION
 * 
 * エントリーポイント & 状態管理（State Machine）
 * 各 UI モジュール（WBSテーブル、カレンダー、ガントチャート、ダイアログ）を統合します。
 */

import { createProjectRepository } from "./repository.js";
import {
  $,
  $$,
  escapeHtml,
  dayNumber,
  isoDate,
  daysBetween,
  clone,
  getStatusDate,
  showToast,
  OVERALL_STATUS_LABELS,
  RAID_TYPE_LABELS,
} from "./js/utils.js";
import { getJapanHolidays } from "./js/holidays.js";
import {
  hasChildTasks,
  calculateTaskSummary,
  isTaskDelayed,
  getProgressLineDate,
} from "./js/gantt-calc.js";
import { initColumnResizers, renderLightningLine } from "./js/components/wbs-table.js";
import {
  openTaskEditDialog,
  openMeetingDialog,
  syncMeetingCalculation,
  openOutlookLocalComposer,
  openOutlookWebComposer,
  getNextTaskId,
} from "./js/components/dialogs.js";
import {
  renderHistoryList,
  renderRaidCards,
} from "./js/components/history.js";
import { projectHealth } from "./js/domain/project-control.js";
import { assessManualStatus, currentGovernance, selectManualStatus } from "./js/domain/traceable-control.js";
import { prepareProjectPlan } from "./js/domain/project-plan.js";
import { assessBaselineImport, replacementRefusal, saveRefusal } from "./baseline-import.js";
import { collectPeople, renderTicketBoard } from "./js/components/tickets.js";
import { renderMasterBoard, readMasterForm } from "./js/components/master-board.js";
import { applyAction, canChangeWbsStatus, createTicket, QUEUE_LABELS, statusKind, ticketQueues, wbsStatusForPct } from "./js/ticket-fsm.js";
import { assigneeChoices, assigneeOptionLabel, chipStyle, normalizeMasters, statusColor, statusLabel } from "./js/masters.js";
import {
  analyzeSchedule,
  completionBlocked,
  daysPast,
  exposureLabel,
  exposureScore,
  freezeBaseline,
  isOverdue,
  latestBaseline,
  slipDays,
} from "./js/schedule.js";
import { buildWeeklyReport, weeklyReportContext } from "./js/weekly.js";
import { REPORT_KIND_LABELS, REPORT_TITLES, baselineSlipCounts } from "./js/report-period.js";
import { listWeeklySnapshots, readWeeklySnapshot, saveWeeklySnapshot, weeklyProjectId } from "./weekly-snapshot.js";
import { exportPlanBuffer, importPlanBuffer } from "./js/excel-io.js";
import { assertWbsOrder, duplicateWbsTask, insertWbsTask, moveWbsTask, nextSiblingId } from "./js/wbs-operations.js";
import { timelineGroupLabel, timelineGroups } from "./js/timeline-scale.js";

// ==========================================
// 1. アプリケーション状態 (State)
// ==========================================
const repository = createProjectRepository();
const state = {
  plan: null,
  snapshots: [],
  future: [],
  rangeStart: null,
  rangeDays: null,
  timelineScale: "day",
  reportKind: "week",
  filter: "all",
  search: "",
  collapsed: new Set(),
  selectedIds: new Set(),
  holidayDraft: null,
  actor: "",
  selectedTicketId: null,
  ticketQueue: null,
};

const ACTOR_KEY = "pmo-kit-actor";

let currentQuickStatusTaskId = null;
let currentContextMenuTaskId = null;

// ==========================================
// 2. 状態同期・Undo / Redo
// ==========================================
function readStoredPlan() {
  const saved = repository.load();
  if (!saved) return { plan: null };
  try {
    return { plan: acceptPlan(JSON.parse(saved.raw)).plan };
  } catch {
    return { error: "保存済み計画を確認できません。再読み込みしてください。基線を守るため、この操作は中止しました。" };
  }
}

function planForStorage(plan) {
  return acceptPlan(JSON.parse(JSON.stringify(plan))).plan;
}

function refuseReplacement(candidate, action) {
  const stored = readStoredPlan();
  if (stored.error) {
    window.alert(stored.error);
    return true;
  }
  const message = replacementRefusal({
    current: state.plan,
    stored: stored.plan,
    candidate,
    action,
  });
  if (!message) return false;
  window.alert(message);
  return true;
}

function persist() {
  if (!state.plan) return;
  const stored = readStoredPlan();
  if (stored.error) {
    showToast(stored.error);
    return;
  }
  let candidate;
  try {
    candidate = planForStorage(state.plan);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "計画を保存できませんでした");
    return;
  }
  const refusal = saveRefusal(stored.plan, candidate);
  if (refusal) {
    showToast(refusal);
    return;
  }
  try {
    repository.save(state.plan);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "計画を保存できませんでした");
  }
}

function applyMasters(plan) {
  plan.masters = normalizeMasters(plan);
  return plan;
}

function downloadPlanFile(plan, filename) {
  const blob = new Blob([JSON.stringify(plan, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function downloadRawFile(raw, filename) {
  const blob = new Blob([raw], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function confirmSchemaBackup(snapshot) {
  const dialog = $("#schemaBackupDialog");
  const button = $("#downloadSchemaBackup");
  dialog.querySelector("h2").textContent = "保存済み計画を更新します";
  dialog.querySelector("form > p").textContent = "更新前のデータを保存してから開きます。元のデータはブラウザにもバックアップします。";
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  return new Promise((resolve) => {
    button.addEventListener("click", () => {
      downloadRawFile(snapshot.raw, "pmo-kit-before-migration.json");
      dialog.close();
      resolve();
    }, { once: true });
    dialog.showModal();
  });
}

function recoverStoredPlan(snapshot, reason) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "task-dialog";
    dialog.setAttribute("aria-labelledby", "storageRecoveryTitle");
    dialog.innerHTML = `<div class="dialog-heading"><div><h2 id="storageRecoveryTitle">保存済み計画を開けません</h2></div></div>
      <p>保存データは削除せずに残しています。元データを保存し、修復済みの計画 JSON を選択してください。サンプルへの自動切り替えは行いません。</p>
      <p id="storageRecoveryReason"></p>
      <p><button type="button" class="button button-quiet" id="storageRecoveryDownload">元データを保存</button></p>
      <label>修復済みの計画 JSON<input type="file" id="storageRecoveryFile" accept=".json,application/json"></label>
      <p id="storageRecoveryStatus" role="status" aria-live="polite"></p>
      <div class="dialog-actions"><button type="button" class="button button-dark" id="storageRecoveryRestore">検証して復元</button></div>`;
    document.body.append(dialog);
    dialog.querySelector("#storageRecoveryReason").textContent = `保存キー: ${snapshot.key}。理由: ${reason}`;
    const status = dialog.querySelector("#storageRecoveryStatus");
    let downloaded = false;
    dialog.addEventListener("cancel", (event) => event.preventDefault());
    dialog.querySelector("#storageRecoveryDownload").addEventListener("click", () => {
      downloadRawFile(snapshot.raw, "pmo-kit-recovery-original.json");
      downloaded = true;
      status.textContent = "元データの保存を開始しました。保存先を確認してください。";
    });
    const restoreButton = dialog.querySelector("#storageRecoveryRestore");
    restoreButton.addEventListener("click", async () => {
      const file = dialog.querySelector("#storageRecoveryFile").files[0];
      if (!downloaded || !file) {
        status.textContent = "先に元データを保存し、修復済みの計画 JSON を選択してください。";
        return;
      }
      restoreButton.disabled = true;
      try {
        let raw;
        try {
          raw = JSON.parse(await file.text());
        } catch {
          throw new Error("選択したファイルを JSON として読み込めません。");
        }
        acceptPlan(raw);
        if (!window.confirm("検証済みの計画で復元します。元データはブラウザにもバックアップされます。よろしいですか？")) return;
        repository.replace(snapshot, raw);
        dialog.close();
        dialog.remove();
        resolve();
      } catch (error) {
        status.textContent = `復元できませんでした。元データは変更していません。内容と保存容量を確認してください。${error.message}`;
      } finally {
        restoreButton.disabled = false;
      }
    });
    dialog.showModal();
  });
}

function recordChange() {
  state.snapshots.push(clone(state.plan));
  if (state.snapshots.length > 40) state.snapshots.shift();
  state.future = [];
  persist();
  updateHistoryButtons();
}

function appendChange(note) {
  state.plan.changeLog = state.plan.changeLog || [];
  state.plan.changeLog.push({
    version: `1.0.${state.plan.changeLog.length + 1}`,
    date: new Date().toISOString().slice(0, 10),
    author: state.actor || state.plan.meta.updater || state.plan.meta.pm || "GAO",
    note,
  });
}

function undo() {
  if (!state.snapshots.length) return;
  if (refuseReplacement(state.snapshots.at(-1), "元に戻す操作")) return;
  const previousMeta = state.plan.meta;
  state.future.push(clone(state.plan));
  state.plan = state.snapshots.pop();
  if (previousMeta.planStart !== state.plan.meta.planStart || previousMeta.planEnd !== state.plan.meta.planEnd) {
    $("#rangeSelect").value = "project";
    setRange("project");
  }
  persist();
  renderAll();
  showToast("変更を元に戻しました");
}

function redo() {
  if (!state.future.length) return;
  if (refuseReplacement(state.future.at(-1), "やり直す操作")) return;
  const previousMeta = state.plan.meta;
  state.snapshots.push(clone(state.plan));
  state.plan = state.future.pop();
  if (previousMeta.planStart !== state.plan.meta.planStart || previousMeta.planEnd !== state.plan.meta.planEnd) {
    $("#rangeSelect").value = "project";
    setRange("project");
  }
  persist();
  renderAll();
  showToast("変更をやり直しました");
}

function updateHistoryButtons() {
  const undoBtn = $("#undoButton");
  if (undoBtn) undoBtn.disabled = state.snapshots.length === 0;
  const redoBtn = $("#redoButton");
  if (redoBtn) redoBtn.disabled = state.future.length === 0;
}

// ==========================================
// 3. 計画データの初期化・正規化
// ==========================================
function acceptPlan(raw) {
  const prepared = prepareProjectPlan(raw);
  return { ...prepared, plan: applyMasters(prepared.plan) };
}

// ==========================================
// 4. ナビゲーション & ビュー切り替え
// ==========================================
function setViewMenu(open) {
  const nav = $("#appNav");
  const toggle = $("#menuToggle");
  if (!nav || !toggle) return;
  nav.classList.toggle("is-open", open);
  toggle.setAttribute("aria-expanded", open ? "true" : "false");
}

function activateView(view) {
  closeAllMenus();
  setViewMenu(false);
  $$(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  $$(".view-panel").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === view));
  if (view === "masters" && state.plan) renderMasterBoard(state.plan.masters);
}

// ==========================================
// 5. プロジェクト概要 (Overview) レンダリング
// ==========================================
function renderOverview() {
  if (!state.plan || !state.plan.meta) return;
  const meta = state.plan.meta;
  const statusDateStr = getStatusDate(state.plan);

  const manualHistory = state.plan.manualStatusHistory || [];

  const dateEl = $("#dataDate");
  if (dateEl) dateEl.textContent = statusDateStr;

  const projEl = $("#projectName");
  if (projEl) projEl.textContent = meta.projectName || "プロジェクト計画・進捗管理";

  const baseEl = $("#baseline");
  if (baseEl) baseEl.textContent = meta.baseline || "-";

  const ownerEl = $("#projectOwner");
  if (ownerEl) ownerEl.textContent = meta.pm || "GAO";

  const deliveryEl = $("#deliveryWindow");
  if (deliveryEl) deliveryEl.textContent = `${meta.planStart || "-"} 〜 ${meta.planEnd || "-"}`;

  const tasks = state.plan.wbs || [];
  const leafTasks = tasks.filter((t) => !hasChildTasks(tasks, t.id));
  const kindOf = (task) => statusKind(task.status, state.plan.masters?.statuses);
  const doneCount = leafTasks.filter((t) => kindOf(t) === "done" || Number(t.pct) === 100).length;
  const inProgressCount = leafTasks.filter((t) => kindOf(t) === "in_progress" || (Number(t.pct) > 0 && Number(t.pct) < 100 && kindOf(t) !== "done")).length;
  const calendar = state.plan.calendar || {};
  const health = projectHealth(tasks, statusDateStr, calendar);
  const governance = currentGovernance(state.plan);
  const selectedManual = selectManualStatus(manualHistory, meta.overallStatus, statusDateStr, governance.status);
  const currentManual = selectedManual.entry;
  const validityLabels = { effective: "有効", expired: "期限切れ", upcoming: "開始前", unknown: "判定不能", none: "未記録" };
  const paintStatus = (el, status) => {
    if (!el) return;
    el.classList.remove("is-green", "is-amber", "is-red");
    if (status === "GREEN" || status === "AMBER" || status === "RED") el.classList.add(`is-${status.toLowerCase()}`);
  };
  const overallEl = $("#overallStatus");
  if (overallEl) overallEl.textContent = selectedManual.status
    ? `${OVERALL_STATUS_LABELS[selectedManual.status]}（${selectedManual.source === "legacy" ? "旧値" : validityLabels[selectedManual.validity]}）` : "未入力";
  paintStatus(overallEl, selectedManual.status);
  const assessmentEl = $("#manualStatusAssessment");
  if (assessmentEl) {
    if (currentManual) {
      const today = assessManualStatus(governance.status, currentManual, localToday());
      const validity = (result, date) => result.effective ? "有効" : date < currentManual.effectiveFrom ? "開始前" : "期限切れ";
      assessmentEl.textContent = `基準日: ${validityLabels[selectedManual.validity]}／選択した記録の本日の有効性: ${validity(today, localToday())}。${selectedManual.validity !== "effective" ? "基準日には適用されません。" : selectedManual.conflict ? "算出結果と異なります。" : governance.status === "UNKNOWN" ? "算出結果は未判定です。" : "基準日の算出結果と一致しています。"}`;
    } else {
      assessmentEl.textContent = meta.overallStatus ? "旧値には理由・有効期間・申告者の記録がなく、有効性を判定できません。" : "手入力の状態は未記録です。";
    }
  }
  const historyEl = $("#manualStatusHistory");
  if (historyEl) {
    historyEl.replaceChildren();
    for (const entry of [...manualHistory].reverse()) {
      const item = document.createElement("li");
      item.textContent = `${OVERALL_STATUS_LABELS[entry.status]}／理由: ${entry.reason}／有効期間: ${entry.effectiveFrom}〜${entry.effectiveUntil}／申告者: ${entry.declaredBy}／記録日時: ${entry.recordedAt}`;
      historyEl.append(item);
    }
    if (meta.overallStatus) {
      const legacy = document.createElement("li");
      legacy.textContent = `旧値: ${OVERALL_STATUS_LABELS[meta.overallStatus]}（理由・有効期間・申告者は未記録）`;
      historyEl.append(legacy);
    }
    if (!historyEl.children.length) {
      const empty = document.createElement("li");
      empty.textContent = "履歴はありません。";
      historyEl.append(empty);
    }
  }
  const lateCount = health.delayedCount;
  const progressPct = health.actualPct;
  const elapsedPct = health.plannedPct;
  const gap = health.variancePct;

  const derivedEl = $("#derivedStatus");
  if (derivedEl) derivedEl.textContent = governance.status === "UNKNOWN" ? "未判定" : governance.status;
  paintStatus(derivedEl, governance.status);
  const reasonEl = $("#healthReason");
  if (reasonEl) {
    reasonEl.textContent = `総合は方針・各次元の適用性、完全性、鮮度が未確認のため未判定。旧口径の進捗のみ: ${health.label}。`;
  }
  const risksEl = $("#governanceRisks");
  if (risksEl) risksEl.textContent = governance.knownRisks.length
    ? governance.knownRisks.flatMap((risk) => risk.reasons.map((reason) => `RED（既知の根拠）: ${reason}`)).join(" / ")
    : "担当・玉持ち不明は現在の記録では検出されていません（網羅性は未確認）。";
  const headline = $("#overviewHeadline");
  if (headline) headline.textContent = overviewHeadline(lateCount, gap);
  const metrics = $("#overviewMetrics");
  if (metrics) {
    const baseline = latestBaseline(state.plan);
    const slipped = baseline
      ? leafTasks.filter((task) => {
        const frozen = baseline.tasks.find((row) => row.id === task.id);
        return frozen && slipDays(task.end, frozen.end) > 0;
      }).length
      : null;
    const cards = [
      ["実績", progressPct == null ? "-" : `${progressPct}%`],
      ["計画消化", elapsedPct == null ? "-" : `${elapsedPct}%`, "休日を除く"],
      ["完了", String(doneCount)],
      ["進行中", String(inProgressCount)],
      ["遅延", String(lateCount)],
      ["基線から遅れ", slipped == null ? "基線なし" : String(slipped)],
    ];
    metrics.innerHTML = cards.map(([label, value, note]) => `<article class="metric"><span class="metric-label">${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${note ? `<span class="metric-note">${escapeHtml(note)}</span>` : ""}</article>`).join("");
  }

  const statuses = state.plan.masters?.statuses || [];
  const progressHost = $("#progressChart");
  if (progressHost) progressHost.innerHTML = renderProgressChart(elapsedPct, progressPct, gap);
  const statusHost = $("#statusChart");
  if (statusHost) statusHost.innerHTML = renderStatusChart(leafTasks, statuses);

  const milestones = [...(state.plan.milestones || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const milestoneContainer = $("#milestones");
  if (milestoneContainer) milestoneContainer.innerHTML = renderMilestoneChart(milestones, meta, statusDateStr, statuses);

  const attentionContainer = $("#attentionList");
  if (attentionContainer) {
    const lateTasks = leafTasks.filter((task, index) => isTaskDelayed(task, calculateTaskSummary(tasks, task, index), statusDateStr, calendar));
    const waiting = leafTasks.filter((task) => kindOf(task) === "in_progress" && task.status !== "in_progress" && Number(task.pct) < 100);
    const rows = [
      ...lateTasks.map((task) => boardRow("wbs", "遅延", task.name, `${task.owner || "未設定"} · ${task.end || "-"}`)),
      ...waiting.map((task) => boardRow("wbs", "待ち", task.name, `${statusLabel(task.status, statuses)} · ${task.owner || "未設定"}`)),
    ];
    attentionContainer.innerHTML = rows.length ? rows.slice(0, 6).join("") : '<p class="board-empty">遅延も回答待ちもありません。</p>';
  }

  const decisionHost = $("#judgementList");
  if (decisionHost) decisionHost.innerHTML = renderDecisionList();
}

function safeDay(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || "")) return null;
  const value = Date.parse(`${dateStr}T00:00:00Z`);
  return Number.isFinite(value) ? Math.floor(value / 86400000) : null;
}

function overviewHeadline(lateCount, gap) {
  if (lateCount > 0) return `遅延が ${lateCount}件ある`;
  if (gap == null) return "実績だけを見ている";
  if (gap <= -5) return `計画より ${Math.abs(gap)}pt 遅れている`;
  if (gap >= 5) return `計画より ${gap}pt 先行している`;
  return "計画の消化に沿っている";
}

function barColor(color) {
  return /^#[0-9a-fA-F]{6}$/.test(color || "") ? color : "#64748b";
}

function renderProgressChart(elapsedPct, progressPct, gap) {
  const gapText = gap == null ? "計画期間が未設定" : `差 ${gap > 0 ? "+" : ""}${gap}pt`;
  const gapClass = gap != null && gap <= -5 ? " is-behind" : "";
  return `
    <div class="meter-row"><span>計画消化</span><span class="meter"><span style="--w:${elapsedPct ?? 0}%;--bar:#94a3b8"></span></span><span class="meter-num">${elapsedPct == null ? "-" : `${elapsedPct}%`}</span></div>
    <div class="meter-row"><span>実績</span><span class="meter"><span style="--w:${progressPct ?? 0}%;--bar:#0f766e"></span></span><span class="meter-num">${progressPct == null ? "-" : `${progressPct}%`}</span></div>
    <p class="meter-gap${gapClass}">${gapText}</p>
  `;
}

function renderStatusChart(leafTasks, statuses) {
  const counts = new Map();
  leafTasks.forEach((task) => {
    const id = task.status || "todo";
    counts.set(id, (counts.get(id) || 0) + 1);
  });
  const known = statuses.length ? statuses : [];
  const parts = known
    .map((status) => ({ ...status, count: counts.get(status.id) || 0 }))
    .filter((status) => status.count > 0);
  [...counts.keys()].filter((id) => !known.some((status) => status.id === id)).forEach((id) => {
    parts.push({ id, label: statusLabel(id, statuses), color: statusColor(id, statuses), count: counts.get(id) });
  });
  const total = parts.reduce((sum, status) => sum + status.count, 0);
  if (!total) return '<p class="board-empty">作業がありません。</p>';
  const bars = parts.map((status) => `<i style="--w:${(status.count / total) * 100}%;--bar:${barColor(status.color)}" title="${escapeHtml(status.label)} ${status.count}"></i>`).join("");
  const legend = parts.map((status) => `<li><i style="--bar:${barColor(status.color)}"></i>${escapeHtml(status.label)} ${status.count}</li>`).join("");
  return `<div class="stack" role="img" aria-label="作業 ${total}件">${bars}</div><ul class="stack-legend">${legend}</ul>`;
}

function renderMilestoneChart(milestones, meta, statusDate, statuses) {
  if (!milestones.length) return '<p class="board-empty">マイルストーンは登録されていません。</p>';
  const dates = [meta.planStart, meta.planEnd, statusDate, ...milestones.map((item) => item.date)].map(safeDay).filter((day) => day != null);
  const start = Math.min(...dates);
  const end = Math.max(...dates);
  const span = Math.max(1, end - start);
  const today = safeDay(statusDate);
  const todayLeft = today == null ? null : Math.max(0, Math.min(100, ((today - start) / span) * 100));
  const marker = todayLeft == null ? "" : `<i class="ms-today" style="--w:${todayLeft}%" title="基準日 ${statusDate}"></i>`;
  const rows = milestones.map((item) => {
    const color = barColor(statusColor(item.status, statuses));
    const criteria = item.exitCriteria ? ` title="${escapeHtml(item.exitCriteria)}"` : "";
    return `
      <li>
        <time>${escapeHtml(item.date || "-")}</time>
        <i style="--bar:${color}"></i>
        <strong${criteria}>${escapeHtml(item.name)}</strong>
        <span>${escapeHtml(statusLabel(item.status, statuses))}</span>
      </li>
    `;
  }).join("");
  return `<div class="ms-scale"><div class="ms-scale-bar">${marker}</div></div><ol class="ms-list">${rows}</ol>`;
}

function boardRow(view, tag, title, meta) {
  return `
    <button type="button" class="board-row" data-view-target="${view}">
      <span class="board-row-tag">${escapeHtml(tag)}</span>
      <span class="board-row-title">${escapeHtml(title)}</span>
      <span class="board-row-meta">${escapeHtml(meta)}</span>
    </button>
  `;
}

function renderDecisionList() {
  const queues = ticketQueues(state.plan.tickets || [], state.actor, localToday());
  const queueRows = Object.keys(QUEUE_LABELS)
    .filter((key) => queueSize(queues, key) > 0)
    .map((key) => boardRow("tickets", "課題", QUEUE_LABELS[key], `${queueSize(queues, key)}件`));
  const today = localToday();
  const raid = (state.plan.raid || [])
    .filter((item) => item.status !== "closed" && (isOverdue(item.dueDate, today, item.status) || exposureScore(item.impact, item.likelihood) >= 6))
    .sort((a, b) => raidRank(a) - raidRank(b))
    .slice(0, 4)
    .map((item) => boardRow("raid", raidTypeLabel(item.type), item.title, isOverdue(item.dueDate, today, item.status) ? `${daysPast(item.dueDate, today)}日超過` : item.owner || "未設定"));
  const decisions = (state.plan.decisions || [])
    .filter((item) => item.status !== "decided")
    .slice(0, 4)
    .map((item) => boardRow("raid", "意思決定", item.question, isOverdue(item.dueDate, today, item.status) ? `${daysPast(item.dueDate, today)}日超過` : item.decider || "未設定"));
  const rows = [...queueRows, ...raid, ...decisions];
  return rows.length ? rows.join("") : '<p class="board-empty">いま判断を待つ事項はありません。</p>';
}

function queueSize(queues, key) {
  if (key !== "receive") return queues[key]?.length || 0;
  return (queues.receive || []).filter((ticket) => !ticket.ballUnknown).length;
}

function raidTypeLabel(type) {
  const raw = String(type || "");
  const titled = raw ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase() : "";
  return RAID_TYPE_LABELS[raw] || RAID_TYPE_LABELS[titled] || raw;
}

function raidRank(item) {
  const issue = String(item.type || "").toLowerCase() === "issue" ? 0 : 1;
  const high = item.impact === "高" || item.impact === "high" ? 0 : 1;
  return issue + high;
}

// ==========================================
// 6. WBS テーブル & ガントチャート描画
// ==========================================
function getVisibleTasks() {
  const searchLower = state.search.toLowerCase();
  const hiddenAncestors = new Set();
  const visible = [];

  state.plan.wbs.forEach((task) => {
    let isHidden = false;
    for (const ancestorId of hiddenAncestors) {
      if (task.id.startsWith(`${ancestorId}.`)) {
        isHidden = true;
        break;
      }
    }
    if (state.collapsed.has(task.id)) {
      hiddenAncestors.add(task.id);
    }
    if (isHidden) return;

    if (state.filter !== "all" && statusKind(task.status, state.plan.masters?.statuses) !== state.filter) return;
    if (searchLower) {
      const matchName = task.name.toLowerCase().includes(searchLower);
      const matchOwner = (task.owner || "").toLowerCase().includes(searchLower);
      if (!matchName && !matchOwner) return;
    }

    visible.push(task);
  });

  return visible;
}

function renderCalendarHeader(startDay, totalDays) {
  const holidays = new Set((state.plan.calendar?.holidays || []).map((h) => h.date));
  const holidayNames = new Map((state.plan.calendar?.holidays || []).map((h) => [h.date, h.name]));
  const meetings = new Map((state.plan.calendar?.regularMeetings || []).flatMap((m) => {
    const list = [];
    const step = m.frequency === "biweekly" ? 14 : (m.frequency === "monthly" ? 28 : 7);
    const start = dayNumber(m.startDate);
    const end = m.endDate ? dayNumber(m.endDate) : start + (m.count || 8) * step;
    for (let cur = start; cur <= end; cur += step) {
      list.push([isoDate(cur), m]);
    }
    return list;
  }));

  const groups = timelineGroups(startDay, totalDays, state.timelineScale);
  const months = timelineGroups(startDay, totalDays, "month");
  const monthCells = months.map((group) => `<span style="grid-column: span ${group.days}">${timelineGroupLabel(group, "month")}</span>`).join("");
  const dateCells = groups.map((group) => {
    const date = isoDate(group.start);
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const holidayClass = state.timelineScale === "day" ? (holidays.has(date) ? "holiday" : ([0, 6].includes(weekday) ? "weekend" : "")) : "";
    const title = state.timelineScale === "day" && holidays.has(date) ? escapeHtml(holidayNames.get(date)) : "";
    return `<span class="${holidayClass}" style="grid-column: span ${group.days}" title="${title}">${timelineGroupLabel(group, state.timelineScale)}</span>`;
  }).join("");
  const meetingCells = groups.map((group) => {
    const entries = Array.from({ length: group.days }, (_, offset) => {
      const date = isoDate(group.start + offset);
      const meeting = meetings.get(date);
      return meeting ? `${date} ${meeting.name || "定例会議"}` : "";
    }).filter(Boolean);
    return `<span class="${entries.length ? "meeting-day" : ""}" style="grid-column: span ${group.days}" title="${escapeHtml(entries.join("、"))}">${entries.length ? (state.timelineScale === "day" ? "●" : `${entries.length}件`) : ""}</span>`;
  }).join("");
  const scaleLabel = { day: "日付", week: "週", month: "月" }[state.timelineScale];

  return `
    <div class="calendar-axis calendar-month"><span class="axis-label">月</span><span></span><span></span><span></span><div class="axis-days">${monthCells}</div><span></span></div>
    <div class="calendar-axis calendar-date"><span class="axis-label">${scaleLabel}</span><span></span><span></span><span></span><div class="axis-days">${dateCells}</div><span></span></div>
    <div class="calendar-axis calendar-meeting"><span class="axis-label">定例会議</span><span></span><span></span><span></span><div class="axis-days">${meetingCells}</div><span></span></div>
  `;
}

function renderWbs() {
  const tasks = getVisibleTasks();
  const statusDateStr = getStatusDate(state.plan);
  const start = state.rangeStart ?? dayNumber(state.plan.meta.planStart);
  const total = state.rangeDays;
  state.rangeStart = start;

  $("#taskCount").textContent = state.plan.wbs.length;
  $("#visibleTaskCount").textContent = tasks.length;
  $("#selectedTaskCount").textContent = state.selectedIds.size;
  const editBar = $("#wbsEditToolbar");
  if (editBar) editBar.hidden = state.selectedIds.size === 0;

  ["moveTaskUp", "moveTaskDown", "duplicateTask", "deleteSelectedTasks", "clearTaskSelection"]
    .forEach((id) => { $(`#${id}`).disabled = state.selectedIds.size === 0; });

  $("#calendarRange").textContent = `${isoDate(start)} - ${isoDate(start + total - 1)}`;
  const schedule = analyzeSchedule(state.plan.wbs);
  const criticalCount = $("#criticalCount");
  if (criticalCount) criticalCount.textContent = schedule.criticalIds.length ? `クリティカル ${schedule.criticalIds.length}` : "";

  const rows = tasks.map((task) => {
    const taskIndex = state.plan.wbs.findIndex((item) => item.id === task.id);
    const summary = calculateTaskSummary(state.plan.wbs, task, taskIndex);
    const delayed = isTaskDelayed(task, summary, statusDateStr, state.plan.calendar || {});

    const windowEnd = start + total;
    const taskStart = dayNumber(summary.start);
    const taskEnd = dayNumber(summary.end) + 1;
    const visibleStart = Math.max(start, taskStart);
    const visibleEnd = Math.min(windowEnd, taskEnd);
    const left = Math.max(0, Math.min(100, ((visibleStart - start) / total) * 100));
    const width = Math.max(0, Math.min(100 - left, ((visibleEnd - visibleStart) / total) * 100));

    const actualStart = summary.actualStart ? dayNumber(summary.actualStart) : 0;
    const actualEnd = summary.actualStart ? dayNumber(summary.actualEnd || statusDateStr) + 1 : 0;
    const actualVisibleStart = Math.max(start, actualStart);
    const actualVisibleEnd = Math.min(windowEnd, actualEnd);
    const actualLeft = summary.actualStart ? Math.max(0, Math.min(100, ((actualVisibleStart - start) / total) * 100)) : 0;
    const actualWidth = summary.actualStart ? Math.max(0, Math.min(100 - actualLeft, ((actualVisibleEnd - actualVisibleStart) / total) * 100)) : 0;

    const todayLeft = Math.max(0, Math.min(100, ((dayNumber(statusDateStr) - start) / total) * 100));
    const progressDay = taskStart + (taskEnd - taskStart) * (Number(summary.pct) || 0) / 100;
    const progressLeft = Math.max(0, Math.min(100, ((progressDay - start) / total) * 100));

    const statuses = wbsStatuses();
    const label = statusLabel(summary.status, statuses);
    const color = statusColor(summary.status, statuses);
    const chipStyleAttr = delayed ? "" : ` style="${chipStyle(color)}"`;
    const barStyle = `left:${left}%;width:${width}%${delayed ? "" : `;background:${color}`}`;

    const lateBar = summary.actualEnd && dayNumber(summary.actualEnd) > dayNumber(summary.end);
    const actual = summary.actualStart ? `<i class="actual-bar${lateBar ? " late" : ""}" style="left:${actualLeft}%;width:${actualWidth}%"></i>` : "";

    const relationList = task.relations?.length ? task.relations.map((r) => `${r.predecessorId}:${r.type}:${r.lagDays}`).join(", ") : task.dependsOn?.join(", ");
    const dependencies = relationList ? `<span class="dependency-mark" title="依存関係: ${escapeHtml(relationList)}">依存関係: ${task.relations?.length || task.dependsOn?.length || 0}件</span>` : "";
    const selected = state.selectedIds.has(task.id) ? " selected" : "";

    const isParent = summary.isParent;
    const timing = schedule.byId[task.id];
    const slackText = timing?.cycle ? "循環依存" : timing?.slack == null ? "" : `余裕 ${timing.slack}日`;
    const barClasses = [
      "schedule-bar",
      `level-${Math.min(task.level, 4)}`,
      isParent ? "is-parent" : "",
      task.type === "phase" ? "phase" : "",
      `status-${statusKind(summary.status, wbsStatuses())}`,
      delayed ? "is-delayed" : "",
      timing?.critical ? "is-critical" : "",
    ].filter(Boolean).join(" ");

    const chipClass = `status-chip status-${statusKind(summary.status, wbsStatuses())} ${delayed ? "is-delayed" : ""}`;
    const statusText = delayed ? "遅延" : escapeHtml(label);

    return `
      <div class="wbs-row${selected}" data-task-id="${escapeAttr(task.id)}" tabindex="0">
        <span class="wbs-id">${escapeHtml(task.id)}</span>
        <span class="wbs-name level-${Math.min(task.level, 4)}">
          <button class="collapse-toggle" data-toggle-task="${escapeAttr(task.id)}" aria-label="階層を開閉">
            ${hasChildTasks(state.plan.wbs, task.id) ? (state.collapsed.has(task.id) ? "＋" : "−") : ""}
          </button>
          <button class="task-button" data-edit-task="${escapeAttr(task.id)}">
            <i class="task-type ${task.type === "phase" ? "phase" : ""}"></i>
            <strong class="inline-cell" data-inline-field="name" data-inline-id="${escapeAttr(task.id)}" title="ダブルクリックで直接編集">${escapeHtml(task.name)}</strong>
            ${dependencies}
          </button>
        </span>
        <span class="wbs-status-cell">
          <span class="${chipClass}" data-quick-status="${escapeAttr(task.id)}" title="クリックして状態を変更"${chipStyleAttr}>${statusText}</span>
        </span>
        <span class="wbs-owner owner-editable" data-owner-task="${escapeAttr(task.id)}" title="クリックして担当者を変更">${escapeHtml(task.owner)}</span>
        <span class="schedule" data-progress="${progressLeft}" title="${escapeAttr(`計画 ${summary.start} - ${summary.end} / 予測 ${task.forecastEnd || "-"} / 実績 ${summary.actualStart || "-"} - ${summary.actualEnd || "-"} / 進捗 ${summary.pct}%${slackText ? ` / ${slackText}` : ""}`)}">
          <i class="today-line" style="left:${todayLeft}%"></i>
          ${actual}
          <i class="${barClasses}" style="${barStyle}"></i>
        </span>
        <button class="row-menu" data-delete-task="${escapeAttr(task.id)}" aria-label="削除">削除</button>
      </div>
    `;
  }).join("");

  $("#wbsTable").style.setProperty("--timeline-days", total);
  $("#wbsTable").style.setProperty("--timeline-min-width", `${total * ({ day: 30, week: 12, month: 4 }[state.timelineScale])}px`);
  $("#wbsTable").dataset.scale = state.timelineScale;
  $("#wbsTable").innerHTML = `
    <div class="wbs-row header">
      <span>番号<span class="col-resizer" data-col="0"></span></span>
      <span>作業項目<span class="col-resizer" data-col="1"></span></span>
      <span>状態<span class="col-resizer" data-col="2"></span></span>
      <span>担当者<span class="col-resizer" data-col="3"></span></span>
      <span>スケジュール<span class="col-resizer" data-col="4"></span></span>
      <span></span>
    </div>
    ${renderCalendarHeader(start, total)}
    ${rows || '<div class="empty-state">条件に一致する作業はありません。</div>'}
  `;

  initColumnResizers(() => renderLightningLine(state));
  renderLightningLine(state);
  bindWbsRowEvents();
}

// ==========================================
// 7. WBS 行イベントバインド & クイック編集
// ==========================================
function bindWbsRowEvents() {
  $$("[data-edit-task]").forEach((button) => button.addEventListener("click", () => openTaskEditDialog(state, button.dataset.editTask)));
  $$("[data-delete-task]").forEach((button) => button.addEventListener("click", () => deleteTask(button.dataset.deleteTask)));
  $$("[data-toggle-task]").forEach((button) => button.addEventListener("click", () => {
    const id = button.dataset.toggleTask;
    if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
    renderWbs();
  }));

  $$("[data-quick-status]").forEach((chip) => chip.addEventListener("click", (event) => {
    event.stopPropagation();
    openQuickStatusMenu(chip.dataset.quickStatus, chip);
  }));

  $$("[data-owner-task]").forEach((cell) => cell.addEventListener("click", (event) => {
    event.stopPropagation();
    startOwnerInlineEdit(cell, cell.dataset.ownerTask);
  }));

  $$("[data-task-id]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if (event.target.closest("button, input, select, .status-chip")) return;
      const id = row.dataset.taskId;
      if (event.ctrlKey || event.metaKey) {
        state.selectedIds.has(id) ? state.selectedIds.delete(id) : state.selectedIds.add(id);
      } else {
        state.selectedIds = new Set([id]);
      }
      renderWbs();
    });

    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openContextMenu(row.dataset.taskId, event.clientX, event.clientY);
    });
  });

  $$("[data-inline-field]").forEach((cell) => cell.addEventListener("dblclick", (event) => {
    event.stopPropagation();
    startInlineCellEdit(cell);
  }));
}

function startOwnerInlineEdit(cell, taskId) {
  if (cell.querySelector("select")) return;
  const task = state.plan.wbs.find((t) => t.id === taskId);
  if (!task) return;

  const select = document.createElement("select");
  select.className = "owner-inline-input";
  const current = task.owner || "";
  const names = assigneeChoices(state.plan, state.actor, current);
  if (!names.length) names.push(state.plan.meta?.pm || "GAO");
  names.forEach((name) => {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = assigneeOptionLabel(state.plan, name);
    select.append(option);
  });
  select.value = names.includes(current) ? current : names[0];
  cell.replaceChildren(select);
  select.focus();

  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    const value = select.value.trim();
    if (value && value !== (task.owner || "")) {
      recordChange();
      task.owner = value;
      appendChange(`WBS ${taskId} の担当者を「${value}」に更新`);
      persist();
      renderAll();
      showToast(`担当者を「${value}」に更新しました`);
    } else {
      renderWbs();
    }
  };

  select.addEventListener("change", commit);
  select.addEventListener("blur", commit);
  select.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      committed = true;
      renderWbs();
    }
  });
}

function startInlineCellEdit(cell) {
  if (cell.querySelector("input")) return;
  const id = cell.dataset.inlineId;
  const fieldName = cell.dataset.inlineField;
  const task = state.plan.wbs.find((t) => t.id === id);
  if (!task) return;

  const input = document.createElement("input");
  input.className = "inline-editor";
  input.value = task[fieldName] || "";
  cell.replaceChildren(input);
  input.focus();
  input.select();

  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    const value = input.value.trim();
    if (value && value !== String(task[fieldName] || "")) {
      recordChange();
      task[fieldName] = value;
      appendChange(`WBS ${id} の${fieldName === "name" ? "作業名" : "項目"}を更新`);
      persist();
      renderAll();
      showToast("作業名を更新しました");
    } else {
      renderWbs();
    }
  };

  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); input.blur(); }
    if (e.key === "Escape") { committed = true; renderWbs(); }
  });
}

function localToday() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function localTimestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${localToday()}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function wbsStatuses() {
  return state.plan?.masters?.statuses || [];
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function paintStatusChoices() {
  const statuses = wbsStatuses();
  const quick = $("#statusQuickMenu");
  if (quick) {
    quick.innerHTML = statuses.map((status) => `
      <button type="button" data-status="${escapeAttr(status.id)}" class="status-menu-item">
        <span class="status-chip" style="${chipStyle(status.color)}">${escapeHtml(status.label)}</span>
      </button>
    `).join("");
  }
  const list = $("#contextStatusList");
  if (list) {
    list.innerHTML = statuses.map((status) => `
      <button type="button" data-action="setStatus" data-val="${escapeAttr(status.id)}">${escapeHtml(status.label)}</button>
    `).join("");
  }
}

function syncWbsTransitionMenus(task) {
  paintStatusChoices();
  const statuses = wbsStatuses();
  $$("#statusQuickMenu [data-status]").forEach((button) => {
    button.hidden = button.dataset.status === task.status || !canChangeWbsStatus(task.status, button.dataset.status, statuses);
  });
  $$("#contextStatusList [data-action='setStatus']").forEach((button) => {
    button.hidden = button.dataset.val === task.status || !canChangeWbsStatus(task.status, button.dataset.val, statuses);
  });
  $$("#taskContextMenu [data-action='setPct']").forEach((button) => {
    button.hidden = !wbsStatusForPct(task.status, Number(task.pct) || 0, Number(button.dataset.val), statuses).ok;
  });
}

function openQuickStatusMenu(taskId, anchorElement) {
  const task = state.plan.wbs.find((item) => item.id === taskId);
  if (!task) return;
  syncWbsTransitionMenus(task);
  if (!$$("#statusQuickMenu [data-status]").some((button) => !button.hidden)) {
    showToast("この状態から直接変更できる遷移はありません。");
    return;
  }
  closeAllMenus();
  const menu = $("#statusQuickMenu");
  if (!menu) return;
  currentQuickStatusTaskId = taskId;

  menu.style.visibility = "hidden";
  menu.hidden = false;

  const rect = anchorElement.getBoundingClientRect();
  const menuWidth = menu.offsetWidth || 140;
  const menuHeight = menu.offsetHeight || 160;

  let left = rect.left;
  if (left + menuWidth > window.innerWidth - 12) {
    left = Math.max(12, window.innerWidth - menuWidth - 12);
  }

  let top = rect.bottom + 4;
  if (top + menuHeight > window.innerHeight - 12) {
    top = Math.max(12, rect.top - menuHeight - 4);
  }

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.style.visibility = "visible";
}

function updateTaskStatusQuick(taskId, newStatus) {
  const task = state.plan.wbs.find((item) => item.id === taskId);
  if (!task) return;
  if (task.status === newStatus || !canChangeWbsStatus(task.status, newStatus, wbsStatuses())) {
    showToast("この状態へは直接変更できません。");
    return;
  }
  if (statusKind(newStatus, wbsStatuses()) === "done" && completionBlocked(task)) {
    showToast("受入条件がある作業は、完了証拠を記入してから完了にしてください。");
    openTaskEditDialog(state, taskId);
    return;
  }
  recordChange();
  task.status = newStatus;
  const today = getStatusDate(state.plan);
  const kind = statusKind(newStatus, wbsStatuses());

  if (kind === "done") {
    task.pct = 100;
    task.actualEnd = today;
    if (!task.actualStart) task.actualStart = task.start || today;
  } else if (kind === "in_progress") {
    if (task.pct === 0 || task.pct >= 100) task.pct = 50;
    if (!task.actualStart) task.actualStart = today;
    task.actualEnd = undefined;
  } else if (kind === "todo") {
    task.pct = 0;
    task.actualStart = undefined;
    task.actualEnd = undefined;
  }

  appendChange(`WBS ${taskId} の状態を「${statusLabel(newStatus, wbsStatuses())}」に更新`);
  persist();
  renderAll();
  showToast(`「${task.name}」の状態を更新しました`);
}

function openContextMenu(taskId, clientX, clientY) {
  const task = state.plan.wbs.find((item) => item.id === taskId);
  if (task) syncWbsTransitionMenus(task);
  closeAllMenus();
  const menu = $("#taskContextMenu");
  if (!menu) return;
  currentContextMenuTaskId = taskId;

  menu.style.visibility = "hidden";
  menu.hidden = false;

  const menuWidth = menu.offsetWidth || 220;
  const menuHeight = menu.offsetHeight || 380;

  // X軸：右端をはみ出る場合は左側に反転
  let posX = clientX;
  if (posX + menuWidth > window.innerWidth - 12) {
    posX = Math.max(12, clientX - menuWidth);
    if (posX + menuWidth > window.innerWidth - 12) {
      posX = Math.max(12, window.innerWidth - menuWidth - 12);
    }
  }

  // Y軸：下端をはみ出る場合は上側に反転
  let posY = clientY;
  if (posY + menuHeight > window.innerHeight - 12) {
    posY = Math.max(12, clientY - menuHeight);
    if (posY + menuHeight > window.innerHeight - 12) {
      posY = Math.max(12, window.innerHeight - menuHeight - 12);
    }
  }

  menu.style.left = `${posX}px`;
  menu.style.top = `${posY}px`;
  menu.style.visibility = "visible";
}

function closeAllMenus() {
  const contextMenu = $("#taskContextMenu");
  if (contextMenu) contextMenu.hidden = true;
  const statusMenu = $("#statusQuickMenu");
  if (statusMenu) statusMenu.hidden = true;
}

function handleContextMenuAction(action, val) {
  const taskId = currentContextMenuTaskId;
  closeAllMenus();
  if (!taskId) return;
  const task = state.plan.wbs.find((t) => t.id === taskId);
  if (!task) return;

  if (action === "addChild") {
    if (task.level >= 4) {
      showToast("WBS は 4 階層までです。");
      return;
    }
    const newId = nextSiblingId(state.plan.wbs, `${taskId}.1`);
    openTaskEditDialog(state, null, {
      id: newId,
      level: task.level + 1,
      start: task.start,
      end: task.end,
      owner: task.owner || "GAO",
      status: "todo",
      pct: 0,
    });
  } else if (action === "insertBelow") {
    const newId = getNextTaskId(state.plan.wbs);
    openTaskEditDialog(state, null, {
      id: newId,
      level: newId.split(".").length,
      start: task.start,
      end: task.end,
      owner: task.owner || "GAO",
      status: "todo",
      pct: 0,
    });
  } else if (action === "editDetails") {
    openTaskEditDialog(state, taskId);
  } else if (action === "setPct") {
    const pct = Number(val);
    const result = wbsStatusForPct(task.status, Number(task.pct) || 0, pct, wbsStatuses());
    if (!result.ok) {
      showToast(result.reason);
      return;
    }
    recordChange();
    task.pct = pct;
    task.status = result.status;
    const today = getStatusDate(state.plan);
    if (result.status === "done") {
      task.pct = 100;
      task.actualEnd = today;
      if (!task.actualStart) task.actualStart = task.start || today;
    } else if (result.status === "in_progress") {
      if (!task.actualStart) task.actualStart = today;
      task.actualEnd = undefined;
    } else if (result.status === "todo") {
      task.actualStart = undefined;
      task.actualEnd = undefined;
    }
    appendChange(`WBS ${taskId} の進捗率を ${pct}% に更新`);
    persist();
    renderAll();
    showToast(`「${task.name}」の進捗率を ${pct}% に更新しました`);
  } else if (action === "setStatus") {
    updateTaskStatusQuick(taskId, val);
  } else if (action === "duplicate") {
    state.selectedIds = new Set([taskId]);
    duplicateSelected();
  } else if (action === "delete") {
    deleteTask(taskId);
  }
}

// ==========================================
// 8. 複数行操作 (Move, Indent, Duplicate, Delete)
// ==========================================
function getSelectedIndexes() {
  return state.plan.wbs.map((task, index) => state.selectedIds.has(task.id) ? index : -1).filter((index) => index >= 0);
}

function moveSelected(direction) {
  const indexes = getSelectedIndexes();
  if (!indexes.length) return;
  if (indexes.length !== 1) {
    showToast("移動する作業を 1 件だけ選択してください。");
    return;
  }
  let candidate;
  try {
    candidate = moveWbsTask(state.plan.wbs, state.plan.wbs[indexes[0]].id, direction);
    prepareProjectPlan({ ...state.plan, wbs: candidate });
  } catch (error) {
    showToast(error instanceof Error ? error.message : "作業を移動できませんでした。");
    return;
  }
  recordChange();
  state.plan.wbs = candidate;
  appendChange(`選択した WBS を${direction < 0 ? "上" : "下"}へ移動`);
  persist();
  renderAll();
}

function duplicateSelected() {
  const indexes = getSelectedIndexes();
  if (!indexes.length) return;
  if (indexes.length !== 1) {
    showToast("複製する作業を 1 件だけ選択してください。");
    return;
  }
  let result;
  try {
    result = duplicateWbsTask(state.plan.wbs, state.plan.wbs[indexes[0]].id);
    prepareProjectPlan({ ...state.plan, wbs: result.wbs });
  } catch (error) {
    showToast(error instanceof Error ? error.message : "作業を複製できませんでした。");
    return;
  }
  recordChange();
  state.plan.wbs = result.wbs;
  state.selectedIds = new Set([result.id]);
  appendChange("選択した WBS を複製");
  persist();
  renderAll();
}

function deleteSelected() {
  const ids = [...state.selectedIds];
  if (!ids.length) return;
  deleteTasks(ids);
}

function deleteTasks(ids) {
  const selected = new Set(ids);
  const candidate = state.plan.wbs.filter((task) => !selected.has(task.id));
  try {
    prepareProjectPlan({ ...state.plan, wbs: candidate });
    assertWbsOrder(candidate);
  } catch (error) {
    showToast(`削除できません。子作業や関連先を確認してください。${error instanceof Error ? error.message : ""}`);
    return;
  }
  if (!confirm(`${ids.length} 件の WBS を削除しますか？`)) return;
  recordChange();
  state.plan.wbs = candidate;
  ids.forEach((id) => state.selectedIds.delete(id));
  appendChange(`${ids.length} 件の WBS を削除`);
  persist();
  renderAll();
  showToast("選択した作業を削除しました");
}

function deleteTask(taskId) {
  const task = state.plan.wbs.find((item) => item.id === taskId);
  if (task) deleteTasks([taskId]);
}

// ==========================================
// 9. ダイアログ保存ハンドラー
// ==========================================
function saveTaskForm(event) {
  event.preventDefault();
  const id = $("#taskIdInput").value.trim();
  const name = $("#taskName").value.trim();
  const start = $("#taskStart").value;
  const end = $("#taskEnd").value;
  if (!id || !name || !start || !end) return;

  if (end < start) {
    $("#taskFormError").textContent = "計画終了日は計画開始日以降に設定してください。";
    return;
  }

  const existingId = $("#taskId").value;
  const previous = existingId ? state.plan.wbs.find((item) => item.id === existingId) : null;
  let nextStatus = $("#taskStatus").value;
  let nextPct = Number($("#taskPct").value);
  if (previous && nextStatus !== previous.status && !canChangeWbsStatus(previous.status, nextStatus, wbsStatuses())) {
    $("#taskFormError").textContent = "この状態へは直接変更できません。";
    return;
  }
  if (previous && nextPct !== Number(previous.pct) && nextStatus === previous.status) {
    const derived = wbsStatusForPct(previous.status, Number(previous.pct) || 0, nextPct, wbsStatuses());
    if (!derived.ok) {
      $("#taskFormError").textContent = derived.reason;
      return;
    }
    nextStatus = derived.status;
  }
  if (previous && (Number(previous.pct) || 0) === 0 && nextPct === 100 && !canChangeWbsStatus(previous.status, "done", wbsStatuses())) {
    $("#taskFormError").textContent = "未着手の進捗率を 100% に直接変更することはできません。まず進行中にしてください。";
    return;
  }
  if (previous && nextStatus !== previous.status) {
    const nextKind = statusKind(nextStatus, wbsStatuses());
    if (nextKind === "done") nextPct = 100;
    else if (nextKind === "todo") nextPct = 0;
    else if (nextKind === "in_progress" && (nextPct === 0 || nextPct >= 100)) nextPct = 50;
  }
  const evidence = $("#taskEvidence").value.trim();
  const becomingDone = statusKind(nextStatus, wbsStatuses()) === "done" && (!previous || statusKind(previous.status, wbsStatuses()) !== "done");
  if (becomingDone && $("#taskAcceptance").value.trim() && !evidence) {
    $("#taskFormError").textContent = "受入条件がある作業は、完了証拠を記入してから完了にしてください。";
    return;
  }

  const relationsRaw = $("#taskRelations").value.trim();
  const relations = relationsRaw ? relationsRaw.split(",").map((s) => {
    const parts = s.trim().split(":");
    return { predecessorId: parts[0], type: parts[1] || "FS", lagDays: Number(parts[2]) || 0 };
  }) : [];

  const forecastEnd = $("#taskForecastEnd").value;
  const taskData = {
    ...(previous || {}),
    id,
    level: Number($("#taskLevel").value),
    name,
    type: $("#taskType").value,
    status: nextStatus,
    owner: $("#taskOwner").value.trim() || "GAO",
    sprint: $("#taskSprint").value.trim(),
    start,
    end,
    forecastEnd: forecastEnd || undefined,
    effortDays: Number($("#taskEffort").value),
    pct: nextPct,
    actualStart: $("#taskActualStart").value || undefined,
    actualEnd: $("#taskActualEnd").value || undefined,
    actualEffort: Number($("#taskActualEffort").value) || 0,
    deliverable: $("#taskDeliverable").value.trim(),
    acceptance: $("#taskAcceptance").value.trim(),
    evidence,
    relations,
    dependsOn: relations.map((relation) => relation.predecessorId),
  };

  let candidateWbs = [...state.plan.wbs];
  if (existingId) {
    const index = candidateWbs.findIndex((item) => item.id === existingId);
    if (index < 0) {
      $("#taskFormError").textContent = "編集対象の作業が見つかりません。";
      return;
    }
    if (existingId === id) candidateWbs[index] = taskData;
    else {
      candidateWbs.splice(index, 1);
      try {
        candidateWbs = insertWbsTask(candidateWbs, taskData);
      } catch (error) {
        $("#taskFormError").textContent = error instanceof Error ? error.message : "作業を配置できませんでした。";
        return;
      }
    }
  } else {
    try {
      candidateWbs = insertWbsTask(candidateWbs, taskData);
    } catch (error) {
      $("#taskFormError").textContent = error instanceof Error ? error.message : "作業を配置できませんでした。";
      return;
    }
  }
  try {
    prepareProjectPlan({ ...state.plan, wbs: candidateWbs });
    assertWbsOrder(candidateWbs);
  } catch (error) {
    $("#taskFormError").textContent = error instanceof Error ? error.message : "作業を検証できませんでした。";
    return;
  }

  recordChange();
  state.plan.wbs = candidateWbs;
  appendChange(existingId ? `WBS「${name}」を編集` : `WBS「${name}」を追加`);

  persist();
  $("#taskDialog").close();
  renderAll();
  showToast("作業を保存しました");
}

function saveRaidForm(event) {
  event.preventDefault();
  const title = $("#raidTitle").value.trim();
  const response = $("#raidResponse").value.trim();
  if (!title || !response) return showToast("タイトルと対応方針を入力してください");
  recordChange();
  state.plan.raid.push({
    id: `raid-${Date.now()}`,
    type: $("#raidType").value,
    title,
    impact: $("#raidImpact").value,
    likelihood: $("#raidLikelihood").value,
    owner: $("#raidOwner").value.trim() || "GAO",
    response,
    status: "open",
    dueDate: $("#raidDue").value,
    wbsId: $("#raidWbs").value.trim(),
  });
  appendChange(`RAID「${title}」を追加`);
  persist();
  $("#raidDialog").close();
  renderAll();
  showToast("管理項目を追加しました");
}

function renderHolidayList() {
  const container = $("#holidayList");
  if (!container) return;
  const holidays = state.holidayDraft || state.plan.calendar?.holidays || [];
  if (!holidays.length) {
    container.innerHTML = '<div class="empty-state">登録されている休日はありません。</div>';
    return;
  }
  container.innerHTML = holidays.map((h, i) => `
    <div class="holiday-list-item">
      <strong>${escapeHtml(h.date)}</strong>
      <span>${escapeHtml(h.name)}</span>
      <button type="button" data-remove-holiday="${i}">削除</button>
    </div>
  `).join("");

  $$("[data-remove-holiday]").forEach((btn) => btn.addEventListener("click", () => {
    const idx = Number(btn.dataset.removeHoliday);
    state.holidayDraft.splice(idx, 1);
    renderHolidayList();
  }));
}

function saveHolidays(event) {
  event.preventDefault();
  recordChange();
  state.plan.calendar = state.plan.calendar || {};
  state.plan.calendar.weekendAutoHoliday = $("#weekendHoliday").checked;
  state.plan.calendar.holidays = state.holidayDraft || state.plan.calendar.holidays || [];
  state.holidayDraft = null;
  appendChange("休日設定を更新");
  persist();
  $("#holidayDialog").close();
  renderAll();
  showToast("休日設定を保存しました");
}

function meetingFromForm() {
  const weekdays = $$('input[name="meetingWeekday"]:checked').map((el) => el.value);
  return {
    name: $("#meetingName").value.trim(),
    dayOfWeek: weekdays[0] || "1",
    frequency: $("#meetingFrequency").value,
    interval: Number($("#meetingInterval").value) || 1,
    startDate: $("#meetingStartDate").value,
    endDate: $("#meetingEndDate").value,
    endMode: $("#meetingEndMode").value,
    count: Number($("#meetingCount").value) || 8,
    startTime: $("#meetingStartTime").value,
    endTime: $("#meetingEndTime").value,
    location: $("#meetingLocation").value.trim(),
    attendees: $("#meetingAttendees").value.trim(),
    description: $("#meetingDescription").value.trim(),
    weekdays,
  };
}

function saveMeetingForm(event) {
  event.preventDefault();
  recordChange();
  const meeting = meetingFromForm();
  state.plan.calendar = state.plan.calendar || {};
  state.plan.calendar.regularMeetings = [meeting];
  appendChange("定例会議設定を更新");
  persist();
  $("#meetingDialog").close();
  renderAll();
  showToast("定例会議を保存しました");
}

function renderDecisionCards() {
  const container = $("#decisionBoard");
  if (!container || !state.plan) return;
  const today = localToday();
  const decisions = state.plan.decisions || [];
  if (!decisions.length) {
    container.innerHTML = '<div class="empty-state">意思決定はまだありません。</div>';
    return;
  }
  container.innerHTML = decisions.map((item) => {
    const overdue = isOverdue(item.dueDate, today, item.status);
    const options = Array.isArray(item.options) ? item.options.join(" / ") : item.options || "";
    return `
      <article class="raid-card${overdue ? " is-overdue" : ""}">
        <header>
          <span class="raid-type">意思決定</span>
          <span class="wbs-status">${item.status === "decided" ? "決定済み" : "未決"}</span>
        </header>
        <h3>${escapeHtml(item.question)}</h3>
        <p>${escapeHtml(item.recommendation || item.note || options || "")}</p>
        <div class="raid-meta">
          <span>決定者 ${escapeHtml(item.decider || "未設定")}</span>
          <span>${overdue ? `${daysPast(item.dueDate, today)}日超過` : `期限 ${escapeHtml(item.dueDate || "-")}`}</span>
          <span>WBS ${escapeHtml(item.wbsId || "-")}</span>
        </div>
        ${item.status === "decided" ? "" : `<button type="button" class="button button-quiet" data-decide="${escapeAttr(item.id)}">決定済みにする</button>`}
      </article>
    `;
  }).join("");
  container.querySelectorAll("[data-decide]").forEach((button) => {
    button.addEventListener("click", () => decideItem(button.dataset.decide));
  });
}

function saveDecisionForm(event) {
  event.preventDefault();
  const question = $("#decisionQuestion").value.trim();
  if (!question) return showToast("論点を入力してください");
  recordChange();
  state.plan.decisions.push({
    id: `D-${Date.now()}`,
    question,
    options: $("#decisionOptions").value.trim(),
    recommendation: $("#decisionRecommendation").value.trim(),
    decider: $("#decisionDecider").value.trim(),
    dueDate: $("#decisionDue").value,
    decidedAt: "",
    status: "open",
    wbsId: $("#decisionWbs").value.trim(),
    note: $("#decisionNote").value.trim(),
  });
  appendChange(`意思決定「${question}」を追加`);
  persist();
  $("#decisionDialog").close();
  renderAll();
  showToast("意思決定を追加しました");
}

function decideItem(id) {
  const item = (state.plan.decisions || []).find((decision) => decision.id === id);
  if (!item || item.status === "decided") return;
  recordChange();
  item.status = "decided";
  item.decidedAt = localToday();
  appendChange(`意思決定「${item.question}」を決定`);
  persist();
  renderAll();
  showToast("意思決定を決定済みにしました");
}

let weeklyDraft = null;

function reportOptions() {
  const kind = state.reportKind || "week";
  const options = { statusDate: $("#reportStatusDate").value, periodKind: kind };
  if (kind === "rolling") {
    if ($("#reportPeriodStart").value) options.periodStart = $("#reportPeriodStart").value;
    if ($("#reportPeriodEnd").value) options.periodEnd = $("#reportPeriodEnd").value;
  }
  return options;
}

function renderSlipChart(counts) {
  if (!counts) return '<p class="board-empty">基線がないため、終了日のずれは出せません。</p>';
  const parts = [
    { label: "遅れ", count: counts.behind, color: "#e11d48" },
    { label: "差なし", count: counts.same, color: "#64748b" },
    { label: "前倒し", count: counts.ahead, color: "#0f766e" },
    { label: "比較不能", count: counts.unknown, color: "#cbd5e1" },
  ].filter((part) => part.count > 0);
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  if (!total) return '<p class="board-empty">比較する作業がありません。</p>';
  const bars = parts.map((part) => `<i style="--w:${(part.count / total) * 100}%;--bar:${part.color}" title="${escapeHtml(part.label)} ${part.count}"></i>`).join("");
  const legend = parts.map((part) => `<li><i style="--bar:${part.color}"></i>${escapeHtml(part.label)} ${part.count}</li>`).join("");
  return `<div class="stack" role="img" aria-label="基線比較 ${total}件">${bars}</div><ul class="stack-legend">${legend}</ul>`;
}

function renderReportAttention(plan, statusDate) {
  const tasks = plan.wbs || [];
  const calendar = plan.calendar || {};
  const leaves = tasks.filter((task) => !hasChildTasks(tasks, task.id));
  const delayed = leaves.filter((task, index) => isTaskDelayed(task, calculateTaskSummary(tasks, task, index), statusDate, calendar));
  const overdueRaid = (plan.raid || []).filter((item) => isOverdue(item.dueDate, statusDate, item.status));
  const openDecisions = (plan.decisions || []).filter((item) => item.status !== "decided");
  const lines = [
    ...delayed.slice(0, 6).map((task) => `遅延 ${task.id} ${task.name}`),
    ...overdueRaid.slice(0, 4).map((item) => `期限超過 ${item.title}`),
    ...openDecisions.slice(0, 4).map((item) => `未決 ${item.question}`),
  ];
  if (!lines.length) return '<p class="board-empty">遅延、期限超過、未決の意思決定はありません。</p>';
  return `<ul class="report-points">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
}

function openWeeklyReport() {
  state.reportKind = "week";
  $("#reportStatusDate").value = getStatusDate(state.plan);
  $("#reportPeriodStart").value = "";
  $("#reportPeriodEnd").value = "";
  activateView("reports");
  updateWeeklyReport();
  refreshWeeklySnapshots();
}

function updateWeeklyReport() {
  if (!state.plan) return;
  try {
    if (!$("#reportStatusDate").value) $("#reportStatusDate").value = getStatusDate(state.plan);
    const context = weeklyReportContext(state.plan, reportOptions());
    const markdown = buildWeeklyReport(state.plan, context);
    weeklyDraft = { markdown, context };
    state.reportKind = context.periodKind;
    $("#reportStatusDate").value = context.statusDate;
    $("#reportPeriodStart").value = context.periodStart;
    $("#reportPeriodEnd").value = context.periodEnd;
    $("#reportPeriodStart").disabled = context.periodKind !== "rolling";
    $("#reportPeriodEnd").disabled = context.periodKind !== "rolling";
    $("#reportTitle").textContent = REPORT_TITLES[context.periodKind];
    $("#reportPeriodLabel").textContent = `${REPORT_KIND_LABELS[context.periodKind]}：${context.periodStart} から ${context.periodEnd}`;
    $$(".report-kind").forEach((button) => button.classList.toggle("is-active", button.dataset.reportKind === context.periodKind));
    const tasks = state.plan.wbs || [];
    const leaves = tasks.filter((task) => !hasChildTasks(tasks, task.id));
    const health = projectHealth(tasks, context.statusDate, state.plan.calendar || {});
    const overdueRaid = (state.plan.raid || []).filter((item) => isOverdue(item.dueDate, context.statusDate, item.status)).length;
    const openDecisions = (state.plan.decisions || []).filter((item) => item.status !== "decided").length;
    const slip = baselineSlipCounts(state.plan);
    const cards = [
      ["遅延", String(health.delayedCount ?? 0)],
      ["期限超過", String(overdueRaid)],
      ["未決", String(openDecisions)],
      ["基線から遅れ", slip ? String(slip.behind) : "基線なし"],
    ];
    $("#reportMetrics").innerHTML = cards.map(([label, value]) => `<article class="metric"><span class="metric-label">${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></article>`).join("");
    $("#reportProgress").innerHTML = renderProgressChart(health.plannedPct, health.actualPct, health.variancePct);
    $("#reportStatus").innerHTML = renderStatusChart(leaves, state.plan.masters?.statuses || []);
    $("#reportSlip").innerHTML = renderSlipChart(slip);
    $("#reportAttention").innerHTML = renderReportAttention(state.plan, context.statusDate);
    $("#weeklyPreview").textContent = markdown;
    $("#weeklyError").textContent = "";
    $("#downloadWeeklyButton").disabled = false;
    $("#saveWeeklySnapshotButton").disabled = false;
  } catch (error) {
    weeklyDraft = null;
    $("#weeklyPreview").textContent = "";
    $("#weeklyError").textContent = error.message;
    $("#downloadWeeklyButton").disabled = true;
    $("#saveWeeklySnapshotButton").disabled = true;
  }
}

function renderWeeklySnapshotList(records) {
  const list = $("#weeklySnapshots");
  const projectId = weeklyProjectId(state.plan);
  const items = [];
  let broken = 0;
  for (const record of records) {
    if (!record.ok) {
      broken += 1;
      continue;
    }
    if (record.projectId !== projectId) continue;
    const snapshot = record.snapshot;
    const label = `${snapshot.statusDate} ${snapshot.period.start}–${snapshot.period.end}`;
    items.push(`<li><button type="button" class="button button-quiet" data-weekly-snapshot="${escapeHtml(record.id)}">原文を取得</button><span>${escapeHtml(label)}</span></li>`);
  }
  if (broken) items.push(`<li>検証できない保存データが ${broken} 件あります。削除や上書きはしません。</li>`);
  list.innerHTML = items.length ? items.join("") : "<li>このプロジェクトの保存済み週次報告はありません。</li>";
}

async function refreshWeeklySnapshots() {
  try {
    renderWeeklySnapshotList(await listWeeklySnapshots());
  } catch (error) {
    $("#weeklySnapshots").innerHTML = `<li>${escapeHtml(error.message)}</li>`;
  }
}

async function saveCurrentWeeklySnapshot() {
  if (!weeklyDraft) return;
  $("#saveWeeklySnapshotButton").disabled = true;
  try {
    const saved = await saveWeeklySnapshot({
      markdown: weeklyDraft.markdown,
      context: weeklyDraft.context,
      plan: state.plan,
    });
    $("#weeklyError").textContent = "";
    await refreshWeeklySnapshots();
    showToast(`週次報告を保存しました。ID ${saved.id}`);
  } catch (error) {
    $("#weeklyError").textContent = error.message;
  } finally {
    $("#saveWeeklySnapshotButton").disabled = !weeklyDraft;
  }
}

async function downloadStoredWeeklySnapshot(id) {
  try {
    const stored = await readWeeklySnapshot(id);
    const blob = new Blob([stored.bytes], { type: stored.mimeType });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${id}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
  } catch (error) {
    $("#weeklyError").textContent = error.message;
  }
}

function downloadWeeklyReport() {
  const markdown = weeklyDraft?.markdown;
  if (!markdown) return;
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  const kind = weeklyDraft?.context?.periodKind || "week";
  link.download = `${state.plan.meta.projectCode || "pmo"}-${kind}.md`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function openBaselineDialog() {
  $("#baselineForm").reset();
  $("#baselineStatusDate").value = getStatusDate(state.plan);
  $("#baselineAuthor").value = state.actor || state.plan.meta.pm || "";
  $("#baselineError").textContent = "";
  $("#baselineDialog").showModal();
}

function freezeCurrentBaseline(event) {
  event.preventDefault();
  const errorEl = $("#baselineError");
  if (!$("#baselineConfirm").checked) {
    errorEl.textContent = "取消・やり直し履歴の消去を確認してください。";
    $("#baselineConfirm").focus();
    return;
  }
  let candidate;
  let baseline;
  try {
    let snapshot = repository.load();
    let raw = snapshot ? JSON.parse(snapshot.raw) : clone(state.plan);
    if (JSON.stringify(acceptPlan(raw).plan) !== JSON.stringify(acceptPlan(state.plan).plan)) {
      throw new Error("保存済みデータが現在の画面と異なります。再読み込みして確認してください。");
    }
    baseline = {
      ...freezeBaseline(state.plan, new Date().toISOString(), $("#baselineAuthor").value.trim()),
      statusDate: $("#baselineStatusDate").value,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      retrospectiveReason: $("#baselineReason").value.trim(),
      note: $("#baselineNote").value.trim(),
    };
    raw.baselines = [...(raw.baselines || []), baseline];
    raw.changeLog = [...(raw.changeLog || []), {
      version: `1.0.${(raw.changeLog || []).length + 1}`,
      date: localToday(),
      author: baseline.author,
      note: `基線 ${baseline.id} を凍結`,
    }];
    candidate = acceptPlan(raw).plan;
    if (!snapshot) {
      if (repository.load()) throw new Error("保存済みデータが別の画面で作成されました。再読み込みしてください。");
      repository.save(state.plan);
      snapshot = repository.load();
      if (!snapshot || snapshot.raw !== JSON.stringify(state.plan)) throw new Error("元データの保存を確認できませんでした。");
    }
    repository.replace(snapshot, raw);
    if (repository.load()?.raw !== JSON.stringify(raw)) throw new Error("保存結果を確認できませんでした。再読み込みして確認してください。");
  } catch (error) {
    const message = String(error?.message || "不明なエラーが発生しました。")
      .replace(/計画データの baselines\[\d+\]\.statusDate が不正です/g, "基線の状態日が不正です")
      .replace(/計画データの baselines\[\d+\]\.author が不正です/g, "申告者が不正です")
      .replace(/計画データの baselines\[\d+\]\.retrospectiveReason が不正です/g, "事後設定の理由が不正です");
    errorEl.textContent = `凍結を確認できませんでした。保存データを確認してください。${message}`;
    return;
  }
  state.plan = candidate;
  state.snapshots = [];
  state.future = [];
  $("#baselineDialog").close();
  renderAll();
  showToast(`基線 ${baseline.id} を凍結しました。取消・やり直し履歴は消去されました。`);
}

async function exportExcelPlan() {
  const ExcelJS = globalThis.ExcelJS;
  if (!ExcelJS) return showToast("Excel ライブラリを読み込めませんでした");
  const buffer = await exportPlanBuffer(ExcelJS, state.plan);
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${state.plan.meta.projectCode || "pmo"}-plan.xlsx`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("Excel を書き出しました");
}

function checkImportedBaselines(candidate) {
  const result = assessBaselineImport(state.plan, candidate);
  if (!result.allowed) {
    window.alert(result.message);
    return null;
  }
  return result;
}

async function importExcelPlan(file) {
  const ExcelJS = globalThis.ExcelJS;
  if (!ExcelJS) return showToast("Excel ライブラリを読み込めませんでした");
  try {
    const restored = await importPlanBuffer(ExcelJS, await file.arrayBuffer());
    const prepared = acceptPlan(restored);
    const baselineCheck = checkImportedBaselines(prepared.plan);
    if (!baselineCheck) return;
    if (prepared.migrated) downloadPlanFile(prepared.before, `${file.name.replace(/\.xlsx$/i, "")}-before-schema-1.json`);
    recordChange();
    state.plan = prepared.plan;
    appendChange(`Excel「${file.name}」を取り込み`);
    persist();
    renderAll();
    showToast(baselineCheck.addedIds.length
      ? "Excel を取り込みました。追加基線の回溯理由は確認していません。"
      : "Excel を取り込みました");
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Excel を読み込めませんでした");
  }
}

// ==========================================
// 10. 全体描画 & 初期化 (Boot)
// ==========================================
function renderAll() {
  renderOverview();
  renderWbs();
  renderTickets();
  renderRaidCards(state.plan.raid, localToday());
  renderDecisionCards();
  renderHistoryList(state.plan.changeLog);
  updateHistoryButtons();
  updateWeeklyReport();
}

function renderTickets() {
  if (!state.plan) return;
  renderTicketBoard({
    tickets: state.plan.tickets || [],
    actor: state.actor,
    today: localToday(),
    selectedId: state.selectedTicketId,
    queue: state.ticketQueue,
    people: collectPeople(state.plan, state.actor),
  });
}

function runTicketAction(id, action, payload) {
  const index = (state.plan.tickets || []).findIndex((item) => item.id === id);
  if (index < 0) return;
  try {
    const result = applyAction(state.plan.tickets[index], action, state.actor, payload, localTimestamp());
    recordChange();
    state.plan.tickets[index] = result.ticket;
    const note = result.ticket.history?.[result.ticket.history.length - 1]?.note || action;
    appendChange(`課題 ${id}: ${note}`);
    persist();
    renderAll();
    showToast(result.warning || "課題を更新しました");
  } catch (error) {
    showToast(error.message);
  }
}

function saveTicketForm(event) {
  event.preventDefault();
  const title = $("#ticketTitle").value.trim();
  const dueDate = $("#ticketDue").value;
  if (!state.actor) {
    showToast("操作者を選択してください。");
    return;
  }
  if (!title || !dueDate) return;
  const unknown = $("#ticketBallUnknown").checked;
  let created = createTicket({
    id: `T-${Date.now()}`,
    title,
    reporter: state.actor,
    assignee: unknown ? state.actor : ($("#ticketAssignee").value.trim() || state.actor),
    dueDate,
    wbsId: $("#ticketWbs").value.trim(),
    today: localToday(),
  });
  if (unknown) created = applyAction(created, "markBallUnknown", state.actor, {}, localTimestamp()).ticket;
  recordChange();
  state.plan.tickets = state.plan.tickets || [];
  state.plan.tickets.push(created);
  state.selectedTicketId = created.id;
  state.ticketQueue = null;
  appendChange(`課題「${title}」を起票`);
  persist();
  $("#ticketDialog").close();
  renderAll();
  showToast("課題を起票しました");
}

function saveManualStatus(event) {
  event.preventDefault();
  const errorEl = $("#manualStatusError");
  const entry = {
    status: $("#manualStatusValue").value,
    reason: $("#manualStatusReason").value.trim(),
    effectiveFrom: $("#manualStatusFrom").value,
    effectiveUntil: $("#manualStatusUntil").value,
    declaredBy: $("#manualStatusDeclarer").value.trim(),
    recordedAt: new Date().toISOString(),
  };
  const assessment = assessManualStatus(currentGovernance(state.plan).status, entry, getStatusDate(state.plan));
  if (!assessment.valid) {
    errorEl.textContent = assessment.errors.join("。");
    return;
  }
  try {
    const snapshot = repository.load();
    let raw = clone(state.plan);
    if (snapshot) {
      raw = JSON.parse(snapshot.raw);
      const stored = acceptPlan(raw).plan;
      if (JSON.stringify(stored) !== JSON.stringify(state.plan)) {
        throw new Error("保存済みデータが現在の画面と異なります。再読み込みして確認してください。");
      }
    }
    raw.manualStatusHistory = [...(raw.manualStatusHistory || []), entry];
    const candidate = acceptPlan(raw).plan;
    if (snapshot) repository.replace(snapshot, raw);
    else repository.save(raw);
    state.plan = candidate;
    state.snapshots = [];
    state.future = [];
    updateHistoryButtons();
    errorEl.textContent = "";
    event.target.reset();
    renderAll();
    showToast("手入力状態を記録しました。以前の操作の取消履歴は消去されました。");
  } catch (error) {
    errorEl.textContent = `記録できませんでした。計画は変更していません。${error.message}`;
  }
}

function setRange(mode) {
  if (mode === "project") {
    state.rangeDays = daysBetween(state.plan.meta.planStart, state.plan.meta.planEnd);
    state.rangeStart = dayNumber(state.plan.meta.planStart);
  } else {
    state.rangeDays = Number(mode);
    state.rangeStart = dayNumber(getStatusDate(state.plan)) - Math.floor(state.rangeDays / 3);
  }
  $("#rangeStartInput").value = isoDate(state.rangeStart);
  $("#rangeEndInput").value = isoDate(state.rangeStart + state.rangeDays - 1);
  renderWbs();
}

function applyManualRange() {
  const start = $("#rangeStartInput").value;
  const end = $("#rangeEndInput").value;
  if (!start || !end || end < start) return showToast("開始日と終了日を正しく設定してください");
  state.rangeStart = dayNumber(start);
  state.rangeDays = daysBetween(start, end);
  renderWbs();
}

function changeRange(offset) {
  state.rangeStart += offset;
  $("#rangeStartInput").value = isoDate(state.rangeStart);
  $("#rangeEndInput").value = isoDate(state.rangeStart + state.rangeDays - 1);
  renderWbs();
}

function exportPlan() {
  const blob = new Blob([JSON.stringify(state.plan, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${state.plan.meta.projectCode || "project-plan"}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast("計画データを出力しました");
}

async function importPlan(file) {
  try {
    const imported = JSON.parse(await file.text());
    const prepared = acceptPlan(imported);
    const baselineCheck = checkImportedBaselines(prepared.plan);
    if (!baselineCheck) return;
    if (prepared.migrated) downloadPlanFile(prepared.before, `${file.name.replace(/\.json$/i, "")}-before-schema-1.json`);
    recordChange();
    state.plan = prepared.plan;
    appendChange("計画データを取り込み");
    persist();
    renderAll();
    showToast(baselineCheck.addedIds.length
      ? "計画データを取り込みました。追加基線の回溯理由は確認していません。"
      : "計画データを取り込みました");
  } catch (error) {
    showToast(`計画データの取り込みに失敗しました: ${error.message}`);
  }
}

async function boot() {
  let saved = repository.load();
  let prepared;
  while (saved) {
    try {
      let raw;
      try {
        raw = JSON.parse(saved.raw);
      } catch {
        throw new Error("JSON の形式が正しくありません。");
      }
      prepared = acceptPlan(raw);
      break;
    } catch (error) {
      await recoverStoredPlan(saved, error.message);
      saved = repository.load();
    }
  }
  if (!saved) prepared = acceptPlan(await repository.loadSeed());
  if (saved && (prepared.migrated || saved.legacy)) {
    await confirmSchemaBackup(saved);
    repository.replace(saved, prepared.plan);
  }
  state.plan = prepared.plan;
  state.actor = localStorage.getItem(ACTOR_KEY) || state.plan.meta.pm || "";
  const actorInput = $("#actorInput");
  if (actorInput) actorInput.value = state.actor;
  if (state.actor) localStorage.setItem(ACTOR_KEY, state.actor);
  state.rangeDays = daysBetween(state.plan.meta.planStart, state.plan.meta.planEnd);
  state.rangeStart = dayNumber(state.plan.meta.planStart);
  $("#rangeSelect").value = "project";
  $("#rangeStartInput").value = state.plan.meta.planStart;
  $("#rangeEndInput").value = state.plan.meta.planEnd;
  renderAll();
  activateView("wbs");
  showProductVersion();
  setTimeout(renderWbs, 0);
}

async function showProductVersion() {
  try {
    const response = await fetch("/VERSION", { cache: "no-store" });
    if (!response.ok) return;
    const version = (await response.text()).trim();
    if (!version) return;
    const label = version.startsWith("Ver") ? version : `Ver ${version}`;
    const app = $("#appVersion");
    if (app) app.textContent = label;
    const footer = $("#productVersion");
    if (footer) footer.textContent = label;
  } catch {
    // ファイルを直接開いたときは HTML に書いた版のままにする
  }
}

async function loadDevelopmentSample() {
  if (!window.confirm("今の計画を開発サンプルで置き換えます。よろしいですか？")) return;
  const prepared = acceptPlan(await repository.loadSeed());
  if (refuseReplacement(prepared.plan, "開発サンプルの読み込み")) return;
  recordChange();
  state.plan = prepared.plan;
  appendChange("開発サンプルを読み込み");
  persist();
  renderAll();
  showToast("開発サンプルを読み込みました");
}

async function loadShowcaseSample() {
  if (!window.confirm("現在の計画を半年デモに置き換えます。必要な場合は先に計画データを出力してください。よろしいですか？")) return;
  const response = await fetch("/examples/showcase/project-plan.json");
  if (!response.ok) throw new Error("半年デモを読み込めませんでした。");
  const prepared = acceptPlan(await response.json());
  if (refuseReplacement(prepared.plan, "半年デモの読み込み")) return;
  recordChange();
  state.plan = prepared.plan;
  state.collapsed.clear();
  state.selectedIds.clear();
  state.search = "";
  state.filter = "all";
  $("#taskSearch").value = "";
  $("#taskFilter").value = "all";
  $("#rangeSelect").value = "90";
  setRange("90");
  appendChange("半年デモを読み込み");
  persist();
  renderAll();
  showToast("半年デモを読み込みました。表示期間は変更できます。");
}

function saveHistoryForm(event) {
  event.preventDefault();
  const note = $("#historyNote").value.trim();
  if (!note) return;
  recordChange();
  appendChange(note);
  persist();
  $("#historyNote").value = "";
  $("#historyDialog").close();
  renderAll();
  showToast("変更履歴を追加しました");
}

// ==========================================
// 11. グローバルイベントリスナー
// ==========================================
$$(".nav-link").forEach((button) => button.addEventListener("click", () => {
  activateView(button.dataset.view);
  if (button.dataset.view === "wbs") setTimeout(renderWbs, 0);
}));

$("#menuToggle")?.addEventListener("click", () => {
  const toggle = $("#menuToggle");
  setViewMenu(toggle.getAttribute("aria-expanded") !== "true");
});

document.addEventListener("pointerdown", (event) => {
  if (event.target.closest("#appNav") || event.target.closest("#menuToggle")) return;
  setViewMenu(false);
});

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view-target]");
  if (!button) return;
  activateView(button.dataset.viewTarget);
  if (button.dataset.viewTarget === "wbs") setTimeout(renderWbs, 0);
});

$("#exportButton").addEventListener("click", exportPlan);
$("#loadSampleButton").addEventListener("click", () => {
  loadDevelopmentSample().catch((error) => showToast(error.message));
});
$("#loadShowcaseButton").addEventListener("click", () => {
  loadShowcaseSample().catch((error) => showToast(error instanceof Error ? error.message : "半年デモを読み込めませんでした。"));
});
$("#addHistoryButton").addEventListener("click", () => $("#historyDialog").showModal());
$("#historyForm").addEventListener("submit", saveHistoryForm);
$("#undoButton").addEventListener("click", undo);
$("#redoButton").addEventListener("click", redo);
$("#newTaskButton").addEventListener("click", () => openTaskEditDialog(state));
$("#taskForm").addEventListener("submit", saveTaskForm);
$("#importButton").addEventListener("click", () => $("#importFile").click());
$("#importFile").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) importPlan(file);
});
$("#taskFilter").addEventListener("change", (event) => { state.filter = event.target.value; renderWbs(); });
$("#rangeSelect").addEventListener("change", (event) => setRange(event.target.value));
$("#timelineScale").addEventListener("change", (event) => {
  state.timelineScale = event.target.value;
  renderWbs();
});
$("#rangeStartInput").addEventListener("change", applyManualRange);
$("#rangeEndInput").addEventListener("change", applyManualRange);
$("#taskSearch").addEventListener("input", (event) => { state.search = event.target.value; renderWbs(); });
$("#prevMonthBtn").addEventListener("click", () => changeRange(-30));
$("#prevWeekBtn").addEventListener("click", () => changeRange(-7));
$("#todayPeriod").addEventListener("click", () => {
  state.rangeStart = dayNumber(getStatusDate(state.plan)) - Math.floor(state.rangeDays / 2);
  $("#rangeStartInput").value = isoDate(state.rangeStart);
  $("#rangeEndInput").value = isoDate(state.rangeStart + state.rangeDays - 1);
  renderWbs();
});
$("#nextWeekBtn").addEventListener("click", () => changeRange(7));
$("#nextMonthBtn").addEventListener("click", () => changeRange(30));

$("#moveTaskUp").addEventListener("click", () => moveSelected(-1));
$("#moveTaskDown").addEventListener("click", () => moveSelected(1));
$("#duplicateTask").addEventListener("click", duplicateSelected);
$("#deleteSelectedTasks").addEventListener("click", deleteSelected);
$("#clearTaskSelection").addEventListener("click", () => { state.selectedIds.clear(); renderWbs(); });

$("#setHolidayButton").addEventListener("click", () => {
  state.holidayDraft = clone(state.plan.calendar?.holidays || []);
  $("#weekendHoliday").checked = state.plan.calendar?.weekendAutoHoliday ?? true;
  renderHolidayList();
  $("#holidayDialog").showModal();
});
$("#holidayForm").addEventListener("submit", saveHolidays);
$("#addJapanHolidaysButton").addEventListener("click", () => {
  const startYear = Number(state.plan.meta.planStart.slice(0, 4));
  const endYear = Number(state.plan.meta.planEnd.slice(0, 4));
  const items = [];
  for (let year = startYear; year <= endYear; year += 1) items.push(...getJapanHolidays(year));
  state.holidayDraft = state.holidayDraft || [];
  const existing = new Set(state.holidayDraft.map((h) => h.date));
  items.forEach((item) => {
    if (!existing.has(item.date)) {
      existing.add(item.date);
      state.holidayDraft.push(item);
    }
  });
  renderHolidayList();
  showToast(`${items.length} 件の日本の祝日候補を追加しました`);
});

$("#setMeetingButton").addEventListener("click", () => openMeetingDialog(state));
$("#meetingForm").addEventListener("submit", saveMeetingForm);
$("#openOutlookButton").addEventListener("click", () => {
  openOutlookLocalComposer(meetingFromForm());
});
$("#openOutlookWebButton").addEventListener("click", () => {
  openOutlookWebComposer(meetingFromForm());
});
$("#meetingEndMode").addEventListener("change", (event) => {
  $("#meetingEndDate").disabled = event.target.value === "count";
  $("#meetingCount").disabled = event.target.value !== "count";
  syncMeetingCalculation();
});
["meetingStartDate", "meetingEndDate", "meetingFrequency", "meetingInterval", "meetingCount"].forEach((id) => {
  $(`#${id}`).addEventListener("input", syncMeetingCalculation);
  $(`#${id}`).addEventListener("change", syncMeetingCalculation);
});
$$('input[name="meetingWeekday"]').forEach((input) => input.addEventListener("change", syncMeetingCalculation));

window.addEventListener("resize", () => {
  if ($("#wbsTable .schedule")) renderLightningLine(state);
});

$$("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.closeDialog).close();
    if (button.dataset.closeDialog === "holidayDialog") state.holidayDraft = null;
  });
});

$("#actorInput").addEventListener("change", () => {
  state.actor = $("#actorInput").value.trim();
  localStorage.setItem(ACTOR_KEY, state.actor);
  renderTickets();
});
$("#addTicketButton").addEventListener("click", () => {
  if (!state.actor) showToast("先に操作者を入力してください。");
  $("#ticketTitle").value = "";
  $("#ticketAssignee").value = state.actor || "";
  $("#ticketDue").value = localToday();
  $("#ticketWbs").value = "";
  $("#ticketBallUnknown").checked = false;
  $("#ticketDialog").showModal();
});
$("#ticketForm").addEventListener("submit", saveTicketForm);
$("#ticketPanel").addEventListener("click", (event) => {
  const queueButton = event.target.closest("[data-ticket-queue]");
  if (queueButton) {
    const key = queueButton.dataset.ticketQueue;
    state.ticketQueue = state.ticketQueue === key ? null : key;
    renderTickets();
    return;
  }
  const actionButton = event.target.closest("[data-ticket-action]");
  if (actionButton && state.selectedTicketId) {
    runTicketAction(state.selectedTicketId, actionButton.dataset.ticketAction, {
      commentId: actionButton.dataset.commentId,
    });
    return;
  }
  const row = event.target.closest("[data-ticket-id]");
  if (row) {
    state.selectedTicketId = row.dataset.ticketId;
    renderTickets();
  }
});
$("#ticketPanel").addEventListener("submit", (event) => {
  const form = event.target.closest("[data-ticket-form]");
  if (!form || !state.selectedTicketId) return;
  event.preventDefault();
  const data = new FormData(form);
  const kind = form.dataset.ticketForm;
  if (kind === "handoff") {
    runTicketAction(state.selectedTicketId, "handoff", {
      nextAssignee: String(data.get("nextAssignee") || ""),
      note: String(data.get("note") || ""),
    });
  } else if (kind === "due-direct") {
    runTicketAction(state.selectedTicketId, "setDueDate", { dueDate: String(data.get("dueDate") || "") });
  } else if (kind === "due-request") {
    runTicketAction(state.selectedTicketId, "requestDueChange", {
      requestedDue: String(data.get("requestedDue") || ""),
      reason: String(data.get("reason") || ""),
    });
  } else if (kind === "comment") {
    runTicketAction(state.selectedTicketId, "comment", { body: String(data.get("body") || "") });
  } else if (kind === "improve") {
    runTicketAction(state.selectedTicketId, "flagImprovement", {
      note: String(data.get("note") || ""),
      pmo: state.plan.meta?.pm || "",
    });
  }
});

$("#addRaidButton").addEventListener("click", () => {
  $("#raidOwner").value = state.plan.meta.pm || "GAO";
  $("#raidTitle").value = "";
  $("#raidResponse").value = "";
  $("#raidImpact").value = "中";
  $("#raidLikelihood").value = "中";
  $("#raidDue").value = "";
  $("#raidWbs").value = "";
  $("#raidDialog").showModal();
});
$("#raidForm").addEventListener("submit", saveRaidForm);
$("#addDecisionButton").addEventListener("click", () => {
  $("#decisionQuestion").value = "";
  $("#decisionOptions").value = "";
  $("#decisionRecommendation").value = "";
  $("#decisionDecider").value = state.plan.meta.pm || "GAO";
  $("#decisionDue").value = "";
  $("#decisionWbs").value = "";
  $("#decisionNote").value = "";
  $("#decisionDialog").showModal();
});
$("#decisionForm").addEventListener("submit", saveDecisionForm);
$("#manualStatusForm").addEventListener("submit", saveManualStatus);
$("#manualStatusForm").addEventListener("reset", () => { $("#manualStatusError").textContent = ""; });
$("#weeklyReportButton").addEventListener("click", openWeeklyReport);
document.querySelector(".report-kinds").addEventListener("click", (event) => {
  const button = event.target.closest("[data-report-kind]");
  if (!button) return;
  state.reportKind = button.dataset.reportKind;
  if (state.reportKind === "rolling") {
    $("#reportPeriodStart").value = "";
    $("#reportPeriodEnd").value = "";
  }
  updateWeeklyReport();
});
$("#reportStatusDate").addEventListener("change", () => {
  if (state.reportKind === "rolling") {
    $("#reportPeriodStart").value = "";
    $("#reportPeriodEnd").value = "";
  }
  updateWeeklyReport();
});
$("#reportPeriodStart").addEventListener("change", updateWeeklyReport);
$("#reportPeriodEnd").addEventListener("change", updateWeeklyReport);
$("#freezeBaselineButton").addEventListener("click", openBaselineDialog);
$("#baselineForm").addEventListener("submit", freezeCurrentBaseline);
$("#excelExportButton").addEventListener("click", exportExcelPlan);
$("#excelImportButton").addEventListener("click", () => $("#excelFile").click());
$("#excelFile").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) importExcelPlan(file);
});
$("#downloadWeeklyButton").addEventListener("click", downloadWeeklyReport);
$("#saveWeeklySnapshotButton").addEventListener("click", saveCurrentWeeklySnapshot);
$("#weeklySnapshots").addEventListener("click", (event) => {
  const button = event.target.closest("[data-weekly-snapshot]");
  if (button) downloadStoredWeeklySnapshot(button.dataset.weeklySnapshot);
});

// コンテキストメニューのアクション接続
$("#taskContextMenu").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || button.hidden) return;
  handleContextMenuAction(button.dataset.action, button.dataset.val);
});

$("#statusQuickMenu").addEventListener("click", (event) => {
  const button = event.target.closest("[data-status]");
  if (!button || button.hidden || !currentQuickStatusTaskId) return;
  updateTaskStatusQuick(currentQuickStatusTaskId, button.dataset.status);
  closeAllMenus();
});

const masterPanel = document.querySelector('[data-panel="masters"]');
masterPanel.addEventListener("click", (event) => {
  const draft = () => readMasterForm();
  if (event.target.id === "addPersonButton") {
    const next = draft();
    next.people.push({ name: "", group: "" });
    renderMasterBoard(next);
  } else if (event.target.id === "addStatusButton") {
    const next = draft();
    next.statuses.push({
      id: `s-${Date.now().toString(36)}`,
      label: "新しい回答待ち",
      color: "#7c3aed",
      kind: "in_progress",
    });
    renderMasterBoard(next);
  } else if (event.target.dataset.removePerson != null) {
    const next = draft();
    next.people.splice(Number(event.target.dataset.removePerson), 1);
    renderMasterBoard(next);
  } else if (event.target.dataset.removeStatus) {
    const next = draft();
    next.statuses = next.statuses.filter((status) => status.id !== event.target.dataset.removeStatus);
    renderMasterBoard(next);
  }
});
masterPanel.addEventListener("input", (event) => {
  const row = event.target.closest("[data-status-row]");
  if (!row) return;
  const color = row.querySelector('[data-field="color"]').value;
  const label = row.querySelector('[data-field="label"]').value || "状態";
  const chip = row.querySelector(".status-chip");
  chip.textContent = label;
  chip.setAttribute("style", chipStyle(color));
});
$("#saveMastersButton").addEventListener("click", () => {
  const draft = readMasterForm();
  const people = draft.people.filter((person) => person.name);
  if (!people.length) {
    showToast("担当者を1人以上登録してください");
    return;
  }
  const names = new Set();
  for (const person of people) {
    if (names.has(person.name)) {
      showToast(`担当者「${person.name}」が重複しています`);
      return;
    }
    names.add(person.name);
  }
  recordChange();
  state.plan.masters = normalizeMasters({ masters: { ...draft, people } });
  appendChange("マスタを更新");
  persist();
  renderAll();
  renderMasterBoard(state.plan.masters);
  showToast("マスタを保存しました");
});

// 画面外操作・スクロール・キー入力によるコンテキストメニュー自動終了制御（Windows & Web 開発標準準拠）
// 1. マウスホイール回転時（wheel）: メニュー外でのホイール操作で即座に閉じる
window.addEventListener("wheel", (e) => {
  const contextMenu = $("#taskContextMenu");
  const statusMenu = $("#statusQuickMenu");
  const isInsideMenu = e.target.closest("#taskContextMenu, #statusQuickMenu");
  if (!isInsideMenu && ((contextMenu && !contextMenu.hidden) || (statusMenu && !statusMenu.hidden))) {
    closeAllMenus();
  }
}, { passive: true });

// 2. ページおよびテーブル（.wbs-surface）等のスクロール時: 即座に閉じる
window.addEventListener("scroll", (e) => {
  const isInsideMenu = e.target.closest && e.target.closest("#taskContextMenu, #statusQuickMenu");
  if (!isInsideMenu) {
    closeAllMenus();
  }
}, { capture: true, passive: true });

// 3. ウィンドウリサイズ・フォーカス喪失（blur）時: 即座に閉じる
window.addEventListener("blur", closeAllMenus);
window.addEventListener("resize", () => {
  closeAllMenus();
  setViewMenu(false);
});

// 4. マウスダウン（pointerdown）: メニュー外をクリックした瞬間に素早く閉じる
document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("#taskContextMenu") && !e.target.closest("#statusQuickMenu") && !e.target.closest("[data-quick-status]")) {
    closeAllMenus();
  }
});

// 5. キーボード操作（Escape）/ Undo・Redo ショートカット
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeAllMenus();
    setViewMenu(false);
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key.toLowerCase() === "z") {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
  }
});

// 起動
boot().catch((error) => {
  document.body.innerHTML = `<main class="fatal-error"><h1>プロジェクトを読み込めません</h1><p>${escapeHtml(error.message)}</p></main>`;
});
