// The single own-key defensive policy for user-keyed
// dictionaries. Agent names / category / currency strings are user- or
// agent-controlled, so every Record<string, T> lookup must be own-property
// only, and writes must store "__proto__" as an own data key instead of
// mutating the prototype chain. Pure module: no vscode, no DOM.

/** True only when `key` is an own enumerable property of `record`. */
export function hasOwnKey(record: object | null | undefined, key: string): boolean {
  return record !== null && record !== undefined && Object.hasOwn(record, key);
}

/** Own-property lookup: inherited entries (constructor/toString/__proto__)
 * read as undefined. */
export function getOwnValue<T>(
  record: Record<string, T> | null | undefined,
  key: string,
): T | undefined {
  return hasOwnKey(record, key) ? (record as Record<string, T>)[key] : undefined;
}

/** Mutating own-key set: "__proto__" becomes an own enumerable data property
 * (Object.defineProperty bypasses the Object.prototype accessor) instead of
 * reassigning the record's prototype. */
export function setOwnValue<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** Copy own enumerable entries onto a plain object (spread already copies an
 * own "__proto__" data property as an own key — never the accessor). */
export function cloneDictionary<T>(record: Record<string, T>): Record<string, T> {
  return { ...record };
}

/** Own-key-safe shallow clone: `__proto__` stays an own data property, never
 * a prototype assignment. */
export function cloneOwnKeys<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record)) {
    Object.defineProperty(out, key, { value: record[key], enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Defensive versioned-read helper: builds a fresh record from the OWN
 * entries of `raw`, keeping only values passing `isValid`. Inherited-looking
 * keys of a malformed source object cannot leak in; own prototype-named
 * keys survive as data. */
export function readValidatedDictionary<T>(
  raw: unknown,
  isValid: (v: unknown) => v is T,
): Record<string, T> {
  const out: Record<string, T> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [name, value] of Object.entries(raw)) {
    if (isValid(value)) setOwnValue(out, name, value);
  }
  return out;
}
