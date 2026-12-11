/**
 * 計画の Excel 往復。非表示データを保持しながら、表示シートの変更を反映します。
 */

const CHUNK = 30000;

/**
 * 読込後の候補と既存計画を比較する。判定関数は呼出元が領域モジュールから渡す。
 * 読込自体は制限せず、この結果を適用前の確認に利用する。
 */
export function compareImportBaselines(existing, candidate, checkBaselineProtection) {
  if (typeof checkBaselineProtection !== "function") {
    throw new Error("基線の比較には領域の判定関数が必要です。");
  }
  const result = checkBaselineProtection(existing, candidate);
  const hasGlobalIssue = result.issues.some((issue) => issue.id === null);
  const conflicted = new Set(result.issues.map((issue) => issue.id));
  const baselineDescriptor = existing && typeof existing === "object"
    ? Object.getOwnPropertyDescriptor(existing, "baselines")
    : undefined;
  const baselines = baselineDescriptor && "value" in baselineDescriptor && Array.isArray(baselineDescriptor.value)
    ? baselineDescriptor.value
    : [];
  const unchangedIds = hasGlobalIssue ? [] : baselines.flatMap((baseline) => {
    if (!baseline || typeof baseline !== "object") return [];
    const descriptor = Object.getOwnPropertyDescriptor(baseline, "id");
    const id = descriptor && "value" in descriptor ? descriptor.value : undefined;
    return typeof id === "string" && !conflicted.has(id) ? [id] : [];
  }).sort();
  return { ...result, unchangedIds };
}

function text(value) {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") return text(value.text ?? value.result ?? "");
  return String(value).trim();
}

function dateText(value) {
  if (typeof value === "number") {
    return new Date(Date.UTC(1899, 11, 30) + value * 86400000).toISOString().slice(0, 10);
  }
  return text(value).slice(0, 10);
}

function addChunks(sheet, header, raw) {
  sheet.addRow([header]);
  const body = raw || "";
  if (!body) {
    sheet.addRow([""]);
    return;
  }
  for (let index = 0; index < body.length;) {
    let end = Math.min(index + CHUNK, body.length);
    if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1]) && /[\uDC00-\uDFFF]/.test(body[end])) end -= 1;
    sheet.addRow([body.slice(index, end)]);
    index = end;
  }
}

function readChunks(sheet) {
  if (!sheet) return "";
  const parts = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const value = row.getCell(1).value;
    if (typeof value !== "string") throw new Error("PlanJson のデータが不正です。");
    parts.push(value);
  });
  return parts.join("");
}

function excelCell(value) {
  if (typeof value !== "string") return value;
  return /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
}

function excelRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, excelCell(value)]));
}

function relationText(task) {
  if (task.relations?.length) {
    return task.relations.map((relation) => `${relation.predecessorId}:${relation.type}:${relation.lagDays}`).join(", ");
  }
  return (task.dependsOn || []).join(", ");
}

function parseRelations(value) {
  return text(value).split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const [predecessorId, type = "FS", lagText = "0"] = item.split(":").map((part) => part.trim());
    return {
      predecessorId,
      type: ["FS", "SS", "FF", "SF"].includes(type) ? type : "FS",
      lagDays: Number.parseInt(lagText, 10) || 0,
    };
  });
}

const ROW_KEY = "__pmo_row";
const BASELINE_INDEX = Symbol("baselineIndex");
const BASELINE_TASK = Symbol("baselineTask");

function addRowKeys(sheet) {
  const column = sheet.columnCount + 1;
  sheet.getCell(1, column).value = ROW_KEY;
  sheet.getColumn(column).hidden = true;
  sheet.eachRow((row, number) => {
    if (number > 1) row.getCell(column).value = String(number - 2);
  });
}

export function fillWorkbook(workbook, plan) {
  const wbs = workbook.addWorksheet("WBS");
  wbs.columns = [
    { header: "ID", key: "id", width: 12 },
    { header: "作業項目", key: "name", width: 32 },
    { header: "階層", key: "level", width: 8 },
    { header: "種別", key: "type", width: 14 },
    { header: "ステータス", key: "status", width: 16 },
    { header: "担当者", key: "owner", width: 16 },
    { header: "スプリント", key: "sprint", width: 12 },
    { header: "計画開始日", key: "start", width: 14 },
    { header: "計画終了日", key: "end", width: 14 },
    { header: "予測終了日", key: "forecastEnd", width: 14 },
    { header: "計画工数", key: "effortDays", width: 12 },
    { header: "進捗率", key: "pct", width: 10 },
    { header: "実績開始日", key: "actualStart", width: 14 },
    { header: "実績終了日", key: "actualEnd", width: 14 },
    { header: "成果物", key: "deliverable", width: 20 },
    { header: "受入条件", key: "acceptance", width: 20 },
    { header: "完了証拠", key: "evidence", width: 20 },
    { header: "依存関係", key: "relations", width: 24 },
  ];
  for (const task of plan.wbs || []) wbs.addRow(excelRow({ ...task, relations: relationText(task) }));
  wbs.getRow(1).font = { bold: true };

  const raid = workbook.addWorksheet("RAID");
  raid.columns = [
    { header: "ID", key: "id", width: 16 },
    { header: "種別", key: "type", width: 14 },
    { header: "タイトル", key: "title", width: 32 },
    { header: "影響度", key: "impact", width: 12 },
    { header: "発生確率", key: "likelihood", width: 12 },
    { header: "担当者", key: "owner", width: 16 },
    { header: "対応方針", key: "response", width: 32 },
    { header: "状態", key: "status", width: 12 },
    { header: "期限", key: "dueDate", width: 14 },
    { header: "関連WBS", key: "wbsId", width: 12 },
  ];
  for (const item of plan.raid || []) raid.addRow(excelRow(item));
  raid.getRow(1).font = { bold: true };

  const decisions = workbook.addWorksheet("Decisions");
  decisions.columns = [
    { header: "ID", key: "id", width: 16 },
    { header: "論点", key: "question", width: 32 },
    { header: "選択肢", key: "options", width: 28 },
    { header: "推奨", key: "recommendation", width: 20 },
    { header: "決定者", key: "decider", width: 14 },
    { header: "期限", key: "dueDate", width: 14 },
    { header: "決定日", key: "decidedAt", width: 14 },
    { header: "状態", key: "status", width: 12 },
    { header: "関連WBS", key: "wbsId", width: 12 },
    { header: "メモ", key: "note", width: 24 },
  ];
  for (const item of plan.decisions || []) {
    decisions.addRow(excelRow({ ...item, options: Array.isArray(item.options) ? item.options.join(" / ") : item.options || "" }));
  }
  decisions.getRow(1).font = { bold: true };

  const baselines = workbook.addWorksheet("Baselines");
  baselines.columns = [
    { header: "基線ID", key: "baselineId", width: 14 },
    { header: "凍結日時", key: "frozenAt", width: 22 },
    { header: "更新者", key: "author", width: 14 },
    { header: "作業ID", key: "taskId", width: 12 },
    { header: "計画開始日", key: "start", width: 14 },
    { header: "計画終了日", key: "end", width: 14 },
    { header: "計画工数", key: "effortDays", width: 12 },
  ];
  for (const baseline of plan.baselines || []) {
    for (const task of baseline.tasks || []) {
      baselines.addRow(excelRow({
        baselineId: baseline.id,
        frozenAt: baseline.frozenAt,
        author: baseline.author,
        taskId: task.id,
        start: task.start,
        end: task.end,
        effortDays: task.effortDays,
      }));
    }
  }
  baselines.getRow(1).font = { bold: true };

  for (const sheet of [wbs, raid, decisions, baselines]) addRowKeys(sheet);
  const packed = workbook.addWorksheet("PlanJson", { state: "veryHidden" });
  addChunks(packed, "chunk", JSON.stringify(plan));
}

function headerIndex(sheet) {
  const headers = new Map();
  sheet.getRow(1).eachCell((cell, column) => headers.set(text(cell.value).toLowerCase(), column));
  return headers;
}

function cellAt(row, headers, name) {
  const column = headers.get(name.toLowerCase());
  if (!column) return "";
  const cell = row.getCell(column);
  const value = cell.value;
  if (value && typeof value === "object" && ("formula" in value || "sharedFormula" in value)) {
    throw new Error(`${row.worksheet.name} の ${cell.address} に数式は使用できません。`);
  }
  return value;
}

function unescapeCell(value) {
  const result = typeof value === "string" ? value : text(value);
  return /^'[\t\r\n ]*[=+\-@]/.test(result) ? result.slice(1) : result;
}

const fields = {
  wbs: [
    ["id", "ID"], ["name", "作業項目"], ["nameJa", "作業項目（日本語）"],
    ["level", "階層", "number"], ["type", "種別"], ["status", "ステータス"],
    ["owner", "担当者"], ["sprint", "スプリント"], ["start", "計画開始日", "date"],
    ["end", "計画終了日", "date"], ["forecastEnd", "予測終了日", "date"],
    ["effortDays", "計画工数", "number"], ["pct", "進捗率", "number"],
    ["actualStart", "実績開始日", "date"], ["actualEnd", "実績終了日", "date"],
    ["actualEffort", "実績工数", "number"], ["deliverable", "成果物"],
    ["acceptance", ["受入条件", "受入基準"]], ["evidence", "完了証拠"],
    ["checklistRef", "チェックリスト"], ["relations", "依存関係", "relations"],
  ],
  raid: [
    ["id", "ID"], ["type", "種別"], ["title", "タイトル"], ["impact", "影響度"],
    ["likelihood", "発生確率"], ["owner", "担当者"], ["response", ["対応方針", "対策"]],
    ["status", ["状態", "ステータス"]], ["dueDate", "期限", "date"], ["wbsId", "関連WBS"],
  ],
  decisions: [
    ["id", "ID"], ["question", "論点"], ["options", "選択肢", "options"],
    ["recommendation", "推奨"], ["decider", "決定者"], ["dueDate", "期限", "date"],
    ["decidedAt", "決定日", "date"], ["status", "状態"], ["wbsId", "関連WBS"], ["note", "メモ"],
  ],
  baseline: [
    ["baselineId", "基線ID"], ["frozenAt", "凍結日時"], ["author", "更新者"],
    ["id", "作業ID"], ["start", "計画開始日", "date"], ["end", "計画終了日", "date"],
    ["effortDays", "計画工数", "number"],
  ],
};

function projectedValue(item, key, kind) {
  if (kind === "relations") return relationText(item);
  if (kind === "options" && Array.isArray(item[key])) return item[key].join(" / ");
  return item[key] ?? "";
}

function normalized(value, kind) {
  if (kind === "date") return dateText(value);
  return typeof value === "string" ? value : text(value);
}

function readRows(sheet, originals, spec, defaults = {}) {
  const headers = headerIndex(sheet);
  const marker = headers.get(ROW_KEY);
  if (!marker) {
    throw new Error(`${sheet.name} に行識別列がありません。pmo-kit から Excel を再出力して編集してください。`);
  }
  const rows = [];
  const input = [];
  const markerCounts = new Map();
  sheet.eachRow((row, number) => {
    if (number === 1) return;
    const values = spec.map(([, names]) => {
      const name = (Array.isArray(names) ? names : [names]).find((item) => headers.has(item.toLowerCase()));
      return name ? { value: cellAt(row, headers, name), present: true } : { value: "", present: false };
    });
    if (values.some(({ value }) => text(value))) {
      const token = marker ? text(cellAt(row, headers, ROW_KEY)) : "";
      if (token) markerCounts.set(token, (markerCounts.get(token) || 0) + 1);
      input.push({ values, token });
    }
  });
  const idIndex = spec.findIndex(([key]) => key === "id");
  const baselineIndex = spec.findIndex(([key]) => key === "baselineId");
  const inputKey = (values) => {
    const id = text(unescapeCell(values[idIndex]?.value));
    return baselineIndex < 0 ? id : JSON.stringify([text(unescapeCell(values[baselineIndex]?.value)), id]);
  };
  const originalKey = (item) => baselineIndex < 0 ? text(item.id) : JSON.stringify([text(item.baselineId), text(item.id)]);
  const idToIndex = new Map();
  originals.forEach((item, index) => {
    const id = originalKey(item);
    if (id && !idToIndex.has(id)) idToIndex.set(id, index);
    else if (id) idToIndex.set(id, -1);
  });
  for (const { values, token } of input) {
    const id = inputKey(values);
    const candidate = /^(0|[1-9]\d*)$/.test(token) ? Number(token) : -1;
    if ((token && (!Number.isSafeInteger(candidate) || candidate < 0 || candidate >= originals.length || markerCounts.get(token) !== 1))
      || (!token && idToIndex.has(id))) {
      throw new Error(`${sheet.name} の行識別情報が不正または重複しています。元の行識別列を保持し、新規行の識別欄は空にしてください。`);
    }
    const index = token ? candidate : undefined;
    const original = index === undefined ? null : originals[index];
    const item = original ? { ...original } : { ...defaults };
    spec.forEach(([key, , kind], fieldIndex) => {
      const { value, present } = values[fieldIndex];
      if (!present) return;
      if (original && normalized(value, kind) === normalized(excelCell(projectedValue(original, key, kind)), kind)) return;
      const decoded = kind === "date" ? dateText(value) : unescapeCell(value);
      if (kind === "relations") {
        item.relations = parseRelations(decoded);
        item.dependsOn = item.relations.map((relation) => relation.predecessorId);
      } else if (kind === "number") {
        item[key] = decoded === "" ? 0 : Number(decoded);
      } else if (kind === "options") {
        item[key] = Array.isArray(original?.options) ? (decoded ? decoded.split(" / ") : []) : decoded;
      } else {
        item[key] = decoded;
      }
    });
    rows.push(item);
  }
  return rows;
}

function overlayTable(plan, sheet, key, defaults = {}) {
  if (!sheet) return;
  const previous = plan[key];
  const rows = readRows(sheet, previous || [], fields[key], defaults);
  if (previous !== undefined || rows.length) plan[key] = rows;
}

function overlayBaselines(plan, sheet) {
  if (!sheet) return;
  const previous = plan.baselines || [];
  const flat = previous.flatMap((baseline, index) => (baseline.tasks || []).map((task) => ({
    ...task, baselineId: baseline.id, frozenAt: baseline.frozenAt, author: baseline.author,
    [BASELINE_INDEX]: index, [BASELINE_TASK]: task,
  })));
  const rows = readRows(sheet, flat, fields.baseline);
  if (rows.length === flat.length && rows.every((row, index) => JSON.stringify(row) === JSON.stringify(flat[index]))) return;
  const grouped = new Map();
  for (const row of rows) {
    const { baselineId, frozenAt, author } = row;
    const originalTask = row[BASELINE_TASK];
    const task = { ...originalTask };
    for (const key of ["id", "start", "end", "effortDays"]) {
      if (!originalTask || row[key] !== originalTask[key]) task[key] = row[key];
    }
    if (!grouped.has(baselineId)) {
      const original = previous.find((baseline) => baseline.id === baselineId) ?? previous[row[BASELINE_INDEX]];
      const group = { ...original, id: baselineId, tasks: [] };
      if (!original || frozenAt !== original.frozenAt) group.frozenAt = frozenAt;
      if (!original || author !== original.author) group.author = author;
      grouped.set(baselineId, group);
    } else {
      const group = grouped.get(baselineId);
      const original = previous[row[BASELINE_INDEX]];
      for (const [key, value] of [["frozenAt", frozenAt], ["author", author]]) {
        if (!original && !value) continue;
        if (value !== original?.[key]) {
          if (group[key] !== original?.[key] && group[key] !== value) {
            throw new Error(`Baselines の ${baselineId} に異なる${key === "author" ? "更新者" : "凍結日時"}があります。`);
          }
          group[key] = value;
        }
      }
    }
    grouped.get(baselineId).tasks.push(task);
  }
  for (const baseline of previous) {
    if (!(baseline.tasks || []).length && !grouped.has(baseline.id)) grouped.set(baseline.id, baseline);
  }
  const result = [...grouped.values()];
  if (plan.baselines !== undefined || result.length) plan.baselines = result;
}

export function readWorkbook(workbook) {
  const packedSheet = workbook.getWorksheet("PlanJson");
  if (!packedSheet) throw new Error("pmo-kit で出力した Excel のみ取り込めます。PlanJson シートがありません。");
  const packed = readChunks(packedSheet);
  let plan;
  try {
    plan = JSON.parse(packed);
  } catch {
    throw new Error("PlanJson の JSON を読み取れません。");
  }
  if (!plan || !Array.isArray(plan.wbs)) throw new Error("PlanJson の計画データが不正です。");
  overlayTable(plan, workbook.getWorksheet("WBS"), "wbs", {
    level: 3, type: "task", status: "todo", owner: "", sprint: "", start: "", end: "",
    effortDays: 0, pct: 0, deliverable: "", checklistRef: "", dependsOn: [],
  });
  overlayTable(plan, workbook.getWorksheet("RAID"), "raid");
  overlayTable(plan, workbook.getWorksheet("Decisions"), "decisions");
  overlayBaselines(plan, workbook.getWorksheet("Baselines"));
  return plan;
}

export async function exportPlanBuffer(ExcelJS, plan) {
  const workbook = new ExcelJS.Workbook();
  fillWorkbook(workbook, plan);
  return workbook.xlsx.writeBuffer();
}

export async function importPlanBuffer(ExcelJS, buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return readWorkbook(workbook);
}
