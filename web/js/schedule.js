/**
 * 日程計算。ガントと同じ暦日（終了日を含む）で余裕と基線ずれを出します。
 */

const DAY_MS = 86400000;

export function dayIndex(value) {
  if (!value) return null;
  const parsed = Date.parse(`${String(value).slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(parsed) ? Math.floor(parsed / DAY_MS) : null;
}

export function slipDays(currentEnd, baselineEnd) {
  const current = dayIndex(currentEnd);
  const baseline = dayIndex(baselineEnd);
  if (current == null || baseline == null) return null;
  return current - baseline;
}

export function latestBaseline(plan) {
  const list = plan?.baselines || [];
  return list.length ? list[list.length - 1] : null;
}

export function freezeBaseline(plan, frozenAt, author) {
  const ids = new Set((plan?.baselines || []).map((baseline) => baseline.id));
  let next = 1;
  while (ids.has(`BL-${String(next).padStart(2, "0")}`)) next += 1;
  return {
    id: `BL-${String(next).padStart(2, "0")}`,
    frozenAt,
    author: author || "",
    tasks: (plan?.wbs || []).map((task) => ({
      id: task.id,
      start: task.start,
      end: task.end,
      effortDays: task.effortDays,
    })),
  };
}

export function completionBlocked(task) {
  return Boolean(String(task?.acceptance || "").trim()) && !String(task?.evidence || "").trim();
}

const EXPOSURE_RANK = { 高: 3, high: 3, 中: 2, medium: 2, 低: 1, low: 1 };

export function exposureScore(impact, likelihood) {
  const left = EXPOSURE_RANK[String(impact || "").trim()];
  const right = EXPOSURE_RANK[String(likelihood || "").trim()];
  if (!left || !right) return null;
  return left * right;
}

export function exposureLabel(score) {
  if (score == null) return "未評価";
  if (score >= 6) return `高 (${score})`;
  if (score >= 3) return `中 (${score})`;
  return `低 (${score})`;
}

export function isOverdue(dueDate, today, status) {
  const closed = status === "closed" || status === "cancelled" || status === "decided";
  if (!dueDate || closed) return false;
  return String(dueDate) < String(today);
}

export function daysPast(dueDate, today) {
  const due = dayIndex(dueDate);
  const now = dayIndex(today);
  if (due == null || now == null) return 0;
  return now - due;
}

function linksOf(task) {
  if (Array.isArray(task.relations) && task.relations.length) {
    return task.relations
      .filter((relation) => relation?.predecessorId)
      .map((relation) => ({
        from: relation.predecessorId,
        type: relation.type || "FS",
        lag: Number(relation.lagDays) || 0,
      }));
  }
  return (task.dependsOn || []).filter(Boolean).map((id) => ({ from: id, type: "FS", lag: 0 }));
}

/**
 * 余裕 0 の作業をクリティカルにします。循環している作業は対象外です。
 */
export function analyzeSchedule(tasks) {
  const nodes = new Map();
  for (const task of tasks || []) {
    const start = dayIndex(task.start);
    const end = dayIndex(task.end);
    if (start == null || end == null || end < start) continue;
    nodes.set(task.id, { id: task.id, duration: end - start + 1, es: 0, ef: 0, ls: 0, lf: 0, slack: null, critical: false, cycle: false });
  }

  const links = [];
  for (const task of tasks || []) {
    if (!nodes.has(task.id)) continue;
    for (const link of linksOf(task)) {
      if (!nodes.has(link.from)) continue;
      links.push({ ...link, to: task.id });
    }
  }

  const indegree = new Map([...nodes.keys()].map((id) => [id, 0]));
  for (const link of links) indegree.set(link.to, indegree.get(link.to) + 1);
  const queue = [...indegree.entries()].filter(([, count]) => count === 0).map(([id]) => id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const link of links) {
      if (link.from !== id) continue;
      const next = indegree.get(link.to) - 1;
      indegree.set(link.to, next);
      if (next === 0) queue.push(link.to);
    }
  }
  const acyclic = new Set(order);
  for (const [id, node] of nodes) node.cycle = !acyclic.has(id);

  const earliest = (node, predecessor, link) => {
    if (link.type === "SS") return predecessor.es + link.lag;
    if (link.type === "FF") return predecessor.ef + link.lag - node.duration;
    if (link.type === "SF") return predecessor.es + link.lag - node.duration;
    return predecessor.ef + link.lag;
  };

  for (const id of order) {
    const node = nodes.get(id);
    let es = 0;
    for (const link of links) {
      if (link.to !== id || !acyclic.has(link.from)) continue;
      es = Math.max(es, earliest(node, nodes.get(link.from), link));
    }
    node.es = es;
    node.ef = es + node.duration;
  }

  const projectEnd = order.length ? Math.max(...order.map((id) => nodes.get(id).ef)) : 0;
  const latestFinish = (node, successor, link) => {
    if (link.type === "SS") return successor.ls - link.lag + node.duration;
    if (link.type === "FF") return successor.lf - link.lag;
    if (link.type === "SF") return successor.lf - link.lag + node.duration;
    return successor.ls - link.lag;
  };

  for (const id of [...order].reverse()) {
    const node = nodes.get(id);
    const outgoing = links.filter((link) => link.from === id && acyclic.has(link.to));
    if (!outgoing.length) {
      node.lf = projectEnd;
    } else {
      node.lf = Math.min(...outgoing.map((link) => latestFinish(node, nodes.get(link.to), link)));
    }
    node.ls = node.lf - node.duration;
    node.slack = node.ls - node.es;
    node.critical = node.slack === 0;
  }

  const byId = {};
  for (const [id, node] of nodes) {
    byId[id] = { slack: node.slack, critical: node.critical, cycle: node.cycle };
  }
  return { byId, criticalIds: [...nodes.values()].filter((node) => node.critical).map((node) => node.id) };
}
