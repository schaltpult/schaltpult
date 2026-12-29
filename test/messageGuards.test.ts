// Messages refactor 5A: architecture guards. Scans src/ (comments excluded by
// the TypeScript parser) so the invariants hold without an ESLint plugin:
//
//   1. vscode.window.show{Information,Warning,Error}Message only in the native
//      message ports. Every user message goes through the message center.
//   2. No `setStatus` identifier: the web app's status sentences are bar
//      messages under a key. No aria-live writes outside the one message view
//      except the allow-listed widget-local regions below.
//   3. Every MessageCode has catalog copy at runtime too. MessageCode is
//      `keyof CatalogParams`; the exhaustive Record<MessageCode, ...> already
//      enforces it at compile time, and this catches a params entry the catalog
//      keyed around with a cast.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isCallExpression,
  isIdentifier,
  isPropertyAccessExpression,
  isStringLiteral,
} from "typescript/ast/is";
import { CATALOG } from "../src/messages/catalog.js";
import {
  PROJECT_ROOT,
  disposeSourceParser,
  parseSource,
  relativeToRoot,
  sourceFiles,
  walk,
} from "./support/sourceScan.js";

const SRC = join(PROJECT_ROOT, "src");
const NATIVE_MESSAGES = join(SRC, "vscode", "nativeMessages.ts");
const MESSAGE_VIEW = join(SRC, "webview", "messageBar.ts");
const PARAMS = join(SRC, "messages", "catalogParams.ts");

after(disposeSourceParser);

const FILES = sourceFiles(SRC);

describe("native notifications stay in the ports (5A)", () => {
  const NATIVE_API = /^show(?:Information|Warning|Error)Message$/;

  it("vscode.window.show*Message appears only in src/vscode/nativeMessages.ts", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      if (file === NATIVE_MESSAGES) continue;
      const text = readFileSync(file, "utf8");
      if (!/show(Information|Warning|Error)Message/.test(text)) continue;
      parseSource(file, (source) => {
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
      parseSource(file, (source) => {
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
    "src/webapp/features/projectDirectoryForm.ts#message": "directory form result (drawer and start page)",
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
    "src/webview/copyButton.ts#status": "one tool row's copy outcome",
  };

  it("writes aria-live only in the message view and the allow-listed widget regions", () => {
    const seen = new Set<string>();
    const offenders: string[] = [];
    for (const file of FILES) {
      if (file === MESSAGE_VIEW) continue;
      const text = readFileSync(file, "utf8");
      if (!text.includes("aria-live")) continue;
      parseSource(file, (source) => {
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
    const source = readFileSync(PARAMS, "utf8");
    const start = source.indexOf("export interface CatalogParams {");
    assert.ok(start >= 0, "CatalogParams not found in catalogParams.ts");
    const end = source.indexOf("\n}", start);
    return [...source.slice(start, end).matchAll(/^  "([^"]+)":/gm)].map((match) => match[1]!);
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
