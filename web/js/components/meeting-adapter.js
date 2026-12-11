import { expandMeetingRecurrence } from "../domain/meeting-recurrence.js";

const WEEKDAYS = { "1": "MO", "2": "TU", "3": "WE", "4": "TH", "5": "FR", "6": "SA", "0": "SU" };
const LEGACY_WEEKDAYS = { mon: "1", tue: "2", wed: "3", thu: "4", fri: "5", sat: "6", sun: "0" };
const MAX_COUNT = 500;

function positiveInteger(value, max, label) {
  const text = String(value);
  const number = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new RangeError(`${label}は1から${max}の整数で指定してください。`);
  }
  return number;
}

function storedWeekday(value) {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new RangeError("保存された開催曜日を正しく指定してください。");
  }
  const day = String(value).toLowerCase();
  if (Object.hasOwn(WEEKDAYS, day)) return day;
  if (Object.hasOwn(LEGACY_WEEKDAYS, day)) return LEGACY_WEEKDAYS[day];
  throw new RangeError("保存された開催曜日を正しく指定してください。");
}

/**
 * 保存済みの会議1件から開催日を展開する。戻り値には元の会議情報を含めない。
 * weekdays がある場合は dayOfWeek より優先し、空配列も不正な指定として扱う。
 */
export function calculateStoredMeetingOccurrences(meeting) {
  if (!meeting || typeof meeting !== "object" || Array.isArray(meeting)) {
    throw new RangeError("保存された会議設定を指定してください。");
  }
  if (typeof meeting.startDate !== "string" || !meeting.startDate) {
    throw new RangeError("開始日を入力してください。");
  }
  if (typeof meeting.interval !== "string" && typeof meeting.interval !== "number") {
    throw new RangeError("間隔は1から52の整数で指定してください。");
  }
  if (meeting.endMode === "date" && typeof meeting.endDate !== "string") {
    throw new RangeError("終了日を入力してください。");
  }
  if (meeting.endMode === "count" && typeof meeting.count !== "string" && typeof meeting.count !== "number") {
    throw new RangeError("回数は1から500の整数で指定してください。");
  }

  let weekdays;
  if (meeting.frequency === "weekly" || meeting.frequency === "biweekly") {
    if (meeting.weekdays !== undefined) {
      if (!Array.isArray(meeting.weekdays)) {
        throw new RangeError("保存された開催曜日は配列で指定してください。");
      }
      weekdays = meeting.weekdays.map(storedWeekday);
    } else if (meeting.dayOfWeek !== undefined) {
      weekdays = [storedWeekday(meeting.dayOfWeek)];
    }
  }
  return calculateMeetingOccurrences({
    startDate: meeting.startDate,
    frequency: meeting.frequency,
    interval: meeting.interval,
    endMode: meeting.endMode,
    endDate: meeting.endDate,
    count: meeting.count,
    weekdays,
  });
}

/**
 * 画面の開催条件をドメインの繰り返し条件に変換する。
 * 月末に指定日がない場合は、その月の末日に開催する。
 */
export function calculateMeetingOccurrences(input) {
  if (!input.startDate) throw new RangeError("開始日を入力してください。");
  if (!["weekly", "biweekly", "monthly"].includes(input.frequency)) {
    throw new RangeError("繰り返しは毎週、隔週、毎月から選択してください。");
  }
  const interval = positiveInteger(input.interval, 52, "間隔");
  if (!["date", "count"].includes(input.endMode)) {
    throw new RangeError("終了条件を選択してください。");
  }
  let end;
  if (input.endMode === "date") {
    if (!input.endDate) throw new RangeError("終了日を入力してください。");
    end = { kind: "date", date: input.endDate };
  } else {
    end = { kind: "count", count: positiveInteger(input.count, MAX_COUNT, "回数") };
  }

  const recurrence = {
    startDate: input.startDate,
    startTime: "00:00",
    timeZone: { kind: "utc" },
    interval: input.frequency === "biweekly" ? interval * 2 : interval,
    end,
    missingDatePolicy: "clamp",
    frequency: input.frequency === "monthly" ? "monthly" : "weekly",
  };
  if (recurrence.frequency === "weekly") {
    if (!Array.isArray(input.weekdays) || input.weekdays.length === 0) {
      throw new RangeError("開催する曜日を1つ以上選択してください。");
    }
    if (input.weekdays.some((day) => !Object.hasOwn(WEEKDAYS, day))) {
      throw new RangeError("開催する曜日を正しく選択してください。");
    }
    recurrence.weekdays = input.weekdays.map((day) => WEEKDAYS[day]);
  }

  let occurrences;
  try {
    occurrences = expandMeetingRecurrence(recurrence);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new RangeError(error.message
      .replaceAll("startDate", "開始日")
      .replaceAll("end.date", "終了日")
      .replaceAll("end.count", "回数"));
  }
  if (occurrences.length > MAX_COUNT) {
    throw new RangeError(`期間内の開催回数が上限の${MAX_COUNT}回を超えています。終了日または間隔を変更してください。`);
  }
  return occurrences.map(({ date }) => date);
}
