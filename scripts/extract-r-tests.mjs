#!/usr/bin/env node
// Split R-bucket tests out of mixed test files so `test-tiers.mjs archive`
// can move them to removed/. archive only moves files whose every test is in
// the bucket; this script makes a mixed file pure by copying its R tests into
// <file>.r.test.ts — same imports, same describe shells and hooks — and
// deleting them from the original.
//
// Extraction is static: a file is split only when every describe/it title is
// a string literal (or a substitution-free template) and those titles
// reproduce the manifest titles exactly. Tests declared anywhere else (loops,
// helper functions, .forEach, chained calls) are not seen; the file then
// fails the manifest comparison and the report names the first such
// construct. Files with computed titles are reported the same way.
//
// After the split, each half drops the declarations the split left unused
// (imports, functions, types, and consts with side-effect-free initialisers)
// if the original file used them. Declarations that were already unused stay.
//
// Usage:
//   node scripts/extract-r-tests.mjs                        # dry run: report only
//   node scripts/extract-r-tests.mjs --apply                # split, seed manifest, re-run manifest
//   node scripts/extract-r-tests.mjs --apply test/foo.test.ts   # restrict to these files
// Options: --root <dir>, --suffix <name> (output <base>.<name>.test.ts; default r)
//
// --apply regenerates the manifest and then checks it: every untouched
// classification must survive unchanged and the extracted files must hold
// exactly the moved titles as R. Any failure reverts every change. The
// manifest must be current before the run (npm run test:manifest:check).
//
// After --apply, review the extracted files, then:
//   node scripts/test-tiers.mjs archive --bucket R            # dry run
//   node scripts/test-tiers.mjs archive --bucket R --apply
//
// The extracted copy re-runs the file's lifecycle hooks, and until archive
// runs both halves are live. The report lists every hook the copy keeps:
// check each for shared resources (fixed ports, fixed output paths).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/sync";
import { ScriptKind, ScriptTarget, SyntaxKind } from "typescript/ast";
import {
  isArrayLiteralExpression,
  isArrowFunction,
  isAsExpression,
  isBigIntLiteral,
  isBlock,
  isCallExpression,
  isClassDeclaration,
  isClassStaticBlockDeclaration,
  isComputedPropertyName,
  isDecorator,
  isEnumDeclaration,
  isExpressionStatement,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isNamedImports,
  isNamespaceImport,
  isNonNullExpression,
  isNoSubstitutionTemplateLiteral,
  isNumericLiteral,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isRegularExpressionLiteral,
  isSatisfiesExpression,
  isSetAccessorDeclaration,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteral,
  isTemplateExpression,
  isTypeAliasDeclaration,
  isTypeAssertion,
  isVariableStatement,
} from "typescript/ast/is";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUCKET = "R";
const MANIFEST_FILE = "test/test-tiers.json";
const SUITE_NAMES = new Set(["describe", "context", "suite"]);
const TEST_NAMES = new Set(["it", "specify", "test"]);
const HOOK_NAMES = new Set(["before", "after", "beforeEach", "afterEach", "beforeAll", "afterAll"]);
const TEST_FILE_RE = /^test\/.+\.(test|spec)\.ts$/;
const MAX_LISTED = 20;

function parseArgs(argv) {
  const opts = { apply: false, root: null, suffix: "r", files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--root") opts.root = path.resolve(argv[++i]);
    else if (a === "--suffix") opts.suffix = argv[++i];
    else if (a.startsWith("--")) throw new Error(`unknown option: ${a}`);
    else opts.files.push(a);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(opts.suffix)) throw new Error(`invalid --suffix: ${opts.suffix}`);
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const ROOT = opts.root ?? path.resolve(HERE, "..");
const repoPath = (...p) => path.join(ROOT, ...p);

// A file argument may be relative to the working directory, absolute, or
// relative to the repo root (when the working directory is elsewhere).
function toRepoFile(arg) {
  const abs = path.resolve(arg);
  const rel = path.relative(ROOT, abs);
  const inside = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
  const file = inside && existsSync(abs) ? rel : path.normalize(arg);
  return file.split(path.sep).join("/");
}

let api;
const retained = [];

function getApi() {
  api ??= new API({ cwd: ROOT });
  return api;
}

function closeApi() {
  for (const file of retained.splice(0)) file.dispose();
  api?.[Symbol.dispose]();
  api = undefined;
}

const parse = (file, text) => {
  const retainedFile = getApi().createSourceFile(file, text, { scriptKind: ScriptKind.TS });
  retained.push(retainedFile);
  return retainedFile.sourceFile;
};

const truncate = (s, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const lineOf = (sf, node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
const titleOf = (node) => node.titlePath.join(" > ");

function calleeNames(callee) {
  const names = [];
  let expr = callee;
  while (isPropertyAccessExpression(expr)) {
    names.unshift(expr.name.text);
    expr = expr.expression;
  }
  if (!isIdentifier(expr)) return null;
  names.unshift(expr.text);
  return names;
}

function staticTitle(node) {
  if (!node) return null;
  if (isStringLiteral(node) || isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

const isFunctionLike = (node) => !!node && (isArrowFunction(node) || isFunctionExpression(node));

// One call. "suite"/"test" = a declaration with a static title, "dynamic" = a
// declaration whose title is computed (aborts the file), "hook" = a lifecycle
// hook, "helper" = anything else (test.use, expect, ...).
function classifyCall(call) {
  const names = calleeNames(call.expression);
  if (!names) return { kind: "helper" };
  if (names.some((n) => HOOK_NAMES.has(n))) return { kind: "hook", name: names.join(".") };
  const kind = names.some((n) => SUITE_NAMES.has(n)) ? "suite" : names.some((n) => TEST_NAMES.has(n)) ? "test" : null;
  if (!kind) return { kind: "helper" };
  const args = call.arguments;
  if (args.length === 0) return { kind: "helper" };
  const title = staticTitle(args[0]);
  const fn = args[args.length - 1];
  const isFn = isFunctionLike(fn);
  if (title !== null && (args.length === 1 || isFn)) return { kind, title, fn: isFn ? fn : null };
  if (title === null && (isFn || (args.length === 1 && isTemplateExpression(args[0])))) return { kind: "dynamic" };
  return { kind: "helper" };
}

// The first suite/test call anywhere inside `node`, or null.
function declarationInside(node) {
  let hit = null;
  const visit = (n) => {
    if (hit) return;
    if (isCallExpression(n) && ["suite", "test", "dynamic"].includes(classifyCall(n).kind)) {
      hit = n;
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return hit;
}

const STATEMENT_NAMES = {
  ForOfStatement: "for…of loop",
  ForInStatement: "for…in loop",
  ForStatement: "for loop",
  WhileStatement: "while loop",
  DoStatement: "do loop",
  IfStatement: "if block",
  TryStatement: "try block",
  SwitchStatement: "switch",
  Block: "block",
  VariableStatement: "variable initialiser",
};

function describeStatement(sf, stmt) {
  if (isExpressionStatement(stmt) && isCallExpression(stmt.expression)) {
    return `call ${truncate(stmt.expression.expression.getText(sf), 40)}(…)`;
  }
  if (isFunctionDeclaration(stmt)) return `function ${stmt.name?.text ?? "(anonymous)"}`;
  return STATEMENT_NAMES[SyntaxKind[stmt.kind]] ?? SyntaxKind[stmt.kind];
}

// Collects suites/tests into `parent`; only statements directly inside a
// describe body (or the file top level) count. A test declared anywhere else
// (loop, helper, chained call) is recorded in ctx.hidden, not counted.
function walkStatements(sf, statements, parentPath, parent, ctx) {
  ctx.scopes.push(statements);
  for (const stmt of statements) {
    const call = isExpressionStatement(stmt) && isCallExpression(stmt.expression) ? stmt.expression : null;
    const info = call ? classifyCall(call) : { kind: "other" };
    if (info.kind === "helper" || info.kind === "other") {
      const inner = declarationInside(stmt);
      if (inner) ctx.hidden.push(`line ${lineOf(sf, inner)} (inside ${describeStatement(sf, stmt)})`);
      continue;
    }
    if (info.kind === "hook") {
      ctx.hooks.push({ name: info.name, line: lineOf(sf, stmt) });
      continue;
    }
    if (info.kind === "dynamic") {
      ctx.problems.push(`computed title (line ${lineOf(sf, stmt)})`);
      continue;
    }
    const titlePath = [...parentPath, info.title].filter(Boolean);
    const node = { kind: info.kind, title: info.title, titlePath, stmt, children: [] };
    parent.children.push(node);
    if (info.kind !== "suite") continue;
    const body = info.fn?.body;
    if (!body || !isBlock(body)) {
      ctx.problems.push(`suite without a block body (line ${lineOf(sf, stmt)})`);
      continue;
    }
    walkStatements(sf, body.statements, titlePath, node, ctx);
  }
}

function collectLeaves(node, out) {
  if (node.kind === "test") {
    out.push(node);
    return;
  }
  for (const child of node.children) collectLeaves(child, out);
}

// Parses `text` into its static test tree.
function inspect(file, text) {
  const sf = parse(file, text);
  const root = { kind: "suite", title: "", titlePath: [], children: [] };
  const ctx = { problems: [], hooks: [], hidden: [], scopes: [] };
  walkStatements(sf, sf.statements, [], root, ctx);
  const leaves = [];
  collectLeaves(root, leaves);
  return { sf, root, leaves, ...ctx };
}

function sameMultiset(a, b) {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((t, i) => t === y[i]);
}

// The statement's text plus its leading comments. The first statement of the
// file keeps its leading trivia: that is where a file header lives.
function rangeOf(sf, stmt) {
  const start = stmt === sf.statements[0] ? stmt.getStart(sf) : stmt.getFullStart();
  return { start, end: stmt.getEnd(), text: "" };
}

// true = the whole node moves out of the original. A suite whose children all
// move goes with them; a suite with nothing to move stays untouched.
function markOriginal(sf, node, edits) {
  if (node.kind === "test") return node.bucket === BUCKET;
  if (node.children.length === 0) return false;
  const del = node.children.map((c) => markOriginal(sf, c, edits));
  if (del.every(Boolean)) return true;
  node.children.forEach((c, i) => {
    if (del[i]) edits.push(rangeOf(sf, c.stmt));
  });
  return false;
}

// true = the node is absent from the extracted copy. A suite with no R test
// below it is dropped; a mixed suite keeps its hooks and body statements.
function markExtracted(sf, node, edits) {
  if (node.kind === "test") return node.bucket !== BUCKET;
  if (node.children.length === 0) return true;
  const del = node.children.map((c) => markExtracted(sf, c, edits));
  if (del.every(Boolean)) return true;
  node.children.forEach((c, i) => {
    if (del[i]) edits.push(rangeOf(sf, c.stmt));
  });
  return false;
}

function applyEdits(text, edits) {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].start < sorted[i - 1].end) throw new Error("internal error: overlapping edits");
  }
  let out = text;
  for (let i = sorted.length - 1; i >= 0; i--) out = out.slice(0, sorted[i].start) + sorted[i].text + out.slice(sorted[i].end);
  return out;
}

// ---------- dead declarations ----------

// Occurrences of each identifier name. Name-based, not scope-aware: a
// shadowed or same-named property counts as a use, which only ever keeps a
// declaration that could have gone.
function identifierCounts(sf) {
  const counts = new Map();
  const visit = (n) => {
    if (isIdentifier(n)) counts.set(n.text, (counts.get(n.text) ?? 0) + 1);
    n.forEachChild(visit);
  };
  visit(sf);
  return counts;
}

// An initialiser whose evaluation has no side effect worth keeping.
function isPure(n) {
  if (!n) return true;
  if (isParenthesizedExpression(n) || isAsExpression(n) || isSatisfiesExpression(n) || isTypeAssertion(n) || isNonNullExpression(n)) {
    return isPure(n.expression);
  }
  if (isArrowFunction(n) || isFunctionExpression(n) || isIdentifier(n)) return true;
  if (isStringLiteral(n) || isNumericLiteral(n) || isBigIntLiteral(n) || isNoSubstitutionTemplateLiteral(n) || isRegularExpressionLiteral(n)) return true;
  if ([SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword, SyntaxKind.NullKeyword].includes(n.kind)) return true;
  if (isTemplateExpression(n)) return n.templateSpans.every((s) => isPure(s.expression));
  if (isPrefixUnaryExpression(n)) return isPure(n.operand);
  if (isPropertyAccessExpression(n)) return isPure(n.expression);
  if (isArrayLiteralExpression(n)) return n.elements.every((e) => !isSpreadElement(e) && isPure(e));
  if (isObjectLiteralExpression(n)) {
    return n.properties.every(
      (p) =>
        isShorthandPropertyAssignment(p) ||
        isMethodDeclaration(p) ||
        isGetAccessorDeclaration(p) ||
        isSetAccessorDeclaration(p) ||
        (isPropertyAssignment(p) && !isComputedPropertyName(p.name) && isPure(p.initializer)),
    );
  }
  return false;
}

const hasModifier = (node, kind) => (node.getModifiers() ?? []).some((m) => m.kind === kind);
const hasDecorators = (node) => (node.modifiers ?? []).some(isDecorator);

// The edit that drops the dead parts of `stmt`, or null. `dead(name)` says
// whether a declared name is unused now and was used before the split.
function deadEdit(sf, stmt, dead) {
  if (hasModifier(stmt, SyntaxKind.ExportKeyword) || hasModifier(stmt, SyntaxKind.DeclareKeyword)) return null;
  const drop = (names) => ({ ...rangeOf(sf, stmt), names });

  if (isImportDeclaration(stmt)) {
    const clause = stmt.importClause;
    if (!clause) return null; // side-effect import
    const bindings = clause.namedBindings;
    const parts = [];
    const names = [];
    const keep = (name, text) => {
      if (dead(name)) names.push(name);
      else parts.push(text);
    };
    if (clause.name) keep(clause.name.text, clause.name.text);
    if (bindings && isNamespaceImport(bindings)) keep(bindings.name.text, bindings.getText(sf));
    const named = [];
    if (bindings && isNamedImports(bindings)) {
      for (const el of bindings.elements) {
        if (dead(el.name.text)) names.push(el.name.text);
        else named.push(el.getText(sf));
      }
      if (named.length > 0) parts.push(`{ ${named.join(", ")} }`);
    }
    if (names.length === 0) return null;
    if (parts.length === 0) return drop(names);
    const attributes = stmt.attributes ? ` ${stmt.attributes.getText(sf)}` : "";
    const semi = stmt.getText(sf).endsWith(";") ? ";" : "";
    const text = `import ${clause.isTypeOnly ? "type " : ""}${parts.join(", ")} from ${stmt.moduleSpecifier.getText(sf)}${attributes}${semi}`;
    return { start: stmt.getStart(sf), end: stmt.getEnd(), text, names };
  }
  if (isImportEqualsDeclaration(stmt) || isInterfaceDeclaration(stmt) || isTypeAliasDeclaration(stmt) || isEnumDeclaration(stmt)) {
    return dead(stmt.name.text) ? drop([stmt.name.text]) : null;
  }
  if (isFunctionDeclaration(stmt)) {
    return stmt.name && stmt.body && dead(stmt.name.text) ? drop([stmt.name.text]) : null;
  }
  if (isClassDeclaration(stmt)) {
    const effects =
      hasDecorators(stmt) ||
      stmt.members.some((m) => isClassStaticBlockDeclaration(m) || (isPropertyDeclaration(m) && hasModifier(m, SyntaxKind.StaticKeyword) && m.initializer));
    return stmt.name && !effects && dead(stmt.name.text) ? drop([stmt.name.text]) : null;
  }
  if (isVariableStatement(stmt)) {
    const decls = stmt.declarationList.declarations;
    if (decls.length !== 1 || !isIdentifier(decls[0].name)) return null;
    return dead(decls[0].name.text) && isPure(decls[0].initializer) ? drop([decls[0].name.text]) : null;
  }
  return null;
}

// Removes, to a fixpoint, the top-level and describe-level declarations the
// split left unused. `before` holds the identifier counts of the unsplit file.
function pruneDead(file, text, before) {
  const pruned = [];
  for (;;) {
    const { sf, scopes } = inspect(file, text);
    const counts = identifierCounts(sf);
    const dead = (name) => counts.get(name) === 1 && (before.get(name) ?? 0) > 1;
    const edits = [];
    for (const statements of scopes) {
      for (const stmt of statements) {
        const edit = deadEdit(sf, stmt, dead);
        if (edit) edits.push(edit);
      }
    }
    if (edits.length === 0) return { text, pruned };
    for (const e of edits) pruned.push(...e.names);
    text = applyEdits(text, edits);
  }
}

// ---------- analysis ----------

const headerFor = (file) =>
  `// Extracted from ./${path.posix.basename(file)} by scripts/extract-r-tests.mjs — ${BUCKET}-bucket tests only.\n` +
  "// Review, then: node scripts/test-tiers.mjs archive --bucket R\n";

function syntaxErrors(file, text) {
  const { diagnostics } = getApi().transpileModule(text, { fileName: file, reportDiagnostics: true, compilerOptions: { target: ScriptTarget.Latest } });
  return diagnostics ?? [];
}

function analyzeFile(file, text, fileBuckets) {
  const tree = inspect(file, text);
  if (tree.problems.length > 0) return { error: `${tree.problems.length} unsupported construct(s), e.g. ${tree.problems[0]}` };

  const astTitles = tree.leaves.map(titleOf);
  const titles = Object.keys(fileBuckets);
  if (!sameMultiset(astTitles, titles)) {
    const missing = titles.find((t) => !astTitles.includes(t));
    const extra = astTitles.find((t) => !titles.includes(t));
    const detail = [
      missing ? `missing ${JSON.stringify(truncate(missing))}` : null,
      extra ? `unexpected ${JSON.stringify(truncate(extra))}` : null,
      tree.hidden.length > 0 ? `first test outside a static describe: ${tree.hidden[0]}` : null,
    ].filter(Boolean).join(", ");
    return { error: `static titles do not reproduce the manifest (${astTitles.length} AST vs ${titles.length} manifest${detail ? `: ${detail}` : ""})` };
  }
  for (const leaf of tree.leaves) leaf.bucket = fileBuckets[titleOf(leaf)];

  const moved = tree.leaves.filter((n) => n.bucket === BUCKET);
  const kept = tree.leaves.filter((n) => n.bucket !== BUCKET);
  if (moved.length === 0) return { error: "no R tests" };

  const originalEdits = [];
  const extractedEdits = [];
  for (const child of tree.root.children) {
    if (markOriginal(tree.sf, child, originalEdits)) originalEdits.push(rangeOf(tree.sf, child.stmt));
    if (markExtracted(tree.sf, child, extractedEdits)) extractedEdits.push(rangeOf(tree.sf, child.stmt));
  }
  const before = identifierCounts(tree.sf);
  const original = pruneDead(file, applyEdits(text, originalEdits), before);
  const body = pruneDead(file, applyEdits(text, extractedEdits), before);
  const extracted = headerFor(file) + body.text;

  // Self-check: both halves must parse cleanly and hold exactly the planned tests.
  const gotOriginal = inspect(file, original.text);
  const gotExtracted = inspect(file, extracted);
  if (
    gotOriginal.problems.length > 0 ||
    gotExtracted.problems.length > 0 ||
    syntaxErrors(file, original.text).length > 0 ||
    syntaxErrors(file, extracted).length > 0 ||
    !sameMultiset(gotExtracted.leaves.map(titleOf), moved.map(titleOf)) ||
    !sameMultiset(gotOriginal.leaves.map(titleOf), kept.map(titleOf))
  ) {
    return { error: "internal error: split did not reproduce the planned titles" };
  }
  return {
    original: original.text,
    extracted,
    moved,
    kept,
    hooks: gotExtracted.hooks,
    prunedOriginal: original.pruned,
    prunedExtracted: body.pruned,
  };
}

// ---------- manifest check ----------

// Compares the regenerated manifest with the one before the run: every
// untouched classification survives, each original holds exactly its kept
// titles, each extracted file exactly its moved titles as R.
function manifestProblems(before, after, plan) {
  const problems = [];
  const moved = new Map(plan.map((p) => [p.file, new Set(p.moved.map(titleOf))]));
  for (const [file, titles] of Object.entries(before.tests ?? {})) {
    for (const [title, bucket] of Object.entries(titles)) {
      if (moved.get(file)?.has(title)) continue;
      const got = after.tests?.[file]?.[title];
      if (got !== bucket) problems.push(`${file} | ${truncate(title)}: ${bucket} -> ${got ?? "missing"}`);
    }
  }
  for (const p of plan) {
    const keptTitles = Object.keys(after.tests?.[p.file] ?? {});
    if (!sameMultiset(keptTitles, p.kept.map(titleOf))) problems.push(`${p.file}: holds ${keptTitles.length} titles, expected ${p.kept.length}`);
    const newTitles = after.tests?.[p.newFile] ?? {};
    if (!sameMultiset(Object.keys(newTitles), p.moved.map(titleOf))) {
      problems.push(`${p.newFile}: holds ${Object.keys(newTitles).length} titles, expected ${p.moved.length}`);
    }
    for (const [title, bucket] of Object.entries(newTitles)) {
      if (bucket !== BUCKET) problems.push(`${p.newFile} | ${truncate(title)}: ${bucket}, expected ${BUCKET}`);
    }
  }
  const touched = new Set(plan.flatMap((p) => [p.file, p.newFile]));
  for (const [file, title] of after.defaulted ?? []) {
    if (touched.has(file)) problems.push(`${file} | ${truncate(title)}: defaulted to E`);
  }
  return problems;
}

// ---------- main ----------

function main() {
  const manifestPath = repoPath(MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    console.error(`missing ${MANIFEST_FILE}`);
    closeApi();
    process.exit(1);
  }
  const manifestText = readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);

  const mixed = [];
  let mixedR = 0;
  for (const [file, titles] of Object.entries(manifest.tests ?? {})) {
    const buckets = Object.values(titles);
    const r = buckets.filter((b) => b === BUCKET).length;
    if (r > 0 && r < buckets.length) {
      mixed.push(file);
      mixedR += r;
    }
  }
  mixed.sort();

  const files = opts.files.map(toRepoFile);
  const selected = files.length > 0 ? mixed.filter((f) => files.includes(f)) : mixed;
  const plan = [];
  const skipped = [];
  for (const file of files) {
    if (!mixed.includes(file)) skipped.push({ file, reason: manifest.tests?.[file] ? "not a mixed file (pure-R files go through archive)" : "not in the manifest" });
  }
  for (const file of selected) {
    if (!TEST_FILE_RE.test(file)) {
      skipped.push({ file, reason: "not a test file" });
      continue;
    }
    const abs = repoPath(file);
    if (!existsSync(abs)) {
      skipped.push({ file, reason: "missing on disk" });
      continue;
    }
    const ext = file.endsWith(".spec.ts") ? ".spec.ts" : ".test.ts";
    const newFile = `${file.slice(0, -ext.length)}.${opts.suffix}${ext}`;
    if (existsSync(repoPath(newFile))) {
      skipped.push({ file, reason: `target exists: ${newFile}` });
      continue;
    }
    const text = readFileSync(abs, "utf8");
    const res = analyzeFile(file, text, manifest.tests[file]);
    if (res.error) {
      skipped.push({ file, reason: res.error });
      continue;
    }
    plan.push({ file, newFile, text, ...res });
  }

  const movedTotal = plan.reduce((n, p) => n + p.moved.length, 0);
  const withHooks = plan.filter((p) => p.hooks.length > 0);
  console.log(`repo: ${ROOT}`);
  console.log(`mixed files: ${mixed.length}, R tests in them: ${mixedR}`);
  console.log(`\nextractable: ${plan.length} file(s), ${movedTotal} R test(s)`);
  for (const p of plan) {
    const pruned = p.prunedOriginal.length + p.prunedExtracted.length;
    const notes = [
      p.hooks.length > 0 ? `${p.hooks.length} hook(s) copied` : null,
      pruned > 0 ? `${pruned} dead declaration(s) dropped` : null,
    ].filter(Boolean);
    console.log(`  ${p.file} -> ${p.newFile}  ${p.moved.length} R moved, ${p.kept.length} kept${notes.length ? `, ${notes.join(", ")}` : ""}`);
  }
  if (withHooks.length > 0) {
    console.log("\nhooks kept in the extracted copies (both halves run them until archive; check for shared ports and paths):");
    for (const p of withHooks) console.log(`  ${p.newFile}: ${p.hooks.map((h) => `${h.name} (line ${h.line})`).join(", ")}`);
  }
  const withPruned = plan.filter((p) => p.prunedOriginal.length + p.prunedExtracted.length > 0);
  if (withPruned.length > 0) {
    console.log("\ndeclarations the split left unused, dropped:");
    for (const p of withPruned) {
      if (p.prunedOriginal.length > 0) console.log(`  ${p.file}: ${p.prunedOriginal.join(", ")}`);
      if (p.prunedExtracted.length > 0) console.log(`  ${p.newFile}: ${p.prunedExtracted.join(", ")}`);
    }
  }
  console.log(`\nskipped: ${skipped.length} file(s)`);
  for (const s of skipped) console.log(`  ${s.file}: ${s.reason}`);

  if (!opts.apply) return;
  if (plan.length === 0) {
    console.log("\nnothing to extract");
    return;
  }

  const revert = (why, details = []) => {
    for (const p of plan) {
      writeFileSync(repoPath(p.file), p.text);
      rmSync(repoPath(p.newFile), { force: true });
      rmSync(repoPath("dist-test", p.newFile.replace(/\.ts$/, ".js")), { force: true });
    }
    writeFileSync(manifestPath, manifestText);
    console.error(`\nextract-r-tests: ${why}; all changes reverted`);
    for (const d of details.slice(0, MAX_LISTED)) console.error(`  ${d}`);
    if (details.length > MAX_LISTED) console.error(`  … and ${details.length - MAX_LISTED} more`);
    closeApi();
    process.exit(1);
  };

  try {
    for (const p of plan) {
      writeFileSync(repoPath(p.file), p.original);
      writeFileSync(repoPath(p.newFile), p.extracted);
      const titles = {};
      for (const leaf of p.moved) titles[titleOf(leaf)] = BUCKET;
      manifest.tests[p.newFile] = titles;
    }
    // Seed the classification before regenerating: manifest defaults unknown
    // titles to E, which would turn the extracted file into an E file.
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  } catch (err) {
    revert(`writing the split failed (${err.message})`);
  }

  // --root pins the child to this repo even when ACP_TIERS_ROOT names another.
  const res = spawnSync(process.execPath, [repoPath("scripts/test-tiers.mjs"), "manifest", "--root", ROOT], { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) revert("manifest regeneration failed");

  // manifest exits 0 even when a Playwright listing fails; it then drops that
  // config's tests. Compare against the manifest from before the run.
  let regenerated;
  try {
    regenerated = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    revert(`regenerated manifest is unreadable (${err.message})`);
  }
  const problems = manifestProblems(JSON.parse(manifestText), regenerated, plan);
  if (problems.length > 0) {
    revert(`regenerated manifest lost or changed ${problems.length} classification(s) (a failed Playwright listing, or a stale manifest before the run)`, problems);
  }

  console.log(`\nextracted ${plan.length} file(s), ${movedTotal} R test(s); manifest regenerated and checked.`);
  console.log("next: review the extracted files and the hooks listed above, then node scripts/test-tiers.mjs archive --bucket R");
}

try {
  main();
} finally {
  closeApi();
}
