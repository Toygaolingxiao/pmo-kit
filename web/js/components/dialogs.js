/**
 * ダイアログ制御モジュール
 * タスク編集、休日設定、定例会議・Outlook連携ダイアログを管理します。
 */

import { $, $$ } from "../utils.js";
import { canChangeWbsStatus } from "../ticket-fsm.js";
import { assigneeChoices, assigneeOptionLabel } from "../masters.js";
import { getJapanHolidays } from "../holidays.js";
import { calculateMeetingOccurrences } from "./meeting-adapter.js";

/**
 * 次の推奨タスクIDを生成します。
 */
export function getNextTaskId(wbs) {
  const numbers = wbs.filter((task) => /^\d+$/.test(task.id)).map((task) => Number(task.id)).filter(Number.isSafeInteger);
  return String(Math.max(0, ...numbers) + 1);
}

function fillPersonSelect(select, plan, actor, selected) {
  const names = assigneeChoices(plan, actor, selected);
  select.replaceChildren(...names.map((name) => {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = assigneeOptionLabel(plan, name);
    return option;
  }));
  if (!names.length) return;
  select.value = names.includes(selected) ? selected : names[0];
}

function fillStatusSelect(select, plan, currentStatus, isExisting) {
  const statuses = plan?.masters?.statuses || [];
  select.replaceChildren(...statuses.map((status) => {
    const option = document.createElement("option");
    option.value = status.id;
    option.textContent = status.label;
    option.disabled = isExisting && status.id !== currentStatus && !canChangeWbsStatus(currentStatus, status.id, statuses);
    return option;
  }));
  if ([...select.options].some((option) => option.value === currentStatus)) select.value = currentStatus;
}

/**
 * タスク追加・編集ダイアログを開きます。
 */
export function openTaskEditDialog(state, taskId = null, defaults = null) {
  const task = taskId ? state.plan.wbs.find((item) => item.id === taskId) : null;
  $("#dialogTitle").textContent = task ? "作業を編集" : "作業を追加";
  $("#taskId").value = task?.id || "";
  $("#taskIdInput").value = task?.id || defaults?.id || getNextTaskId(state.plan.wbs);
  $("#taskLevel").value = task?.level ?? defaults?.level ?? $("#taskIdInput").value.split(".").length;
  $("#taskName").value = task?.name || defaults?.name || "";
  $("#taskType").value = task?.type || defaults?.type || "task";
  const status = task?.status || defaults?.status || "todo";
  fillStatusSelect($("#taskStatus"), state.plan, status, Boolean(task));
  fillPersonSelect($("#taskOwner"), state.plan, state.actor, task?.owner || defaults?.owner || state.plan.meta.pm || "GAO");
  $("#taskSprint").value = task?.sprint || defaults?.sprint || "";
  $("#taskStart").value = task?.start || defaults?.start || state.plan.meta.planStart;
  $("#taskEnd").value = task?.end || defaults?.end || state.plan.meta.planStart;
  $("#taskForecastEnd").value = task?.forecastEnd || defaults?.forecastEnd || "";
  $("#taskEffort").value = task?.effortDays ?? defaults?.effortDays ?? 1;
  $("#taskPct").value = task?.pct ?? defaults?.pct ?? 0;
  $("#taskActualStart").value = task?.actualStart || defaults?.actualStart || "";
  $("#taskActualEnd").value = task?.actualEnd || defaults?.actualEnd || "";
  $("#taskActualEffort").value = task?.actualEffort ?? defaults?.actualEffort ?? 0;
  $("#taskDeliverable").value = task?.deliverable || defaults?.deliverable || "";
  $("#taskAcceptance").value = task?.acceptance || defaults?.acceptance || "";
  $("#taskEvidence").value = task?.evidence || defaults?.evidence || "";
  $("#taskRelations").value = task?.relations?.map((relation) => `${relation.predecessorId}:${relation.type}:${relation.lagDays}`).join(", ") || task?.dependsOn?.join(", ") || "";
  $("#taskFormError").textContent = "";
  $("#taskDialog").showModal();
}

/**
 * 定例会議ダイアログを開きます。
 */
const WEEKDAY_VALUE = { mon: "1", tue: "2", wed: "3", thu: "4", fri: "5", sat: "6", sun: "0" };

export function openMeetingDialog(state) {
  const meeting = state.plan.calendar?.regularMeetings?.[0] || {};
  const frequencySelect = $("#meetingFrequency");
  const frequency = meeting.frequency ?? "weekly";
  frequencySelect.replaceChildren(...[
    ["weekly", "毎週"],
    ["biweekly", "隔週"],
    ["monthly", "毎月"],
  ].map(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    return option;
  }));
  if (!["weekly", "biweekly", "monthly"].includes(frequency)) {
    const option = document.createElement("option");
    option.value = frequency;
    option.textContent = "未対応の繰り返し（選択し直してください）";
    option.disabled = true;
    frequencySelect.appendChild(option);
  }
  $("#meetingName").value = meeting.name || "PMO 週次進捗定例";
  frequencySelect.value = frequency;
  $("#meetingInterval").value = meeting.interval ?? 1;
  $("#meetingStartDate").value = meeting.startDate ?? state.plan.meta.planStart;
  $("#meetingEndDate").value = meeting.endDate ?? state.plan.meta.planEnd;
  $("#meetingCount").value = meeting.count ?? 8;
  $("#meetingEndMode").value = meeting.endMode ?? "date";
  $("#meetingStartTime").value = meeting.startTime || "10:00";
  $("#meetingEndTime").value = meeting.endTime || "11:00";
  $("#meetingLocation").value = meeting.location || "Microsoft Teams / 会議室 A";
  $("#meetingAttendees").value = meeting.attendees || "PMO, 各チームリーダー";
  $("#meetingDescription").value = meeting.description || "進捗確認、課題・リスクの共有および意思決定の確認を行います。";

  const stored = Array.isArray(meeting.weekdays) ? meeting.weekdays : [meeting.dayOfWeek || "1"];
  const weekdays = new Set(stored.map((value) => WEEKDAY_VALUE[value] || String(value)));
  $$('input[name="meetingWeekday"]').forEach((input) => {
    input.checked = weekdays.has(input.value);
  });

  $("#meetingEndDate").disabled = $("#meetingEndMode").value === "count";
  $("#meetingCount").disabled = $("#meetingEndMode").value !== "count";

  syncMeetingCalculation();
  $("#meetingDialog").showModal();
}

/**
 * 会議回数と終了日の連動計算
 */
export function syncMeetingCalculation() {
  const frequency = $("#meetingFrequency");
  const hint = $("#meetingCalculationHint");
  const input = {
    startDate: $("#meetingStartDate").value,
    frequency: frequency.value,
    interval: $("#meetingInterval").value,
    endMode: $("#meetingEndMode").value,
    endDate: $("#meetingEndDate").value,
    count: $("#meetingCount").value,
    weekdays: $$('input[name="meetingWeekday"]:checked').map((element) => element.value),
  };
  hint.setAttribute("aria-live", "polite");
  frequency.setCustomValidity("");
  try {
    const dates = calculateMeetingOccurrences(input);
    const policy = input.frequency === "monthly" ? " 指定日がない月は月末に開催します。" : "";
    hint.textContent = input.endMode === "count"
      ? `開催予定: 全${dates.length}回（最終日: ${dates[dates.length - 1]}）。${policy}`
      : `開催予定: 期間内に${dates.length}回。${policy}`;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    frequency.setCustomValidity(error.message);
    hint.textContent = `開催予定を計算できません: ${error.message}`;
  }
}

/**
 * Outlook 会議設定（ローカルアプリ呼び出し）
 */
export function openOutlookLocalComposer(meetingData) {
  const subject = encodeURIComponent(meetingData.name || "プロジェクト定例会議");
  const body = encodeURIComponent(`${meetingData.description || ""}\n\n参加者: ${meetingData.attendees || ""}`);
  const location = encodeURIComponent(meetingData.location || "");
  const uri = `ms-outlook:compose?subject=${subject}&body=${body}&location=${location}`;

  const iframe = document.createElement("iframe");
  iframe.style.display = "none";
  document.body.appendChild(iframe);
  iframe.src = uri;
  setTimeout(() => iframe.remove(), 1000);
}

/**
 * Outlook Web 版 会議作成画面を開く
 */
export function openOutlookWebComposer(meetingData) {
  const subject = encodeURIComponent(meetingData.name || "プロジェクト定例会議");
  const body = encodeURIComponent(`${meetingData.description || ""}\n\n参加者: ${meetingData.attendees || ""}`);
  const location = encodeURIComponent(meetingData.location || "");
  const start = `${meetingData.startDate || ""}T${(meetingData.startTime || "10:00")}:00`;
  const end = `${meetingData.startDate || ""}T${(meetingData.endTime || "11:00")}:00`;
  const url = `https://outlook.office.com/calendar/0/deeplink/compose?subject=${subject}&body=${body}&location=${location}&startdt=${start}&enddt=${end}`;
  window.open(url, "_blank", "noopener,noreferrer");
}
