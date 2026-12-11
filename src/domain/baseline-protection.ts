import type { ProjectPlan } from "./project-plan.ts";

export type BaselineProtectionIssue = {
  id: string | null;
  side: "existing" | "candidate";
  code: "invalid" | "duplicate-id" | "removed" | "changed";
  reason: string;
  paths: string[];
};

export type BaselineProtectionResult = {
  allowed: boolean;
  addedIds: string[];
  issues: BaselineProtectionIssue[];
};

type Value = null | undefined | boolean | number | string | Value[] | { [key: string]: Value };

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function pointer(path: string, key: string): string {
  return `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

function invalid(path: string): never {
  throw new Error(`${path || "/"}: 損失なく比較できる JSON 値を指定してください`);
}

// 検証済み計画の任意項目には undefined が残るため、欠落や null と区別する。
function snapshot(value: unknown, path: string, ancestors: Set<object>, inArray = false): Value {
  if (value === undefined) {
    if (inArray) return invalid(path);
    return undefined;
  }
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) return invalid(path);
    return value;
  }
  if (typeof value !== "object" || ancestors.has(value)) return invalid(path);
  if (Array.isArray(value) ? Object.getPrototypeOf(value) !== Array.prototype : !isRecord(value)) {
    return invalid(path);
  }
  ancestors.add(value);
  try {
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Array.isArray(value)) {
      if (Reflect.ownKeys(value).length !== value.length + 1) return invalid(path);
      const result: Value[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = descriptors[String(index)];
        const itemPath = pointer(path, String(index));
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return invalid(itemPath);
        result.push(snapshot(descriptor.value, itemPath, ancestors, true));
      }
      return result;
    }
    const result: { [key: string]: Value } = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") return invalid(path);
      const descriptor = descriptors[key];
      const itemPath = pointer(path, key);
      if (!descriptor.enumerable || !("value" in descriptor)) return invalid(itemPath);
      result[key] = snapshot(descriptor.value, itemPath, ancestors);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function differences(left: Value, right: Value, path: string): string[] {
  if (left === right) return [];
  if (Array.isArray(left) && Array.isArray(right)) {
    const paths: string[] = [];
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const itemPath = pointer(path, String(index));
      if (index >= left.length || index >= right.length) paths.push(itemPath);
      else paths.push(...differences(left[index], right[index], itemPath));
    }
    return paths;
  }
  if (isRecord(left) && isRecord(right)) {
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    return keys.flatMap((key) => {
      const itemPath = pointer(path, key);
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) return [itemPath];
      return differences(left[key] as Value, right[key] as Value, itemPath);
    });
  }
  return [path || "/"];
}

function readBaselines(
  plan: Pick<ProjectPlan, "baselines">,
  side: "existing" | "candidate",
  issues: BaselineProtectionIssue[],
): Map<string, Value> {
  const result = new Map<string, Value>();
  const duplicateIds = new Set<string>();
  const label = side === "existing" ? "既存" : "候補";
  if (!isRecord(plan)) {
    issues.push({ id: null, side, code: "invalid", reason: `${label}計画はオブジェクトで指定してください`, paths: ["/"] });
    return result;
  }
  const descriptor = Object.getOwnPropertyDescriptor(plan, "baselines");
  if (!descriptor) return result;
  if (descriptor.enumerable && "value" in descriptor && descriptor.value === undefined) return result;
  if (!descriptor.enumerable || !("value" in descriptor) || !Array.isArray(descriptor.value)) {
    issues.push({ id: null, side, code: "invalid", reason: `${label}計画の基線は配列で指定してください`, paths: ["/baselines"] });
    return result;
  }
  const list = descriptor.value as unknown[];
  if (Object.getPrototypeOf(list) !== Array.prototype || Reflect.ownKeys(list).length !== list.length + 1) {
    issues.push({ id: null, side, code: "invalid", reason: `${label}計画の基線配列が不正です`, paths: ["/baselines"] });
    return result;
  }
  for (let index = 0; index < list.length; index += 1) {
    const path = `/baselines/${index}`;
    const item = Object.getOwnPropertyDescriptor(list, String(index));
    if (!item || !item.enumerable || !("value" in item) || !isRecord(item.value)) {
      issues.push({ id: null, side, code: "invalid", reason: `${label}基線はオブジェクトで指定してください`, paths: [path] });
      continue;
    }
    const idDescriptor = Object.getOwnPropertyDescriptor(item.value, "id");
    const id = idDescriptor && "value" in idDescriptor && idDescriptor.enumerable ? idDescriptor.value : undefined;
    if (typeof id !== "string" || id.trim() === "") {
      issues.push({ id: null, side, code: "invalid", reason: `${label}基線には空でない ID が必要です`, paths: [`${path}/id`] });
      continue;
    }
    if (result.has(id) || duplicateIds.has(id)) {
      if (!duplicateIds.has(id)) {
        issues.push({ id, side, code: "duplicate-id", reason: `${label}基線の ID「${id}」が重複しています。新しい基線には一意の ID が必要です`, paths: [`${path}/id`] });
      }
      duplicateIds.add(id);
      continue;
    }
    // 無効な内容でも ID の重複を検出できるように先に登録する。
    result.set(id, undefined);
    try {
      result.set(id, snapshot(item.value, "", new Set()));
    } catch (error) {
      issues.push({ id, side, code: "invalid", reason: `${label}基線「${id}」: ${error instanceof Error ? error.message : "値が不正です"}`, paths: [path] });
    }
  }
  return result;
}

/**
 * 検証済み計画間の基線を比較する。既存基線の全フィールドと配列順を保護し、
 * 新規 ID の追加のみ許可する。履歴や回溯理由の存在は推測しない。
 * undefined はオブジェクト項目に限り許容し、欠落および null と区別する。
 * この判定は呼出元が全書込み経路で適用する必要があり、改ざん防止ではない。
 */
export function checkBaselineProtection(
  existing: Pick<ProjectPlan, "baselines">,
  candidate: Pick<ProjectPlan, "baselines">,
): BaselineProtectionResult {
  const issues: BaselineProtectionIssue[] = [];
  const oldBaselines = readBaselines(existing, "existing", issues);
  const newBaselines = readBaselines(candidate, "candidate", issues);
  for (const [id, oldValue] of oldBaselines) {
    if (!newBaselines.has(id)) {
      issues.push({ id, side: "candidate", code: "removed", reason: `既存基線「${id}」は削除できません。代替基線には新しい一意の ID が必要です`, paths: [] });
    } else if (oldValue !== undefined && newBaselines.get(id) !== undefined) {
      const paths = differences(oldValue, newBaselines.get(id)!, "");
      if (paths.length > 0) {
        issues.push({ id, side: "candidate", code: "changed", reason: `既存基線「${id}」は変更できません。代替基線には新しい一意の ID が必要です`, paths });
      }
    }
  }
  return {
    allowed: issues.length === 0,
    addedIds: [...newBaselines.keys()].filter((id) => !oldBaselines.has(id)).sort(),
    issues,
  };
}
