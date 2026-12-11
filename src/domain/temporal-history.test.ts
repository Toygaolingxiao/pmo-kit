import assert from "node:assert/strict";
import test from "node:test";
import { replayTemporalHistory, type SnapshotEvent, type TemporalHistory } from "./temporal-history.ts";

const snapshot = (sequence: number, recordedAt: string, effectiveDate: string, plan: SnapshotEvent["plan"]): SnapshotEvent => ({
  version: 1, sequence, recordedAt, effectiveDate, declaredBy: "担当者", plan,
});
const origin = snapshot(0, "2026-12-01T09:00:00+09:00", "2026-12-01", { tasks: [{ id: "A", progress: 0 }] });
const one = snapshot(1, "2026-12-02T10:00:00+09:00", "2026-12-02", { tasks: [{ id: "A", progress: 50 }] });
const two = snapshot(2, "2026-12-03T10:00:00+09:00", "2026-12-03", { tasks: [] });
const three = snapshot(3, "2026-12-03T10:00:00+09:00", "2026-12-03", { tasks: [{ id: "A", progress: 50 }] });
const history: TemporalHistory = {
  version: 1, enabled: true, origin, events: [one, two, three],
  coverage: { lastSequence: 3, recordedThrough: "2026-12-05T18:00:00+09:00", businessThrough: "2026-12-05" },
};
const query = { recordedAt: "2026-12-05T18:00:00+09:00", businessDate: "2026-12-05" };
const replay = (value: unknown = history, condition: unknown = query) => replayTemporalHistory(value, condition);

test("手計算した記録截止・業務日の交差と同時刻の序号順を再生する", () => {
  assert.equal(replay(history, { recordedAt: "2026-12-02T09:59:59+09:00", businessDate: "2026-12-02" }).sequence, 0);
  assert.equal(replay(history, { recordedAt: "2026-12-02T10:00:00+09:00", businessDate: "2026-12-02" }).sequence, 1);
  assert.equal(replay(history, { ...query, businessDate: "2026-12-02" }).sequence, 1);
  assert.equal(replay(history, { recordedAt: "2026-12-03T09:59:59+09:00", businessDate: "2026-12-03" }).sequence, 1);
  assert.equal(replay(history, { recordedAt: "2026-12-03T10:00:00+09:00", businessDate: "2026-12-03" }).sequence, 3);
  assert.deepEqual(replay().plan, { tasks: [{ id: "A", progress: 50 }] });
  assert.deepEqual(replay({ ...history, events: [one, two], coverage: { ...history.coverage, lastSequence: 2 } }).plan, { tasks: [] });
});

test("JSON 保存と往復後も再生し、入力と返却値を共有しない", () => {
  const restored = JSON.parse(JSON.stringify(history)) as TemporalHistory;
  const before = JSON.stringify(restored);
  const condition = { ...query };
  const result = replay(restored, condition);
  assert.deepEqual(result, replay());
  assert.equal(JSON.stringify(restored), before);
  assert.deepEqual(condition, query);
  (result.plan as { tasks: { progress: number }[] }).tasks[0].progress = 99;
  assert.equal(JSON.stringify(restored), before);
  assert.equal(JSON.stringify(history), before);
  const special = JSON.parse('{"__proto__":{"safe":true},"nested":[null,true,1,"文字"]}') as SnapshotEvent["plan"];
  const single = { ...history, origin: { ...origin, plan: special }, events: [], coverage: { ...history.coverage, lastSequence: 0 } };
  assert.deepEqual(JSON.parse(JSON.stringify(replay(single).plan)), special);
});

test("閏日と同じ固定オフセットの UTC 表記を扱う", () => {
  const start = snapshot(0, "2024-02-29T00:00:00Z", "2024-02-29", { revision: 0 });
  const change = snapshot(1, "2024-02-29T12:00:00.500+00:00", "2024-02-29", { revision: 1 });
  const leap: TemporalHistory = {
    version: 1, enabled: true, origin: start, events: [change],
    coverage: { lastSequence: 1, recordedThrough: "2024-03-01T00:00:00Z", businessThrough: "2024-03-01" },
  };
  assert.equal(replay(leap, { recordedAt: "2024-02-29T12:00:00.499Z", businessDate: "2024-02-29" }).sequence, 0);
  assert.equal(replay(leap, { recordedAt: "2024-02-29T12:00:00.500Z", businessDate: "2024-02-29" }).sequence, 1);
});

test("固定オフセットの記録日と一致しない有効日は起点も後続も拒否する", () => {
  const retroactive = snapshot(4, "2026-12-05T00:30:00+09:00", "2026-12-02", { tasks: [] });
  const lateHistory = {
    ...history, events: [...history.events, retroactive],
    coverage: { ...history.coverage, lastSequence: 4 },
  };
  assert.throws(() => replay(lateHistory, { ...query, businessDate: "2026-12-02" }), /記録日より前.*遡及/);
  assert.throws(() => replay(lateHistory, { recordedAt: origin.recordedAt, businessDate: origin.effectiveDate }), /記録日より前.*遡及/);
  assert.throws(() => replay({ ...history, origin: { ...origin, effectiveDate: "2026-11-30" } }), /記録日より前.*遡及/);
  assert.throws(() => replay({ ...history, origin: { ...origin, effectiveDate: "2026-12-02" } }), /未来/);

  const localMidnight = snapshot(4, "2026-12-05T00:30:00+09:00", "2026-12-05", { tasks: [] });
  assert.equal(replay({ ...lateHistory, events: [...history.events, localMidnight] }).sequence, 4);
  assert.throws(() => replay({ ...lateHistory, events: [...history.events, { ...localMidnight, effectiveDate: "2026-12-04" }] }), /遡及/);
  assert.throws(() => replay({ ...lateHistory, events: [...history.events, { ...localMidnight, effectiveDate: "2026-12-06" }] }), /未来/);
});

test("有効化されていない履歴と起点前・宣言範囲外を拒否する", () => {
  assert.throws(() => replay({ ...history, enabled: false }), /有効化/);
  for (const condition of [
    { ...query, recordedAt: "2026-12-01T08:59:59+09:00" },
    { ...query, businessDate: "2026-11-30" },
    { ...query, recordedAt: "2026-12-05T18:00:01+09:00" },
    { ...query, businessDate: "2026-12-06" },
    { recordedAt: "2026-12-02T10:00:00+09:00", businessDate: "2026-12-03" },
  ]) assert.throws(() => replay(history, condition), /範囲外/);
});

test("イベントなしの起点は再生でき、宣言された末尾の欠落は拒否する", () => {
  const empty = { ...history, events: [], coverage: { ...history.coverage, lastSequence: 0 } };
  assert.deepEqual(replay(empty).plan, origin.plan);
  assert.throws(() => replay({ ...history, events: [] }), /欠落/);
  assert.throws(() => replay({ ...history, events: [one, three] }), /欠落/);
  assert.throws(() => replay({ ...history, events: [one, three], coverage: { ...history.coverage, lastSequence: 2 } }), /序号/);
});

test("序号の重複、乱順、記録時刻の逆行と遡及訂正を拒否する", () => {
  for (const events of [
    [two, one, three],
    [one, { ...two, sequence: 1 }, three],
    [one, { ...two, recordedAt: "2026-12-02T09:00:00+09:00", effectiveDate: "2026-12-02" }, three],
    [one, { ...two, effectiveDate: "2026-12-01" }, three],
  ]) assert.throws(() => replay({ ...history, events }));
  assert.throws(() => replay({ ...history, events: [one, two, { ...three, effectiveDate: "2026-12-04" }] }), /未来/);
  assert.throws(() => replay({ ...history, events: [one, two, { ...three, recordedAt: "2026-12-06T10:00:00+09:00", effectiveDate: "2026-12-06" }] }), /範囲外/);
  assert.throws(() => replay({ ...history, events: [one, two, { ...three, version: 2 }] }, { recordedAt: origin.recordedAt, businessDate: origin.effectiveDate }), /バージョン/);
});

test("破損、未対応形式、時刻と固定オフセットを検証する", () => {
  for (const bad of [
    { ...history, version: 2 },
    { ...history, extra: true },
    { ...history, origin: { ...origin, sequence: 1 } },
    { ...history, origin: { ...origin, declaredBy: "  " } },
    { ...history, origin: { ...origin, recordedAt: "2026-12-01T09:00:00" } },
    { ...history, origin: { ...origin, recordedAt: "2026-12-01T09:00:00-00:00" } },
    { ...history, origin: { ...origin, effectiveDate: "2026-02-30" } },
    { ...history, events: [one, { ...two, recordedAt: "2026-12-03T01:00:00Z" }, three] },
    { ...history, coverage: { ...history.coverage, businessThrough: "2026-12-06" } },
    { ...history, coverage: { ...history.coverage, lastSequence: Number.MAX_SAFE_INTEGER + 1 } },
  ]) assert.throws(() => replay(bad));
  assert.throws(() => replay(history, { ...query, recordedAt: "2026-12-05T09:00:00Z" }), /オフセット/);
});

test("JSON で失われる値、疎配列、循環、アクセサーを拒否する", () => {
  const sparse: unknown[] = [];
  sparse.length = 1;
  const circular: { self?: unknown } = {};
  circular.self = circular;
  let accessed = false;
  const getter = Object.defineProperty({}, "x", { enumerable: true, get() { accessed = true; return 1; } });
  for (const plan of [undefined, NaN, Infinity, -0, 1n, new Date(), sparse, circular, { x: undefined }, getter]) {
    assert.throws(() => replay({ ...history, origin: { ...origin, plan } }), /計画/);
  }
  assert.equal(accessed, false);
  const events = [one, two, three];
  Object.defineProperty(events, "1", { get() { throw new Error("実行不可"); }, enumerable: true });
  assert.throws(() => replay({ ...history, events }), /配列/);
});
