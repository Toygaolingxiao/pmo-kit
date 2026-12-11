import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isWorkingDay, workingDaysBetween } from "../src/domain/project-control.ts";
import { prepareProjectPlan } from "../src/domain/project-plan.ts";

const source = JSON.parse(readFileSync(new URL("../examples/showcase/project-plan.json", import.meta.url), "utf8"));
const plan = prepareProjectPlan(source).plan;

test("架空デモ計画が既存 schema で検証でき、期間と基準日が固定されている", () => {
  assert.equal(prepareProjectPlan(source).migrated, false);
  assert.equal(plan.schemaVersion, 1);
  assert.equal(plan.meta.projectName, "社内営業・受注業務基盤の刷新");
  assert.equal(plan.meta.planStart, "2026-09-01");
  assert.equal(plan.meta.planEnd, "2027-02-26");
  assert.equal(plan.meta.dataDate, "2026-12-11");
  assert.match(String(plan.meta.dataNote), /架空/);
  assert.equal(plan.wbs.length, 54);
});

test("WBS は親を先に置いた三階層で、各親の日程が子の開始・終了と一致する", () => {
  const indexById = new Map(plan.wbs.map((task, index) => [task.id, index]));
  const childrenById = new Map<string, typeof plan.wbs>();
  for (const task of plan.wbs) {
    assert.ok(task.level >= 1 && task.level <= 3);
    assert.equal(task.level, task.id.split(".").length);
    if (task.level === 1) {
      assert.equal(task.type, "phase");
      continue;
    }
    const parentId = task.id.split(".").slice(0, -1).join(".");
    const parentIndex = indexById.get(parentId);
    assert.notEqual(parentIndex, undefined, `親作業 ${parentId} が必要です`);
    assert.ok(parentIndex! < indexById.get(task.id)!);
    const children = childrenById.get(parentId) ?? [];
    children.push(task);
    childrenById.set(parentId, children);
  }

  assert.equal(plan.wbs.filter((task) => task.level === 1).length, 6);
  assert.equal(plan.wbs.filter((task) => task.level === 2).length, 12);
  assert.equal(plan.wbs.filter((task) => task.level === 3).length, 36);
  for (const parent of plan.wbs.filter((task) => task.level < 3)) {
    const children = childrenById.get(parent.id) ?? [];
    assert.ok(children.length > 0, `${parent.id} に子作業が必要です`);
    assert.equal(parent.start, children.reduce((start, child) => child.start < start ? child.start : start, children[0].start));
    assert.equal(parent.end, children.reduce((end, child) => child.end > end ? child.end : end, children[0].end));
    assert.equal(children.length, parent.level === 1 ? 2 : 3);
  }
});

test("基準日前後の作業、実績、進捗、延期・前倒しが混在する", () => {
  const leaves = plan.wbs.filter((task) => task.level === 3);
  const completed = leaves.filter((task) => task.status === "done");
  const active = leaves.filter((task) => task.status === "in_progress");
  const future = leaves.filter((task) => task.status === "todo" && task.start > String(plan.meta.dataDate));

  assert.ok(completed.length >= 10);
  assert.ok(active.length >= 2);
  assert.ok(future.length >= 10);
  assert.ok(leaves.some((task) => task.end < String(plan.meta.dataDate)));
  assert.ok(leaves.some((task) => task.start > String(plan.meta.dataDate)));
  assert.ok(leaves.every((task) => task.owner && task.deliverable && task.acceptance));
  assert.ok(completed.every((task) =>
    task.pct === 100 && task.actualStart && task.actualEnd && task.actualEffort !== undefined && task.evidence,
  ));
  assert.ok(active.every((task) =>
    task.pct > 0 && task.pct < 100 && task.actualStart && task.actualEffort !== undefined && task.forecastEnd,
  ));
  assert.ok(future.every((task) => task.pct === 0 && !task.actualStart && !task.actualEnd));
  assert.ok(completed.some((task) => task.actualEnd! < task.end), "計画より前倒しの完了実績が必要です");
  assert.ok(completed.some((task) => task.actualEnd! > task.end), "計画より遅れた完了実績が必要です");
  assert.ok(active.some((task) => task.forecastEnd! > task.end), "終了予定超過の予測が必要です");

  for (const task of leaves) {
    assert.ok(task.effortDays > 0, `${task.id} の計画工数は正数です`);
    assert.ok(
      task.effortDays <= workingDaysBetween(task.start, task.end, plan.calendar),
      `${task.id} の計画工数が利用可能な稼働日を超えています`,
    );
    assert.ok(isWorkingDay(task.start, plan.calendar), `${task.id} の開始日は稼働日です`);
    assert.ok(isWorkingDay(task.end, plan.calendar), `${task.id} の終了日は稼働日です`);
  }
});

test("依存関係は先行作業を参照し、RAID・課題・意思決定と基準線が実データに関連する", () => {
  const indexById = new Map(plan.wbs.map((task, index) => [task.id, index]));
  for (const [index, task] of plan.wbs.entries()) {
    for (const dependency of task.dependsOn) {
      assert.ok(indexById.has(dependency), `${task.id} の依存先 ${dependency} が存在します`);
      assert.ok(indexById.get(dependency)! < index, `${task.id} の依存先は先行して定義されています`);
    }
    for (const relation of task.relations ?? []) {
      assert.ok(indexById.has(relation.predecessorId));
      assert.ok(indexById.get(relation.predecessorId)! < index);
    }
  }
  assert.ok(plan.wbs.some((task) => task.dependsOn.length > 0));
  assert.ok(plan.raid.length >= 2 && plan.raid.length <= 4);
  assert.ok(plan.raid.every((item) => item.wbsId && indexById.has(item.wbsId)));
  assert.ok(plan.tickets.length >= 1);
  assert.ok(plan.tickets.every((ticket) => ticket.wbsId && indexById.has(ticket.wbsId)));
  assert.ok(plan.decisions && plan.decisions.length >= 1);
  assert.ok(plan.decisions.every((decision) => decision.wbsId && indexById.has(decision.wbsId)));
  assert.equal(plan.baselines?.length, 1);
  assert.ok(plan.baselines?.[0].tasks.length);
  assert.ok(plan.baselines?.[0].tasks.every((task) => indexById.has(task.id)));
  assert.ok(plan.milestones.some((milestone) => milestone.date === "2027-02-19"));
  assert.ok(plan.roles.length > 0);
  assert.equal(plan.masters?.people.length, 5);
});
