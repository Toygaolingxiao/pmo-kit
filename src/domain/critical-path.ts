export type CriticalPathTask = {
  id: string;
  start?: string;
  end?: string;
  durationDays?: number;
};

export type CriticalPathRelationship = {
  predecessorId: string;
  successorId: string;
  type: "FS" | "SS" | "FF" | "SF";
  lagDays: number;
};

export type CriticalPathInput = {
  tasks: readonly CriticalPathTask[];
  relationships: readonly CriticalPathRelationship[];
};

export type CriticalPathTaskResult = {
  id: string;
  durationDays: number;
  start: number;
  end: number;
  lateStart: number;
  lateEnd: number;
  totalFloat: number;
  critical: boolean;
};

export type CriticalPathResult =
  | {
      status: "KNOWN";
      calendarPolicy: "暦日・休日調整なし";
      projectFinish: number;
      tasks: CriticalPathTaskResult[];
      criticalTaskIds: string[];
      assumptions: string[];
    }
  | {
      status: "UNKNOWN";
      reasons: string[];
      cycleTaskIds: string[];
    };

type NormalizedTask = { id: string; duration: number };
type Edge = {
  predecessorId: string;
  successorId: string;
  type: CriticalPathRelationship["type"];
  lagDays: number;
  weight: number;
};

const RELATION_TYPES = new Set(["FS", "SS", "FF", "SF"]);
const DAY_MS = 86_400_000;

function unknown(reasons: string[], cycleTaskIds: string[] = []): CriticalPathResult {
  return { status: "UNKNOWN", reasons, cycleTaskIds };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dayIndex(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [yearText, monthText, dayText] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.getTime() / DAY_MS;
}

function cycleMembers(ids: string[], edges: Edge[]): string[] {
  const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
  const incoming = new Map(ids.map((id) => [id, [] as string[]]));
  for (const edge of edges) {
    outgoing.get(edge.predecessorId)!.push(edge.successorId);
    incoming.get(edge.successorId)!.push(edge.predecessorId);
  }

  const visited = new Set<string>();
  const finished: string[] = [];
  for (const root of ids) {
    if (visited.has(root)) continue;
    visited.add(root);
    const stack: Array<{ id: string; nextIndex: number }> = [{ id: root, nextIndex: 0 }];
    while (stack.length) {
      const current = stack[stack.length - 1]!;
      const neighbors = outgoing.get(current.id)!;
      if (current.nextIndex < neighbors.length) {
        const next = neighbors[current.nextIndex++]!;
        if (!visited.has(next)) {
          visited.add(next);
          stack.push({ id: next, nextIndex: 0 });
        }
      } else {
        finished.push(current.id);
        stack.pop();
      }
    }
  }

  const assigned = new Set<string>();
  const members = new Set<string>();
  for (const root of finished.reverse()) {
    if (assigned.has(root)) continue;
    const component: string[] = [];
    const stack = [root];
    assigned.add(root);
    while (stack.length) {
      const id = stack.pop()!;
      component.push(id);
      for (const previous of incoming.get(id)!) {
        if (assigned.has(previous)) continue;
        assigned.add(previous);
        stack.push(previous);
      }
    }
    if (component.length > 1 || outgoing.get(root)!.includes(root)) {
      for (const id of component) members.add(id);
    }
  }
  return ids.filter((id) => members.has(id));
}

/**
 * 暦日単位の CPM を行います。終了値は終了日の翌日を示す境界時刻です。
 */
export function calculateCriticalPath(value: unknown): CriticalPathResult {
  const reasons: string[] = [];
  if (!isRecord(value)) return unknown(["入力はオブジェクトで指定してください"]);
  if (!Array.isArray(value.tasks)) return unknown(["tasks は配列で指定してください"]);
  if (!Array.isArray(value.relationships)) return unknown(["relationships は配列で指定してください"]);

  const tasks: NormalizedTask[] = [];
  const taskIds = new Set<string>();
  for (const [index, rawTask] of value.tasks.entries()) {
    if (!isRecord(rawTask)) {
      reasons.push(`tasks[${index}] はオブジェクトで指定してください`);
      continue;
    }
    const id = rawTask.id;
    if (typeof id !== "string" || !id.trim()) {
      reasons.push(`tasks[${index}].id を指定してください`);
      continue;
    }
    if (taskIds.has(id)) {
      reasons.push(`作業 ID「${id}」が重複しています`);
      continue;
    }
    taskIds.add(id);

    const hasStart = Object.hasOwn(rawTask, "start");
    const hasEnd = Object.hasOwn(rawTask, "end");
    const hasDuration = Object.hasOwn(rawTask, "durationDays");
    let duration: number | null = null;
    if (hasDuration && (hasStart || hasEnd)) {
      reasons.push(`作業「${id}」は日付範囲または durationDays のどちらか一方を指定してください`);
    } else if (hasDuration) {
      if (typeof rawTask.durationDays !== "number" || !Number.isSafeInteger(rawTask.durationDays) || rawTask.durationDays < 0) {
        reasons.push(`作業「${id}」の durationDays は 0 以上の安全な整数で指定してください`);
      } else {
        duration = rawTask.durationDays;
      }
    } else if (hasStart && hasEnd) {
      const start = dayIndex(rawTask.start);
      const end = dayIndex(rawTask.end);
      if (start === null || end === null) {
        reasons.push(`作業「${id}」の start/end は有効な YYYY-MM-DD で指定してください`);
      } else if (end < start) {
        reasons.push(`作業「${id}」の end は start 以降の日付で指定してください`);
      } else {
        duration = end - start + 1;
      }
    } else {
      reasons.push(`作業「${id}」には start/end の両方または durationDays が必要です`);
    }
    if (duration !== null) tasks.push({ id, duration });
  }

  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const edges: Edge[] = [];
  for (const [index, rawRelationship] of value.relationships.entries()) {
    if (!isRecord(rawRelationship)) {
      reasons.push(`relationships[${index}] はオブジェクトで指定してください`);
      continue;
    }
    const { predecessorId, successorId, type, lagDays } = rawRelationship;
    let valid = true;
    if (typeof predecessorId !== "string" || !taskById.has(predecessorId)) {
      reasons.push(`relationships[${index}] の先行作業「${String(predecessorId ?? "")}」が存在しません`);
      valid = false;
    }
    if (typeof successorId !== "string" || !taskById.has(successorId)) {
      reasons.push(`relationships[${index}] の後続作業「${String(successorId ?? "")}」が存在しません`);
      valid = false;
    }
    if (typeof type !== "string" || !RELATION_TYPES.has(type)) {
      reasons.push(`relationships[${index}].type は FS、SS、FF、SF のいずれかを指定してください`);
      valid = false;
    }
    if (typeof lagDays !== "number" || !Number.isSafeInteger(lagDays)) {
      reasons.push(`relationships[${index}].lagDays は安全な整数で指定してください`);
      valid = false;
    }
    if (!valid) continue;

    const predecessor = taskById.get(predecessorId as string)!;
    const successor = taskById.get(successorId as string)!;
    const linkType = type as CriticalPathRelationship["type"];
    const lag = lagDays as number;
    const weight = linkType === "FS"
      ? predecessor.duration + lag
      : linkType === "SS"
        ? lag
        : linkType === "FF"
          ? predecessor.duration + lag - successor.duration
          : lag - successor.duration;
    if (!Number.isSafeInteger(weight)) {
      reasons.push(`relationships[${index}] の時間制約が安全な整数の範囲を超えています`);
      continue;
    }
    edges.push({ predecessorId: predecessor.id, successorId: successor.id, type: linkType, lagDays: lag, weight });
  }
  if (reasons.length) return unknown(reasons);

  const outgoing = new Map(tasks.map((task) => [task.id, [] as Edge[]]));
  const incoming = new Map(tasks.map((task) => [task.id, [] as Edge[]]));
  const indegree = new Map(tasks.map((task) => [task.id, 0]));
  for (const edge of edges) {
    outgoing.get(edge.predecessorId)!.push(edge);
    incoming.get(edge.successorId)!.push(edge);
    indegree.set(edge.successorId, indegree.get(edge.successorId)! + 1);
  }
  const queue = tasks.filter((task) => indegree.get(task.id) === 0).map((task) => task.id);
  const order: string[] = [];
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const id = queue[cursor]!;
    order.push(id);
    for (const edge of outgoing.get(id)!) {
      const remaining = indegree.get(edge.successorId)! - 1;
      indegree.set(edge.successorId, remaining);
      if (remaining === 0) queue.push(edge.successorId);
    }
  }
  if (order.length !== tasks.length) {
    const cycleTaskIds = cycleMembers(tasks.map((task) => task.id), edges);
    return unknown([`依存関係に循環があります（循環作業: ${cycleTaskIds.join("、")}）`], cycleTaskIds);
  }

  const earliest = new Map<string, number>();
  for (const id of order) {
    let start = 0;
    for (const edge of incoming.get(id)!) {
      start = Math.max(start, earliest.get(edge.predecessorId)! + edge.weight);
    }
    if (!Number.isSafeInteger(start)) return unknown([`作業「${id}」の最早開始が安全な整数の範囲を超えています`]);
    earliest.set(id, start);
  }

  const finishById = new Map(tasks.map((task) => [task.id, earliest.get(task.id)! + task.duration]));
  if ([...finishById.values()].some((finish) => !Number.isSafeInteger(finish))) {
    return unknown(["最早終了が安全な整数の範囲を超えています"]);
  }
  let projectFinish = 0;
  for (const finish of finishById.values()) projectFinish = Math.max(projectFinish, finish);
  const latest = new Map<string, number>();
  for (const id of [...order].reverse()) {
    const task = taskById.get(id)!;
    const successors = outgoing.get(id)!;
    let start = successors.length ? Number.POSITIVE_INFINITY : projectFinish - task.duration;
    for (const edge of successors) start = Math.min(start, latest.get(edge.successorId)! - edge.weight);
    if (!Number.isSafeInteger(start)) return unknown([`作業「${id}」の最遅開始が安全な整数の範囲を超えています`]);
    latest.set(id, start);
  }

  const results = tasks.map((task): CriticalPathTaskResult => {
    const start = earliest.get(task.id)!;
    const end = finishById.get(task.id)!;
    const lateStart = latest.get(task.id)!;
    const totalFloat = lateStart - start;
    return {
      id: task.id,
      durationDays: task.duration,
      start,
      end,
      lateStart,
      lateEnd: lateStart + task.duration,
      totalFloat,
      critical: totalFloat === 0,
    };
  });
  if (results.some((task) => !Number.isSafeInteger(task.totalFloat) || !Number.isSafeInteger(task.lateEnd))) {
    return unknown(["時差または最遅終了が安全な整数の範囲を超えています"]);
  }

  return {
    status: "KNOWN",
    calendarPolicy: "暦日・休日調整なし",
    projectFinish,
    tasks: results,
    criticalTaskIds: results.filter((task) => task.critical).map((task) => task.id),
    assumptions: [
      "暦日単位で計算し、週末・祝日・稼働日調整は行いません。",
      "start/end は工期の算出だけに使用し、固定日付の制約にはしません。計算結果は 0 日目を基準とする相対時刻です。",
      "終了値は終了日を含まない境界時刻です。日付範囲の工期は開始日と終了日の両方を含めて数えます。",
      "資源制約、平準化、実績、外部カレンダーは考慮しません。",
      "lagDays は先行側の関係点から後続側の関係点までの整数暦日差です。負数は先行関係点より前の配置を許します。",
    ],
  };
}
