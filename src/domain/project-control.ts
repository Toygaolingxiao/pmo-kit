export type ProjectStatus = "GREEN" | "AMBER" | "RED" | "UNKNOWN";

export type CalendarHoliday = {
  date: string;
  name?: string;
  type?: string;
  note?: string;
};

export type HealthReport = {
  status: ProjectStatus;
  reasons: string[];
  evaluatedCount: number;
};

export type ProjectCalendar = {
  weekendAutoHoliday?: boolean;
  holidays?: CalendarHoliday[];
  weeklyMeetings?: Array<{ date: string; name?: string; startTime?: string; endTime?: string }>;
  regularMeetings?: Array<{
    name?: string;
    dayOfWeek?: string;
    frequency?: string;
    interval?: number;
    startDate?: string;
    endDate?: string;
    endMode?: string;
    count?: number;
    startTime?: string;
    endTime?: string;
    location?: string;
    attendees?: string;
    description?: string;
    weekdays?: string[];
  }>;
  weeklyMeetingRule?: {
    name: string;
    frequency?: "daily" | "weekly" | "monthly" | "yearly";
    interval?: number;
    weekday?: number;
    weekdays?: number[];
    start?: string;
    end?: string;
    startTime?: string;
    endTime?: string;
    startDate?: string;
    endDate?: string;
    endMode?: "date" | "count";
    count?: number;
  };
};

export type ControlTask = {
  id: string;
  start?: string;
  end?: string;
  pct?: number;
  status?: string;
  level?: number;
  effortDays?: number;
};

export type ProgressVariance = {
  plannedPct: number;
  actualPct: number;
  variancePct: number;
  direction: "ahead" | "behind" | "on_track" | "not_started";
};

const DAY_MS = 86_400_000;

function dayNumber(isoDate: string): number {
  const timestamp = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(timestamp)) throw new Error(`Invalid ISO date: ${isoDate}`);
  return Math.floor(timestamp / DAY_MS);
}

function isoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetweenInclusive(start: string, end: string): number {
  return Math.max(0, dayNumber(end) - dayNumber(start) + 1);
}

export function dateRange(start: string, end: string): string[] {
  const first = dayNumber(start);
  const last = dayNumber(end);
  if (last < first) throw new Error(`End date ${end} is before start date ${start}`);
  return Array.from({ length: last - first + 1 }, (_, index) => isoDate(first + index));
}

export function isWorkingDay(date: string, calendar: ProjectCalendar = {}): boolean {
  const weekday = new Date(dayNumber(date) * DAY_MS).getUTCDay();
  const weekend = weekday === 0 || weekday === 6;
  const holiday = (calendar.holidays ?? []).some((item) => item.date === date);
  return !(holiday || (calendar.weekendAutoHoliday ?? true) && weekend);
}

export function workingDaysBetween(
  start: string,
  end: string,
  calendar: ProjectCalendar = {},
): number {
  return dateRange(start, end).filter((date) => isWorkingDay(date, calendar)).length;
}

export function plannedProgress(
  start: string,
  end: string,
  dataDate: string,
  calendar: ProjectCalendar = {},
): number {
  const total = workingDaysBetween(start, end, calendar);
  if (total === 0) return 0;
  const elapsed = dateRange(start, end)
    .filter((date) => date <= dataDate && isWorkingDay(date, calendar))
    .length;
  return Math.min(100, Math.max(0, (elapsed / total) * 100));
}

export function progressVariance(
  task: Pick<ControlTask, "start" | "end" | "pct" | "status">,
  dataDate: string,
  calendar: ProjectCalendar = {},
): ProgressVariance {
  const actualPct = Math.min(100, Math.max(0, task.pct ?? 0));
  if (!task.start || !task.end || task.status === "todo" && actualPct === 0 && dataDate < task.start) {
    return { plannedPct: 0, actualPct, variancePct: 0, direction: "not_started" };
  }
  const plannedPct = plannedProgress(task.start, task.end, dataDate, calendar);
  const variancePct = Number((actualPct - plannedPct).toFixed(1));
  const direction = variancePct > 0.5 ? "ahead" : variancePct < -0.5 ? "behind" : "on_track";
  return { plannedPct: Number(plannedPct.toFixed(1)), actualPct, variancePct, direction };
}

export function averageProgress(tasks: ControlTask[]): number {
  if (tasks.length === 0) return 0;
  return Number((tasks.reduce((sum, task) => sum + (task.pct ?? 0), 0) / tasks.length).toFixed(1));
}

export function deriveHealth(
  tasks: ControlTask[],
  dataDate: string,
  calendar: ProjectCalendar = {},
): ProjectStatus {
  return projectHealth(tasks, dataDate, calendar).status;
}

const BEHIND_POINTS = 10;

export type TaskHealth = {
  plannedPct: number;
  actualPct: number;
  variancePct: number;
  direction: "ahead" | "behind" | "on_track" | "not_started" | "done";
  delayed: boolean;
  reason: string;
};

export type ProjectHealth = {
  status: ProjectStatus;
  label: string;
  reason: string;
  plannedPct: number | null;
  actualPct: number | null;
  variancePct: number | null;
  delayedCount: number;
  evaluatedCount: number;
};

type HealthTask = ControlTask & { effortDays?: number };

export function isSummaryTask(tasks: Array<{ level?: number }>, index: number): boolean {
  const current = tasks[index];
  const next = tasks[index + 1];
  if (!current || !next) return false;
  return (next.level ?? 1) > (current.level ?? 1);
}

export function leafTasks<T extends { id: string }>(tasks: T[]): T[] {
  const parentIds = new Set<string>();
  for (const task of tasks) {
    const segments = task.id.split(".");
    for (let index = 1; index < segments.length; index += 1) {
      parentIds.add(segments.slice(0, index).join("."));
    }
  }
  return tasks.filter((task) => !parentIds.has(task.id));
}

export function weightedProgress(tasks: ControlTask[]): number | null {
  const leaves = leafTasks(tasks);
  if (!leaves.length) return null;
  const totalWeight = leaves.reduce((sum, task) => {
    const effort = task.effortDays;
    return sum + (typeof effort === "number" && effort > 0 ? effort : 1);
  }, 0);
  const earned = leaves.reduce((sum, task) => {
    const effort = task.effortDays;
    const weight = typeof effort === "number" && effort > 0 ? effort : 1;
    return sum + weight * Math.min(100, Math.max(0, task.pct ?? 0)) / 100;
  }, 0);
  return totalWeight ? Number(((earned / totalWeight) * 100).toFixed(1)) : null;
}

export function deriveHealthReport(
  tasks: ControlTask[],
  dataDate: string,
  calendar: ProjectCalendar = {},
): HealthReport {
  const eligible = leafTasks(tasks).filter((task) => task.status !== "deferred");
  if (!eligible.length) {
    return { status: "UNKNOWN", reasons: ["判定対象の末端タスクがありません"], evaluatedCount: 0 };
  }
  const rows = eligible.map((task) => ({ id: task.id, health: taskHealth(task, dataDate, calendar) }));
  const reasons = rows
    .filter(({ health }) => health.delayed)
    .map(({ id, health }) => `${id}: ${health.reason}`);
  const status: ProjectStatus = rows.some(({ health }) => health.delayed && health.variancePct <= -20)
    ? "RED"
    : reasons.length
      ? "AMBER"
      : "GREEN";
  return { status, reasons, evaluatedCount: eligible.length };
}

export function taskHealth(
  task: HealthTask,
  dataDate: string,
  calendar: ProjectCalendar = {},
): TaskHealth {
  const actualPct = Math.min(100, Math.max(0, task.pct ?? 0));
  if (task.status === "done" || actualPct === 100) {
    return { plannedPct: 100, actualPct, variancePct: 0, direction: "done", delayed: false, reason: "完了している" };
  }
  if (!task.start || !task.end) {
    if (task.end && task.end < dataDate) {
      return { plannedPct: 100, actualPct, variancePct: Number((actualPct - 100).toFixed(1)), direction: "behind", delayed: true, reason: `終了日 ${task.end} を過ぎて未完了` };
    }
    return { plannedPct: 0, actualPct, variancePct: 0, direction: "not_started", delayed: false, reason: "開始日または終了日がない" };
  }
  if (task.start >= dataDate && actualPct === 0) {
    return { plannedPct: 0, actualPct, variancePct: 0, direction: "not_started", delayed: false, reason: `開始前（${task.start}）。休日を除いた計画消化はまだ見ていない` };
  }
  const plannedPct = Number(plannedProgress(task.start, task.end, dataDate, calendar).toFixed(1));
  const variancePct = Number((actualPct - plannedPct).toFixed(1));
  const direction = variancePct <= -BEHIND_POINTS ? "behind" : variancePct >= BEHIND_POINTS ? "ahead" : "on_track";
  return {
    plannedPct,
    actualPct,
    variancePct,
    direction,
    delayed: direction === "behind",
    reason: `基準日 ${dataDate}、計画消化 ${plannedPct}%（休日を除く）、実績 ${actualPct}%、差 ${variancePct}pt`,
  };
}

export function projectHealth(
  tasks: HealthTask[],
  dataDate: string,
  calendar: ProjectCalendar = {},
): ProjectHealth {
  const leaves = leafTasks(tasks).filter((task) => task.status !== "deferred");
  const rows = leaves.map((task) => taskHealth(task, dataDate, calendar));
  if (!leaves.length) {
    return {
      status: "UNKNOWN",
      label: "判定対象なし",
      reason: "判定対象の末端タスクがありません。",
      plannedPct: null,
      actualPct: null,
      variancePct: null,
      delayedCount: 0,
      evaluatedCount: 0,
    };
  }
  const weight = (task: HealthTask) => {
    const effort = task.effortDays ?? 1;
    return effort > 0 ? effort : 1;
  };
  const total = leaves.reduce((sum, task) => sum + weight(task), 0);
  const actualPct = Math.round(leaves.reduce((sum, task, index) => sum + weight(task) * rows[index].actualPct, 0) / total);
  const plannedPct = Math.round(leaves.reduce((sum, task, index) => sum + weight(task) * rows[index].plannedPct, 0) / total);
  const variancePct = actualPct - plannedPct;
  const delayedCount = rows.filter((row) => row.delayed).length;
  const status: ProjectStatus = rows.some((row) => row.delayed && row.variancePct <= -20)
    ? "RED"
    : delayedCount > 0
      ? "AMBER"
      : "GREEN";
  const label = status === "RED" ? "重大な懸念" : status === "AMBER" ? "要注意" : "順調";
  return {
    status,
    label,
    reason: `基準日 ${dataDate}。休日を除いた計画消化 ${plannedPct}%、実績 ${actualPct}%、差 ${variancePct}pt。遅延 ${delayedCount} 件。`,
    plannedPct,
    actualPct,
    variancePct,
    delayedCount,
    evaluatedCount: leaves.length,
  };
}
