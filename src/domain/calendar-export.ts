import type { MeetingRecurrence, MeetingTimeZone } from "./meeting-recurrence.ts";

export interface CalendarExportInput {
  title: string;
  uid: string;
  dtstamp: string;
  startDateTime: string;
  endDateTime: string;
  timeZone: MeetingTimeZone;
  description: string;
  recurrence?: MeetingRecurrence;
}

export type CalendarExportResult =
  | {
    ok: true;
    bytes: Uint8Array;
    notice: string;
  }
  | {
    ok: false;
    error: string;
  };

interface ParsedUtcDateTime {
  value: number;
  icalValue: string;
}

const UNSUPPORTED_TIME_ZONE_MESSAGE =
  "カレンダー出力は UTC の予定のみ対応しています。現地時刻の正確な表現に必要な VTIMEZONE を出力できません。";
const OUTLOOK_NOTICE =
  "これは iCalendar データの生成のみです。Outlook から送信されたことを示すものではありません。";

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leapYear ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function parseUtcDateTime(value: unknown, field: string): ParsedUtcDateTime | string {
  if (typeof value !== "string") {
    return `${field} は UTC の日時を YYYY-MM-DDTHH:mm:ssZ 形式で指定してください`;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)Z$/.exec(value);
  if (!match) {
    return `${field} は UTC の日時を YYYY-MM-DDTHH:mm:ssZ 形式で指定してください`;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return `${field} に実在する日付を指定してください`;
  }

  const daysBeforeYear = (year - 1) * 365
    + Math.floor((year - 1) / 4)
    - Math.floor((year - 1) / 100)
    + Math.floor((year - 1) / 400);
  let daysBeforeMonth = 0;
  for (let currentMonth = 1; currentMonth < month; currentMonth += 1) {
    daysBeforeMonth += daysInMonth(year, currentMonth);
  }

  return {
    value: (((daysBeforeYear + daysBeforeMonth + day - 1) * 24 + hour) * 60 + minute) * 60 + second,
    icalValue: `${match[1]}${match[2]}${match[3]}T${match[4]}${match[5]}${match[6]}Z`,
  };
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

type EscapedTextResult = { ok: true; value: string } | { ok: false; error: string };

function escapeText(value: unknown, field: string): EscapedTextResult {
  if (typeof value !== "string" || value.trim().length === 0) {
    return { ok: false, error: `${field} は空でない文字列を指定してください` };
  }
  if (hasUnpairedSurrogate(value)) {
    return { ok: false, error: `${field} に不正な Unicode 文字を含めることはできません` };
  }

  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
  if (/[\u0000-\u001f\u007f]/.test(escaped)) {
    return { ok: false, error: `${field} に改行以外の制御文字を含めることはできません` };
  }
  return { ok: true, value: escaped };
}

function foldLine(line: string): string {
  const encoder = new TextEncoder();
  const folded: string[] = [];
  let current = "";
  let octets = 0;

  for (const character of line) {
    const characterOctets = encoder.encode(character).length;
    if (octets + characterOctets > 75) {
      folded.push(current);
      current = " ";
      octets = 1;
    }
    current += character;
    octets += characterOctets;
  }
  folded.push(current);
  return folded.join("\r\n");
}

/**
 * 単発 UTC 予定の iCalendar UTF-8 データを生成する。ダウンロードや外部クライアントの起動は行わない。
 */
export function exportCalendarEvent(input: CalendarExportInput): CalendarExportResult {
  if (input.recurrence !== undefined) {
    return { ok: false, error: "繰り返し予定のカレンダー出力には対応していません。" };
  }
  if (!input.timeZone || typeof input.timeZone !== "object") {
    return { ok: false, error: UNSUPPORTED_TIME_ZONE_MESSAGE };
  }
  if (input.timeZone.kind === "local") {
    return { ok: false, error: UNSUPPORTED_TIME_ZONE_MESSAGE };
  }
  if (input.timeZone.kind !== "utc") {
    return { ok: false, error: "timeZone は UTC を指定してください。" };
  }

  const dtstamp = parseUtcDateTime(input.dtstamp, "dtstamp");
  if (typeof dtstamp === "string") return { ok: false, error: dtstamp };

  const start = parseUtcDateTime(input.startDateTime, "startDateTime");
  if (typeof start === "string") return { ok: false, error: start };

  const end = parseUtcDateTime(input.endDateTime, "endDateTime");
  if (typeof end === "string") return { ok: false, error: end };
  if (end.value <= start.value) {
    return { ok: false, error: "endDateTime は startDateTime より後の日時を指定してください。" };
  }

  const uid = escapeText(input.uid, "uid");
  if (uid.ok === false) return { ok: false, error: uid.error };
  const title = escapeText(input.title, "title");
  if (title.ok === false) return { ok: false, error: title.error };
  const description = escapeText(input.description, "description");
  if (description.ok === false) return { ok: false, error: description.error };

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//PMO Kit//Calendar Export//JA",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid.value}`,
    `DTSTAMP:${dtstamp.icalValue}`,
    `DTSTART:${start.icalValue}`,
    `DTEND:${end.icalValue}`,
    `SUMMARY:${title.value}`,
    `DESCRIPTION:${description.value}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return {
    ok: true,
    bytes: new TextEncoder().encode(`${lines.map(foldLine).join("\r\n")}\r\n`),
    notice: OUTLOOK_NOTICE,
  };
}
