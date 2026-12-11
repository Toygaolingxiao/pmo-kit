import type { ControlTask, ProjectCalendar } from "./project-control.ts";
import { assessManualStatus, type ManualStatus } from "./traceable-control.ts";

export type PlanStatus =
  | "done"
  | "in_progress"
  | "todo"
  | "deferred"
  | "planned"
  | "open"
  | "mitigating"
  | "accepted"
  | "closed";

export type TicketStatus = "todo" | "in_progress" | "resolved" | "closed" | "cancelled";

export type TicketComment = {
  id: string;
  author: string;
  at: string;
  body: string;
  mentions: string[];
  reactions: Array<{ person: string; emoji: string }>;
};

export type DueChangeRequest = {
  requestedDue: string;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  status: "pending" | "approved" | "rejected";
};

export type Ticket = {
  id: string;
  title: string;
  reporter: string;
  assignee: string;
  status: TicketStatus;
  dueDate: string;
  wbsId: string;
  ballUnknown: boolean;
  needsImprovement: boolean;
  dueChangeRequest: DueChangeRequest | null;
  comments: TicketComment[];
  lastUpdatedAt: string;
  history: Array<{ at: string; actor: string; type: string; from: string; to: string; note: string }>;
};

export type WbsTask = ControlTask & {
  id: string;
  name: string;
  nameJa?: string;
  level: number;
  type: string;
  status: PlanStatus;
  pct: number;
  owner: string;
  sprint: string;
  start: string;
  end: string;
  effortDays: number;
  actualStart?: string;
  actualEnd?: string;
  actualEffort?: number;
  dependsOn: string[];
  relations?: DependencyRelation[];
  deliverable: string;
  acceptance?: string;
  checklistRef: string;
  forecastEnd?: string;
  evidence?: string;
};

export type DependencyRelation = {
  predecessorId: string;
  type: "FS" | "SS" | "FF" | "SF";
  lagDays: number;
};

export const SCHEMA_VERSION = 1;

export type PlanMasters = {
  people: Array<{ name: string; group?: string }>;
  statuses: Array<{ id: string; label: string; color: string; kind: string }>;
};

export type ProjectPlan = {
  schemaVersion: number;
  meta: Record<string, string | string[]>;
  manualStatusHistory?: ManualStatus[];
  calendar?: ProjectCalendar;
  org?: {
    sponsor: { name: string; title: string; duties: string[] };
    hats: Array<{ id: string; title: string; person: string; duties: string[] }>;
  };
  milestones: Array<{
    id: string;
    name: string;
    date: string;
    status: PlanStatus;
    exitCriteria: string;
  }>;
  sprints: Array<{ id: string; name: string; start: string; end: string; goal: string }>;
  roles: Array<{ id: string; title: string; person: string; focus: string }>;
  raci: Array<Record<string, string>>;
  raid: Array<{
    id: string;
    type: string;
    title: string;
    impact: string;
    likelihood: string;
    owner: string;
    response: string;
    status: PlanStatus;
    dueDate?: string;
    wbsId?: string;
  }>;
  decisions?: Array<{
    id: string;
    question: string;
    options?: string | string[];
    recommendation?: string;
    decider?: string;
    dueDate?: string;
    decidedAt?: string;
    status: string;
    wbsId?: string;
    note?: string;
  }>;
  baselines?: Array<{
    id: string;
    frozenAt: string;
    author?: string;
    statusDate?: string;
    timeZone?: string;
    retrospectiveReason?: string;
    note?: string;
    tasks: Array<{ id: string; start: string; end: string; effortDays?: number }>;
  }>;
  tickets: Ticket[];
  wbs: WbsTask[];
  masters?: PlanMasters;
  changeLog?: Array<{ version: string; date: string; author: string; note: string }>;
};

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const REQUIRED_META = ["projectName", "planStart", "planEnd", "dataDate"];
const PLAN_STATUSES = new Set([
  "done",
  "in_progress",
  "todo",
  "deferred",
  "planned",
  "open",
  "mitigating",
  "accepted",
  "closed",
]);
const OVERALL_STATUSES = new Set(["GREEN", "AMBER", "RED"]);
const RAID_TYPES = new Set(["risk", "assumption", "issue", "dependency", "decision"]);
const RELATION_TYPES = new Set(["FS", "SS", "FF", "SF"]);

function fail(path: string, message: string): never {
  throw new Error(`計画データの ${path} が不正です: ${message}`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "オブジェクトを指定してください");
  return value as Record<string, unknown>;
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) fail(path, "空でない文字列を入力してください");
  return value;
}

function dateValue(value: unknown, path: string): string {
  const date = stringValue(value, path);
  const parsed = DATE_PATTERN.test(date) ? new Date(`${date}T00:00:00Z`) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    fail(path, "実在する日付を YYYY-MM-DD 形式で入力してください");
  }
  return date;
}

function finiteNumber(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(path, "有限の数値を入力してください");
  return value;
}

function statusValue(value: unknown, path: string, allowed: Set<string> = PLAN_STATUSES): string {
  const status = stringValue(value, path);
  if (!allowed.has(status)) fail(path, `次のいずれかを指定してください: ${[...allowed].join(", ")}`);
  return status;
}

function arrayValue(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "配列を指定してください");
  return value;
}

function validateWbs(value: unknown, index: number, statusKinds: Map<string, string>): WbsTask {
  const item = record(value, `wbs[${index}]`);
  const path = (field: string) => `wbs[${index}].${field}`;
  const id = stringValue(item.id, path("id"));
  const start = dateValue(item.start, path("start"));
  const end = dateValue(item.end, path("end"));
  if (Date.parse(`${end}T00:00:00Z`) < Date.parse(`${start}T00:00:00Z`)) {
    fail(path("end"), "開始日以降の日付を入力してください");
  }
  const level = finiteNumber(item.level, path("level"));
  if (!Number.isInteger(level) || level < 1 || level > 4) fail(path("level"), "1 以上 4 以下の整数を入力してください");
  if (level !== id.split(".").length) fail(path("level"), "WBS 番号の階層と一致させてください");
  const pct = finiteNumber(item.pct, path("pct"));
  if (pct < 0 || pct > 100) fail(path("pct"), "0 以上 100 以下の数値を入力してください");
  const effortDays = finiteNumber(item.effortDays, path("effortDays"));
  if (effortDays < 0) {
    fail(path("effortDays"), "0 以上の数値を入力してください");
  }
  const status = statusValue(item.status, path("status"), new Set([...PLAN_STATUSES, ...statusKinds.keys()]));
  const kind = statusKinds.get(status) || status;
  if (kind === "done" && pct !== 100) fail(path("pct"), "完了した作業の進捗率は 100 にしてください");
  if (kind !== "done" && pct === 100) fail(path("status"), "進捗率が 100 の作業は完了にしてください");
  if (kind === "todo" && pct !== 0) fail(path("pct"), "未着手の作業の進捗率は 0 にしてください");
  const actualStart = optionalDate(item.actualStart, path("actualStart"));
  const actualEnd = optionalDate(item.actualEnd, path("actualEnd"));
  if (actualStart && actualEnd && actualEnd < actualStart) {
    fail(path("actualEnd"), "実績開始日以降の日付を入力してください");
  }
  const actualEffort = optionalNumber(item.actualEffort, path("actualEffort"));
  if (actualEffort !== undefined && actualEffort < 0) fail(path("actualEffort"), "0 以上の数値を入力してください");
  return {
    id,
    name: stringValue(item.name, path("name")),
    nameJa: typeof item.nameJa === "string" ? item.nameJa : undefined,
    level,
    type: stringValue(item.type, path("type")),
    status: status as PlanStatus,
    pct,
    owner: textValue(item.owner ?? "", path("owner")),
    sprint: typeof item.sprint === "string" ? item.sprint : "SP-1",
    start,
    end,
    effortDays,
    dependsOn: arrayValue(item.dependsOn ?? [], path("dependsOn")).map((dependency, dependencyIndex) =>
      stringValue(dependency, `${path("dependsOn")}[${dependencyIndex}]`),
    ),
    relations: Array.isArray(item.relations)
      ? item.relations.map((relation, relationIndex) => {
        const entry = record(relation, `${path("relations")}[${relationIndex}]`);
        const relationType = stringValue(entry.type, `${path("relations")}[${relationIndex}].type`);
        if (!RELATION_TYPES.has(relationType)) fail(`${path("relations")}[${relationIndex}].type`, "FS、SS、FF、SF のいずれかを指定してください");
        if (typeof entry.lagDays !== "number" || !Number.isInteger(entry.lagDays)) fail(`${path("relations")}[${relationIndex}].lagDays`, "整数を入力してください");
        return { predecessorId: stringValue(entry.predecessorId, `${path("relations")}[${relationIndex}].predecessorId`), type: relationType as WbsTask["relations"] extends Array<infer R> ? R extends { type: infer T } ? T : never : never, lagDays: entry.lagDays };
      })
      : undefined,
    deliverable: textValue(item.deliverable ?? "", path("deliverable")),
    acceptance: typeof item.acceptance === "string" ? item.acceptance : undefined,
    checklistRef: typeof item.checklistRef === "string" ? item.checklistRef : "",
    forecastEnd: optionalDate(item.forecastEnd, path("forecastEnd")),
    evidence: typeof item.evidence === "string" ? item.evidence : undefined,
    actualStart: optionalDate(item.actualStart, path("actualStart")),
    actualEnd: optionalDate(item.actualEnd, path("actualEnd")),
    actualEffort: optionalNumber(item.actualEffort, path("actualEffort")),
  };
}

function optionalDate(value: unknown, path: string): string | undefined {
  if (value == null || value === "") return undefined;
  return dateValue(value, path);
}

function optionalNumber(value: unknown, path: string): number | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "number" || Number.isNaN(value)) fail(path, "数値を入力してください");
  return value;
}

const TICKET_STATUSES = new Set(["todo", "in_progress", "resolved", "closed", "cancelled"]);
const DUE_REQUEST_STATUSES = new Set(["pending", "approved", "rejected"]);

function textValue(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, "文字列を入力してください");
  return value;
}

function booleanValue(value: unknown, path: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") fail(path, "真偽値を指定してください");
  return value;
}

function validateTicket(value: unknown, index: number): Ticket {
  const item = record(value, `tickets[${index}]`);
  const path = (field: string) => `tickets[${index}].${field}`;
  const status = stringValue(item.status, path("status"));
  if (!TICKET_STATUSES.has(status)) fail(path("status"), "todo、in_progress、resolved、closed、cancelled のいずれかを指定してください");
  const request = item.dueChangeRequest;
  let dueChangeRequest: Ticket["dueChangeRequest"] = null;
  if (request !== undefined && request !== null) {
    const entry = record(request, path("dueChangeRequest"));
    const requestStatus = stringValue(entry.status, `${path("dueChangeRequest")}.status`);
    if (!DUE_REQUEST_STATUSES.has(requestStatus)) fail(`${path("dueChangeRequest")}.status`, "pending、approved、rejected のいずれかを指定してください");
    dueChangeRequest = {
      requestedDue: dateValue(entry.requestedDue, `${path("dueChangeRequest")}.requestedDue`),
      reason: stringValue(entry.reason, `${path("dueChangeRequest")}.reason`),
      requestedBy: stringValue(entry.requestedBy, `${path("dueChangeRequest")}.requestedBy`),
      requestedAt: stringValue(entry.requestedAt, `${path("dueChangeRequest")}.requestedAt`),
      status: requestStatus as DueChangeRequest["status"],
    };
  }
  const comments = arrayValue(item.comments ?? [], path("comments")).map((comment, commentIndex) => {
    const entry = record(comment, `${path("comments")}[${commentIndex}]`);
    const commentPath = `${path("comments")}[${commentIndex}]`;
    return {
      id: stringValue(entry.id, `${commentPath}.id`),
      author: stringValue(entry.author, `${commentPath}.author`),
      at: stringValue(entry.at, `${commentPath}.at`),
      body: stringValue(entry.body, `${commentPath}.body`),
      mentions: arrayValue(entry.mentions ?? [], `${commentPath}.mentions`).map((mention, mentionIndex) =>
        stringValue(mention, `${commentPath}.mentions[${mentionIndex}]`),
      ),
      reactions: arrayValue(entry.reactions ?? [], `${commentPath}.reactions`).map((reaction, reactionIndex) => {
        const reactionEntry = record(reaction, `${commentPath}.reactions[${reactionIndex}]`);
        return {
          person: stringValue(reactionEntry.person, `${commentPath}.reactions[${reactionIndex}].person`),
          emoji: stringValue(reactionEntry.emoji, `${commentPath}.reactions[${reactionIndex}].emoji`),
        };
      }),
    };
  });
  const history = arrayValue(item.history ?? [], path("history")).map((entry, historyIndex) => {
    const historyEntry = record(entry, `${path("history")}[${historyIndex}]`);
    const historyPath = `${path("history")}[${historyIndex}]`;
    return {
      at: stringValue(historyEntry.at, `${historyPath}.at`),
      actor: stringValue(historyEntry.actor, `${historyPath}.actor`),
      type: stringValue(historyEntry.type, `${historyPath}.type`),
      from: textValue(historyEntry.from, `${historyPath}.from`),
      to: textValue(historyEntry.to, `${historyPath}.to`),
      note: textValue(historyEntry.note, `${historyPath}.note`),
    };
  });
  return {
    id: stringValue(item.id, path("id")),
    title: stringValue(item.title, path("title")),
    reporter: stringValue(item.reporter, path("reporter")),
    assignee: stringValue(item.assignee, path("assignee")),
    status: status as TicketStatus,
    dueDate: dateValue(item.dueDate, path("dueDate")),
    wbsId: textValue(item.wbsId ?? "", path("wbsId")),
    ballUnknown: booleanValue(item.ballUnknown, path("ballUnknown"), false),
    needsImprovement: booleanValue(item.needsImprovement, path("needsImprovement"), false),
    dueChangeRequest,
    comments,
    lastUpdatedAt: dateValue(item.lastUpdatedAt, path("lastUpdatedAt")),
    history,
  };
}

function assertUniqueIds(items: Array<{ id: string }>, section: string): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) fail(`${section}[${index}].id`, `ID「${item.id}」が重複しています`);
    seen.add(item.id);
  });
}

function validateCalendar(value: unknown): ProjectCalendar | undefined {
  if (value === undefined) return undefined;
  const calendar = record(value, "calendar");
  if (calendar.weekendAutoHoliday !== undefined && typeof calendar.weekendAutoHoliday !== "boolean") {
    fail("calendar.weekendAutoHoliday", "真偽値を指定してください");
  }
  if (calendar.holidays !== undefined) {
    arrayValue(calendar.holidays, "calendar.holidays").forEach((holiday, index) => {
      dateValue(record(holiday, `calendar.holidays[${index}]`).date, `calendar.holidays[${index}].date`);
    });
  }
  return calendar as ProjectCalendar;
}

function validateOrg(value: unknown): ProjectPlan["org"] {
  if (value === undefined) return undefined;
  const org = record(value, "org");
  const sponsor = record(org.sponsor, "org.sponsor");
  return {
    sponsor: {
      name: stringValue(sponsor.name, "org.sponsor.name"),
      title: stringValue(sponsor.title, "org.sponsor.title"),
      duties: arrayValue(sponsor.duties ?? [], "org.sponsor.duties").map((duty, index) =>
        stringValue(duty, `org.sponsor.duties[${index}]`),
      ),
    },
    hats: arrayValue(org.hats ?? [], "org.hats").map((value, index) => {
      const hat = record(value, `org.hats[${index}]`);
      return {
        id: stringValue(hat.id, `org.hats[${index}].id`),
        title: stringValue(hat.title, `org.hats[${index}].title`),
        person: stringValue(hat.person, `org.hats[${index}].person`),
        duties: arrayValue(hat.duties ?? [], `org.hats[${index}].duties`).map((duty, dutyIndex) =>
          stringValue(duty, `org.hats[${index}].duties[${dutyIndex}]`),
        ),
      };
    }),
  };
}

function validateChangeLog(value: unknown): ProjectPlan["changeLog"] {
  if (value === undefined) return undefined;
  return arrayValue(value, "changeLog").map((entry, index) => {
    const item = record(entry, `changeLog[${index}]`);
    return {
      version: stringValue(item.version, `changeLog[${index}].version`),
      date: dateValue(item.date, `changeLog[${index}].date`),
      author: stringValue(item.author, `changeLog[${index}].author`),
      note: textValue(item.note ?? "", `changeLog[${index}].note`),
    };
  });
}

function validateMasters(value: unknown): { masters?: PlanMasters; statusKinds: Map<string, string> } {
  const statusKinds = new Map<string, string>();
  for (const status of PLAN_STATUSES) statusKinds.set(status, status);
  if (value === undefined) return { statusKinds };
  const masters = record(value, "masters");
  const people = masters.people === undefined
    ? []
    : arrayValue(masters.people, "masters.people").map((person, index) => {
      const item = record(person, `masters.people[${index}]`);
      return {
        name: stringValue(item.name, `masters.people[${index}].name`),
        group: typeof item.group === "string" ? item.group : undefined,
      };
    });
  const statuses = masters.statuses === undefined
    ? []
    : arrayValue(masters.statuses, "masters.statuses").map((status, index) => {
      const item = record(status, `masters.statuses[${index}]`);
      const id = stringValue(item.id, `masters.statuses[${index}].id`);
      const kind = stringValue(item.kind, `masters.statuses[${index}].kind`);
      if (!PLAN_STATUSES.has(kind)) fail(`masters.statuses[${index}].kind`, "対応する状態の意味を指定してください");
      statusKinds.set(id, kind);
      return {
        id,
        label: stringValue(item.label, `masters.statuses[${index}].label`),
        color: stringValue(item.color, `masters.statuses[${index}].color`),
        kind,
      };
    });
  assertUniqueIds(statuses, "masters.statuses");
  return { masters: { people, statuses }, statusKinds };
}

export function validateProjectPlan(input: unknown): ProjectPlan {
  const root = record(input, "$");
  if (root.schemaVersion !== SCHEMA_VERSION) fail("schemaVersion", `${SCHEMA_VERSION} を指定してください`);
  const meta = record(root.meta, "meta") as Record<string, string | string[]>;
  for (const field of REQUIRED_META) {
    const value = meta[field];
    if (typeof value !== "string" || value.length === 0) fail(`meta.${field}`, "空でない文字列を入力してください");
  }
  dateValue(meta.planStart, "meta.planStart");
  dateValue(meta.planEnd, "meta.planEnd");
  dateValue(meta.dataDate, "meta.dataDate");
  if (Date.parse(`${meta.planEnd}T00:00:00Z`) < Date.parse(`${meta.planStart}T00:00:00Z`)) {
    fail("meta.planEnd", "計画開始日以降の日付を入力してください");
  }
  if (meta.overallStatus !== undefined && (typeof meta.overallStatus !== "string" || !OVERALL_STATUSES.has(meta.overallStatus))) {
    fail("meta.overallStatus", "GREEN、AMBER、RED のいずれかを指定してください");
  }
  if (root.manualStatusHistory !== undefined) {
    arrayValue(root.manualStatusHistory, "manualStatusHistory").forEach((value, index) => {
      const path = `manualStatusHistory[${index}]`;
      const item = record(value, path);
      for (const field of ["status", "reason", "effectiveFrom", "effectiveUntil", "declaredBy", "recordedAt"] as const) {
        if (typeof item[field] !== "string") fail(`${path}.${field}`, "文字列を入力してください");
      }
      const assessment = assessManualStatus("UNKNOWN", item as ManualStatus, item.effectiveFrom as string);
      if (!assessment.valid) fail(path, assessment.errors.join("。"));
    });
  }

  const { masters, statusKinds } = validateMasters(root.masters);
  const org = validateOrg(root.org);
  const changeLog = validateChangeLog(root.changeLog);
  const milestones = arrayValue(root.milestones, "milestones").map((value, index) => {
    const item = record(value, `milestones[${index}]`);
    const status = statusValue(item.status, `milestones[${index}].status`);
    return {
      id: stringValue(item.id, `milestones[${index}].id`),
      name: stringValue(item.name, `milestones[${index}].name`),
      date: dateValue(item.date, `milestones[${index}].date`),
      status: status as PlanStatus,
      exitCriteria: textValue(item.exitCriteria ?? "", `milestones[${index}].exitCriteria`),
    };
  });
  const sprints = arrayValue(root.sprints, "sprints").map((value, index) => {
    const item = record(value, `sprints[${index}]`);
    const start = dateValue(item.start, `sprints[${index}].start`);
    const end = dateValue(item.end, `sprints[${index}].end`);
    if (end < start) fail(`sprints[${index}].end`, "開始日以降の日付を入力してください");
    return {
      id: stringValue(item.id, `sprints[${index}].id`),
      name: stringValue(item.name, `sprints[${index}].name`),
      start,
      end,
      goal: textValue(item.goal ?? "", `sprints[${index}].goal`),
    };
  });
  const roles = arrayValue(root.roles, "roles").map((value, index) => {
    const item = record(value, `roles[${index}]`);
    return {
      id: stringValue(item.id, `roles[${index}].id`),
      title: stringValue(item.title, `roles[${index}].title`),
      person: stringValue(item.person, `roles[${index}].person`),
      focus: textValue(item.focus ?? "", `roles[${index}].focus`),
    };
  });
  const raci = arrayValue(root.raci, "raci").map((value, index) => {
    const item = record(value, `raci[${index}]`);
    return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, textValue(entry, `raci[${index}].${key}`)]));
  });
  const raid = arrayValue(root.raid, "raid").map((value, index) => {
    const item = record(value, `raid[${index}]`);
    const type = stringValue(item.type, `raid[${index}].type`);
    if (!RAID_TYPES.has(type.toLowerCase())) fail(`raid[${index}].type`, "risk、assumption、issue、dependency、decision のいずれかを指定してください");
    const status = statusValue(item.status, `raid[${index}].status`);
    const dueDate = optionalDate(item.dueDate, `raid[${index}].dueDate`);
    return {
      id: stringValue(item.id, `raid[${index}].id`),
      type,
      title: stringValue(item.title, `raid[${index}].title`),
      impact: stringValue(item.impact, `raid[${index}].impact`),
      likelihood: stringValue(item.likelihood, `raid[${index}].likelihood`),
      owner: textValue(item.owner ?? "", `raid[${index}].owner`),
      response: textValue(item.response ?? "", `raid[${index}].response`),
      status: status as PlanStatus,
      dueDate,
      wbsId: typeof item.wbsId === "string" ? item.wbsId : undefined,
    };
  });
  const decisions = root.decisions === undefined ? [] : arrayValue(root.decisions, "decisions").map((value, index) => {
    const item = record(value, `decisions[${index}]`);
    const dueDate = optionalDate(item.dueDate, `decisions[${index}].dueDate`);
    const decidedAt = optionalDate(item.decidedAt, `decisions[${index}].decidedAt`);
    let options: string | string[] | undefined;
    if (typeof item.options === "string") {
      options = item.options;
    } else if (item.options !== undefined) {
      options = arrayValue(item.options, `decisions[${index}].options`).map((option, optionIndex) =>
        stringValue(option, `decisions[${index}].options[${optionIndex}]`),
      );
    }
    return {
      id: stringValue(item.id, `decisions[${index}].id`),
      question: stringValue(item.question, `decisions[${index}].question`),
      options,
      recommendation: typeof item.recommendation === "string" ? item.recommendation : undefined,
      decider: typeof item.decider === "string" ? item.decider : undefined,
      dueDate,
      decidedAt,
      status: stringValue(item.status, `decisions[${index}].status`),
      wbsId: typeof item.wbsId === "string" ? item.wbsId : undefined,
      note: typeof item.note === "string" ? item.note : undefined,
    };
  });
  const baselines = root.baselines === undefined ? [] : arrayValue(root.baselines, "baselines").map((value, index) => {
    const item = record(value, `baselines[${index}]`);
    const path = `baselines[${index}]`;
    let provenance = {};
    if (item.statusDate !== undefined) {
      const statusDate = dateValue(item.statusDate, `${path}.statusDate`);
      const frozenAt = stringValue(item.frozenAt, `${path}.frozenAt`);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(frozenAt)
        || !Number.isFinite(Date.parse(frozenAt)) || new Date(frozenAt).toISOString() !== frozenAt) {
        fail(`${path}.frozenAt`, "UTC の正しい日時を指定してください");
      }
      const author = stringValue(item.author, `${path}.author`);
      if (!author.trim()) fail(`${path}.author`, "申告者を入力してください");
      const timeZone = stringValue(item.timeZone, `${path}.timeZone`);
      let creationDate: string;
      try {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(frozenAt));
        creationDate = ["year", "month", "day"].map((type) => parts.find((part) => part.type === type)?.value).join("-");
      } catch {
        fail(`${path}.timeZone`, "有効なタイムゾーンを指定してください");
      }
      const retrospectiveReason = item.retrospectiveReason === undefined ? "" : textValue(item.retrospectiveReason, `${path}.retrospectiveReason`);
      const note = item.note === undefined ? "" : textValue(item.note, `${path}.note`);
      if (statusDate < creationDate && !retrospectiveReason.trim()) {
        fail(`${path}.retrospectiveReason`, "事後設定の理由を入力してください");
      }
      provenance = { statusDate, timeZone, retrospectiveReason, note };
    } else {
      provenance = {
        ...(typeof item.timeZone === "string" ? { timeZone: item.timeZone } : {}),
        ...(typeof item.retrospectiveReason === "string" ? { retrospectiveReason: item.retrospectiveReason } : {}),
        ...(typeof item.note === "string" ? { note: item.note } : {}),
      };
    }
    return {
      id: stringValue(item.id, `baselines[${index}].id`),
      frozenAt: stringValue(item.frozenAt, `baselines[${index}].frozenAt`),
      author: typeof item.author === "string" ? item.author : undefined,
      ...provenance,
      tasks: arrayValue(item.tasks, `baselines[${index}].tasks`).map((taskValue, taskIndex) => {
        const task = record(taskValue, `baselines[${index}].tasks[${taskIndex}]`);
        const effortDays = task.effortDays === undefined
          ? undefined
          : finiteNumber(task.effortDays, `baselines[${index}].tasks[${taskIndex}].effortDays`);
        if (effortDays !== undefined && effortDays < 0) {
          fail(`baselines[${index}].tasks[${taskIndex}].effortDays`, "0 以上の数値を入力してください");
        }
        return {
          id: stringValue(task.id, `baselines[${index}].tasks[${taskIndex}].id`),
          start: dateValue(task.start, `baselines[${index}].tasks[${taskIndex}].start`),
          end: dateValue(task.end, `baselines[${index}].tasks[${taskIndex}].end`),
          effortDays,
        };
      }),
    };
  });
  const tickets = root.tickets === undefined ? [] : arrayValue(root.tickets, "tickets").map(validateTicket);
  const wbs = arrayValue(root.wbs, "wbs").map((value, index) => validateWbs(value, index, statusKinds));
  const calendar = validateCalendar(root.calendar);

  assertUniqueIds(wbs, "wbs");
  assertUniqueIds(milestones, "milestones");
  assertUniqueIds(sprints, "sprints");
  assertUniqueIds(roles, "roles");
  assertUniqueIds(raid, "raid");
  assertUniqueIds(tickets, "tickets");
  assertUniqueIds(decisions, "decisions");
  assertUniqueIds(baselines, "baselines");

  const wbsIds = new Set(wbs.map((task) => task.id));
  const sprintIds = new Set(sprints.map((sprint) => sprint.id));
  const people = new Set([
    ...roles.map((role) => role.person),
    ...(org ? [org.sponsor.name, ...org.hats.map((hat) => hat.person)] : []),
    ...(masters?.people.map((person) => person.name) ?? []),
  ]);
  wbs.forEach((task, index) => {
    const parentId = task.id.split(".").slice(0, -1).join(".");
    if (parentId && !wbsIds.has(parentId)) fail(`wbs[${index}].id`, `親作業「${parentId}」が存在しません`);
    if (sprintIds.size && task.sprint && !sprintIds.has(task.sprint)) {
      fail(`wbs[${index}].sprint`, `作業サイクル「${task.sprint}」が存在しません`);
    }
    if (people.size && !people.has(task.owner)) {
      fail(`wbs[${index}].owner`, `担当者「${task.owner}」が役割、組織、マスタに登録されていません`);
    }
    task.dependsOn.forEach((dependency, dependencyIndex) => {
      if (dependency === task.id) fail(`wbs[${index}].dependsOn[${dependencyIndex}]`, "作業自身を依存先に指定できません");
      if (!wbsIds.has(dependency)) fail(`wbs[${index}].dependsOn[${dependencyIndex}]`, `参照先の作業「${dependency}」が存在しません`);
    });
    (task.relations ?? []).forEach((relation, relationIndex) => {
      if (relation.predecessorId === task.id) {
        fail(`wbs[${index}].relations[${relationIndex}].predecessorId`, "作業自身を依存先に指定できません");
      }
      if (!wbsIds.has(relation.predecessorId)) {
        fail(`wbs[${index}].relations[${relationIndex}].predecessorId`, `参照先の作業「${relation.predecessorId}」が存在しません`);
      }
    });
  });
  tickets.forEach((ticket, index) => {
    if (ticket.wbsId && !wbsIds.has(ticket.wbsId)) fail(`tickets[${index}].wbsId`, `参照先の作業「${ticket.wbsId}」が存在しません`);
  });
  raid.forEach((item, index) => {
    if (item.wbsId && !wbsIds.has(item.wbsId)) fail(`raid[${index}].wbsId`, `参照先の作業「${item.wbsId}」が存在しません`);
  });
  decisions.forEach((item, index) => {
    if (item.wbsId && !wbsIds.has(item.wbsId)) fail(`decisions[${index}].wbsId`, `参照先の作業「${item.wbsId}」が存在しません`);
  });

  const edges = new Map(wbs.map((task) => [task.id, [
    ...task.dependsOn,
    ...(task.relations ?? []).map((relation) => relation.predecessorId),
  ]]));
  const marks = new Map<string, "visiting" | "done">();
  const visit = (id: string, trail: string[]): void => {
    const mark = marks.get(id);
    if (mark === "done") return;
    if (mark === "visiting") fail("wbs", `依存関係が循環しています: ${[...trail, id].join(" -> ")}`);
    marks.set(id, "visiting");
    for (const next of edges.get(id) ?? []) visit(next, [...trail, id]);
    marks.set(id, "done");
  };
  for (const task of wbs) visit(task.id, []);

  return {
    ...(root as unknown as ProjectPlan),
    schemaVersion: SCHEMA_VERSION,
    meta,
    calendar,
    org,
    milestones,
    sprints,
    roles,
    raci,
    raid,
    tickets,
    wbs,
    masters,
    decisions,
    baselines,
    changeLog,
  };
}

const OPTIONAL_LISTS = ["milestones", "sprints", "roles", "raci", "raid", "tickets", "decisions", "baselines", "changeLog"] as const;

export function migrateProjectPlan(input: unknown): { plan: unknown; migrated: boolean } {
  const root = record(input, "$");
  const version = root.schemaVersion === undefined ? 0 : root.schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    fail("schemaVersion", "0 以上の整数を入力してください");
  }
  if (version > SCHEMA_VERSION) fail("schemaVersion", `このファイルは本ツールの対応形式（${SCHEMA_VERSION}）より新しい形式です`);
  if (version === SCHEMA_VERSION) return { plan: input, migrated: false };
  const plan = structuredClone(root);
  for (const key of OPTIONAL_LISTS) {
    if (plan[key] === undefined) plan[key] = [];
  }
  if (plan.calendar === undefined) plan.calendar = { weekendAutoHoliday: true, holidays: [] };
  plan.schemaVersion = SCHEMA_VERSION;
  return { plan, migrated: true };
}

export function prepareProjectPlan(input: unknown): { plan: ProjectPlan; migrated: boolean; before: unknown } {
  const before = structuredClone(input);
  const migrated = migrateProjectPlan(before);
  return {
    plan: validateProjectPlan(migrated.plan),
    migrated: migrated.migrated,
    before,
  };
}
