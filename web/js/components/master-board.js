/**
 * マスタ登録画面。担当者と WBS 状態を計画データへ保存します。
 */

import { $, escapeHtml } from "../utils.js";
import { BUILTIN_STATUS_IDS, STATUS_KINDS, chipStyle } from "../masters.js";

function esc(value) {
  return escapeHtml(value);
}

function kindOptions(selected) {
  return STATUS_KINDS.map((kind) => `
    <option value="${kind.id}"${kind.id === selected ? " selected" : ""}>${kind.label}</option>
  `).join("");
}

export function renderMasterBoard(masters) {
  const peopleHost = $("#peopleMaster");
  const statusHost = $("#statusMaster");
  if (!peopleHost || !statusHost) return;
  const people = masters?.people || [];
  const statuses = masters?.statuses || [];

  peopleHost.innerHTML = `
    <div class="surface-heading">
      <div>
        <h3>担当者</h3>
        <p>WBS と課題で選べる人です。所属は設計、開発、Vendor のように分けられます。</p>
      </div>
      <button type="button" class="mini-button" id="addPersonButton">担当者を追加</button>
    </div>
    <div class="master-table">
      <div class="master-head"><span>名前</span><span>所属</span><span></span></div>
      ${people.map((person, index) => `
        <div class="master-row" data-person-row>
          <input data-field="name" value="${esc(person.name)}" required />
          <input data-field="group" value="${esc(person.group)}" placeholder="設計 / 開発 / Vendor" />
          <button type="button" class="mini-button" data-remove-person="${index}">削除</button>
        </div>
      `).join("")}
    </div>
  `;

  statusHost.innerHTML = `
    <div class="surface-heading">
      <div>
        <h3>状態</h3>
        <p>回答待ちは意味を「進行中」のまま、名前と色だけ分けます。</p>
      </div>
      <button type="button" class="mini-button" id="addStatusButton">状態を追加</button>
    </div>
    <div class="master-table master-status-table">
      <div class="master-head"><span>表示名</span><span>色</span><span>意味</span><span></span></div>
      ${statuses.map((status) => {
        const builtin = BUILTIN_STATUS_IDS.has(status.id);
        return `
          <div class="master-row" data-status-row data-id="${esc(status.id)}" data-builtin="${builtin ? "true" : "false"}">
            <input data-field="label" value="${esc(status.label)}" required />
            <label class="color-field"><input data-field="color" type="color" value="${esc(status.color)}" /><span class="status-chip" style="${chipStyle(status.color)}">${esc(status.label)}</span></label>
            <select data-field="kind"${builtin ? " disabled" : ""}>${kindOptions(status.kind)}</select>
            ${builtin ? "<span></span>" : `<button type="button" class="mini-button" data-remove-status="${esc(status.id)}">削除</button>`}
          </div>
        `;
      }).join("")}
    </div>
  `;
}

export function readMasterForm() {
  const people = [...document.querySelectorAll("#peopleMaster [data-person-row]")].map((row) => ({
    name: row.querySelector('[data-field="name"]').value.trim(),
    group: row.querySelector('[data-field="group"]').value.trim(),
  }));

  const statuses = [...document.querySelectorAll("#statusMaster [data-status-row]")].map((row) => ({
    id: row.dataset.id,
    label: row.querySelector('[data-field="label"]').value.trim() || row.dataset.id,
    color: row.querySelector('[data-field="color"]').value,
    kind: row.dataset.builtin === "true" ? row.dataset.id : row.querySelector('[data-field="kind"]').value,
  })).filter((status) => status.id);

  return { people, statuses };
}
