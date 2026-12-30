// Shared TypeScript AST source-scan helpers for the architecture guard suites:
// one file walker (`.d.ts` excluded), one reusable parser, traversal and paths.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { API } from "typescript/sync";
import { ScriptKind, SyntaxKind } from "typescript/ast";
import type { Node, SourceFile } from "typescript/ast";
import {
  isCallExpression,
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isPropertyAccessExpression,
  isStringLiteral,
  isVariableDeclaration,
} from "typescript/ast/is";

export const PROJECT_ROOT = join(__dirname, "..", "..", "..");

/** Every `.ts` source under `dir`, excluding declaration files. */
export function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

let api: API | undefined;

export function parser(): API {
  api ??= new API({ cwd: PROJECT_ROOT });
  return api;
}

export function disposeSourceParser(): void {
  api?.[Symbol.dispose]();
  api = undefined;
}

export function parseSource<T>(file: string, read: (source: SourceFile) => T, scriptKind: ScriptKind = ScriptKind.TS): T {
  const retained = parser().createSourceFile(file, readFileSync(file, "utf8"), { scriptKind });
  try {
    return read(retained.sourceFile);
  } finally {
    retained.dispose();
  }
}

export function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

export function findNodes(root: SourceFile, predicate: (node: Node) => boolean): Node[] {
  const found: Node[] = [];
  walk(root, (node) => {
    if (predicate(node)) found.push(node);
  });
  return found;
}

export const relativeToRoot = (file: string): string => relative(PROJECT_ROOT, file).split("\\").join("/");

/** Every module specifier the file imports or requires, statically or dynamically. */
export function moduleSpecifiers(file: string): string[] {
  return parseSource(file, (source) => {
    const out: string[] = [];
    walk(source, (node) => {
      if (isImportDeclaration(node) && isStringLiteral(node.moduleSpecifier)) {
        out.push(node.moduleSpecifier.text);
      } else if (isExportDeclaration(node) && node.moduleSpecifier !== undefined && isStringLiteral(node.moduleSpecifier)) {
        out.push(node.moduleSpecifier.text);
      } else if (isCallExpression(node) && node.arguments.length > 0) {
        const callee = node.expression;
        const isDynamicImport = callee.kind === SyntaxKind.ImportKeyword;
        const isRequire = isIdentifier(callee) && callee.text === "require";
        const [first] = node.arguments;
        if ((isDynamicImport || isRequire) && first !== undefined && isStringLiteral(first)) out.push(first.text);
      }
    });
    return out;
  });
}

/** Every `const NAME = "literal"` binding in the file (declaration order). */
export function stringConstants(file: string): Array<{ name: string; value: string }> {
  return parseSource(file, (source) => {
    const out: Array<{ name: string; value: string }> = [];
    walk(source, (node) => {
      if (
        isVariableDeclaration(node)
        && isIdentifier(node.name)
        && node.initializer !== undefined
        && isStringLiteral(node.initializer)
      ) {
        out.push({ name: node.name.text, value: node.initializer.text });
      }
    });
    return out;
  });
}

export type CallSite = { line: number; callee: string; args: string[] };

/** Every call to `calleeName` (`foo(...)` or `object.foo(...)`), with its line
 *  and argument source text; formatting-insensitive. */
export function callSites(file: string, calleeName: string): CallSite[] {
  return parseSource(file, (source) => {
    const out: CallSite[] = [];
    walk(source, (node) => {
      if (!isCallExpression(node)) return;
      const callee = node.expression;
      const calledName = isIdentifier(callee)
        ? callee.text
        : isPropertyAccessExpression(callee) && isIdentifier(callee.name)
          ? callee.name.text
          : undefined;
      if (calledName !== calleeName) return;
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      out.push({ line, callee: callee.getText(source), args: node.arguments.map((arg) => arg.getText(source)) });
    });
    return out;
  });
}

/** Matches (`line:name`) for every identifier in the file's AST whose text is
 *  in `names`; comments and strings never match. */
export function namedIdentifiers(file: string, names: readonly string[]): string[] {
  const wanted = new Set(names);
  return parseSource(file, (source) => {
    const out: string[] = [];
    walk(source, (node) => {
      if (!isIdentifier(node) || !wanted.has(node.text)) return;
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      out.push(`${line}:${node.text}`);
    });
    return out;
  });
}
