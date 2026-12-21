// 7G characterisation: freezes which shell handler consumes each host frame
// type before the boolean chain becomes a registry. The guards are read from
// the TypeScript AST, not from runtime imports, because src/webapp/main.ts
// boots a browser shell on import. The fixture is golden: an edit to a guard
// or to HostMessage must show up here first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = join(__dirname, "..", "..");
const FIXTURE = join(ROOT, "test", "fixtures", "frameRouting.json");
const PROTOCOL = join(ROOT, "src", "wire", "protocol.ts");
/** 8F1: the handlers live in their feature factories; the scanner follows the
 * declaration wherever it moved. Same names, same guards, same owners. */
const SOURCES = [
  join(ROOT, "src", "webapp", "main.ts"),
  join(ROOT, "src", "webapp", "features", "configurationFeature.ts"),
  join(ROOT, "src", "webapp", "features", "diagnosticsFeature.ts"),
  join(ROOT, "src", "webapp", "features", "filesFeature.ts"),
  join(ROOT, "src", "webapp", "features", "failedWorkFeature.ts"),
  join(ROOT, "src", "webapp", "features", "receiptsFeature.ts"),
  join(ROOT, "src", "webapp", "features", "settingsFeature.ts"),
  join(ROOT, "src", "webapp", "features", "stopFeature.ts"),
  join(ROOT, "src", "webapp", "features", "tabLifecycleFeature.ts"),
];

/** The nine handlers in their old `if (handle...(...)) return;` chain order;
 * Files is last because its call sits after unrelated presentation logic. */
const HANDLERS = [
  "handleDiagnosticsMessage",
  "handleTrafficMessage",
  "handleReportMessage",
  "handleStopMessage",
  "handleReceiptMessage",
  "handleFailedWorkMessage",
  "handleConfigurationMessage",
  "handleSettingsMessage",
  "handleFilesMessage",
] as const;

type Expected = {
  hostMessage: string[];
  guards: string[];
  assignments: Record<string, string>;
};

const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Expected;

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Every string literal on HostMessage's `t` property, expanding local type
 * aliases (AuthCardMessage, the captured frames) so the union is complete. */
function hostMessageTags(): string[] {
  const source = parse(PROTOCOL);
  const aliases = new Map<string, ts.TypeNode>();
  for (const statement of source.statements) {
    if (ts.isTypeAliasDeclaration(statement)) aliases.set(statement.name.text, statement.type);
  }
  const expanded = new Set<string>();
  const tags = new Set<string>();

  const literalTags = (node: ts.TypeNode): void => {
    if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) tags.add(node.literal.text);
    else if (ts.isUnionTypeNode(node)) node.types.forEach(literalTags);
  };
  const scan = (node: ts.TypeNode | undefined): void => {
    if (node === undefined) return;
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      node.types.forEach(scan);
      return;
    }
    if (ts.isParenthesizedTypeNode(node)) {
      scan(node.type);
      return;
    }
    if (ts.isTypeLiteralNode(node)) {
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name !== undefined && ts.isIdentifier(member.name)
          && member.name.text === "t" && member.type !== undefined) literalTags(member.type);
      }
      return;
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const name = node.typeName.text;
      const alias = aliases.get(name);
      if (alias !== undefined && !expanded.has(name)) {
        expanded.add(name);
        scan(alias);
      }
    }
  };

  scan(aliases.get("HostMessage"));
  return [...tags].sort();
}

/** A handler's guard acceptance, statically. The current guards are written
 * as switch labels or comparisons of `message.t` (or its `const t` alias)
 * with string literals; every compared literal is an accepted `t` because the
 * only negated comparisons are early-return rejection guards. */
function handlerTags(source: ts.SourceFile): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const visitFunction = (statement: ts.FunctionDeclaration): void => {
    if (statement.name === undefined) return;
    const name = statement.name.text;
    if (!(HANDLERS as readonly string[]).includes(name)) return;

    const aliases = new Set<string>();
    const collectAliases = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined
        && ts.isPropertyAccessExpression(node.initializer) && node.initializer.name.text === "t") {
        aliases.add(node.name.text);
      }
      ts.forEachChild(node, collectAliases);
    };
    collectAliases(statement);

    const isTagRef = (node: ts.Expression): boolean =>
      (ts.isPropertyAccessExpression(node) && node.name.text === "t")
      || (ts.isIdentifier(node) && aliases.has(node.text));
    const tags = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
          const other = isTagRef(node.left) ? node.right : isTagRef(node.right) ? node.left : undefined;
          if (other !== undefined && ts.isStringLiteralLike(other)) tags.add(other.text);
        }
      }
      if (ts.isSwitchStatement(node) && isTagRef(node.expression)) {
        for (const clause of node.caseBlock.clauses) {
          if (!ts.isCaseClause(clause)) continue;
          const collect = (child: ts.Node): void => {
            if (ts.isStringLiteralLike(child)) tags.add(child.text);
            ts.forEachChild(child, collect);
          };
          collect(clause.expression);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
    result.set(name, [...tags].sort());
  };
  const scan = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) visitFunction(node);
    ts.forEachChild(node, scan);
  };
  scan(source);
  return result;
}

function difference(expectedValues: readonly string[], actualValues: readonly string[]): string {
  const actual = new Set(actualValues);
  const wanted = new Set(expectedValues);
  const added = actualValues.filter(value => !wanted.has(value));
  const removed = expectedValues.filter(value => !actual.has(value));
  return `added [${added.join(", ")}], removed [${removed.join(", ")}]`;
}

const accepted = new Map<string, string[]>();
for (const file of SOURCES) {
  for (const [name, tags] of handlerTags(parse(file))) accepted.set(name, tags);
}
const guards = [...new Set([...accepted.values()].flat())].sort();
const allTags = [...new Set([...hostMessageTags(), ...guards])].sort();
const assignments: Record<string, string> = {};
for (const tag of allTags) assignments[tag] = HANDLERS.find(handler => accepted.get(handler)?.includes(tag)) ?? "none";

describe("7G frame routing", () => {
  it("pins the HostMessage tag union", () => {
    assert.deepEqual(hostMessageTags(), expected.hostMessage, difference(expected.hostMessage, hostMessageTags()));
  });

  it("pins every tag the nine guards accept", () => {
    assert.deepEqual(guards, expected.guards, difference(expected.guards, guards));
  });

  it("pins exactly one owning handler per tag", () => {
    assert.deepEqual(Object.keys(assignments).sort(), Object.keys(expected.assignments).sort(),
      difference(Object.keys(expected.assignments), Object.keys(assignments)));
    for (const tag of allTags) {
      assert.equal(assignments[tag], expected.assignments[tag], `${tag}: ${assignments[tag]} != ${expected.assignments[tag]}`);
    }
  });
});
