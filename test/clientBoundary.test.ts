// src/client/ is shared by the browser app and the terminal client: it and
// everything it imports stay free of DOM, Node, vscode and terminal code.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = join(__dirname, "..", "..");
const CLIENT = join(ROOT, "src", "client");
const HOST_DIRECTORIES = ["webapp", "webview", "vscode", "server", "tui", "host", "chat", "connection", "application"];

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** Runtime imports only: `import type` never reaches a bundle. */
function imports(file: string, includeTypes: boolean): string[] {
  const text = withoutComments(readFileSync(file, "utf8"));
  return [...text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(type\s+)?(?:[^;"]*?\sfrom\s+)?"([^"]+)"/g)]
    .filter(match => includeTypes || match[1] === undefined)
    .map(match => match[2]!);
}

function resolveImport(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const file = resolve(dirname(from), specifier).replace(/\.js$/, ".ts");
  assert.ok(existsSync(file), `${relative(ROOT, from)} imports a missing file: ${specifier}`);
  return file;
}

const files = (readdirSync(CLIENT, { recursive: true }) as string[]).filter(name => name.endsWith(".ts")).map(name => join(CLIENT, name));

describe("shared client core boundary", () => {
  it("imports no host directory, not even for types", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const specifier of imports(file, true)) {
        const target = resolveImport(file, specifier);
        const directory = target === undefined ? undefined : relative(join(ROOT, "src"), target).split(/[\\/]/)[0];
        if (directory !== undefined && HOST_DIRECTORIES.includes(directory)) offenders.push(`${relative(ROOT, file)} -> ${specifier}`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("reaches no package or Node builtin through its runtime imports", () => {
    const seen = new Set<string>();
    const packages: string[] = [];
    const queue = [...files];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of imports(file, false)) {
        const target = resolveImport(file, specifier);
        if (target === undefined) packages.push(`${relative(ROOT, file)} -> ${specifier}`);
        else queue.push(target);
      }
    }
    assert.ok(files.length > 10);
    assert.deepEqual(packages, []);
  });

  it("names no browser global", () => {
    const BROWSER = /\b(?:document|window|location|history|navigator|localStorage)\s*[.[]|\b(?:HTML\w*Element|requestAnimationFrame|XMLHttpRequest)\b|\bnew WebSocket\b|\bWebSocket\.|\bfetch\(/;
    const offenders = files.flatMap(file => withoutComments(readFileSync(file, "utf8")).split("\n")
      .filter(line => BROWSER.test(line)).map(line => `${relative(ROOT, file)}: ${line.trim()}`));
    assert.deepEqual(offenders, []);
  });
});
