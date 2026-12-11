import { prepareProjectPlan } from "./project-plan.ts";

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type PreparedPlan = ReturnType<typeof prepareProjectPlan>;

function invalid(path: string): never {
  throw new Error(`${path}: JSON として保持できない値、または元の計画と一致しない値です`);
}

function clone(
  value: unknown,
  path: string,
  ancestors: Set<object>,
  compare: boolean,
  expected?: unknown,
): JsonValue | undefined {
  if (value === undefined && compare && expected === undefined) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean"
    || typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0)) {
    if (compare && !Object.is(value, expected)) invalid(path);
    return value as JsonValue;
  }
  if (typeof value !== "object" || value === null || ancestors.has(value)) return invalid(path);
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) invalid(path);
  if (compare && (typeof expected !== "object" || expected === null || Array.isArray(expected) !== array)) invalid(path);

  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) invalid(path);
  if (array && (keys.length !== value.length + 1
    || keys.some((key) => key !== "length" && (typeof key !== "string"
      || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)))) invalid(path);
  if (compare) {
    const expectedKeys = Reflect.ownKeys(expected as object);
    if (keys.length !== expectedKeys.length || keys.some((key) => !expectedKeys.includes(key))) invalid(path);
    if (array && value.length !== (expected as unknown[]).length) invalid(path);
  }

  ancestors.add(value);
  const result: JsonValue[] | { [key: string]: JsonValue } = array ? [] : {};
  for (const key of keys as string[]) {
    if (array && key === "length") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) invalid(`${path}.${key}`);
    const expectedDescriptor = compare ? Object.getOwnPropertyDescriptor(expected as object, key) : undefined;
    if (compare && (!expectedDescriptor || !("value" in expectedDescriptor))) invalid(`${path}.${key}`);
    const child = clone(descriptor.value, `${path}.${key}`, ancestors, compare, expectedDescriptor?.value);
    if (child === undefined) {
      if (array) invalid(`${path}.${key}`);
      continue;
    }
    Object.defineProperty(result, key, { value: child, enumerable: true, writable: true, configurable: true });
  }
  ancestors.delete(value);
  return result;
}

/**
 * 元入力を厳密に検証して準備結果と照合し、正規化処理が生成した未定義項目だけを省略します。
 * 正規化前の入力も別に保持するため、正規化で除かれる項目を追跡できます。
 * 準備前の元入力をそのまま渡し、レポートには戻り値全体、変更適用には plan を使用します。
 */
export function serializePreparedProjectPlan(prepared: PreparedPlan, original: unknown): {
  plan: JsonValue;
  before: JsonValue;
  migrated: boolean;
} {
  if (!prepared || typeof prepared !== "object" || Array.isArray(prepared)
    || Object.getPrototypeOf(prepared) !== Object.prototype) invalid("準備結果");
  const keys = Reflect.ownKeys(prepared);
  if (keys.length !== 3 || !["plan", "before", "migrated"].every((key) => keys.includes(key))) invalid("準備結果");
  const descriptors = Object.getOwnPropertyDescriptors(prepared);
  for (const key of ["plan", "before", "migrated"]) {
    if (!descriptors[key]?.enumerable || !("value" in descriptors[key])) invalid(`準備結果.${key}`);
  }
  const source = clone(original, "元入力", new Set(), false) as JsonValue;
  const before = clone(descriptors.before.value, "準備結果.before", new Set(), true, source) as JsonValue;
  const rebuilt = prepareProjectPlan(before);
  if (descriptors.migrated.value !== rebuilt.migrated) invalid("準備結果.migrated");
  const plan = clone(descriptors.plan.value, "準備結果.plan", new Set(), true, rebuilt.plan) as JsonValue;
  return { plan, before, migrated: rebuilt.migrated };
}
