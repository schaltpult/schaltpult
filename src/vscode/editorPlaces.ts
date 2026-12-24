// How places in the editor are named to the agent. No `vscode` import: pure.

import * as path from "node:path";

/** Below the chat's directory a relative path, else the whole one. */
export function pathForAgent(directory: string, fsPath: string, paths: path.PlatformPath = path): string {
  const relative = paths.relative(directory, fsPath);
  const inside = relative !== "" && relative.split(/[\\/]/)[0] !== ".." && !paths.isAbsolute(relative);
  return (inside ? relative : relative === "" ? "." : fsPath).replace(/\\/g, "/");
}

type Range = { readonly start: { readonly line: number }; readonly end: { readonly line: number; readonly character: number } };

/** Counted from 1. A selection that ends before the first character of a line does not hold that line. */
export function linesOf({ start, end }: Range): { first: number; last: number } {
  const last = end.character === 0 && end.line > start.line ? end.line - 1 : end.line;
  return { first: start.line + 1, last: last + 1 };
}
