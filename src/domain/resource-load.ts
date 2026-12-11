export type Resource = {
  id: string;
  name?: string;
  unit?: string;
};

export type ResourceAllocation = {
  resourceId: string;
  /** タスク日次需要の配分率。配分合計が100%未満なら需要はUNKNOWNになります。 */
  fraction: number;
};

export type ResourceTask = {
  id: string;
  name?: string;
  /** 担当者名は記録のみで、リソース配分の推定には使用しません。 */
  owner?: string;
  start?: string;
  end?: string;
  /** タスク期間の各UTC日で必要な量。単位はunitで指定します。 */
  dailyDemand?: number;
  unit?: string;
  allocations?: ResourceAllocation[];
};

export type ResourceProject = {
  id: string;
  tasks?: ResourceTask[] | null;
};

export type ResourceCapacity = {
  resourceId: string;
  start: string;
  end: string;
  basis: "per-day" | "period-total";
  /** per-dayは毎日の量、period-totalは開始日と終了日を含む期間全体の量です。 */
  amount: number;
};

export type ResourceAbsence = {
  resourceId: string;
  start: string;
  end: string;
  /** その日の基準容量から利用不可にする割合。1は終日休暇、0.5は半日相当です。 */
  unavailableFraction: number;
};

export type ResourceLoadInput = {
  start: string;
  end: string;
  resources?: Resource[];
  projects?: ResourceProject[] | null;
  capacities?: ResourceCapacity[];
  absences?: ResourceAbsence[];
};

export type ResourceLoadState = "known" | "unknown";

export type ResourceTaskSource = {
  taskId: string;
  taskName?: string;
  resourceId: string | null;
  demand: number | null;
  state: ResourceLoadState;
  reasons: string[];
};

export type ResourceProjectDemand = {
  projectId: string;
  demand: number | null;
  state: ResourceLoadState;
  reasons: string[];
  tasks: ResourceTaskSource[];
};

export type ResourceDayLoad = {
  date: string;
  resourceId: string;
  /** 日次の容量・需要と差分の単位はunit/日です。 */
  unit: string | null;
  state: ResourceLoadState;
  capacity: number | null;
  demand: number | null;
  overload: number | null;
  underload: number | null;
  reasons: string[];
  projects: ResourceProjectDemand[];
};

export type ResourcePeriodLoad = {
  start: string;
  end: string;
  /** 期間合計の容量・需要の単位はunitです。日別の過負荷・欠負荷は日ごとの差分の累計です。 */
  unit: string | null;
  state: ResourceLoadState;
  capacity: number | null;
  demand: number | null;
  dailyOverloadTotal: number | null;
  dailyUnderloadTotal: number | null;
  reasons: string[];
};

export type ResourceLoadSummary = {
  resourceId: string;
  unit: string | null;
  period: ResourcePeriodLoad;
  days: ResourceDayLoad[];
};

export type ProjectDayDemand = {
  date: string;
  projectId: string;
  unit: string | null;
  state: ResourceLoadState;
  demand: number | null;
  reasons: string[];
  tasks: ResourceTaskSource[];
};

export type ProjectPeriodDemand = {
  projectId: string;
  /** プロジェクト需要はリソース間で容量按分せず、タスク日次需要の期間合計だけを示します。 */
  unit: string | null;
  state: ResourceLoadState;
  demand: number | null;
  reasons: string[];
};

export type ProjectLoadSummary = {
  projectId: string;
  periods: ProjectPeriodDemand[];
  days: ProjectDayDemand[];
};

export type ResourceLoadResult = {
  start: string;
  end: string;
  resources: ResourceLoadSummary[];
  projects: ProjectLoadSummary[];
  issues: string[];
};

const DAY_MS = 86_400_000;
const FRACTION_EPSILON = 1e-9;

function dayIndex(date: string, label: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`${label}はYYYY-MM-DD形式で指定してください: ${date}`);
  }
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new Error(`${label}が実在する日付ではありません: ${date}`);
  }
  return Math.floor(timestamp / DAY_MS);
}

function toIsoDate(index: number): string {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

function addWithinRange(
  date: string,
  label: string,
  firstDay: number,
  lastDay: number,
): number {
  const day = dayIndex(date, label);
  if (day < firstDay || day > lastDay) {
    throw new Error(`${label}が集計期間の範囲外です: ${date}`);
  }
  return day;
}

function ensureId(id: string, label: string): void {
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new Error(`${label}のIDは必須です`);
  }
}

function ensureNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${label}は0以上の有限数で指定してください`);
  }
}

function round(value: number): number {
  return Number(value.toFixed(8));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function sumOrUnknown(values: Array<number | null>): number | null {
  if (values.some((value) => value === null)) return null;
  return round(values.reduce<number>((total, value) => total + (value ?? 0), 0));
}

function validateIntervals<T extends { resourceId: string; start: string; end: string }>(
  entries: T[],
  label: string,
  firstDay: number,
  lastDay: number,
): Array<T & { firstDay: number; lastDay: number }> {
  return entries.map((entry, index) => {
    ensureId(entry.resourceId, `${label}[${index}]のリソース`);
    const first = addWithinRange(entry.start, `${label}[${index}]の開始日`, firstDay, lastDay);
    const last = addWithinRange(entry.end, `${label}[${index}]の終了日`, firstDay, lastDay);
    if (last < first) throw new Error(`${label}[${index}]の終了日は開始日以降にしてください`);
    return { ...entry, firstDay: first, lastDay: last };
  });
}

function assertNoOverlaps<T extends { resourceId: string; firstDay: number; lastDay: number }>(
  entries: T[],
  label: string,
): void {
  const ordered = [...entries].sort((a, b) =>
    a.resourceId.localeCompare(b.resourceId) || a.firstDay - b.firstDay);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1];
    const current = ordered[index];
    if (previous && current && previous.resourceId === current.resourceId
      && current.firstDay <= previous.lastDay) {
      throw new Error(`${label}の期間が同一リソース内で重複しています: ${current.resourceId}`);
    }
  }
}

function makeTaskReasons(
  task: ResourceTask,
  projectId: string,
  resourcesById: Map<string, Resource>,
): string[] {
  const source = `${projectId}/${task.id}`;
  const reasons: string[] = [];
  if (task.start === undefined || task.end === undefined) {
    reasons.push(`タスク${source}の期間が不足しています`);
  }
  if (task.dailyDemand === undefined) {
    reasons.push(`タスク${source}の日次需要が未設定です`);
  }
  if (task.unit === undefined || task.unit.trim().length === 0) {
    reasons.push(`タスク${source}の需要単位が未設定です`);
  }
  if (!task.allocations || task.allocations.length === 0) {
    reasons.push(`タスク${source}のリソース配分が未設定です`);
    return reasons;
  }

  const total = task.allocations.reduce((sum, allocation) => sum + allocation.fraction, 0);
  if (total < 1 - FRACTION_EPSILON) {
    reasons.push(`タスク${source}のリソース配分合計が100%未満です`);
  }
  for (const allocation of task.allocations) {
    const resource = resourcesById.get(allocation.resourceId);
    if (!resource) {
      reasons.push(`タスク${source}のリソースが未登録です: ${allocation.resourceId}`);
    } else if (resource.unit === undefined || resource.unit.trim().length === 0) {
      reasons.push(`リソース${resource.id}の容量単位が未設定です`);
    } else if (task.unit?.trim() && resource.unit !== task.unit) {
      throw new Error(`タスク${source}とリソース${resource.id}の単位が一致しません`);
    }
  }
  return reasons;
}

function isTaskActive(task: ResourceTask, day: number): boolean {
  if (task.start === undefined || task.end === undefined) return true;
  return day >= dayIndex(task.start, "タスク開始日") && day <= dayIndex(task.end, "タスク終了日");
}

function taskSource(
  task: ResourceTask,
  allocation: ResourceAllocation | undefined,
  allocationIndex: number,
  projectId: string,
  reasons: string[],
): ResourceTaskSource {
  const allocationReasons = [...reasons];
  if (!allocation) {
    return {
      taskId: task.id,
      ...(task.name === undefined ? {} : { taskName: task.name }),
      resourceId: null,
      demand: null,
      state: "unknown",
      reasons: allocationReasons.length ? allocationReasons : [`タスク${projectId}/${task.id}のリソース配分を特定できません`],
    };
  }
  const amount = task.dailyDemand === undefined
    ? null
    : allocationDemand(task, allocationIndex);
  return {
    taskId: task.id,
    ...(task.name === undefined ? {} : { taskName: task.name }),
    resourceId: allocation.resourceId,
    demand: allocationReasons.length ? null : amount,
    state: allocationReasons.length || amount === null ? "unknown" : "known",
    reasons: allocationReasons,
  };
}

function allocationDemand(task: ResourceTask, allocationIndex: number): number | null {
  if (task.dailyDemand === undefined) return null;
  const allocations = task.allocations ?? [];
  const totalFraction = allocations.reduce((sum, allocation) => sum + allocation.fraction, 0);
  if (Math.abs(totalFraction - 1) > FRACTION_EPSILON) {
    const allocation = allocations[allocationIndex];
    return allocation ? round(task.dailyDemand * allocation.fraction) : null;
  }

  const totalDemand = round(task.dailyDemand);
  if (allocationIndex === allocations.length - 1) {
    const allocatedBefore = allocations.slice(0, -1)
      .reduce((sum, allocation) => sum + round(totalDemand * allocation.fraction), 0);
    return round(totalDemand - allocatedBefore);
  }
  const allocation = allocations[allocationIndex];
  return allocation ? round(totalDemand * allocation.fraction) : null;
}

function taskAppliesToUnit(task: ResourceTask, unit: string | null): boolean {
  return unit === null || task.unit === undefined || task.unit === unit;
}

/**
 * リソースの容量とタスク需要を、指定期間内の日付ごとに集計します。
 * period-total容量は両端を含むUTC自然日数を分母として均等配分します。
 * 需要と容量は別々に判定し、不足データを0として補完しません。
 * 稼働日・休日カレンダーは適用せず、タスク期間の全日を対象にします。
 */
export function calculateResourceLoad(input: ResourceLoadInput): ResourceLoadResult {
  const firstDay = dayIndex(input.start, "集計開始日");
  const lastDay = dayIndex(input.end, "集計終了日");
  if (lastDay < firstDay) throw new Error("集計終了日は開始日以降にしてください");
  const dates = Array.from(
    { length: lastDay - firstDay + 1 },
    (_, offset) => toIsoDate(firstDay + offset),
  );
  const issues: string[] = [];
  const resources = input.resources ?? [];
  const projects = input.projects ?? [];
  const capacities = input.capacities ?? [];
  const absences = input.absences ?? [];

  const resourcesById = new Map<string, Resource>();
  for (const resource of resources) {
    ensureId(resource.id, "リソース");
    if (resourcesById.has(resource.id)) throw new Error(`リソースIDが重複しています: ${resource.id}`);
    resourcesById.set(resource.id, resource);
  }

  const projectIds = new Set<string>();
  const allTasks: Array<{ projectId: string; task: ResourceTask }> = [];
  for (const project of projects) {
    ensureId(project.id, "プロジェクト");
    if (projectIds.has(project.id)) throw new Error(`プロジェクトIDが重複しています: ${project.id}`);
    projectIds.add(project.id);
    const taskIds = new Set<string>();
    for (const task of project.tasks ?? []) {
      ensureId(task.id, `プロジェクト${project.id}のタスク`);
      if (taskIds.has(task.id)) throw new Error(`タスクIDがプロジェクト内で重複しています: ${project.id}/${task.id}`);
      taskIds.add(task.id);
      if (task.dailyDemand !== undefined) ensureNonNegative(task.dailyDemand, `タスク${project.id}/${task.id}の日次需要`);
      const taskFirst = task.start === undefined
        ? null
        : addWithinRange(task.start, `タスク${project.id}/${task.id}の開始日`, firstDay, lastDay);
      const taskLast = task.end === undefined
        ? null
        : addWithinRange(task.end, `タスク${project.id}/${task.id}の終了日`, firstDay, lastDay);
      if (taskFirst !== null && taskLast !== null && taskLast < taskFirst) {
        throw new Error(`タスク${project.id}/${task.id}の終了日は開始日以降にしてください`);
      }
      const allocationIds = new Set<string>();
      for (const allocation of task.allocations ?? []) {
        ensureId(allocation.resourceId, `タスク${project.id}/${task.id}の配分先`);
        if (allocationIds.has(allocation.resourceId)) {
          throw new Error(`タスク${project.id}/${task.id}の配分先が重複しています: ${allocation.resourceId}`);
        }
        allocationIds.add(allocation.resourceId);
        if (!Number.isFinite(allocation.fraction) || allocation.fraction < 0 || allocation.fraction > 1) {
          throw new Error(`タスク${project.id}/${task.id}の配分率は0から1の範囲で指定してください`);
        }
      }
      if ((task.allocations ?? []).reduce((sum, allocation) => sum + allocation.fraction, 0) > 1 + FRACTION_EPSILON) {
        throw new Error(`タスク${project.id}/${task.id}のリソース配分合計が100%を超えています`);
      }
      allTasks.push({ projectId: project.id, task });
    }
    if (project.tasks == null) issues.push(`プロジェクト${project.id}のタスク一覧が未設定です`);
  }

  const capacityIntervals = validateIntervals(capacities, "容量", firstDay, lastDay);
  const absenceIntervals = validateIntervals(absences, "休暇", firstDay, lastDay);
  assertNoOverlaps(capacityIntervals, "容量");
  assertNoOverlaps(absenceIntervals, "休暇");
  for (const capacity of capacityIntervals) ensureNonNegative(capacity.amount, "容量");
  for (const capacity of capacityIntervals) {
    if (capacity.basis !== "per-day" && capacity.basis !== "period-total") {
      throw new Error(`容量のbasisはper-dayまたはperiod-totalで指定してください: ${capacity.resourceId}`);
    }
  }
  for (const absence of absenceIntervals) {
    if (!resourcesById.has(absence.resourceId)) {
      throw new Error(`休暇のリソースが未登録です: ${absence.resourceId}`);
    }
  }
  for (const absence of absenceIntervals) {
    if (!Number.isFinite(absence.unavailableFraction)
      || absence.unavailableFraction < 0 || absence.unavailableFraction > 1) {
      throw new Error("休暇の利用不可率は0から1の範囲で指定してください");
    }
  }

  const taskReasons = new Map<ResourceTask, string[]>();
  for (const entry of allTasks) {
    const reasons = makeTaskReasons(entry.task, entry.projectId, resourcesById);
    taskReasons.set(entry.task, reasons);
  }
  if (input.projects == null) issues.push("プロジェクト一覧が未設定です");
  if (input.resources === undefined) issues.push("リソース一覧が未設定です");
  for (const capacity of capacityIntervals) {
    if (!resourcesById.has(capacity.resourceId)) {
      issues.push(`容量のリソースが未登録です: ${capacity.resourceId}`);
    }
  }

  const projectSummaries: ProjectLoadSummary[] = projects.map((project) => {
    const tasks = project.tasks ?? [];
    const taskUnits = unique(tasks.map((task) => task.unit ?? ""));
    const units: Array<string | null> = taskUnits.length ? taskUnits.map((unit) => unit || null) : [null];
    const days: ProjectDayDemand[] = [];
    for (const date of dates) {
      for (const unit of units) {
        const day = dayIndex(date, "集計日");
        const activeTasks = tasks.filter((task) => isTaskActive(task, day) && taskAppliesToUnit(task, unit));
        const sources: ResourceTaskSource[] = [];
        for (const task of activeTasks) {
          const reasons = taskReasons.get(task) ?? [];
          const matchingAllocations = (task.allocations ?? []).filter((allocation) =>
            resourcesById.has(allocation.resourceId)
            && resourcesById.get(allocation.resourceId)?.unit === unit);
          if (reasons.length && matchingAllocations.length === 0) {
            sources.push(taskSource(task, undefined, -1, project.id, reasons));
          } else {
            for (const allocation of matchingAllocations) {
              const allocationIndex = (task.allocations ?? []).indexOf(allocation);
              sources.push(taskSource(task, allocation, allocationIndex, project.id, reasons));
            }
          }
        }
        const missingTaskList = project.tasks == null;
        const sourceReasons = sources.flatMap((source) => source.reasons);
        const reasons = unique([
          ...(missingTaskList ? [`プロジェクト${project.id}のタスク一覧が未設定です`] : []),
          ...sourceReasons,
        ]);
        const state: ResourceLoadState = reasons.length ? "unknown" : "known";
        const demand = state === "unknown"
          ? null
          : round(sources.reduce((sum, source) => sum + (source.demand ?? 0), 0));
        days.push({
          date,
          projectId: project.id,
          unit,
          state,
          demand,
          reasons,
          tasks: sources,
        });
      }
    }
    const periods = units.map((unit): ProjectPeriodDemand => {
      const selectedDays = days.filter((day) => day.unit === unit);
      const reasons = unique(selectedDays.flatMap((day) => day.reasons));
      const state: ResourceLoadState = reasons.length ? "unknown" : "known";
      return {
        projectId: project.id,
        unit,
        state,
        demand: state === "unknown"
          ? null
          : sumOrUnknown(selectedDays.map((day) => day.demand)),
        reasons,
      };
    });
    return { projectId: project.id, periods, days };
  });

  const resourceSummaries: ResourceLoadSummary[] = resources.map((resource) => {
    const resourceCapacities = capacityIntervals.filter((capacity) => capacity.resourceId === resource.id);
    const resourceAbsences = absenceIntervals.filter((absence) => absence.resourceId === resource.id);
    const rawCapacities: Array<number | null> = [];
    const rawDemands: Array<number | null> = [];
    const days: ResourceDayLoad[] = dates.map((date) => {
      const day = dayIndex(date, "集計日");
      const capacityEntry = resourceCapacities.find((capacity) =>
        day >= capacity.firstDay && day <= capacity.lastDay);
      const capacityBeforeLeave = capacityEntry
        ? capacityEntry.basis === "per-day"
          ? capacityEntry.amount
          : capacityEntry.amount / (capacityEntry.lastDay - capacityEntry.firstDay + 1)
        : null;
      const unavailableFraction = resourceAbsences
        .find((absence) => day >= absence.firstDay && day <= absence.lastDay)?.unavailableFraction ?? 0;
      const hasUnit = resource.unit !== undefined && resource.unit.trim().length > 0;
      const rawCapacity = capacityBeforeLeave === null || !hasUnit
        ? null
        : capacityBeforeLeave * (1 - unavailableFraction);
      rawCapacities.push(rawCapacity);
      const capacity = rawCapacity === null ? null : round(rawCapacity);
      const allocationsByProject: ResourceProjectDemand[] = projectSummaries.map((project) => {
        const projectDayEntries = project.days.filter((entry) => entry.date === date);
        const relevant = projectDayEntries.filter((entry) =>
          entry.unit === resource.unit || entry.unit === null);
        const selectedByEntry = relevant.map((entry) => ({
          entry,
          tasks: entry.tasks.filter((source) =>
            source.resourceId === resource.id || source.resourceId === null),
        }));
        const selectedTasks = selectedByEntry.flatMap(({ tasks }) => tasks);
        const projectReasons = selectedByEntry.flatMap(({ entry, tasks }) =>
          entry.tasks.length === 0 ? entry.reasons : tasks.flatMap((source) => source.reasons));
        const state: ResourceLoadState = projectReasons.length ? "unknown" : "known";
        return {
          projectId: project.projectId,
          demand: state === "unknown"
            ? null
            : round(selectedTasks.reduce((sum, source) => sum + (source.demand ?? 0), 0)),
          state,
          reasons: unique(projectReasons),
          tasks: selectedTasks,
        };
      });
      const missingGlobalData = input.projects == null || input.resources === undefined;
      const capacityReasons = [
        ...(capacity === null ? [`リソース${resource.id}の容量データがありません: ${date}`] : []),
        ...(resource.unit === undefined || resource.unit.trim().length === 0
          ? [`リソース${resource.id}の容量単位が未設定です`]
          : []),
      ];
      const demandReasons = [
        ...allocationsByProject.filter((project) => project.state === "unknown")
          .flatMap((project) => project.reasons),
        ...(missingGlobalData ? issues : []),
      ];
      const reasons = unique([...capacityReasons, ...demandReasons]);
      const state: ResourceLoadState = reasons.length ? "unknown" : "known";
      const demand = demandReasons.length
        ? null
        : round(allocationsByProject.reduce((sum, project) => sum + (project.demand ?? 0), 0));
      rawDemands.push(demand);
      return {
        date,
        resourceId: resource.id,
        unit: resource.unit ?? null,
        state,
        capacity,
        demand,
        overload: capacity === null || demand === null ? null : round(Math.max(0, demand - capacity)),
        underload: capacity === null || demand === null ? null : round(Math.max(0, capacity - demand)),
        reasons,
        projects: allocationsByProject,
      };
    });
    const reasons = unique(days.flatMap((day) => day.reasons));
    const state: ResourceLoadState = reasons.length ? "unknown" : "known";
    return {
      resourceId: resource.id,
      unit: resource.unit ?? null,
      days,
      period: {
        start: input.start,
        end: input.end,
        unit: resource.unit ?? null,
        state,
        capacity: sumOrUnknown(rawCapacities),
        demand: sumOrUnknown(rawDemands),
        dailyOverloadTotal: state === "unknown"
          ? null
          : sumOrUnknown(days.map((day) => day.overload)),
        dailyUnderloadTotal: state === "unknown"
          ? null
          : sumOrUnknown(days.map((day) => day.underload)),
        reasons,
      },
    };
  });

  return {
    start: input.start,
    end: input.end,
    resources: resourceSummaries,
    projects: projectSummaries,
    issues: unique(issues),
  };
}
