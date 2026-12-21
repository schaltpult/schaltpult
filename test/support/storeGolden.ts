// Byte snapshots for the six JSON document stores. A fixture maps a step name
// to the normalized file text the store wrote at that point. Normalization is
// limited to the volatile fields named in docs/REFACTORING-5C-DESIGN.md §6.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const DIR = path.resolve(__dirname, "..", "..", "..", "test", "fixtures", "storeGolden");

/** Compare (or, with ACP_UPDATE_STORE_GOLDEN=1, rewrite) one store's fixture. */
export async function checkStoreGolden(name: string, steps: Record<string, string>): Promise<void> {
  const file = path.join(DIR, `${name}.json`);
  if (process.env.ACP_UPDATE_STORE_GOLDEN === "1") {
    await writeFile(file, `${JSON.stringify(steps, null, 2)}\n`, "utf8");
    return;
  }
  const expected = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
  assert.deepEqual(Object.keys(expected), Object.keys(steps), `${name}: golden step names changed`);
  for (const step of Object.keys(expected)) {
    assert.equal(steps[step], expected[step], `${name}: bytes changed at step "${step}"`);
  }
}

/** Literal replace-all (the needle is a path, never a pattern). */
export function replaceLiteral(text: string, needle: string, replacement: string): string {
  return text.split(needle).join(replacement);
}

export function normalizeIsoField(text: string, field: string): string {
  return text.replace(new RegExp(`"${field}": "[^"]*"`, "g"), `"${field}": "<iso>"`);
}

export function normalizeMsField(text: string, field: string): string {
  return text.replace(new RegExp(`"${field}": \\d+`, "g"), `"${field}": "<ms>"`);
}
