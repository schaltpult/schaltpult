// Messages refactor 5A: architecture guards. Scans src/ (comments excluded by
// the TypeScript parser) so the invariants hold without an ESLint plugin:
//
//   1. vscode.window.show{Information,Warning,Error}Message only in the native
//      message ports. Every user message goes through the message center.
//   2. No `setStatus` identifier: the web app's status sentences are bar
//      messages under a key. No aria-live writes outside the one message view
//      except the allow-listed widget-local regions below.
//   3. Every MessageCode has catalog copy at runtime too. The exhaustive
//      Record<MessageCode, ...> already enforces it at compile time; this catches
//      a union member the catalog keyed around with a cast.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { API } from "typescript/sync";
import { ScriptKind } from "typescript/ast";
import type { Node, SourceFile, TypeNode } from "typescript/ast";
import {
  isCallExpression,
  isIdentifier,
  isLiteralTypeNode,
  isPropertyAccessExpression,
  isStringLiteral,
  isTypeAliasDeclaration,
  isUnionTypeNode,
} from "typescript/ast/is";
import { CATALOG } from "../src/messages/catalog.js";

const ROOT = join(__dirname, "..", "..");
const SRC = join(ROOT, "src");
const NATIVE_MESSAGES = join(SRC, "vscode", "nativeMessages.ts");
const MESSAGE_VIEW = join(SRC, "webview", "messageView.ts");
const MODEL = join(SRC, "messages", "model.ts");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

let api: API | undefined;

function parser(): API {
  api ??= new API({ cwd: ROOT });
  return api;
}

after(() => {
  api?.[Symbol.dispose]();
  api = undefined;
});

function parse<T>(file: string, read: (source: SourceFile) => T): T {
  const retained = parser().createSourceFile(file, readFileSync(file, "utf8"), { scriptKind: ScriptKind.TS });
  try {
    return read(retained.sourceFile);
  } finally {
    retained.dispose();
  }
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

const relativeToRoot = (file: string): string => relative(ROOT, file).split("\\").join("/");

const FILES = sourceFiles(SRC);

describe("native notifications stay in the ports (5A)", () => {
  const NATIVE_API = /^show(?:Information|Warning|Error)Message$/;

  it("vscode.window.show*Message appears only in src/vscode/nativeMessages.ts", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      if (file === NATIVE_MESSAGES) continue;
      const text = readFileSync(file, "utf8");
      if (!/show(Information|Warning|Error)Message/.test(text)) continue;
      parse(file, (source) => {
        walk(source, (node) => {
          if (!isIdentifier(node) || !NATIVE_API.test(node.text)) return;
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          offenders.push(`${relativeToRoot(file)}:${line} ${node.text}`);
        });
      });
    }
    assert.deepEqual(offenders, [], "use NativeMessagePort / ConfirmPort / AttentionPort / DialogPort instead");
  });
});

describe("no status adapter outside the message view (5A)", () => {
  it("has no `setStatus` identifier anywhere in src/", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("setStatus")) continue;
      parse(file, (source) => {
        walk(source, (node) => {
          if (!isIdentifier(node) || node.text !== "setStatus") return;
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          offenders.push(`${relativeToRoot(file)}:${line}`);
        });
      });
    }
    assert.deepEqual(offenders, []);
  });

  /**
   * The live regions that are not messages: a form's own result, a widget's
   * internal announcement, or a row's inline note. The one message view owns
   * every message announcement; these stay because their content belongs to the
   * form/row that shows it and never enters the bar.
   */
  const LIVE_REGION_ALLOW: Readonly<Record<string, string>> = {
    "src/webapp/features/launcherFeature.ts#launcherStatus": "launcher form result (open/restore refused)",
    "src/webapp/features/projectsFeature.ts#projectMessage": "projects form result (the drawer's own sentence)",
    "src/webapp/features/emptySurfaceFeature.ts#message": "start page open-folder form result (refusal/progress)",
    "src/webapp/features/settingsFeature.ts#settingsStatus": "settings form result (saved/stale)",
    "src/webapp/features/settingsFeature.ts#settingsNotice": "settings form advisory (scope/source note)",
    "src/webapp/filesView.ts#announcer": "files drawer announcement (entry/read result)",
    "src/webapp/shellRegions.ts#searchStatus": "Running search result count, a filter widget",
    "src/webapp/shellRegions.ts#pendingRequestsStatus": "pending-request strip membership announcement",
    "src/webapp/shellRegions.ts#failedWorkStatus": "failed-work section membership announcement",
    "src/webview/authCard.ts#status": "auth card copy result, local to the card",
    "src/webview/chatCards.ts#overlay": "load overlay ('Loading session…') while a snapshot installs",
    "src/webview/chatMount.ts#line": "inline open-failure note on its own tool/card row",
    "src/webview/composer.ts#queueLive": "queued-message membership announcement",
    "src/webview/composer.ts#reason": "composer eligibility line (waiting for the agent, reconnect)",
    "src/webview/composer.ts#pasteNote": "client-side paste rejection on the composer",
    "src/webview/composer.ts#fileNote": "client-side file rejection on the composer",
    "src/webview/overviewComponent.ts#status": "Running next-input announcement",
    "src/webview/slashController.ts#hintEl": "static slash-command empty hint",
    "src/webview/toolDisclosure.ts#status": "one tool row's copy outcome",
  };

  it("writes aria-live only in the message view and the allow-listed widget regions", () => {
    const seen = new Set<string>();
    const offenders: string[] = [];
    for (const file of FILES) {
      if (file === MESSAGE_VIEW) continue;
      const text = readFileSync(file, "utf8");
      if (!text.includes("aria-live")) continue;
      parse(file, (source) => {
        walk(source, (node) => {
          if (!isCallExpression(node)) return;
          const callee = node.expression;
          if (!isPropertyAccessExpression(callee) || callee.name.text !== "setAttribute") return;
          const [name] = node.arguments;
          if (name === undefined || !isStringLiteral(name) || name.text !== "aria-live") return;
          const owner = callee.expression.getText(source);
          const key = `${relativeToRoot(file)}#${owner}`;
          seen.add(key);
          if (LIVE_REGION_ALLOW[key] === undefined) offenders.push(key);
        });
      });
    }
    assert.deepEqual(offenders, [], "a new live region needs a message-bar entry or an allow-list reason");
    assert.deepEqual([...seen].sort(), Object.keys(LIVE_REGION_ALLOW).sort(), "stale allow-list entries");
  });
});

describe("every MessageCode has catalog copy (5A)", () => {
  function messageCodes(): string[] {
    return parse(MODEL, (source) => {
      let union: TypeNode | undefined;
      source.forEachChild((statement) => {
        if (isTypeAliasDeclaration(statement) && statement.name.text === "MessageCode") union = statement.type;
      });
      assert.ok(union !== undefined, "MessageCode union not found in model.ts");
      const codes: string[] = [];
      const collect = (node: TypeNode): void => {
        if (isUnionTypeNode(node)) node.types.forEach(collect);
        else if (isLiteralTypeNode(node) && isStringLiteral(node.literal)) codes.push(node.literal.text);
      };
      collect(union);
      return codes;
    });
  }

  it("the runtime catalog covers exactly the union, entry by entry", () => {
    const codes = messageCodes();
    assert.ok(codes.length > 0, "no MessageCode literals parsed");
    const catalog = CATALOG as unknown as Record<string, {
      severity?: unknown;
      lifetime?: unknown;
      dismissible?: unknown;
      text?: unknown;
    }>;
    for (const code of codes) {
      const entry = catalog[code];
      assert.ok(entry !== undefined, `missing catalog entry for ${code}`);
      assert.equal(typeof entry.text, "function", `${code} has no copy`);
      assert.ok(["info", "success", "warning", "error"].includes(entry.severity as string), `${code} severity`);
      assert.ok(["record", "sticky", "transient"].includes(entry.lifetime as string), `${code} lifetime`);
      assert.equal(typeof entry.dismissible, "boolean", `${code} dismissible`);
    }
    assert.deepEqual(Object.keys(catalog).sort(), [...codes].sort(), "catalog keys not in the union");
  });
});
