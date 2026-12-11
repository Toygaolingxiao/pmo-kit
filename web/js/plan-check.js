/**
 * 取り込む前に、描画が落ちる日付だけを見る。
 * 空や読めない日付は、開いている計画を置き換える前に返す。
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value) {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function checkDate(value, where, required) {
  if (value == null || value === "") {
    return required ? `${where} が空です` : null;
  }
  if (!isIsoDate(value)) return `${where} の日付が読めません: ${value}`;
  return null;
}

export function findPlanDateError(plan) {
  const meta = plan?.meta || {};
  for (const field of ["planStart", "planEnd", "dataDate"]) {
    const error = checkDate(meta[field], `meta.${field}`, true);
    if (error) return error;
  }
  const tasks = Array.isArray(plan?.wbs) ? plan.wbs : [];
  for (let index = 0; index < tasks.length; index += 1) {
    const task = tasks[index] || {};
    const label = task.id || task.name || index + 1;
    for (const field of ["start", "end"]) {
      const error = checkDate(task[field], `作業 ${label} の ${field}`, true);
      if (error) return error;
    }
    for (const field of ["forecastEnd", "actualStart", "actualEnd"]) {
      const error = checkDate(task[field], `作業 ${label} の ${field}`, false);
      if (error) return error;
    }
  }
  return null;
}
