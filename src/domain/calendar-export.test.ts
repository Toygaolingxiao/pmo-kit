import assert from "node:assert/strict";
import test from "node:test";
import { exportCalendarEvent, type CalendarExportInput } from "./calendar-export.ts";

function input(patch: Partial<CalendarExportInput> = {}): CalendarExportInput {
  return {
    title: "定例会議",
    uid: "meeting-20261211@example.test",
    dtstamp: "2026-12-10T12:00:00Z",
    startDateTime: "2026-12-11T09:00:00Z",
    endDateTime: "2026-12-11T10:00:00Z",
    timeZone: { kind: "utc" },
    description: "議題を確認します。",
    ...patch,
  };
}

function exportText(value: CalendarExportInput): string {
  const result = exportCalendarEvent(value);
  assert.equal(result.ok, true);
  return new TextDecoder("utf-8", { fatal: true }).decode(result.bytes);
}

function unfold(text: string): string {
  return text.replace(/\r\n /g, "");
}

test("固定入力の単発予定を UTF-8 iCalendar 形式で生成し、送信済みを示さない", () => {
  const result = exportCalendarEvent(input());
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(
    new TextDecoder("utf-8", { fatal: true }).decode(result.bytes),
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//PMO Kit//Calendar Export//JA",
      "CALSCALE:GREGORIAN",
      "BEGIN:VEVENT",
      "UID:meeting-20261211@example.test",
      "DTSTAMP:20261210T120000Z",
      "DTSTART:20261211T090000Z",
      "DTEND:20261211T100000Z",
      "SUMMARY:定例会議",
      "DESCRIPTION:議題を確認します。",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  );
  assert.match(result.notice, /Outlook から送信されたことを示すものではありません/);
});

test("テキストの改行・バックスラッシュ・カンマ・セミコロンをエスケープする", () => {
  const text = exportText(input({
    title: "計画,確認; C:\\会議\r\n次の行",
    description: "一行目\n二行目\r三行目",
  }));
  assert.ok(text.includes("SUMMARY:計画\\,確認\\; C:\\\\会議\\n次の行\r\n"));
  assert.ok(text.includes("DESCRIPTION:一行目\\n二行目\\n三行目\r\n"));
  assert.equal((text.match(/BEGIN:VEVENT/g) ?? []).length, 1);
  assert.ok(!text.includes("会議\r\n次の行"));
});

test("長い非 ASCII テキストを UTF-8 75 octets 以下で折り返し、文字を壊さない", () => {
  const text = exportText(input({ description: "会議事項".repeat(45) }));
  const physicalLines = text.split("\r\n");
  assert.ok(physicalLines.every((line) => new TextEncoder().encode(line).length <= 75));
  assert.ok(physicalLines.some((line) => line.startsWith(" ")));
  assert.ok(unfold(text).includes("会議事項".repeat(45)));
  assert.ok(!text.includes("\ufffd"));
});

test("現地時刻・繰り返し・不正な日時・逆順時間を日本語で拒否する", () => {
  const local = exportCalendarEvent(input({
    timeZone: { kind: "local", zoneId: "Asia/Tokyo" },
  }));
  assert.equal(local.ok, false);
  if (!local.ok) assert.match(local.error, /VTIMEZONE/);

  const recurring = exportCalendarEvent(input({
    recurrence: {
      startDate: "2026-12-11",
      startTime: "09:00",
      timeZone: { kind: "utc" },
      interval: 1,
      end: { kind: "count", count: 2 },
      missingDatePolicy: "skip",
      frequency: "daily",
    },
  }));
  assert.equal(recurring.ok, false);
  if (!recurring.ok) assert.match(recurring.error, /繰り返し予定/);

  const invalidDate = exportCalendarEvent(input({ startDateTime: "2026-02-29T09:00:00Z" }));
  assert.equal(invalidDate.ok, false);
  if (!invalidDate.ok) assert.match(invalidDate.error, /実在する日付/);

  const reversed = exportCalendarEvent(input({
    startDateTime: "2026-12-11T10:00:00Z",
    endDateTime: "2026-12-11T10:00:00Z",
  }));
  assert.equal(reversed.ok, false);
  if (!reversed.ok) assert.match(reversed.error, /より後/);
});

test("入力を変更せず、UID・DTSTAMP の指定を必須にする", () => {
  const value = input();
  const before = structuredClone(value);
  exportCalendarEvent(value);
  assert.deepEqual(value, before);

  const missingUid = exportCalendarEvent(input({ uid: " " }));
  assert.equal(missingUid.ok, false);
  if (!missingUid.ok) assert.match(missingUid.error, /uid/);

  const missingDtstamp = exportCalendarEvent(input({ dtstamp: "" }));
  assert.equal(missingDtstamp.ok, false);
  if (!missingDtstamp.ok) assert.match(missingDtstamp.error, /dtstamp/);
});
