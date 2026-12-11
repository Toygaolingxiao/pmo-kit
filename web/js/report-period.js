/**
 * 報告期間。自然週は月曜から日曜、自然月は暦月。
 * 任意期間の既定は状態日を含む 7 暦日です。
 */

import { latestBaseline, slipDays } from "./schedule.js";

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function shiftDate(iso, days) {
  if (!validDate(iso) || !Number.isInteger(days)) throw new Error("日付の移動ができません。");
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function naturalWeek(statusDate) {
  if (!validDate(statusDate)) throw new Error("状態日は有効な日付で指定してください。");
  const weekday = new Date(`${statusDate}T00:00:00Z`).getUTCDay();
  const start = shiftDate(statusDate, -((weekday + 6) % 7));
  return { start, end: shiftDate(start, 6) };
}

export function naturalMonth(statusDate) {
  if (!validDate(statusDate)) throw new Error("状態日は有効な日付で指定してください。");
  const [year, month] = statusDate.split("-").map(Number);
  const start = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
  return { start, end };
}

export function rollingWindow(statusDate) {
  if (!validDate(statusDate)) throw new Error("状態日は有効な日付で指定してください。");
  return { start: shiftDate(statusDate, -6), end: statusDate };
}

export const REPORT_KIND_LABELS = {
  week: "自然週（月曜から日曜）",
  month: "自然月",
  rolling: "任意期間",
};

export const REPORT_TITLES = {
  week: "週次報告",
  month: "月次報告",
  rolling: "期間報告",
};

export function resolveReportKind(options = {}) {
  if (options.periodKind) {
    if (!Object.hasOwn(REPORT_KIND_LABELS, options.periodKind)) {
      throw new Error("報告の区切りは自然週、自然月、任意期間のいずれかです。");
    }
    return options.periodKind;
  }
  if ("periodStart" in options || "periodEnd" in options) return "rolling";
  return "week";
}

export function baselineSlipCounts(plan) {
  const baseline = latestBaseline(plan);
  if (!baseline) return null;
  const counts = { behind: 0, ahead: 0, same: 0, unknown: 0 };
  for (const task of plan?.wbs || []) {
    const frozen = (baseline.tasks || []).find((row) => row.id === task.id);
    if (!frozen || !validDate(task.end) || !validDate(frozen.end)) {
      counts.unknown += 1;
      continue;
    }
    const slip = slipDays(task.end, frozen.end);
    if (slip > 0) counts.behind += 1;
    else if (slip < 0) counts.ahead += 1;
    else counts.same += 1;
  }
  return counts;
}
