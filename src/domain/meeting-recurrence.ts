/**
 * local は zoneId 付きのユーザー入力壁時計時刻。UTC 変換や DST の推定はしない。
 */
export type MeetingTimeZone =
  | { kind: "utc" }
  | { kind: "local"; zoneId: string };

export type Weekday = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";

type RecurrenceEnd =
  | { kind: "count"; count: number }
  | { kind: "date"; date: string };

interface RecurrenceBase {
  startDate: string;
  startTime: string;
  timeZone: MeetingTimeZone;
  interval: number;
  end: RecurrenceEnd;
  missingDatePolicy: "skip" | "clamp";
}

export type MeetingRecurrence =
  | (RecurrenceBase & { frequency: "daily" })
  | (RecurrenceBase & { frequency: "weekly"; weekdays?: Weekday[] })
  | (RecurrenceBase & { frequency: "monthly"; monthDays?: number[] })
  | (RecurrenceBase & { frequency: "yearly"; yearlyDate?: { month: number; day: number } });

export interface MeetingOccurrence {
  date: string;
  time: string;
  timeZone: MeetingTimeZone;
}

const MAX_OCCURRENCES = 10_000;
const MAX_YEAR = 9999;
const MAX_ORDINAL = daysBeforeYear(MAX_YEAR + 1) - 1;
const WEEKDAY_INDEX: Record<Weekday, number> = {
  MO: 0,
  TU: 1,
  WE: 2,
  TH: 3,
  FR: 4,
  SA: 5,
  SU: 6,
};

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function daysBeforeYear(year: number): number {
  const completedYears = year - 1;
  return completedYears * 365
    + Math.floor(completedYears / 4)
    - Math.floor(completedYears / 100)
    + Math.floor(completedYears / 400);
}

function parseDate(value: string, field: string): { parts: DateParts; ordinal: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new RangeError(`${field} は YYYY-MM-DD 形式で指定してください`);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new RangeError(`${field} に実在する日付を指定してください`);
  }

  let daysBeforeMonth = 0;
  for (let currentMonth = 1; currentMonth < month; currentMonth += 1) {
    daysBeforeMonth += daysInMonth(year, currentMonth);
  }
  return {
    parts: { year, month, day },
    ordinal: daysBeforeYear(year) + daysBeforeMonth + day - 1,
  };
}

function partsFromOrdinal(ordinal: number): DateParts {
  let low = 1;
  let high = MAX_YEAR + 1;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (daysBeforeYear(middle) <= ordinal) low = middle;
    else high = middle;
  }

  let dayOfYear = ordinal - daysBeforeYear(low);
  let month = 1;
  while (dayOfYear >= daysInMonth(low, month)) {
    dayOfYear -= daysInMonth(low, month);
    month += 1;
  }
  return { year: low, month, day: dayOfYear + 1 };
}

function formatDate({ year, month, day }: DateParts): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function weekdayIndex(ordinal: number): number {
  return ordinal % 7;
}

function validateInput(recurrence: MeetingRecurrence): {
  start: DateParts;
  startOrdinal: number;
  endOrdinal: number;
  count?: number;
} {
  if (!["daily", "weekly", "monthly", "yearly"].includes(recurrence.frequency)) {
    throw new RangeError("frequency は daily、weekly、monthly、yearly のいずれかを指定してください");
  }
  const { parts: start, ordinal: startOrdinal } = parseDate(recurrence.startDate, "startDate");
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(recurrence.startTime)) {
    throw new RangeError("startTime は 00:00 から 23:59 の HH:mm 形式で指定してください");
  }
  if (!Number.isSafeInteger(recurrence.interval) || recurrence.interval < 1) {
    throw new RangeError("interval は 1 以上の整数で指定してください");
  }
  if (
    !recurrence.timeZone
    || (recurrence.timeZone.kind === "local"
      && (!recurrence.timeZone.zoneId || recurrence.timeZone.zoneId.trim() !== recurrence.timeZone.zoneId))
    || (recurrence.timeZone.kind !== "utc" && recurrence.timeZone.kind !== "local")
  ) {
    throw new RangeError("timeZone は UTC または zoneId を明示した local を指定してください");
  }
  if (recurrence.missingDatePolicy !== "skip" && recurrence.missingDatePolicy !== "clamp") {
    throw new RangeError("missingDatePolicy は skip または clamp を指定してください");
  }

  if (!recurrence.end || typeof recurrence.end !== "object") {
    throw new RangeError("end は count または date で有限の終了条件を指定してください");
  }
  let endOrdinal = MAX_ORDINAL;
  let count: number | undefined;
  if (recurrence.end.kind === "count") {
    count = recurrence.end.count;
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_OCCURRENCES) {
      throw new RangeError(`end.count は 1 から ${MAX_OCCURRENCES} の整数で指定してください`);
    }
  } else if (recurrence.end.kind === "date") {
    endOrdinal = parseDate(recurrence.end.date, "end.date").ordinal;
    if (endOrdinal < startOrdinal) {
      throw new RangeError("end.date は startDate と同日または後の日付を指定してください");
    }
  } else {
    throw new RangeError("end は count または date で有限の終了条件を指定してください");
  }

  if (recurrence.frequency === "weekly" && recurrence.weekdays !== undefined) {
    if (!Array.isArray(recurrence.weekdays) || recurrence.weekdays.length === 0) {
      throw new RangeError("weekdays は 1 つ以上指定してください");
    }
    if (recurrence.weekdays.some((day) => !(day in WEEKDAY_INDEX))) {
      throw new RangeError("weekdays に対応する曜日を指定してください");
    }
  }
  if (recurrence.frequency === "monthly" && recurrence.monthDays !== undefined) {
    if (
      !Array.isArray(recurrence.monthDays)
      || recurrence.monthDays.length === 0
      || recurrence.monthDays.some((day) => !Number.isInteger(day) || day < 1 || day > 31)
    ) {
      throw new RangeError("monthDays は 1 から 31 の日を 1 つ以上指定してください");
    }
  }
  if (recurrence.frequency === "yearly" && recurrence.yearlyDate !== undefined) {
    const { month, day } = recurrence.yearlyDate;
    if (
      !Number.isInteger(month)
      || month < 1
      || month > 12
      || !Number.isInteger(day)
      || day < 1
      || day > daysInMonth(2000, month)
    ) {
      throw new RangeError("yearlyDate は実在する月日を指定してください（2 月 29 日を含む）");
    }
  }

  return { start, startOrdinal, endOrdinal, count };
}

function resolveDay(year: number, month: number, day: number, policy: "skip" | "clamp"): number | undefined {
  const lastDay = daysInMonth(year, month);
  if (day <= lastDay) return day;
  return policy === "clamp" ? lastDay : undefined;
}

/**
 * 暦日と壁時計時刻を展開する。週は月曜開始、間隔は開始週・開始月・開始年を基準とする。
 * 週・月・年の選択値を省略すると開始日の曜日または月日を使う。
 */
export function expandMeetingRecurrence(recurrence: MeetingRecurrence): MeetingOccurrence[] {
  const { start, startOrdinal, endOrdinal, count } = validateInput(recurrence);
  const results: MeetingOccurrence[] = [];

  const append = (ordinal: number): boolean => {
    if (ordinal < startOrdinal || ordinal > endOrdinal) return false;
    if (results.length >= MAX_OCCURRENCES) {
      throw new RangeError(`展開結果は ${MAX_OCCURRENCES} 件を超えられません`);
    }
    results.push({
      date: formatDate(partsFromOrdinal(ordinal)),
      time: recurrence.startTime,
      timeZone: { ...recurrence.timeZone },
    });
    return count !== undefined && results.length >= count;
  };

  if (recurrence.frequency === "daily") {
    for (let ordinal = startOrdinal; ordinal <= endOrdinal && ordinal <= MAX_ORDINAL; ordinal += recurrence.interval) {
      if (append(ordinal)) break;
    }
  } else if (recurrence.frequency === "weekly") {
    const weekdays = recurrence.weekdays ?? [
      (Object.keys(WEEKDAY_INDEX) as Weekday[]).find((day) => WEEKDAY_INDEX[day] === weekdayIndex(startOrdinal))!,
    ];
    const selectedWeekdays = [...new Set(weekdays.map((day) => WEEKDAY_INDEX[day]))].sort((a, b) => a - b);
    const firstWeek = startOrdinal - weekdayIndex(startOrdinal);
    for (let week = firstWeek; week <= endOrdinal && week <= MAX_ORDINAL; week += recurrence.interval * 7) {
      for (const dayIndex of selectedWeekdays) {
        if (append(week + dayIndex)) return results;
      }
    }
  } else if (recurrence.frequency === "monthly") {
    const monthDays = [...new Set(recurrence.monthDays ?? [start.day])].sort((a, b) => a - b);
    const startMonth = (start.year - 1) * 12 + start.month - 1;
    const lastMonth = (MAX_YEAR - 1) * 12 + 11;
    for (let monthIndex = startMonth; monthIndex <= lastMonth; monthIndex += recurrence.interval) {
      const year = Math.floor(monthIndex / 12) + 1;
      const month = monthIndex % 12 + 1;
      const resolved = new Set<number>();
      for (const requestedDay of monthDays) {
        const day = resolveDay(year, month, requestedDay, recurrence.missingDatePolicy);
        if (day !== undefined) resolved.add(day);
      }
      for (const day of [...resolved].sort((a, b) => a - b)) {
        let daysBeforeMonth = 0;
        for (let currentMonth = 1; currentMonth < month; currentMonth += 1) {
          daysBeforeMonth += daysInMonth(year, currentMonth);
        }
        if (append(daysBeforeYear(year) + daysBeforeMonth + day - 1)) return results;
      }
    }
  } else {
    const yearlyDate = recurrence.yearlyDate ?? { month: start.month, day: start.day };
    for (let year = start.year; year <= MAX_YEAR; year += recurrence.interval) {
      const day = resolveDay(year, yearlyDate.month, yearlyDate.day, recurrence.missingDatePolicy);
      if (day === undefined) continue;
      let daysBeforeMonth = 0;
      for (let month = 1; month < yearlyDate.month; month += 1) {
        daysBeforeMonth += daysInMonth(year, month);
      }
      const ordinal = daysBeforeYear(year) + daysBeforeMonth + day - 1;
      if (append(ordinal)) return results;
    }
  }

  if (count !== undefined && results.length !== count) {
    throw new RangeError("指定した回数を対応可能な暦年内で展開できません");
  }
  return results;
}
