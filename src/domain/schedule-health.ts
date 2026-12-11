import type { DependencyRelation, PlanStatus, WbsTask } from "./project-plan.ts";

export type ScheduleTask = Pick<WbsTask, "id"> & Partial<Pick<
  WbsTask,
  "status" | "start" | "end" | "dependsOn" | "relations" | "actualStart" | "actualEnd"
>>;

export type ScheduleCheckCode =
  | "missing-predecessor"
  | "missing-successor"
  | "invalid-dependency"
  | "missing-dependency"
  | "ignored-dependency-conflict"
  | "isolated-task"
  | "actual-date-contradiction"
  | "long-duration"
  | "cycle"
  | "cycle-blocked"
  | "incomplete-data";

export type ScheduleFinding = {
  code: ScheduleCheckCode;
  taskIds: string[];
  relatedTaskIds: string[];
  description: string;
};

export type ScheduleCheck = {
  code: ScheduleCheckCode;
  scope: "all" | "open";
  numerator: number;
  denominator: number;
  findings: ScheduleFinding[];
};

export type ScheduleHealth = {
  longDurationThresholdDays: number;
  complete: boolean;
  denominator: {
    allTaskDefinitionCount: number;
    allTaskDefinitionIds: string[];
    openTaskDefinitionCount: number;
    openTaskDefinitionIds: string[];
  };
  checks: ScheduleCheck[];
};

const TERMINAL_STATUSES = new Set<PlanStatus>(["done", "closed", "deferred"]);
const RELATION_TYPES = new Set<DependencyRelation["type"]>(["FS", "SS", "FF", "SF"]);
const CHECKS: Array<{ code: ScheduleCheckCode; scope: ScheduleCheck["scope"] }> = [
  { code: "missing-predecessor", scope: "open" },
  { code: "missing-successor", scope: "open" },
  { code: "invalid-dependency", scope: "all" },
  { code: "missing-dependency", scope: "all" },
  { code: "ignored-dependency-conflict", scope: "all" },
  { code: "isolated-task", scope: "open" },
  { code: "actual-date-contradiction", scope: "all" },
  { code: "long-duration", scope: "all" },
  { code: "cycle", scope: "all" },
  { code: "cycle-blocked", scope: "all" },
  { code: "incomplete-data", scope: "all" },
];

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function durationDays(start: string, end: string): number {
  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
}

function isOpen(status: string | undefined): boolean {
  return !status || !TERMINAL_STATUSES.has(status as PlanStatus);
}

/**
 * relations が非空なら優先し、空または未定義の場合だけ dependsOn を使う。
 * 入力計画を変更せずに排程上の根拠とデータ不足を列挙する。
 */
export function assessScheduleHealth(
  tasks: readonly ScheduleTask[],
  options: { longDurationThresholdDays: number },
): ScheduleHealth {
  const threshold = options?.longDurationThresholdDays;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0) {
    throw new Error("長工期のしきい値には 0 以上の有限数値を明示してください");
  }

  const allIds = tasks.map((task) => task.id);
  const openTasks = tasks.filter((task) => isOpen(task.status));
  const openIds = openTasks.map((task) => task.id);
  const findings = new Map<ScheduleCheckCode, ScheduleFinding[]>(
    CHECKS.map(({ code }) => [code, []]),
  );
  let complete = tasks.length > 0;
  const add = (
    code: ScheduleCheckCode,
    taskIds: string[],
    relatedTaskIds: string[],
    description: string,
  ): void => {
    findings.get(code)!.push({ code, taskIds, relatedTaskIds, description });
  };
  const incomplete = (taskId: string, description: string): void => {
    complete = false;
    add("incomplete-data", taskId ? [taskId] : [], [], description);
  };

  if (tasks.length === 0) incomplete("", "作業定義がないため、排程の完全性を確認できません");

  const idCounts = new Map<string, number>();
  let hasInvalidId = false;
  for (const task of tasks) {
    const id = typeof task.id === "string" ? task.id : "";
    if (!id.trim()) {
      hasInvalidId = true;
      incomplete(id, "作業 ID が空のため、依存関係を特定できません");
    }
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const duplicateIds = new Set<string>();
  for (const [id, count] of idCounts) {
    if (count > 1) {
      duplicateIds.add(id);
      incomplete(id, `作業 ID「${id}」が重複しており、参照先を一意に特定できません`);
    }
  }
  const uniqueTasks = new Map(tasks.filter((task) => idCounts.get(task.id) === 1).map((task) => [task.id, task]));
  const predecessors = new Map<string, Set<string>>();
  const successors = new Map<string, Set<string>>();
  for (const id of uniqueTasks.keys()) {
    predecessors.set(id, new Set());
    successors.set(id, new Set());
  }
  const hasCompleteDependencies = new Map<string, boolean>();
  let dependencyNetworkComplete = duplicateIds.size === 0 && !hasInvalidId;

  for (const task of tasks) {
    const taskId = typeof task.id === "string" ? task.id : "";
    const uniqueId = idCounts.get(taskId) === 1;
    const relationsPresent = Array.isArray(task.relations) && task.relations.length > 0;
    const ignoredDependencies = relationsPresent ? task.dependsOn : undefined;
    let taskDependencyComplete = true;
    const references: Array<{ predecessorId: unknown; source: string }> = [];
    let effectiveDependencyIds: string[] = [];

    if (relationsPresent) {
      task.relations!.forEach((relation, index) => {
        const entry = relation as Partial<DependencyRelation> | null;
        if (!entry || typeof entry !== "object"
          || typeof entry.predecessorId !== "string"
          || !RELATION_TYPES.has(entry.type as DependencyRelation["type"])
          || typeof entry.lagDays !== "number"
          || !Number.isInteger(entry.lagDays)) {
          taskDependencyComplete = false;
          dependencyNetworkComplete = false;
          add("invalid-dependency", [taskId], [], `作業「${taskId}」の relations[${index}] に有効な前置 ID、FS/SS/FF/SF 種別、整数 lagDays がありません`);
          incomplete(taskId, `作業「${taskId}」の relations[${index}] が不正です`);
          return;
        }
        references.push({ predecessorId: entry.predecessorId, source: `relations[${index}]` });
      });
      effectiveDependencyIds = references
        .map(({ predecessorId }) => predecessorId)
        .filter((id): id is string => typeof id === "string" && Boolean(id.trim()));
    } else {
      const hasDependencyInput = Array.isArray(task.dependsOn);
      taskDependencyComplete = hasDependencyInput;
      if (!hasDependencyInput) {
        dependencyNetworkComplete = false;
        incomplete(taskId, `作業「${taskId}」の dependsOn がなく、前置関係を確認できません`);
      } else {
        task.dependsOn!.forEach((predecessorId, index) => {
          references.push({ predecessorId, source: `dependsOn[${index}]` });
        });
      }
      effectiveDependencyIds = references
        .map(({ predecessorId }) => predecessorId)
        .filter((id): id is string => typeof id === "string" && Boolean(id.trim()));
    }

    if (relationsPresent) {
      const ignoredIds = Array.isArray(ignoredDependencies)
        ? ignoredDependencies.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
        : [];
      const effectiveSet = new Set(effectiveDependencyIds);
      const ignoredSet = new Set(ignoredIds);
      const differingIds = [...new Set([
        ...effectiveDependencyIds.filter((id) => !ignoredSet.has(id)),
        ...ignoredIds.filter((id) => !effectiveSet.has(id)),
      ])].sort();
      if (differingIds.length) {
        complete = false;
        add(
          "ignored-dependency-conflict",
          [taskId],
          differingIds,
          `作業「${taskId}」では relations が優先されます。有効な前置作業 [${[...effectiveSet].sort().join("、")}] と、無視される dependsOn [${[...ignoredSet].sort().join("、")}] が一致しません`,
        );
      }
    }

    for (const reference of references) {
      const predecessorId = reference.predecessorId;
      if (typeof predecessorId !== "string" || !predecessorId.trim()) {
        taskDependencyComplete = false;
        dependencyNetworkComplete = false;
        add("invalid-dependency", [taskId], [], `作業「${taskId}」の ${reference.source} に有効な前置作業 ID がありません`);
        incomplete(taskId, `作業「${taskId}」の ${reference.source} が不正です`);
        continue;
      }
      if (predecessorId === taskId) {
        taskDependencyComplete = false;
        dependencyNetworkComplete = false;
        incomplete(taskId, `作業「${taskId}」に自己参照の依存関係があります`);
        add("invalid-dependency", [taskId], [predecessorId], `作業「${taskId}」が自身を前置作業に指定しています`);
        continue;
      }
      if (duplicateIds.has(predecessorId)) {
        taskDependencyComplete = false;
        dependencyNetworkComplete = false;
        incomplete(taskId, `前置作業 ID「${predecessorId}」が重複しているため依存先を特定できません`);
        add("invalid-dependency", [taskId], [predecessorId], `前置作業 ID「${predecessorId}」は重複しており、一意に解決できません`);
        continue;
      }
      if (!uniqueTasks.has(predecessorId)) {
        taskDependencyComplete = false;
        dependencyNetworkComplete = false;
        incomplete(taskId, `前置作業 ID「${predecessorId}」の作業定義がありません`);
        add("missing-dependency", [taskId], [predecessorId], `前置作業 ID「${predecessorId}」に一致する作業定義がありません`);
        continue;
      }
      if (uniqueId) {
        predecessors.get(taskId)!.add(predecessorId);
        successors.get(predecessorId)!.add(taskId);
      }
    }
    hasCompleteDependencies.set(taskId, taskDependencyComplete);
  }

  for (const task of tasks) {
    const id = task.id;
    if (isOpen(task.status)) {
      if (idCounts.get(id) === 1 && hasCompleteDependencies.get(id) && !(predecessors.get(id)?.size)) {
        add("missing-predecessor", [id], [], `開放作業「${id}」に前置作業がありません（プロジェクト開始点か要確認）`);
      }
      if (dependencyNetworkComplete && !(successors.get(id)?.size)) {
        add("missing-successor", [id], [], `開放作業「${id}」に後続作業がありません（プロジェクト終端か要確認）`);
      }
      if (idCounts.get(id) === 1
        && hasCompleteDependencies.get(id)
        && !(predecessors.get(id)?.size)
        && dependencyNetworkComplete
        && !(successors.get(id)?.size)) {
        add("isolated-task", [id], [], `開放作業「${id}」に前置・後続作業がなく、ネットワークから孤立しています`);
      }
    }

    if (!task.status) incomplete(id, `作業「${id}」の状態がなく、開放・完了を判別できません`);
    if (!task.start) incomplete(id, `作業「${id}」の計画開始日がなく、期間を評価できません`);
    if (!task.end) incomplete(id, `作業「${id}」の計画終了日がなく、期間を評価できません`);
    for (const [field, value] of [["start", task.start], ["end", task.end]] as const) {
      if (value !== undefined && !validDate(value)) {
        incomplete(id, `作業「${id}」の ${field}「${value}」が実在する YYYY-MM-DD 日付ではありません`);
      }
    }
    if (task.start && task.end && validDate(task.start) && validDate(task.end) && task.end < task.start) {
      incomplete(id, `作業「${id}」の計画終了日が計画開始日より前です`);
    }
    for (const [field, value] of [["actualStart", task.actualStart], ["actualEnd", task.actualEnd]] as const) {
      if (value !== undefined && !validDate(value)) {
        incomplete(id, `作業「${id}」の ${field}「${value}」が実在する YYYY-MM-DD 日付ではありません`);
      }
    }
    if (task.actualEnd && !task.actualStart) {
      incomplete(id, `作業「${id}」には actualEnd がありますが actualStart がなく、実績日付を照合できません`);
    }
    if (task.actualStart && task.actualEnd && validDate(task.actualStart) && validDate(task.actualEnd)
      && task.actualEnd < task.actualStart) {
      add("actual-date-contradiction", [id], [], `作業「${id}」の実績終了日 ${task.actualEnd} が実績開始日 ${task.actualStart} より前です`);
    }
    if (task.start && task.end && validDate(task.start) && validDate(task.end) && task.start <= task.end) {
      const duration = durationDays(task.start, task.end);
      if (duration > threshold) {
        add("long-duration", [id], [], `作業「${id}」の計画期間は ${duration} 暦日で、明示されたしきい値 ${threshold} 日を超えています`);
      }
    }
  }

  const components = stronglyConnectedComponents(uniqueTasks.keys(), successors);
  const cycleIds = new Set<string>();
  for (const component of components) {
    if (component.length > 1) {
      component.forEach((id) => cycleIds.add(id));
      add("cycle", component, [], `作業 ${component.join("、")} は依存関係の循環を形成しています`);
    }
  }
  const blockedByCycle = new Map<string, Set<string>>();
  for (const component of components.filter((items) => items.some((id) => cycleIds.has(id)))) {
    const visited = new Set(component);
    const queue = [...component];
    while (queue.length) {
      const current = queue.shift()!;
      for (const next of successors.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        const causes = blockedByCycle.get(next) ?? new Set<string>();
        component.forEach((id) => causes.add(id));
        blockedByCycle.set(next, causes);
        queue.push(next);
      }
    }
  }
  for (const [id, causes] of blockedByCycle) {
    const relatedTaskIds = [...causes].sort();
    add("cycle-blocked", [id], relatedTaskIds, `作業「${id}」は循環作業 ${relatedTaskIds.join("、")} の下流にあり、依存関係の解消まで順序を確定できません`);
  }

  const checks = CHECKS.map(({ code, scope }): ScheduleCheck => {
    const scopedIds = scope === "all" ? allIds : openIds;
    const affectedIds = new Set((findings.get(code) ?? []).flatMap((finding) => finding.taskIds));
    return {
      code,
      scope,
      numerator: [...affectedIds].filter((id) => scopedIds.includes(id)).length,
      denominator: scopedIds.length,
      findings: findings.get(code) ?? [],
    };
  });

  return {
    longDurationThresholdDays: threshold,
    complete,
    denominator: {
      allTaskDefinitionCount: allIds.length,
      allTaskDefinitionIds: allIds,
      openTaskDefinitionCount: openIds.length,
      openTaskDefinitionIds: openIds,
    },
    checks,
  };
}

function stronglyConnectedComponents(
  ids: Iterable<string>,
  successors: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] {
  let nextIndex = 0;
  const indexById = new Map<string, number>();
  const lowLinkById = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];

  const visit = (id: string): void => {
    indexById.set(id, nextIndex);
    lowLinkById.set(id, nextIndex);
    nextIndex += 1;
    stack.push(id);
    onStack.add(id);

    for (const successor of successors.get(id) ?? []) {
      if (!indexById.has(successor)) {
        visit(successor);
        lowLinkById.set(id, Math.min(lowLinkById.get(id)!, lowLinkById.get(successor)!));
      } else if (onStack.has(successor)) {
        lowLinkById.set(id, Math.min(lowLinkById.get(id)!, indexById.get(successor)!));
      }
    }

    if (lowLinkById.get(id) === indexById.get(id)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== id);
      components.push(component.sort());
    }
  };

  for (const id of ids) if (!indexById.has(id)) visit(id);
  return components;
}
