/**
 * Render Tier-1 style PMO pack from deliverables/pmo/project-plan.json
 * → plan.html, wbs.csv, schedule.csv, milestones.csv, gantt.mmd,
 *   status-summary.json, reports/weekly-status-latest.md
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  deriveHealthReport,
  daysBetweenInclusive,
  leafTasks,
  projectHealth,
  taskHealth,
} from "./domain/project-control.ts";
import { prepareProjectPlan, type PlanStatus, type ProjectPlan, type WbsTask } from "./domain/project-plan.ts";
import { currentGovernance, progressEvidence, selectManualStatus } from "./domain/traceable-control.ts";
import { buildWeeklyReport, weeklyReportContext } from "../web/js/weekly.js";

type Status = PlanStatus;
type Plan = ProjectPlan;

type WeeklyOptions = { statusDate?: string; periodStart?: string; periodEnd?: string; periodKind?: string; generatedAt?: string; timeZone?: string };

function usage(): never {
  console.error(`使用方法:
  npx tsx src/render.ts --in <project-plan.json> [--out <dir>]
    [--status-date <YYYY-MM-DD>] [--period-kind week|month|rolling]
    [--period-start <YYYY-MM-DD>] [--period-end <YYYY-MM-DD>]
    [--generated-at <タイムゾーン付き日時>] [--time-zone <IANA名>]
  週次の既定は状態日を含む自然週（月曜から日曜）です。
  自然月は --period-kind month、任意期間は --period-kind rolling と開始日・終了日です。

出力先の既定値: 計画ファイルのディレクトリ内の out
`);
  process.exit(1);
}

export function parseArgs(argv: string[]): { planPath: string; outDir: string; weeklyOptions: WeeklyOptions } {
  let planPath = "";
  let outDir = "";
  const weeklyOptions: WeeklyOptions = {};
  const weeklyFlags: Record<string, keyof WeeklyOptions> = {
    "--status-date": "statusDate", "--period-kind": "periodKind", "--period-start": "periodStart", "--period-end": "periodEnd",
    "--generated-at": "generatedAt", "--time-zone": "timeZone",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") usage();
    if (!argv[i + 1] || argv[i + 1].startsWith("--")) throw new Error(`引数 ${a} の値を指定してください。`);
    if (a === "--in" || a === "-i") {
      planPath = argv[++i] ?? "";
    } else if (a === "--out" || a === "-o") {
      outDir = argv[++i] ?? "";
    } else if (weeklyFlags[a]) {
      weeklyOptions[weeklyFlags[a]] = argv[++i];
    } else {
      throw new Error(`不明な引数です: ${a}`);
    }
  }
  if (!planPath) usage();
  const resolvedPlan = isAbsolute(planPath) ? planPath : join(process.cwd(), planPath);
  const resolvedOut = outDir
    ? isAbsolute(outDir)
      ? outDir
      : join(process.cwd(), outDir)
    : join(dirname(resolvedPlan), "out");
  return { planPath: resolvedPlan, outDir: resolvedOut, weeklyOptions };
}

export function csvEscape(value: string | number): string {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function daysBetween(a: string, b: string): number {
  return Math.max(1, daysBetweenInclusive(a, b));
}

function parseDay(iso: string): number {
  return Math.floor(Date.parse(iso) / 86_400_000);
}

function statusLabel(status: Status): string {
  const map: Record<string, string> = {
    done: "完了",
    in_progress: "進行中",
    todo: "未着手",
    deferred: "保留",
    planned: "計画済み",
    open: "未対応",
    mitigating: "対応中",
    accepted: "受容",
    closed: "クローズ",
  };
  return map[status] ?? status;
}

function statusTone(status: Status): string {
  if (status === "done" || status === "closed" || status === "accepted") return "ok";
  if (status === "in_progress" || status === "mitigating" || status === "planned") return "warn";
  if (status === "deferred") return "muted";
  return "risk";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function writeCsv(path: string, headers: string[], rows: Array<Array<string | number>>) {
  const body = [headers, ...rows]
    .map((row) => row.map(csvEscape).join(","))
    .join("\n");
  writeFileSync(path, `${body}\n`, "utf8");
}

function sectionName(plan: Plan, id: string): string {
  const rootId = id.split(".")[0];
  const root = plan.wbs.find((task) => task.id === rootId);
  return root?.name || "WBS";
}

export function mermaidSafe(value: string): string {
  return value.replace(/[:#,;\n\r]/g, " ").replace(/\s+/g, " ").trim();
}

function renderMermaidSection(plan: Plan, id: string): string {
  const rootId = id.split(".")[0];
  const root = plan.wbs.find((task) => task.id === rootId);
  return mermaidSafe(root?.name || `Phase ${rootId}`);
}

export function renderMermaid(plan: Plan): string {
  const tasks = plan.wbs.filter((w) => w.level <= 2 && w.status !== "deferred");
  const includedIds = new Set(tasks.map((task) => task.id));
  const title = mermaidSafe(String(plan.meta.projectName || "Project"));
  const lines = [
    "gantt",
    "    dateFormat  YYYY-MM-DD",
    `    title       ${title}`,
    "    excludes    weekends",
    "",
  ];

  const sections = new Map<string, WbsTask[]>();
  for (const task of tasks) {
    const section = renderMermaidSection(plan, task.id);
    const list = sections.get(section) ?? [];
    list.push(task);
    sections.set(section, list);
  }

  for (const [section, items] of sections) {
    lines.push(`    section ${section}`);
    for (const item of items) {
      const tag =
        item.status === "done" ? "done" :
        item.status === "in_progress" ? "active" :
        "";
      const safe = mermaidSafe(item.name);
      const id = `t${item.id.replace(/\./g, "_")}`;
      const tagPart = tag ? `${tag}, ` : "";
      const dependencies = (item.dependsOn || []).filter((dependency) => includedIds.has(dependency));
      const start = dependencies.length
        ? `after ${dependencies.map((dependency) => `t${dependency.replace(/\./g, "_")}`).join(" ")}`
        : item.start;
      lines.push(`    ${safe} :${tagPart}${id}, ${start}, ${item.end}`);
    }
    lines.push("");
  }

  lines.push("    section Milestones");
  for (const m of plan.milestones) {
    lines.push(`    ${mermaidSafe(`${m.id} ${m.name}`)} :milestone, ${m.date}, 0d`);
  }

  return `${lines.join("\n")}\n`;
}

export function mdCell(value: string | number): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function renderWeekly(plan: Plan, options: WeeklyOptions = {}): string {
  return buildWeeklyReport(plan, options);
}

export function renderHtml(plan: Plan, statusDate?: string): string {
  const meta = plan.meta;
  const planStart = String(meta.planStart);
  const planEnd = String(meta.planEnd);
  const dataDate = statusDate ?? String(meta.dataDate);
  const origin = parseDay(planStart);
  const totalDays = daysBetween(planStart, planEnd);
  const todayPct = Math.min(100, Math.max(0, ((parseDay(dataDate) - origin) / totalDays) * 100));

  const leaves = leafTasks(plan.wbs);
  const health = projectHealth(plan.wbs, dataDate, plan.calendar);
  const governance = currentGovernance(plan);
  const done = leaves.filter((w) => w.status === "done").length;
  const wip = leaves.filter((w) => w.status === "in_progress").length;
  const todo = leaves.filter((w) => w.status === "todo").length;
  const deferred = leaves.filter((w) => w.status === "deferred").length;

  const manual = selectManualStatus(plan.manualStatusHistory, meta.overallStatus, dataDate, governance.status);
  const validityLabels = { effective: "有効", expired: "期限切れ", upcoming: "開始前", unknown: "判定不能", none: "未記録" };
  const overall = manual.status || "未入力";
  const manualDescription = manual.entry
    ? `${validityLabels[manual.validity]}、理由: ${manual.entry.reason}、有効期間: ${manual.entry.effectiveFrom} から ${manual.entry.effectiveUntil}、申告者: ${manual.entry.declaredBy}、記録日時: ${manual.entry.recordedAt}`
    : manual.source === "legacy" ? "旧値、理由・有効期間・申告者は未記録" : "未記録";
  const overallClass =
    overall === "GREEN" ? "ok" : overall === "AMBER" ? "warn" : overall === "RED" ? "risk" : "muted";

  const org = plan.org;
  const orgHtml = org
    ? `<div class="org">
        <div class="org-sponsor">
          <div class="org-title">${escapeHtml(org.sponsor.title)}</div>
          <div class="org-name">${escapeHtml(org.sponsor.name)}</div>
          <div class="org-duty">${org.sponsor.duties.map(escapeHtml).join(" · ")}</div>
        </div>
        <div class="org-hats">
          ${org.hats
            .map(
              (h) => `<div class="org-hat">
              <div class="org-title">${escapeHtml(h.title)}</div>
              <div class="org-name">${escapeHtml(h.person)}</div>
              <ul>${h.duties.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>
            </div>`,
            )
            .join("")}
        </div>
      </div>`
    : "";

  const ganttRows = plan.wbs
    .filter((w) => w.level <= 2)
    .map((w) => {
      const startOff = Math.max(0, parseDay(w.start) - origin);
      const span = daysBetween(w.start, w.end);
      const left = (startOff / totalDays) * 100;
      const width = Math.max(1.2, (span / totalDays) * 100);
      return { ...w, left, width };
    });

  const ganttHtml = ganttRows
    .map((w) => {
      const tone = statusTone(w.status);
      return `<div class="gantt-row">
        <div class="gantt-label"><span class="mono">${escapeHtml(w.id)}</span> ${escapeHtml(w.name)}</div>
        <div class="gantt-track">
          <div class="gantt-bar ${tone}" style="left:${w.left}%;width:${w.width}%" title="${escapeHtml(w.start)} → ${escapeHtml(w.end)}"></div>
        </div>
      </div>`;
    })
    .join("\n");

  const wbsRows = plan.wbs
    .map((w) => {
      const indent = "&nbsp;".repeat(Math.max(0, (w.level - 1) * 3));
      const tone = statusTone(w.status);
      return `<tr class="lvl-${w.level}">
        <td class="mono">${escapeHtml(w.id)}</td>
        <td>${indent}<strong>${escapeHtml(w.name)}</strong>${w.nameJa ? `<div class="ja">${escapeHtml(w.nameJa)}</div>` : ""}</td>
        <td><span class="pill ${tone}">${escapeHtml(statusLabel(w.status))}</span></td>
        <td class="num">${w.pct}%</td>
        <td>${escapeHtml(w.owner)}</td>
        <td class="mono">${escapeHtml(w.start)}<br/>${escapeHtml(w.end)}</td>
        <td class="num">${w.effortDays}</td>
        <td>${escapeHtml(w.deliverable)}${w.acceptance ? `<div class="ja">AC: ${escapeHtml(w.acceptance)}</div>` : ""}</td>
        <td class="mono">${escapeHtml(w.checklistRef)}</td>
      </tr>`;
    })
    .join("\n");

  const milestoneHtml = plan.milestones
    .map(
      (m) => `<div class="ms">
        <div class="ms-id">${escapeHtml(m.id)}</div>
        <div class="ms-date">${escapeHtml(m.date)}</div>
        <div class="ms-name">${escapeHtml(m.name)}</div>
        <div class="ms-exit">${escapeHtml(m.exitCriteria)}</div>
        <span class="pill ${statusTone(m.status)}">${escapeHtml(statusLabel(m.status))}</span>
      </div>`,
    )
    .join("\n");

  const roleIds = plan.roles.map((r) => r.id);
  const raciHead = ["Activity", ...roleIds].map((h) => `<th>${escapeHtml(h)}</th>`).join("");
  const raciBody = plan.raci
    .map((row) => {
      const cells = [row.activity, ...roleIds.map((id) => row[id] ?? "—")]
        .map((c, i) => `<td class="${i === 0 ? "left" : "center mono"}">${escapeHtml(c)}</td>`)
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("\n");

  const raidBody = plan.raid
    .map(
      (r) => `<tr>
        <td class="mono">${escapeHtml(r.id)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td>${escapeHtml(r.title)}</td>
        <td class="center">${escapeHtml(r.impact)}</td>
        <td class="center">${escapeHtml(r.likelihood)}</td>
        <td>${escapeHtml(r.owner)}</td>
        <td>${escapeHtml(r.response)}</td>
        <td><span class="pill ${statusTone(r.status)}">${escapeHtml(statusLabel(r.status))}</span></td>
      </tr>`,
    )
    .join("\n");

  const sprintBody = plan.sprints
    .map(
      (s) => `<tr>
        <td class="mono">${escapeHtml(s.id)}</td>
        <td>${escapeHtml(s.name)}</td>
        <td class="mono">${escapeHtml(s.start)} → ${escapeHtml(s.end)}</td>
        <td>${escapeHtml(s.goal)}</td>
      </tr>`,
    )
    .join("\n");

  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(String(meta.projectName))} — プロジェクト報告書</title>
  <style>
    :root {
      --ink: #2a2118; --muted: #6f6256; --line: #e6dccf; --paper: #fffaf3;
      --card: #ffffff; --accent: #8a5a2b; --ok: #2f6b4f; --warn: #9a6b16;
      --risk: #9b3b32; --muted-pill: #8a8178; --track: #f1e8db;
      --serif: "Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif;
      --sans: "Yu Gothic", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif;
      --mono: ui-monospace, "Cascadia Mono", Consolas, monospace;
    }
    * { box-sizing: border-box; }
    body { margin: 0; color: var(--ink); background: #f7efe4; font-family: var(--sans); line-height: 1.5; }
    .page { max-width: 1100px; margin: 0 auto; padding: 40px 28px 80px; }
    .cover, section { background: var(--card); border: 1px solid var(--line); border-radius: 16px; }
    .cover { padding: 36px 40px; margin-bottom: 18px; }
    section { padding: 22px 24px 26px; margin-bottom: 16px; }
    .eyebrow { letter-spacing: 0.16em; text-transform: uppercase; font-size: 11px; color: var(--accent); margin: 0 0 10px; }
    h1 { font-family: var(--serif); font-size: 32px; line-height: 1.15; margin: 0 0 8px; font-weight: 600; }
    h2 { font-family: var(--serif); font-size: 22px; margin: 0 0 6px; font-weight: 600; }
    .sub, .section-lead { color: var(--muted); }
    .sub { margin: 0 0 18px; }
    .section-lead { font-size: 13px; margin: 0 0 16px; }
    .meta-grid, .stats { display: grid; gap: 12px; }
    .meta-grid { grid-template-columns: repeat(4, 1fr); }
    .stats { grid-template-columns: repeat(5, 1fr); margin-top: 18px; }
    .meta-item { border-top: 1px solid var(--line); padding-top: 10px; }
    .meta-item .k { font-size: 11px; color: var(--muted); }
    .meta-item .v { font-size: 14px; margin-top: 2px; }
    .stat { background: #fbf6ee; border-radius: 12px; padding: 14px 16px; }
    .stat .n { font-family: var(--serif); font-size: 28px; color: var(--accent); }
    .stat .l { font-size: 12px; color: var(--muted); }
    .banner { display: inline-flex; align-items: center; gap: 8px; margin: 0 0 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { border-bottom: 1px solid var(--line); padding: 8px; vertical-align: top; text-align: left; }
    th { font-size: 11px; color: var(--muted); letter-spacing: 0.04em; }
    tr.lvl-1 td { background: #fbf6ee; }
    tr.lvl-2 td { background: #fffdf9; }
    .ja { color: var(--muted); font-size: 11px; margin-top: 2px; }
    .mono { font-family: var(--mono); font-size: 11px; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .center { text-align: center; }
    .pill { display: inline-block; border-radius: 999px; padding: 2px 8px; font-size: 10px; font-weight: 600; }
    .pill.ok { background: #e5f2eb; color: var(--ok); }
    .pill.warn { background: #f8efd8; color: var(--warn); }
    .pill.risk { background: #f8e6e3; color: var(--risk); }
    .pill.muted { background: #eeeae4; color: var(--muted-pill); }
    .org-sponsor { text-align: center; border: 1px solid var(--line); border-radius: 12px; padding: 14px; background: #fbf6ee; margin-bottom: 12px; }
    .org-hats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .org-hat { border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; background: #fffdf9; }
    .org-title { font-size: 11px; letter-spacing: 0.08em; color: var(--accent); text-transform: uppercase; }
    .org-name { font-family: var(--serif); font-size: 18px; margin: 4px 0 8px; }
    .org-duty, .org-hat ul { font-size: 12px; color: var(--muted); margin: 0; padding-left: 16px; }
    .ms-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
    .ms { border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; background: #fffdf9; }
    .ms-id { font-family: var(--mono); color: var(--accent); font-size: 12px; }
    .ms-date { font-family: var(--mono); font-size: 12px; color: var(--muted); }
    .ms-name { font-weight: 600; margin: 6px 0; }
    .ms-exit { font-size: 12px; color: var(--muted); margin-bottom: 8px; }
    .gantt-wrap { position: relative; }
    .gantt-axis { display: flex; justify-content: space-between; font-family: var(--mono); font-size: 10px; color: var(--muted); margin: 0 0 8px 220px; }
    .gantt-row { display: grid; grid-template-columns: 220px 1fr; gap: 10px; align-items: center; margin-bottom: 6px; }
    .gantt-label { font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .gantt-track { position: relative; height: 16px; background: var(--track); border-radius: 999px; overflow: hidden; }
    .gantt-bar { position: absolute; top: 2px; bottom: 2px; border-radius: 999px; }
    .gantt-bar.ok { background: #4f8f6f; }
    .gantt-bar.warn { background: #c4922d; }
    .gantt-bar.risk { background: #b4574d; }
    .gantt-bar.muted { background: #b0a79c; }
    .today-line { position: absolute; top: 22px; bottom: 0; width: 2px; background: var(--accent); left: calc(220px + 10px + (100% - 230px) * ${todayPct / 100}); opacity: 0.7; pointer-events: none; }
    .actions { display: flex; gap: 10px; margin: 0 0 18px; }
    .actions button { border: 1px solid var(--line); background: var(--card); border-radius: 999px; padding: 8px 14px; font-size: 12px; cursor: pointer; }
    .footer { margin-top: 8px; color: var(--muted); font-size: 11px; display: flex; justify-content: space-between; gap: 12px; }
    @media print {
      body { background: white; }
      .actions { display: none; }
      .page { padding: 12mm; }
      section, .cover { break-inside: avoid; }
    }
    @media (max-width: 900px) {
      .meta-grid, .stats, .ms-grid, .org-hats { grid-template-columns: 1fr 1fr; }
      .gantt-row { grid-template-columns: 1fr; }
      .gantt-axis, .today-line { display: none; }
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="actions"><button onclick="window.print()">印刷 / PDF 保存</button></div>
    <header class="cover">
      <p class="eyebrow">pmo-kit</p>
      <div class="banner"><span class="pill ${overallClass}">手入力 ${escapeHtml(overall)}（${escapeHtml(manualDescription)}）</span><span class="pill muted">総合算出 未判定</span></div>
      <h1>${escapeHtml(String(meta.projectName || ""))}</h1>
      <p class="sub">${escapeHtml(String(meta.baseline || ""))} · 基準日 ${escapeHtml(dataDate)}</p>
      <p class="sub">総合は方針・各次元の適用性、完全性、鮮度が未確認のため未判定。旧口径の進捗のみ: ${escapeHtml(health.label)}。${escapeHtml(health.reason)}</p>
      ${governance.knownRisks.map((risk) => risk.reasons.map((reason) => `<p class="pill risk">RED（既知の根拠）: ${escapeHtml(reason)}</p>`).join("")).join("")}
      <div class="meta-grid">
        <div class="meta-item"><div class="k">責任者</div><div class="v">${escapeHtml(String(meta.pm || ""))}</div></div>
        <div class="meta-item"><div class="k">基準日</div><div class="v">${escapeHtml(dataDate)}</div></div>
        <div class="meta-item"><div class="k">計画期間</div><div class="v">${escapeHtml(planStart)} → ${escapeHtml(planEnd)}</div></div>
        <div class="meta-item"><div class="k">ベースライン</div><div class="v">${escapeHtml(String(meta.baseline || ""))}</div></div>
      </div>
      <div class="stats">
        <div class="stat"><div class="n">${health.actualPct == null ? "-" : `${health.actualPct}%`}</div><div class="l">実績</div></div>
        <div class="stat"><div class="n">${health.plannedPct == null ? "-" : `${health.plannedPct}%`}</div><div class="l">計画消化（休日を除く）</div></div>
        <div class="stat"><div class="n">${done}</div><div class="l">完了</div></div>
        <div class="stat"><div class="n">${wip}</div><div class="l">進行中</div></div>
        <div class="stat"><div class="n">${todo}</div><div class="l">未着手</div></div>
        <div class="stat"><div class="n">${deferred}</div><div class="l">保留</div></div>
      </div>
    </header>

    <section>
      <h2>1. 推進体制</h2>
      <p class="section-lead">計画に組織があるときだけ、スポンサーと実行の帽子を出します。</p>
      ${orgHtml}
    </section>

    <section>
      <h2>2. マイルストーン</h2>
      <div class="ms-grid">${milestoneHtml}</div>
    </section>

    <section>
      <h2>3. スプリント / 週次計画</h2>
      <table><thead><tr><th>ID</th><th>名称</th><th>期間</th><th>目標</th></tr></thead><tbody>${sprintBody}</tbody></table>
    </section>

    <section>
      <h2>4. ガントチャート</h2>
      <p class="section-lead">第 1・第 2 階層だけを描きます。縦線は基準日です。</p>
      <div class="gantt-wrap">
        <div class="gantt-axis"><span>${escapeHtml(planStart)}</span><span>基準日 ${escapeHtml(dataDate)}</span><span>${escapeHtml(planEnd)}</span></div>
        <div class="today-line"></div>
        ${ganttHtml}
      </div>
    </section>

    <section>
      <h2>5. WBS 作業一覧</h2>
      <p class="section-lead">成果物と受入条件は、この計画に書いてあるものだけを出します。</p>
      <table>
        <thead><tr><th>WBS</th><th>作業項目</th><th>状態</th><th>進捗率</th><th>担当者</th><th>期間</th><th>工数</th><th>成果物 / 受入条件</th><th>関連資料</th></tr></thead>
        <tbody>${wbsRows}</tbody>
      </table>
    </section>

    <section>
      <h2>6. RACI</h2>
      <table><thead><tr>${raciHead}</tr></thead><tbody>${raciBody}</tbody></table>
    </section>

    <section>
      <h2>7. リスク・課題・依存関係</h2>
      <table>
        <thead><tr><th>ID</th><th>種別</th><th>件名</th><th>影響度</th><th>発生確率</th><th>担当者</th><th>対応方針</th><th>状態</th></tr></thead>
        <tbody>${raidBody}</tbody>
      </table>
    </section>

    <div class="footer">
      <span>${escapeHtml(String(meta.confidentiality))}</span>
      <span>正本: project-plan.json · pmo-kit で生成</span>
    </div>
  </div>
</body>
</html>`;
}

async function main() {
  const { planPath, outDir, weeklyOptions } = parseArgs(process.argv.slice(2));
  const plan = prepareProjectPlan(JSON.parse(readFileSync(planPath, "utf8"))).plan;
  const reportContext = weeklyReportContext(plan, weeklyOptions);
  mkdirSync(join(outDir, "reports"), { recursive: true });

  writeCsv(
    join(outDir, "wbs.csv"),
    [
      "wbs_id", "name", "name_ja", "level", "type", "status", "pct_complete", "owner",
      "sprint", "start", "end", "effort_days", "depends_on", "deliverable", "acceptance", "checklist_ref",
    ],
    plan.wbs.map((w) => [
      w.id, w.name, w.nameJa ?? "", w.level, w.type, w.status, w.pct, w.owner,
      w.sprint, w.start, w.end, w.effortDays, w.dependsOn.join("|"), w.deliverable,
      w.acceptance ?? "", w.checklistRef,
    ]),
  );

  writeCsv(
    join(outDir, "schedule.csv"),
    ["id", "name", "start", "end", "duration_days", "status", "pct", "owner", "sprint", "depends_on"],
    plan.wbs.map((w) => [
      w.id, w.name, w.start, w.end, daysBetween(w.start, w.end), w.status, w.pct, w.owner, w.sprint,
      w.dependsOn.join("|"),
    ]),
  );

  writeCsv(
    join(outDir, "milestones.csv"),
    ["id", "name", "date", "status", "exit_criteria"],
    plan.milestones.map((m) => [m.id, m.name, m.date, m.status, m.exitCriteria]),
  );

  writeFileSync(join(outDir, "gantt.mmd"), renderMermaid(plan), "utf8");
  writeFileSync(join(outDir, "plan.html"), renderHtml(plan, reportContext.statusDate), "utf8");
  writeFileSync(join(outDir, "reports", "weekly-status-latest.md"), renderWeekly(plan, reportContext), "utf8");

  const dataDate = reportContext.statusDate;
  const health = projectHealth(plan.wbs, dataDate, plan.calendar);
  const healthReport = deriveHealthReport(plan.wbs, dataDate, plan.calendar);
  const governance = currentGovernance(plan);
  const manualStatus = selectManualStatus(plan.manualStatusHistory, plan.meta.overallStatus, dataDate, governance.status);
  const progress = progressEvidence(plan.wbs, dataDate, plan.calendar);
  const leaves = leafTasks(plan.wbs);
  writeFileSync(
    join(outDir, "status-summary.json"),
    `${JSON.stringify(
      {
        dataDate,
        overallStatus: manualStatus.status,
        manualStatus,
        legacyOverallStatus: plan.meta.overallStatus ?? null,
        baseline: plan.meta.baseline,
        derivedHealth: governance.status,
        derivedReason: "方針・各次元の適用性、完全性、鮮度が未確認です",
        governance,
        legacyProgressStatus: health.status,
        legacyProgressReason: health.reason,
        progressEvidence: progress,
        legacyProgressReasons: healthReport.reasons,
        healthConflict: null,
        legacyProgressConflict: manualStatus.validity === "effective" && manualStatus.status !== health.status && health.status !== "UNKNOWN",
        plannedPct: health.plannedPct,
        actualPct: health.actualPct,
        variancePct: health.variancePct,
        delayedCount: health.delayedCount,
        tasks: leaves.map((task) => ({
          id: task.id,
          ...taskHealth(task, dataDate, plan.calendar),
        })),
        counts: {
          done: leaves.filter((w) => w.status === "done").length,
          in_progress: leaves.filter((w) => w.status === "in_progress").length,
          todo: leaves.filter((w) => w.status === "todo").length,
        },
        nextMilestones: plan.milestones.filter((m) => m.status !== "done"),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  console.log("PMO 成果物を生成しました");
  console.log(`  計画: ${planPath}`);
  console.log(`  出力先: ${outDir}`);
  console.log(`  表示: ${join(outDir, "plan.html")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`生成に失敗しました: ${error.message}`);
    process.exitCode = 1;
  });
}
