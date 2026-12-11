/**
 * プロジェクトに属するマスタ。状態の表示名と色、担当者を計画データに保持します。
 * 回答待ちは別フローにせず、進行中と同じ意味の状態として登録します。
 */

export const STATUS_KINDS = [
  { id: "todo", label: "未着手" },
  { id: "in_progress", label: "進行中" },
  { id: "done", label: "完了" },
  { id: "deferred", label: "保留" },
];

export const BUILTIN_STATUS_IDS = new Set(["todo", "in_progress", "done", "deferred"]);

export const DEFAULT_STATUSES = [
  { id: "todo", label: "未着手", color: "#64748b", kind: "todo" },
  { id: "in_progress", label: "進行中", color: "#0284c7", kind: "in_progress" },
  { id: "done", label: "完了", color: "#059669", kind: "done" },
  { id: "deferred", label: "保留", color: "#d97706", kind: "deferred" },
  { id: "wait-design", label: "設計回答待ち", color: "#7c3aed", kind: "in_progress" },
  { id: "wait-dev", label: "開発回答待ち", color: "#db2777", kind: "in_progress" },
  { id: "wait-vendor", label: "Vendor回答待ち", color: "#b45309", kind: "in_progress" },
];

const KIND_COLORS = {
  todo: "#64748b",
  in_progress: "#0284c7",
  done: "#059669",
  deferred: "#d97706",
};

function peopleFromPlan(plan) {
  const names = new Set();
  if (plan?.meta?.pm) names.add(plan.meta.pm);
  (plan?.roles || []).forEach((role) => {
    if (role.person) names.add(role.person);
  });
  (plan?.wbs || []).forEach((task) => {
    if (task.owner) names.add(task.owner);
  });
  (plan?.tickets || []).forEach((ticket) => {
    if (ticket.reporter) names.add(ticket.reporter);
    if (ticket.assignee) names.add(ticket.assignee);
  });
  return [...names].filter(Boolean).map((name) => ({ name, group: "" }));
}

function cleanStatus(item) {
  if (!item || typeof item.id !== "string" || !item.id.trim()) return null;
  const id = item.id.trim();
  const requested = STATUS_KINDS.some((entry) => entry.id === item.kind) ? item.kind : "in_progress";
  const kind = BUILTIN_STATUS_IDS.has(id) ? id : requested;
  const color = /^#[0-9a-fA-F]{6}$/.test(item.color || "") ? item.color : (KIND_COLORS[kind] || "#0284c7");
  return {
    id: item.id.trim(),
    label: String(item.label || item.id).trim() || item.id.trim(),
    color,
    kind,
  };
}

export function normalizeMasters(plan) {
  const incoming = plan?.masters;
  const hasStatuses = Array.isArray(incoming?.statuses) && incoming.statuses.length > 0;
  const statuses = hasStatuses
    ? incoming.statuses.map(cleanStatus).filter(Boolean)
    : DEFAULT_STATUSES.map((item) => ({ ...item }));
  for (const builtin of DEFAULT_STATUSES.filter((item) => BUILTIN_STATUS_IDS.has(item.id))) {
    if (!statuses.some((item) => item.id === builtin.id)) statuses.unshift({ ...builtin });
  }
  const hasPeople = Array.isArray(incoming?.people) && incoming.people.length > 0;
  const people = hasPeople
    ? incoming.people
      .map((item) => ({ name: String(item?.name || "").trim(), group: String(item?.group || "").trim() }))
      .filter((item) => item.name)
    : peopleFromPlan(plan);
  return { statuses, people };
}

export function statusRecord(statusId, statuses = []) {
  return (statuses || []).find((item) => item.id === statusId) || null;
}

export function statusLabel(statusId, statuses = []) {
  return statusRecord(statusId, statuses)?.label || statusId;
}

export function statusColor(statusId, statuses = []) {
  const record = statusRecord(statusId, statuses);
  if (record?.color) return record.color;
  return KIND_COLORS[statusId] || KIND_COLORS.in_progress;
}

export function chipStyle(color) {
  const safe = /^#[0-9a-fA-F]{3,8}$/.test(String(color || "")) ? color : "#64748b";
  return `background:${safe}1f;color:${safe};border:1px solid ${safe}59`;
}

export function assigneeChoices(plan, actor, current = "") {
  const people = plan?.masters?.people || [];
  const names = people.length
    ? people.map((item) => item.name).filter(Boolean)
    : peopleFromPlan(plan).map((item) => item.name);
  if (actor) names.push(actor);
  if (current) names.push(current);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b, "ja"));
}

export function assigneeOptionLabel(plan, name) {
  const person = (plan?.masters?.people || []).find((item) => item.name === name);
  if (!person?.group) return name;
  return `${name}（${person.group}）`;
}
