import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calculateMeetingOccurrences, calculateStoredMeetingOccurrences } from "./meeting-adapter.js";
import { openMeetingDialog, syncMeetingCalculation } from "./dialogs.js";

const base = {
  startDate: "2026-01-06",
  frequency: "weekly",
  interval: "1",
  endMode: "count",
  count: "5",
  endDate: "2026-12-31",
  weekdays: ["1", "3", "5"],
};

test("保存済みの単一曜日を持つ実例を開始日から終了日まで展開する", () => {
  const plan = JSON.parse(readFileSync(new URL("../../../examples/showcase/project-plan.json", import.meta.url), "utf8"));
  const meeting = plan.calendar.regularMeetings[0];
  const before = structuredClone(meeting);
  const dates = calculateStoredMeetingOccurrences(meeting);
  assert.equal(dates.length, 26);
  assert.deepEqual(dates.slice(0, 3), ["2026-09-04", "2026-09-11", "2026-09-18"]);
  assert.deepEqual(dates.slice(-3), ["2027-02-12", "2027-02-19", "2027-02-26"]);
  assert.deepEqual(meeting, before);
});

test("保存済みの数値・文字列・旧曜日表記を変換し、複数曜日を優先する", () => {
  const meeting = {
    startDate: "2026-01-05", frequency: "weekly", interval: 1,
    endMode: "count", count: 3, dayOfWeek: 0,
  };
  assert.deepEqual(calculateStoredMeetingOccurrences(meeting), ["2026-01-11", "2026-01-18", "2026-01-25"]);
  assert.deepEqual(calculateStoredMeetingOccurrences({ ...meeting, dayOfWeek: "mon" }), [
    "2026-01-05", "2026-01-12", "2026-01-19",
  ]);
  assert.deepEqual(calculateStoredMeetingOccurrences({ ...meeting, weekdays: [1, "wed", "5"] }), [
    "2026-01-05", "2026-01-07", "2026-01-09",
  ]);
  assert.deepEqual(calculateStoredMeetingOccurrences({ ...meeting, weekdays: ["SUN", "tue", "thu", "sat"] }), [
    "2026-01-06", "2026-01-08", "2026-01-10",
  ]);
});

test("回数終了では古い終了日を無視して月末を正しく展開する", () => {
  assert.deepEqual(calculateStoredMeetingOccurrences({
    startDate: "2024-01-31", frequency: "monthly", interval: 1,
    endMode: "count", count: 4, endDate: "2024-02-01",
  }), ["2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30"]);
  assert.deepEqual(calculateStoredMeetingOccurrences({
    startDate: "2026-01-05", frequency: "biweekly", interval: 1,
    endMode: "count", count: 2, endDate: null, dayOfWeek: "mon",
  }), ["2026-01-05", "2026-01-19"]);
});

test("保存済み会議の必須項目と不正な曜日を補完せず拒否する", () => {
  const meeting = {
    startDate: "2026-01-05", frequency: "weekly", interval: 1,
    endMode: "date", endDate: "2026-01-12", dayOfWeek: "mon",
  };
  assert.throws(() => calculateStoredMeetingOccurrences(null), /会議設定/);
  for (const [changes, message] of [
    [{ startDate: undefined }, /開始日/],
    [{ startDate: 123 }, /開始日/],
    [{ frequency: undefined }, /繰り返し/],
    [{ frequency: "daily" }, /繰り返し/],
    [{ interval: undefined }, /間隔/],
    [{ interval: null }, /間隔/],
    [{ endMode: undefined }, /終了条件/],
    [{ endDate: undefined }, /終了日/],
    [{ endDate: 123 }, /終了日/],
    [{ endMode: "count", count: undefined }, /回数/],
    [{ endMode: "count", count: 501 }, /回数/],
    [{ dayOfWeek: undefined }, /曜日/],
    [{ dayOfWeek: null }, /曜日/],
    [{ dayOfWeek: 7 }, /曜日/],
    [{ dayOfWeek: "monday" }, /曜日/],
    [{ weekdays: [] }, /曜日/],
    [{ weekdays: null }, /曜日/],
    [{ weekdays: [1, null] }, /曜日/],
  ]) {
    assert.throws(() => calculateStoredMeetingOccurrences({ ...meeting, ...changes }), message);
  }
});

test("複数曜日は開始週の開始日以降から順番に展開する", () => {
  assert.deepEqual(calculateMeetingOccurrences(base), [
    "2026-01-07", "2026-01-09", "2026-01-12", "2026-01-14", "2026-01-16",
  ]);
  assert.deepEqual(calculateMeetingOccurrences({ ...base, frequency: "biweekly" }), [
    "2026-01-07", "2026-01-09", "2026-01-19", "2026-01-21", "2026-01-23",
  ]);
  assert.deepEqual(calculateMeetingOccurrences({ ...base, frequency: "biweekly", interval: "2" }), [
    "2026-01-07", "2026-01-09", "2026-02-02", "2026-02-04", "2026-02-06",
  ]);
});

test("月末は不足日を月末に補正し、閏年と月をまたぐ", () => {
  const monthly = { ...base, frequency: "monthly", startDate: "2024-01-31", count: "4" };
  assert.deepEqual(calculateMeetingOccurrences(monthly), [
    "2024-01-31", "2024-02-29", "2024-03-31", "2024-04-30",
  ]);
  assert.deepEqual(calculateMeetingOccurrences({ ...monthly, startDate: "2025-01-31", interval: "2" }), [
    "2025-01-31", "2025-03-31", "2025-05-31", "2025-07-31",
  ]);
  assert.deepEqual(calculateMeetingOccurrences({ ...monthly, startDate: "2025-01-31", count: "2" }), [
    "2025-01-31", "2025-02-28",
  ]);
});

test("終了日当日を含み、該当日がなければ0回とする", () => {
  assert.deepEqual(calculateMeetingOccurrences({
    ...base, endMode: "date", endDate: "2026-01-09",
  }), ["2026-01-07", "2026-01-09"]);
  assert.deepEqual(calculateMeetingOccurrences({
    ...base, endMode: "date", endDate: "2026-01-06",
  }), []);
  assert.deepEqual(calculateMeetingOccurrences({
    ...base, frequency: "monthly", startDate: "2024-01-31", endMode: "date", endDate: "2024-02-29",
  }), ["2024-01-31", "2024-02-29"]);
});

test("不完全な入力と範囲外の回数・間隔・日付を拒否する", () => {
  for (const [changes, message] of [
    [{ startDate: "" }, /開始日/],
    [{ startDate: "2025-02-29" }, /開始日/],
    [{ frequency: "daily" }, /繰り返し/],
    [{ weekdays: [] }, /曜日/],
    [{ weekdays: ["mon"] }, /曜日/],
    [{ interval: "" }, /間隔/],
    [{ interval: "1.5" }, /間隔/],
    [{ interval: "53" }, /間隔/],
    [{ endMode: "" }, /終了条件/],
    [{ endMode: "date", endDate: "" }, /終了日/],
    [{ endMode: "date", endDate: "2026-01-05" }, /終了日/],
    [{ count: "" }, /回数/],
    [{ count: "0" }, /回数/],
    [{ count: "1.5" }, /回数/],
    [{ count: "501" }, /回数/],
    [{ startDate: "9999-12-31", weekdays: ["5"], count: "2" }, /暦年/],
  ]) {
    assert.throws(() => calculateMeetingOccurrences({ ...base, ...changes }), message);
  }
  assert.equal(calculateMeetingOccurrences({ ...base, count: "500" }).length, 500);
  assert.throws(() => calculateMeetingOccurrences({
    ...base, weekdays: ["1"], startDate: "2020-01-06", endMode: "date", endDate: "2030-01-07",
  }), /500回/);
});

test("画面の計算は入力した日付と回数を上書きせず、エラーを保存前に示す", () => {
  const fields = {
    meetingStartDate: { value: "2024-01-31" },
    meetingFrequency: { value: "monthly", setCustomValidity(message) { this.error = message; } },
    meetingInterval: { value: "1" },
    meetingEndMode: { value: "count" },
    meetingEndDate: { value: "2026-12-31" },
    meetingCount: { value: "2" },
    meetingCalculationHint: { setAttribute() {} },
  };
  const previous = globalThis.document;
  globalThis.document = {
    querySelector(selector) { return fields[selector.slice(1)]; },
    querySelectorAll() { return []; },
  };
  try {
    syncMeetingCalculation();
    assert.match(fields.meetingCalculationHint.textContent, /2024-02-29/);
    assert.match(fields.meetingCalculationHint.textContent, /月末/);
    assert.equal(fields.meetingEndDate.value, "2026-12-31");
    assert.equal(fields.meetingCount.value, "2");
    fields.meetingCount.value = "";
    syncMeetingCalculation();
    assert.match(fields.meetingFrequency.error, /回数/);
    assert.equal(fields.meetingEndDate.value, "2026-12-31");
    assert.equal(fields.meetingCount.value, "");
    fields.meetingEndMode.value = "date";
    fields.meetingEndDate.value = "2024-02-29";
    syncMeetingCalculation();
    assert.equal(fields.meetingFrequency.error, "");
    assert.match(fields.meetingCalculationHint.textContent, /2回/);
    assert.equal(fields.meetingCount.value, "");
    assert.equal(fields.meetingEndDate.value, "2024-02-29");
  } finally {
    globalThis.document = previous;
  }
});

test("画面は未対応の頻度と空の曜日を黙って既定値に置き換えない", () => {
  const fields = Object.fromEntries([
    "meetingName", "meetingFrequency", "meetingInterval", "meetingStartDate", "meetingEndDate",
    "meetingCount", "meetingEndMode", "meetingStartTime", "meetingEndTime", "meetingLocation",
    "meetingAttendees", "meetingDescription", "meetingCalculationHint", "meetingDialog",
  ].map((id) => [id, { value: "", setAttribute() {}, setCustomValidity(message) { this.error = message; } }]));
  fields.meetingFrequency.replaceChildren = function (...options) { this.options = options; };
  fields.meetingFrequency.appendChild = function (option) { this.options.push(option); };
  fields.meetingDialog.showModal = () => {};
  const weekdays = [{ value: "1", checked: true }, { value: "3", checked: true }];
  const previous = globalThis.document;
  globalThis.document = {
    querySelector(selector) { return fields[selector.slice(1)]; },
    querySelectorAll(selector) {
      return selector.includes(":checked") ? weekdays.filter((day) => day.checked) : weekdays;
    },
    createElement() { return {}; },
  };
  try {
    const state = {
      plan: {
        meta: { planStart: "2026-01-01", planEnd: "2026-01-31" },
        calendar: { regularMeetings: [{ frequency: "daily", weekdays: [] }] },
      },
    };
    openMeetingDialog(state);
    assert.deepEqual(fields.meetingFrequency.options.map((option) => option.value), [
      "weekly", "biweekly", "monthly", "daily",
    ]);
    assert.equal(fields.meetingFrequency.options[3].disabled, true);
    assert.match(fields.meetingFrequency.error, /繰り返し/);
    assert.ok(weekdays.every((day) => !day.checked));
    fields.meetingFrequency.value = "weekly";
    syncMeetingCalculation();
    assert.match(fields.meetingFrequency.error, /曜日/);
  } finally {
    globalThis.document = previous;
  }
});
