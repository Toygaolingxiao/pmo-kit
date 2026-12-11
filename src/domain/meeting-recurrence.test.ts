import assert from "node:assert/strict";
import test from "node:test";
import { expandMeetingRecurrence, type MeetingRecurrence } from "./meeting-recurrence.ts";

const utc = { kind: "utc" as const };

function base() {
  return {
    startDate: "2026-01-01",
    startTime: "09:30",
    timeZone: utc,
    interval: 1,
    end: { kind: "count", count: 3 },
    missingDatePolicy: "skip",
  } as MeetingRecurrence;
}

test("daily は指定した間隔と開始日を含む回数で展開する", () => {
  const result = expandMeetingRecurrence({
    ...base(),
    frequency: "daily",
    interval: 2,
    end: { kind: "count", count: 3 },
  });
  assert.deepEqual(result.map(({ date }) => date), ["2026-01-01", "2026-01-03", "2026-01-05"]);
});

test("隔週の複数曜日を開始週基準で展開する", () => {
  const result = expandMeetingRecurrence({
    ...base(),
    frequency: "weekly",
    startDate: "2026-01-06",
    interval: 2,
    weekdays: ["MO", "WE", "FR"],
    end: { kind: "count", count: 5 },
  });
  assert.deepEqual(result.map(({ date }) => date), [
    "2026-01-07",
    "2026-01-09",
    "2026-01-19",
    "2026-01-21",
    "2026-01-23",
  ]);
});

test("monthly は月末欠落日を skip または clamp し、重複 clamp を除く", () => {
  const recurrence = {
    ...base(),
    frequency: "monthly",
    startDate: "2026-01-30",
    monthDays: [30, 31],
    end: { kind: "date", date: "2026-04-30" },
  } as MeetingRecurrence;
  const skipped = expandMeetingRecurrence(recurrence);
  assert.deepEqual(skipped.map(({ date }) => date), ["2026-01-30", "2026-01-31", "2026-03-30", "2026-03-31", "2026-04-30"]);

  const clamped = expandMeetingRecurrence({ ...recurrence, missingDatePolicy: "clamp" });
  assert.deepEqual(clamped.map(({ date }) => date), [
    "2026-01-30",
    "2026-01-31",
    "2026-02-28",
    "2026-03-30",
    "2026-03-31",
    "2026-04-30",
  ]);
});

test("yearly の 2 月 29 日は明示した方針で処理する", () => {
  const recurrence = {
    ...base(),
    frequency: "yearly",
    startDate: "2024-02-29",
    yearlyDate: { month: 2, day: 29 },
    end: { kind: "date", date: "2028-03-01" },
  } as MeetingRecurrence;
  assert.deepEqual(expandMeetingRecurrence(recurrence).map(({ date }) => date), ["2024-02-29", "2028-02-29"]);

  const clamped = expandMeetingRecurrence({ ...recurrence, missingDatePolicy: "clamp" });
  assert.deepEqual(clamped.map(({ date }) => date), ["2024-02-29", "2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);
});

test("date 終了条件は同日を含む", () => {
  const result = expandMeetingRecurrence({
    ...base(),
    frequency: "daily",
    startDate: "2026-12-29",
    end: { kind: "date", date: "2027-01-01" },
  });
  assert.deepEqual(result.map(({ date }) => date), ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]);
});

test("UTC とユーザー指定ローカル時間を区別し、壁時計時刻を変換しない", () => {
  const local = expandMeetingRecurrence({
    ...base(),
    frequency: "daily",
    startDate: "2026-03-08",
    startTime: "01:30",
    timeZone: { kind: "local", zoneId: "America/New_York" },
    end: { kind: "count", count: 1 },
  });
  assert.deepEqual(local[0], {
    date: "2026-03-08",
    time: "01:30",
    timeZone: { kind: "local", zoneId: "America/New_York" },
  });
});

test("不正日付・時刻・間隔・選択値・終了条件を拒否する", () => {
  assert.throws(() => expandMeetingRecurrence({ ...base(), frequency: "daily", startDate: "2026-02-29" }), /startDate/);
  assert.throws(() => expandMeetingRecurrence({ ...base(), frequency: "daily", startTime: "24:00" }), /startTime/);
  assert.throws(() => expandMeetingRecurrence({ ...base(), frequency: "daily", interval: 0 }), /interval/);
  assert.throws(() => expandMeetingRecurrence({ ...base(), frequency: "weekly", weekdays: [] }), /weekdays/);
  assert.throws(() => expandMeetingRecurrence({ ...base(), frequency: "monthly", monthDays: [32] }), /monthDays/);
  assert.throws(
    () => expandMeetingRecurrence({ ...base(), frequency: "yearly", yearlyDate: { month: 4, day: 31 } }),
    /yearlyDate/,
  );
  assert.throws(
    () => expandMeetingRecurrence({ ...base(), frequency: "daily", end: { kind: "date", date: "2025-12-31" } }),
    /end\.date/,
  );
  assert.throws(
    () => expandMeetingRecurrence({ ...base(), frequency: "daily", end: { kind: "count", count: 0 } }),
    /end\.count/,
  );
  assert.throws(
    () => expandMeetingRecurrence({
      ...base(),
      frequency: "daily",
      missingDatePolicy: "adjust",
    } as unknown as MeetingRecurrence),
    /missingDatePolicy/,
  );
  assert.throws(
    () => expandMeetingRecurrence({ ...base(), frequency: "unknown" } as unknown as MeetingRecurrence),
    /frequency/,
  );
  assert.throws(
    () => expandMeetingRecurrence({
      ...base(),
      frequency: "daily",
      end: undefined,
    } as unknown as MeetingRecurrence),
    /end/,
  );
});

test("日付範囲の過大展開と暦年外の回数指定を拒否する", () => {
  assert.throws(
    () => expandMeetingRecurrence({
      ...base(),
      frequency: "daily",
      startDate: "0001-01-01",
      end: { kind: "date", date: "9999-12-31" },
    }),
    /10000 件/,
  );
  assert.throws(
    () => expandMeetingRecurrence({
      ...base(),
      frequency: "daily",
      startDate: "9999-12-31",
      end: { kind: "count", count: 2 },
    }),
    /対応可能な暦年内/,
  );
});
