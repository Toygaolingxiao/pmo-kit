/**
 * 変更履歴・RAID管理モジュール
 */

import { $, escapeHtml, STATUS_LABELS, RAID_TYPE_LABELS } from "../utils.js";
import { daysPast, exposureLabel, exposureScore, isOverdue } from "../schedule.js";

/**
 * 変更履歴リストのレンダリング
 */
export function renderHistoryList(changeLog) {
  const container = $("#historyList");
  if (!container) return;
  const history = changeLog || [];
  if (!history.length) {
    container.innerHTML = '<div class="empty-state">変更履歴はまだありません。</div>';
    return;
  }

  container.innerHTML = `
    <div class="history-header">
      <span>版</span>
      <span>更新日</span>
      <span>更新者</span>
      <span>更新内容</span>
    </div>
    ${history.map((item) => `
      <div class="history-row">
        <strong>${escapeHtml(item.version)}</strong>
        <span>${escapeHtml(item.date || item.updatedAt || "-")}</span>
        <span>${escapeHtml(item.author || item.updatedBy || "-")}</span>
        <span>${escapeHtml(item.note || item.content || "-")}</span>
      </div>
    `).join("")}
  `;
}

/**
 * RAID（リスク・課題・前提・依存）カードのレンダリング
 */
function raidLabel(type) {
  const raw = String(type || "");
  const titled = raw ? raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase() : "";
  return RAID_TYPE_LABELS[raw] || RAID_TYPE_LABELS[titled] || raw;
}

export function renderRaidCards(raidList, today = "") {
  const container = $("#raidGrid");
  if (!container) return;
  const list = raidList || [];
  if (!list.length) {
    container.innerHTML = '<div class="empty-state">管理項目はまだ登録されていません。</div>';
    return;
  }

  container.innerHTML = list.map((item) => {
    const score = exposureScore(item.impact, item.likelihood);
    const overdue = today && isOverdue(item.dueDate, today, item.status);
    return `
      <article class="raid-card${overdue ? " is-overdue" : ""}">
        <header>
          <span class="raid-type">${escapeHtml(raidLabel(item.type))}</span>
          <span class="wbs-status">${escapeHtml(STATUS_LABELS[item.status] || item.status)}</span>
        </header>
        <h3>${escapeHtml(item.title)}</h3>
        <p>${escapeHtml(item.response)}</p>
        <div class="raid-meta">
          <span>担当: ${escapeHtml(item.owner)}</span>
          <span>露出 ${escapeHtml(exposureLabel(score))}</span>
          <span>${overdue ? `${daysPast(item.dueDate, today)}日超過` : `期限 ${escapeHtml(item.dueDate || "-")}`}</span>
          <span>WBS ${escapeHtml(item.wbsId || "-")}</span>
        </div>
      </article>
    `;
  }).join("");
}
