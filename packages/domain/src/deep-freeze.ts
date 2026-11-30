/**
 * Freezes a value and everything it holds. Rule packs, the uncertainty register and the rule
 * catalogues are process-global and shared by every tenant of a warm Lambda, so nothing may change
 * them at run time.
 */
export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze((value as Record<PropertyKey, unknown>)[key], seen);
  return Object.freeze(value);
}
