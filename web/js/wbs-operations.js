function parentId(id) {
  return id.split(".").slice(0, -1).join(".");
}

function subtreeEnd(wbs, index) {
  const prefix = `${wbs[index].id}.`;
  let end = index + 1;
  while (end < wbs.length && wbs[end].id.startsWith(prefix)) end += 1;
  return end;
}

export function assertWbsOrder(wbs) {
  const open = [];
  for (const task of wbs) {
    while (open.length && !task.id.startsWith(`${open[open.length - 1]}.`)) open.pop();
    if (parentId(task.id) !== (open[open.length - 1] || "")) {
      throw new Error(`WBS「${task.id}」の階層順序が不正です。親作業の直後に子作業を配置してください。`);
    }
    open.push(task.id);
  }
}

export function insertWbsTask(wbs, task) {
  const parent = parentId(task.id);
  if (!parent) return [...wbs, task];
  const index = wbs.findIndex((item) => item.id === parent);
  if (index < 0) throw new Error(`親作業「${parent}」が存在しません。`);
  const result = [...wbs];
  result.splice(subtreeEnd(wbs, index), 0, task);
  return result;
}

export function nextSiblingId(wbs, id) {
  const parent = parentId(id);
  const prefix = parent ? `${parent}.` : "";
  const numbers = wbs
    .filter((task) => parentId(task.id) === parent)
    .map((task) => task.id.slice(prefix.length))
    .filter((part) => /^\d+$/.test(part))
    .map(Number)
    .filter(Number.isSafeInteger);
  const next = Math.max(0, ...numbers) + 1;
  if (!Number.isSafeInteger(next)) throw new Error("新しい WBS 番号を生成できません。");
  return `${prefix}${next}`;
}

export function duplicateWbsTask(wbs, id) {
  assertWbsOrder(wbs);
  const index = wbs.findIndex((task) => task.id === id);
  if (index < 0) throw new Error("複製対象の作業が見つかりません。");
  if (subtreeEnd(wbs, index) !== index + 1) {
    throw new Error("子作業を持つ作業は複製できません。子作業を個別に複製してください。");
  }
  const copy = structuredClone(wbs[index]);
  copy.id = nextSiblingId(wbs, id);
  copy.name = `${copy.name}（複製）`;
  const result = [...wbs];
  result.splice(index + 1, 0, copy);
  return { wbs: result, id: copy.id };
}

export function moveWbsTask(wbs, id, direction) {
  assertWbsOrder(wbs);
  const index = wbs.findIndex((task) => task.id === id);
  if (index < 0) throw new Error("移動対象の作業が見つかりません。");
  const parent = parentId(id);
  const siblings = wbs.map((task, i) => parentId(task.id) === parent ? i : -1).filter((i) => i >= 0);
  const siblingIndex = siblings.indexOf(index);
  const otherIndex = siblings[siblingIndex + direction];
  if (otherIndex === undefined) throw new Error("同じ階層に移動先の作業がありません。");
  const from = Math.min(index, otherIndex);
  const middle = Math.max(index, otherIndex);
  const end = subtreeEnd(wbs, middle);
  return [...wbs.slice(0, from), ...wbs.slice(middle, end), ...wbs.slice(from, middle), ...wbs.slice(end)];
}
