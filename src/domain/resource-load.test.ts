import assert from "node:assert/strict";
import test from "node:test";
import { calculateResourceLoad, type ResourceLoadInput } from "./resource-load.ts";

test("複数プロジェクトの需要を共有リソースへ配分し、休暇後の過負荷・欠負荷を日別に計算する", () => {
  const result = calculateResourceLoad({
    start: "2026-12-30",
    end: "2027-01-01",
    resources: [
      { id: "shared", unit: "hours" },
      { id: "part-time", unit: "hours" },
    ],
    projects: [
      {
        id: "project-a",
        tasks: [{
          id: "design",
          name: "設計",
          start: "2026-12-30",
          end: "2027-01-01",
          dailyDemand: 6,
          unit: "hours",
          allocations: [
            { resourceId: "shared", fraction: 0.5 },
            { resourceId: "part-time", fraction: 0.5 },
          ],
        }],
      },
      {
        id: "project-b",
        tasks: [{
          id: "review",
          start: "2026-12-30",
          end: "2027-01-01",
          dailyDemand: 4,
          unit: "hours",
          allocations: [{ resourceId: "shared", fraction: 1 }],
        }],
      },
    ],
    capacities: [
      { resourceId: "shared", start: "2026-12-30", end: "2027-01-01", basis: "per-day", amount: 8 },
      { resourceId: "part-time", start: "2026-12-30", end: "2027-01-01", basis: "per-day", amount: 4 },
    ],
    absences: [{
      resourceId: "shared",
      start: "2026-12-31",
      end: "2026-12-31",
      unavailableFraction: 1,
    }],
  });

  const shared = result.resources.find((entry) => entry.resourceId === "shared")!;
  assert.deepEqual(shared.days.map((day) => day.date), ["2026-12-30", "2026-12-31", "2027-01-01"]);
  assert.deepEqual(shared.days.map((day) => [day.capacity, day.demand, day.overload, day.underload]), [
    [8, 7, 0, 1],
    [0, 7, 7, 0],
    [8, 7, 0, 1],
  ]);
  assert.deepEqual(shared.period, {
    start: "2026-12-30",
    end: "2027-01-01",
    unit: "hours",
    state: "known",
    capacity: 16,
    demand: 21,
    dailyOverloadTotal: 7,
    dailyUnderloadTotal: 2,
    reasons: [],
  });
  assert.deepEqual(
    shared.days[0]!.projects.map((project) => [project.projectId, project.demand]),
    [["project-a", 3], ["project-b", 4]],
  );
  assert.deepEqual(
    shared.days[0]!.projects.flatMap((project) => project.tasks.map((task) => [project.projectId, task.taskId, task.demand])),
    [["project-a", "design", 3], ["project-b", "review", 4]],
  );

  const partTime = result.resources.find((entry) => entry.resourceId === "part-time")!;
  assert.deepEqual(partTime.days.map((day) => [day.capacity, day.demand, day.underload]), [
    [4, 3, 1],
    [4, 3, 1],
    [4, 3, 1],
  ]);
  assert.equal(result.projects.find((project) => project.projectId === "project-a")!.periods[0]!.demand, 18);
  assert.equal(result.projects.find((project) => project.projectId === "project-b")!.periods[0]!.demand, 12);
});

test("期間合計容量を両端を含むUTC日数で均等配分する", () => {
  const result = calculateResourceLoad({
    start: "2024-02-28",
    end: "2024-03-01",
    resources: [{ id: "r1", unit: "person-day" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "t1",
        start: "2024-02-28",
        end: "2024-03-01",
        dailyDemand: 3,
        unit: "person-day",
        allocations: [{ resourceId: "r1", fraction: 1 }],
      }],
    }],
    capacities: [{
      resourceId: "r1",
      start: "2024-02-28",
      end: "2024-03-01",
      basis: "period-total",
      amount: 12,
    }],
  });

  const resource = result.resources[0]!;
  assert.deepEqual(resource.days.map((day) => [day.date, day.capacity, day.demand, day.underload]), [
    ["2024-02-28", 4, 3, 1],
    ["2024-02-29", 4, 3, 1],
    ["2024-03-01", 4, 3, 1],
  ]);
  assert.equal(resource.period.capacity, 12);
  assert.equal(resource.period.demand, 9);
  assert.equal(resource.period.dailyUnderloadTotal, 3);
});

test("配分・リソース・容量が欠ける場合は未知を返し、0と扱わない", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "known-resource", unit: "hours" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "unassigned",
        owner: "known-resource",
        start: "2026-05-04",
        end: "2026-05-04",
        dailyDemand: 5,
        unit: "hours",
      }, {
        id: "unknown-resource",
        start: "2026-05-04",
        end: "2026-05-04",
        dailyDemand: 2,
        unit: "hours",
        allocations: [{ resourceId: "not-registered", fraction: 1 }],
      }],
    }],
  });

  const resourceDay = result.resources[0]!.days[0]!;
  assert.equal(resourceDay.state, "unknown");
  assert.equal(resourceDay.capacity, null);
  assert.equal(resourceDay.demand, null);
  assert.equal(resourceDay.overload, null);
  assert.equal(resourceDay.underload, null);
  assert.ok(resourceDay.reasons.some((reason) => reason.includes("容量データ")));
  assert.ok(resourceDay.reasons.some((reason) => reason.includes("リソース配分が未設定")));
  assert.ok(resourceDay.projects[0]!.tasks.some((task) => task.taskId === "unassigned"));

  const projectDay = result.projects[0]!.days[0]!;
  assert.equal(projectDay.state, "unknown");
  assert.equal(projectDay.demand, null);
  assert.ok(projectDay.reasons.some((reason) => reason.includes("未登録")));
  assert.ok(projectDay.tasks.some((task) => task.taskId === "unassigned" && task.demand === null));
});

test("容量欠落と、タスク一覧そのものの欠落をUNKNOWNとして明示する", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-05",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{ id: "p1" }],
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-04",
      basis: "per-day",
      amount: 8,
    }],
  });

  assert.equal(result.resources[0]!.days[0]!.demand, null);
  assert.equal(result.resources[0]!.days[1]!.capacity, null);
  assert.equal(result.resources[0]!.period.state, "unknown");
  assert.equal(result.resources[0]!.period.capacity, null);
  assert.equal(result.projects[0]!.periods[0]!.demand, null);
  assert.ok(result.projects[0]!.periods[0]!.reasons.some((reason) => reason.includes("タスク一覧")));
});

test("projectsまたはtasksがnullなら、空配列ではなくUNKNOWNとして扱う", () => {
  const projectListMissing = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "r1", unit: "hours" }],
    projects: null,
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-04",
      basis: "per-day",
      amount: 8,
    }],
  });
  assert.equal(projectListMissing.resources[0]!.days[0]!.state, "unknown");
  assert.equal(projectListMissing.resources[0]!.days[0]!.demand, null);
  assert.ok(projectListMissing.resources[0]!.days[0]!.reasons.some((reason) => reason.includes("プロジェクト一覧")));

  const taskListMissing = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{ id: "p1", tasks: null }],
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-04",
      basis: "per-day",
      amount: 8,
    }],
  });
  assert.equal(taskListMissing.projects[0]!.days[0]!.state, "unknown");
  assert.equal(taskListMissing.resources[0]!.days[0]!.state, "unknown");
  assert.equal(taskListMissing.resources[0]!.days[0]!.projects[0]!.state, "unknown");
  assert.ok(taskListMissing.resources[0]!.days[0]!.projects[0]!.reasons.some((reason) => reason.includes("タスク一覧")));
});

test("未知の単位を持つ欠落タスクリストもリソース別プロジェクト明細へ含める", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{ id: "p1", tasks: null }],
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-04",
      basis: "per-day",
      amount: 8,
    }],
  });
  const projectDetail = result.resources[0]!.days[0]!.projects[0]!;
  assert.equal(projectDetail.projectId, "p1");
  assert.equal(projectDetail.state, "unknown");
  assert.equal(projectDetail.demand, null);
});

test("特定リソースに割り当てた未知需要は、同単位の別リソースを汚染しない", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "r1", unit: "hours" }, { id: "r2", unit: "hours" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "unknown-demand",
        start: "2026-05-04",
        end: "2026-05-04",
        unit: "hours",
        allocations: [{ resourceId: "r1", fraction: 1 }],
      }],
    }],
    capacities: [
      { resourceId: "r1", start: "2026-05-04", end: "2026-05-04", basis: "per-day", amount: 8 },
      { resourceId: "r2", start: "2026-05-04", end: "2026-05-04", basis: "per-day", amount: 8 },
    ],
  });
  const r1Day = result.resources.find((resource) => resource.resourceId === "r1")!.days[0]!;
  const r2Day = result.resources.find((resource) => resource.resourceId === "r2")!.days[0]!;
  assert.equal(r1Day.state, "unknown");
  assert.equal(r1Day.demand, null);
  assert.equal(r2Day.state, "known");
  assert.equal(r2Day.demand, 0);
  assert.equal(r2Day.projects[0]!.state, "known");
  assert.deepEqual(r2Day.projects[0]!.tasks, []);
});

test("容量が欠けても確定済みの日次需要は保持し、比較値だけを未知にする", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "t1",
        start: "2026-05-04",
        end: "2026-05-04",
        dailyDemand: 2,
        unit: "hours",
        allocations: [{ resourceId: "r1", fraction: 1 }],
      }],
    }],
  });
  const day = result.resources[0]!.days[0]!;
  assert.equal(day.state, "unknown");
  assert.equal(day.capacity, null);
  assert.equal(day.demand, 2);
  assert.equal(day.overload, null);
  assert.equal(day.underload, null);
});

test("重複ID、日付、負数、範囲外、単位不整合を拒否する", () => {
  const valid: ResourceLoadInput = {
    start: "2026-05-04",
    end: "2026-05-05",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "t1",
        start: "2026-05-04",
        end: "2026-05-05",
        dailyDemand: 1,
        unit: "hours",
        allocations: [{ resourceId: "r1", fraction: 1 }],
      }],
    }],
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-05",
      basis: "per-day",
      amount: 8,
    }],
  };
  const clone = (patch: Partial<ResourceLoadInput>): ResourceLoadInput => ({ ...structuredClone(valid), ...patch });

  assert.throws(() => calculateResourceLoad(clone({
    resources: [{ id: "r1", unit: "hours" }, { id: "r1", unit: "hours" }],
  })), /重複/);
  assert.throws(() => calculateResourceLoad(clone({
    projects: [{ id: "p1", tasks: [] }, { id: "p1", tasks: [] }],
  })), /重複/);
  assert.throws(() => calculateResourceLoad(clone({
    projects: [{ id: "p1", tasks: [valid.projects![0]!.tasks![0]!, valid.projects![0]!.tasks![0]!] }],
  })), /重複/);
  assert.throws(() => calculateResourceLoad(clone({
    start: "2026-02-30",
  })), /実在する日付/);
  assert.throws(() => calculateResourceLoad(clone({
    projects: [{
      id: "p1",
      tasks: [{ ...valid.projects![0]!.tasks![0]!, dailyDemand: -1 }],
    }],
  })), /0以上/);
  assert.throws(() => calculateResourceLoad(clone({
    capacities: [{ ...valid.capacities![0]!, amount: -1 }],
  })), /0以上/);
  assert.throws(() => calculateResourceLoad(clone({
    capacities: [
      valid.capacities![0]!,
      { ...valid.capacities![0]!, start: "2026-05-05", end: "2026-05-05" },
    ],
  })), /重複/);
  assert.throws(() => calculateResourceLoad(clone({
    projects: [{
      id: "p1",
      tasks: [{
        ...valid.projects![0]!.tasks![0]!,
        allocations: [
          { resourceId: "r1", fraction: 0.5 },
          { resourceId: "r1", fraction: 0.5 },
        ],
      }],
    }],
  })), /重複/);
  assert.throws(() => calculateResourceLoad(clone({
    absences: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-05",
      unavailableFraction: -0.5,
    }],
  })), /利用不可率/);
  assert.throws(() => calculateResourceLoad(clone({
    absences: [{
      resourceId: "missing-resource",
      start: "2026-05-04",
      end: "2026-05-05",
      unavailableFraction: 1,
    }],
  })), /休暇のリソースが未登録/);
  assert.throws(() => calculateResourceLoad({
    ...clone({}),
    capacities: [{
      ...valid.capacities![0]!,
      basis: "weekly-average",
    }],
  } as unknown as ResourceLoadInput), /basis/);
  assert.throws(() => calculateResourceLoad(clone({
    capacities: [{ ...valid.capacities![0]!, end: "2026-05-06" }],
  })), /範囲外/);
  assert.throws(() => calculateResourceLoad(clone({
    projects: [{
      id: "p1",
      tasks: [{ ...valid.projects![0]!.tasks![0]!, unit: "person-day" }],
    }],
  })), /単位が一致しません/);
});

test("最後の配分へ丸め残差を割り当て、分配量の合計を保存する", () => {
  const result = calculateResourceLoad({
    start: "2026-05-04",
    end: "2026-05-04",
    resources: [
      { id: "r1", unit: "hours" },
      { id: "r2", unit: "hours" },
      { id: "r3", unit: "hours" },
    ],
    projects: [{
      id: "p1",
      tasks: [{
        id: "t1",
        start: "2026-05-04",
        end: "2026-05-04",
        dailyDemand: 0.1,
        unit: "hours",
        allocations: [
          { resourceId: "r1", fraction: 1 / 3 },
          { resourceId: "r2", fraction: 1 / 3 },
          { resourceId: "r3", fraction: 1 / 3 },
        ],
      }],
    }],
    capacities: ["r1", "r2", "r3"].map((resourceId) => ({
      resourceId,
      start: "2026-05-04",
      end: "2026-05-04",
      basis: "per-day" as const,
      amount: 1,
    })),
  });
  const allocated = result.resources.map((resource) => resource.days[0]!.projects[0]!.tasks[0]!.demand!);
  assert.deepEqual(allocated, [0.03333333, 0.03333333, 0.03333334]);
  assert.equal(allocated.reduce((sum, amount) => sum + amount, 0), 0.1);
  assert.equal(result.projects[0]!.days[0]!.demand, 0.1);
});

test("純関数として呼び出し元の入力データを変更しない", () => {
  const input: ResourceLoadInput = {
    start: "2026-05-04",
    end: "2026-05-05",
    resources: [{ id: "r1", unit: "hours" }],
    projects: [{
      id: "p1",
      tasks: [{
        id: "t1",
        start: "2026-05-04",
        end: "2026-05-05",
        dailyDemand: 2,
        unit: "hours",
        allocations: [{ resourceId: "r1", fraction: 1 }],
      }],
    }],
    capacities: [{
      resourceId: "r1",
      start: "2026-05-04",
      end: "2026-05-05",
      basis: "per-day",
      amount: 8,
    }],
    absences: [{
      resourceId: "r1",
      start: "2026-05-05",
      end: "2026-05-05",
      unavailableFraction: 0.5,
    }],
  };
  const before = structuredClone(input);

  const result = calculateResourceLoad(input);

  assert.deepEqual(input, before);
  assert.deepEqual(result.resources[0]!.days.map((day) => day.capacity), [8, 4]);
});
