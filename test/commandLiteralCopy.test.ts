// No surface writes a catalog string itself. Parses src/ with the TypeScript
// compiler so comments, types and import paths do not count; generic one-word
// strings that legitimately occur with another meaning are listed with a reason
// and each entry must stay needed.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isCallExpression, isExportDeclaration, isIdentifier, isImportDeclaration, isImportEqualsDeclaration, isNoSubstitutionTemplateLiteral, isStringLiteral, isTemplateExpression, isTemplateHead, isTypeNode } from "typescript/ast/is";
import type { Node, SourceFile } from "typescript/ast";
import { ScriptKind, SyntaxKind } from "typescript/ast";
import { COMMAND_COPY, SHARED_TERMS } from "../src/presentation/commandCopy.js";
import { PROJECT_ROOT, disposeSourceParser, parseSource, parser, relativeToRoot, sourceFiles } from "./support/sourceScan.js";

after(disposeSourceParser);

const SRC = join(PROJECT_ROOT, "src");
const CATALOG_FILE = "src/presentation/commandCopy.ts";
const SCRIPT_DIRS = ["scripts/screenshots", "scripts/tutorials", "scripts/videos"].map(dir => join(PROJECT_ROOT, dir));
const SCRIPT_EXTENSIONS = [".ts", ".mts", ".mjs"];
const SAMPLE = { title: "Chat A", key: "Ctrl+F", count: 2, agent: "Agent", subject: "reasoning", files: 2, added: 3, removed: 4, queued: 2, next: 1, target: "Project A", label: "Background task", query: "retry", name: "Agent", chatsKey: "F9", newChatKey: "F4" };

type LiteralException = { readonly file: string; readonly text: string; readonly reason: string };

/** Generic words that also have another meaning in the file named. */
const EXCEPTIONS: readonly LiteralException[] = [
  { file: "src/host/historyCommands.ts", text: "Cancel", reason: "generic cancel label of the Forget session dialog" },
  { file: "src/presentation/agentManagement.ts", text: "Cancel", reason: "generic cancel button of the agent-definition form" },
  { file: "src/presentation/failedWorkCopy.ts", text: "Cancel", reason: "failed-work conflict choice, shared copy kept beside its code" },
  { file: "src/presentation/findInChat.ts", text: "Close", reason: "closes the find bar" },
  { file: "src/presentation/permissionRulesView.ts", text: "Remove", reason: "removes a permission rule" },
  { file: "src/presentation/reviewNotes.ts", text: "Cancel", reason: "cancels editing a review note" },
  { file: "src/presentation/savedPromptsView.ts", text: "Remove", reason: "removes a saved prompt" },
  { file: "src/presentation/sendLater.ts", text: "Cancel", reason: "cancels the send-later form" },
  { file: "src/tui/agentDefinitions.ts", text: "Close", reason: "closes an agent-definition dialog" },
  { file: "src/tui/agentDefinitions.ts", text: "Discard", reason: "discards the agent-definition draft" },
  { file: "src/tui/app.ts", text: "Close", reason: "closes the agent-output overlay" },
  { file: "src/tui/browserPage.ts", text: "Close", reason: "closes the browser-link dialog" },
  { file: "src/tui/chatMenu.ts", text: "Cancel", reason: "cancels a reset or message dialog" },
  { file: "src/tui/chatMenu.ts", text: "Close", reason: "closes message-center and unsent-text dialogs" },
  { file: "src/tui/chatMenu.ts", text: "Dismiss", reason: "dismisses a message-center message" },
  { file: "src/tui/keysPage.ts", text: "Cancel", reason: "cancels changing a key" },
  { file: "src/tui/prompts.ts", text: "Cancel", reason: "declines or cancels an agent question" },
  { file: "src/tui/projectForget.ts", text: "Cancel", reason: "closes the forget-project question without forgetting" },
  { file: "src/tui/questions.ts", text: "Cancel", reason: "cancels a text question" },
  { file: "src/tui/queuePages.ts", text: "Cancel", reason: "cancels editing a scheduled message" },
  { file: "src/tui/queuePages.ts", text: "Close", reason: "closes a scheduled-message problem dialog" },
  { file: "src/webapp/confirmDialog.ts", text: "Cancel", reason: "answers no to a confirmation dialog" },
  { file: "src/webapp/features/configurationView.ts", text: "Cancel", reason: "cancels an agent removal" },
  { file: "src/webapp/features/configurationView.ts", text: "Dismiss", reason: "dismisses a rejected removal notice" },
  { file: "src/webapp/features/configurationView.ts", text: "Remove", reason: "removes an environment row from the form" },
  { file: "src/webapp/features/launcherFeature.ts", text: "Cancel", reason: "closes the new-chat launcher" },
  { file: "src/webapp/features/resetFeature.ts", text: "Cancel", reason: "cancels the reset dialog" },
  { file: "src/webapp/shellRegions.ts", text: "Close", reason: "closes the shell drawer" },
  { file: "src/webapp/shortcutsDialog.ts", text: "Close", reason: "closes the keyboard shortcuts dialog" },
  { file: "src/webview/argumentList.ts", text: "Remove", reason: "removes one argument row" },
  { file: "src/webview/composer.ts", text: "Stop", reason: "internal action-state key; the visible label comes from turn.stop.short" },
  { file: "src/server/savedPromptsStore.ts", text: "saved prompts", reason: "storage-document label in a read error, not the command name" },
  { file: "src/webview/stateWord.ts", text: "needs input", reason: "state word from the wire, not visible copy" },
  { file: "src/webview/interactionFormCards.ts", text: "Cancel", reason: "cancels an agent elicitation question" },
  { file: "src/webview/optionsView.ts", text: "Close", reason: "closes the session options panel" },
];

/** Markdown bullets of the demo agent's answer, not UI labels. */
const FOLD_SIGN_EXCEPTIONS: readonly LiteralException[] = [
  { file: "scripts/screenshots/demoAgent.ts", text: "- **Exponential backoff** starting at 250 ms, capped at 30 seconds", reason: "Markdown bullet in the demo agent's answer content" },
  { file: "scripts/screenshots/demoAgent.ts", text: "- **Full jitter** so parallel clients do not stampede", reason: "Markdown bullet in the demo agent's answer content" },
  { file: "scripts/screenshots/demoAgent.ts", text: "- **Five attempts** per request before the failure surfaces", reason: "Markdown bullet in the demo agent's answer content" },
  { file: "scripts/screenshots/demoAgent.ts", text: "- **Retry-After** honoured when the server sends it", reason: "Markdown bullet in the demo agent's answer content" },
  { file: "scripts/screenshots/demoAgent.ts", text: "- **Abort signal** passed through, so a cancelled request stops retrying", reason: "Markdown bullet in the demo agent's answer content" },
];

function scriptFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...scriptFiles(full));
    else if (SCRIPT_EXTENSIONS.some(extension => entry.name.endsWith(extension)) && !/\.d\.(ts|mts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const SCRIPT_FILES = SCRIPT_DIRS.flatMap(scriptFiles);
const scriptKind = (file: string): ScriptKind => file.endsWith(".mjs") ? ScriptKind.JS : ScriptKind.TS;

// --- Catalog matcher -------------------------------------------------------
// Catalog functions are compared by shape: the function is called with marker
// values for every parameter it reads (numeric parameters across their count
// branches), each marker occurrence becomes a placeholder, and the fixed parts
// are compared with the fixed parts of a source template literal.

type CatalogPatterns = {
  readonly strings: ReadonlySet<string>;
  readonly templates: readonly (readonly string[])[];
};

const NUMERIC_PARAMS = new Set(["count", "files", "added", "removed", "queued", "next"]);
const STRING_MARKER_START = "\uE000";
const STRING_MARKER_END = "\uE001";
const TEMPLATE_MARKER = "\uE002";
/** `mode` is a wire value, not copy. */
const NON_COPY_KEYS = new Set(["mode"]);

function parameterNames(fn: Function): string[] {
  const source = Function.prototype.toString.call(fn).trim();
  const match = source.match(/^(?:async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/)
    ?? source.match(/^(?:async\s+)?function[^(]*\(([^)]*)\)/);
  const raw = (match?.[1] ?? match?.[2] ?? "").trim();
  if (raw === "") return [];
  return raw.replace(/^\{/, "").replace(/\}$/, "").split(",")
    .map(part => part.split(/[:=]/)[0]!.trim())
    .filter(name => name.length > 0);
}

function product<T>(lists: readonly (readonly T[])[]): T[][] {
  return lists.reduce<T[][]>((rows, list) => rows.flatMap(row => list.map(value => [...row, value])), [[]]);
}

function functionOutputs(fn: Function): Array<{ output: string; markers: readonly string[] }> {
  const names = parameterNames(fn);
  if (names.length === 0) {
    const output = (fn as () => unknown)();
    return typeof output === "string" ? [{ output, markers: [] }] : [];
  }
  const variants: (readonly (string | number)[])[] = names.map(name => NUMERIC_PARAMS.has(name)
    ? [0, 1, 2]
    : [`${STRING_MARKER_START}${name}${STRING_MARKER_END}`]);
  const outputs: Array<{ output: string; markers: readonly string[] }> = [];
  for (const values of product<string | number>(variants)) {
    const arg = Object.fromEntries(names.map((name, index) => [name, values[index]]));
    const output = (fn as (params: unknown) => unknown)(arg);
    if (typeof output === "string" && output.length > 0) {
      outputs.push({ output, markers: values.map(String) });
    } else if (typeof output === "object" && output !== null) {
      for (const value of Object.values(output)) {
        if (typeof value === "string" && value.length > 0) outputs.push({ output: value, markers: values.map(String) });
      }
    }
  }
  return outputs;
}

function shapeOf(output: string, markers: readonly string[]): string[] {
  let replaced = output;
  for (const marker of [...new Set(markers)].sort((a, b) => b.length - a.length)) {
    replaced = replaced.split(marker).join(TEMPLATE_MARKER);
  }
  return replaced.split(TEMPLATE_MARKER);
}

function collectCatalog(
  value: unknown,
  strings: Set<string>,
  templates: Set<string>,
  key?: string,
): void {
  if (typeof value === "function") {
    for (const { output, markers } of functionOutputs(value)) {
      strings.add(output);
      const shape = shapeOf(output, markers);
      if (shape.length > 1) templates.add(JSON.stringify(shape));
    }
    return;
  }
  if (typeof value === "string") { strings.add(value); return; }
  if (Array.isArray(value)) { value.forEach(item => collectCatalog(item, strings, templates)); return; }
  if (value !== null && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) {
      if (!NON_COPY_KEYS.has(childKey)) collectCatalog(child, strings, templates, childKey);
    }
  }
}

const catalogPatterns = (): CatalogPatterns => {
  const strings = new Set<string>();
  const templates = new Set<string>();
  collectCatalog(SHARED_TERMS, strings, templates);
  collectCatalog(COMMAND_COPY, strings, templates);
  return { strings, templates: [...templates].map(json => JSON.parse(json) as string[]) };
};

const stripEllipsis = (text: string): string => text.endsWith("…") ? text.slice(0, -1) : text;
const isMultiWord = (text: string): boolean => stripEllipsis(text).trim().split(/\s+/).length > 1;

function matchesCatalog(catalog: CatalogPatterns, text: string): boolean {
  const stripped = stripEllipsis(text);
  if (catalog.strings.has(text) || catalog.strings.has(stripped)) return true;
  if (!isMultiWord(stripped)) return false;
  const lower = stripped.toLowerCase();
  for (const candidate of catalog.strings) {
    if (isMultiWord(candidate) && stripEllipsis(candidate).toLowerCase() === lower) return true;
  }
  return false;
}

function shapesEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

function matchesTemplate(catalog: CatalogPatterns, quasis: readonly string[]): boolean {
  const fixed = quasis.join("");
  const lower = quasis.map(part => part.toLowerCase());
  const caseInsensitive = isMultiWord(fixed);
  for (const shape of catalog.templates) {
    if (shapesEqual(quasis, shape)) return true;
    if (caseInsensitive && shapesEqual(lower, shape.map(part => part.toLowerCase()))) return true;
  }
  return false;
}

function templateQuasis(node: Node): readonly string[] | undefined {
  if (!isTemplateExpression(node)) return undefined;
  const template = node as unknown as {
    readonly head: { readonly text: string };
    readonly templateSpans: readonly { readonly literal: { readonly text: string } }[];
  };
  return [template.head.text, ...template.templateSpans.map(span => span.literal.text)];
}

type LiteralMatch = { readonly file: string; readonly text: string; readonly line: number };

function literalCopies(source: SourceFile, file: string, catalog: CatalogPatterns): LiteralMatch[] {
  const out: LiteralMatch[] = [];
  const push = (text: string, node: Node): void => {
    out.push({ file, text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
  };
  const visit = (node: Node, parent: Node | undefined): void => {
    if (isTypeNode(node) || isImportDeclaration(node) || isExportDeclaration(node) || isImportEqualsDeclaration(node)) return;
    if ((isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) && !isModulePath(node, parent)) {
      if (matchesCatalog(catalog, node.text)) push(node.text, node);
    } else {
      const quasis = templateQuasis(node);
      if (quasis !== undefined && matchesTemplate(catalog, quasis)) {
        push(node.getText(source), node);
      }
    }
    node.forEachChild(child => visit(child, node));
  };
  visit(source, undefined);
  return out;
}

const CATALOG_PATTERNS = catalogPatterns();

function isModulePath(node: Node, parent: Node | undefined): boolean {
  if (parent === undefined || !isCallExpression(parent) || parent.arguments[0] !== node) return false;
  const callee = parent.expression;
  return (isIdentifier(callee) && callee.text === "require") || callee.kind === SyntaxKind.ImportKeyword;
}

function scanSnippet(text: string): LiteralMatch[] {
  const retained = parser().createSourceFile("snippet.ts", text, { scriptKind: ScriptKind.TS });
  try {
    return literalCopies(retained.sourceFile, "snippet.ts", CATALOG_PATTERNS);
  } finally {
    retained.dispose();
  }
}

function rawStringLiterals(source: SourceFile): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  const visit = (node: Node, parent: Node | undefined): void => {
    if (isTypeNode(node) || isImportDeclaration(node) || isExportDeclaration(node) || isImportEqualsDeclaration(node)) return;
    if ((isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) && !isModulePath(node, parent)) {
      out.push({ text: node.text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
    node.forEachChild(child => visit(child, node));
  };
  visit(source, undefined);
  return out;
}

describe("command copy matcher self-tests", () => {
  const texts = (snippet: string): string[] => scanSnippet(snippet).map(match => match.text);

  it("finds exact, ellipsis, template and different-capitalisation copies", () => {
    assert.deepEqual(texts('const a = "New chat";'), ["New chat"]);
    assert.deepEqual(texts('const a = "New chat…";'), ["New chat…"]);
    assert.equal(texts('const a = `New chat in ${name}`;').length, 1);
    assert.equal(texts('const a = `${count} queued`;').length, 1);
    assert.deepEqual(texts('const a = "NEW CHAT";'), ["NEW CHAT"]);
    assert.deepEqual(texts('const a = "new chat";'), ["new chat"]);
  });

  it("rejects near misses and single-word case changes", () => {
    assert.deepEqual(texts('const a = "New chats";'), []);
    assert.deepEqual(texts('const a = "New chat!";'), []);
    assert.deepEqual(texts('const a = "off";'), []);
    assert.deepEqual(texts('const a = "OFF";'), []);
    assert.deepEqual(texts('const a = `New chat ${name}`;'), []);
    assert.deepEqual(texts('const a = `New chat in ${a} and ${b}`;'), []);
    assert.deepEqual(texts('const a = `${count} chat match`;'), []);
  });
});

describe("command copy literal scan", () => {
  it("has no literal copy of a catalog string in src/ or the generators outside the catalog", () => {
    const matches: LiteralMatch[] = [];
    const files = [...sourceFiles(SRC), ...SCRIPT_FILES];
    for (const file of files) {
      const relative = relativeToRoot(file);
      if (relative === CATALOG_FILE) continue;
      const source = readFileSync(file, "utf8");
      if (source.trim() === "") continue;
      parseSource(file, (parsed) => {
        matches.push(...literalCopies(parsed, relative, CATALOG_PATTERNS));
      }, scriptKind(file));
    }
    const allowed = new Set(EXCEPTIONS.map(entry => `${entry.file}#${entry.text}`));
    const found = new Set(matches.map(match => `${match.file}#${match.text}`));
    const stale = EXCEPTIONS.filter(entry => !found.has(`${entry.file}#${entry.text}`)).map(entry => `${entry.file}: "${entry.text}"`);
    const offenders = matches.filter(match => !allowed.has(`${match.file}#${match.text}`)).map(match => `${match.file}:${match.line} "${match.text}"`);
    assert.deepEqual(stale, [], "stale literal-copy exceptions: remove them");
    assert.deepEqual(offenders, [], "read these catalog strings from src/presentation/commandCopy.ts");
  });

  it("rejects the old fold signs as a prefix of a label in the generators", () => {
    const matches: { file: string; text: string; line: number }[] = [];
    for (const file of SCRIPT_FILES) {
      const relative = relativeToRoot(file);
      parseSource(file, (parsed) => {
        for (const { text, line } of rawStringLiterals(parsed)) {
          if (/^[+-] /.test(text)) matches.push({ file: relative, text, line });
        }
        const visit = (node: Node): void => {
          if (isTemplateHead(node) && /^[+-] /.test(node.text)) {
            matches.push({ file: relative, text: node.text, line: parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1 });
          }
          node.forEachChild(visit);
        };
        visit(parsed);
      }, scriptKind(file));
    }
    const allowed = new Set(FOLD_SIGN_EXCEPTIONS.map(entry => `${entry.file}#${entry.text}`));
    const found = new Set(matches.map(match => `${match.file}#${match.text}`));
    const stale = FOLD_SIGN_EXCEPTIONS.filter(entry => !found.has(`${entry.file}#${entry.text}`)).map(entry => `${entry.file}: "${entry.text}"`);
    const offenders = matches.filter(match => !allowed.has(`${match.file}#${match.text}`)).map(match => `${match.file}:${match.line} "${match.text}"`);
    assert.deepEqual(stale, [], "stale fold-sign exceptions: remove them");
    assert.deepEqual(offenders, [], "old fold signs + or - are not labels; use foldSign");
  });
});
