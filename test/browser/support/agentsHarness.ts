// 13-05 (AV-22 browser group): load the REAL production agents renderer in a
// Chromium page — dist/src/webview/agentsView.js + AGENTS_STYLES — under the
// same acquireVsCodeApi capture shell as overviewHarness, with a stub
// VS Code theme-variable stylesheet so computed styles resolve from
// --vscode-* variables (no real VS Code CSP claim).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { AGENTS_STYLES } from "../../../src/webview/agentsStyles.js";
import type { AgentsRowView, AgentsSnapshot } from "../../../src/agentsView/contract.js";
import { installVsCodeShim, VSCODE_WEBVIEW_DEFAULT_BODY_STYLE } from "./vscodeShim.js";

export interface AgentsRenderer {
  page: Page;
  pageErrors(): string[];
  sent(): Record<string, unknown>[];
  receive(msg: Record<string, unknown>): Promise<void>;
  snapshot(snap: AgentsSnapshot): Promise<void>;
}

const AGENTS_JS = resolve(__dirname, "../../../dist/src/webview/agentsView.js");

// Stub theme variables: every --vscode-* token the stylesheet consumes.
export const THEME_VARS = `
:root {
  --vscode-foreground: #cccccc;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-editorError-foreground: #f48771;
  --vscode-editorWarning-foreground: #cca700;
  --vscode-list-hoverBackground: #2a2d2e;
  --vscode-list-activeSelectionBackground: #04395e;
  --vscode-list-activeSelectionForeground: #ffffff;
  --vscode-focusBorder: #007fd4;
  --vscode-menu-background: #252526;
  --vscode-sideBar-background: #181818;
  --vscode-panel-border: #2b2b2b;
  --vscode-widget-shadow: #00000088;
}`;

export async function openAgentsRenderer(context: BrowserContext): Promise<AgentsRenderer> {
  await installVsCodeShim(context);

  await context.route("http://agents.local/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/agentsView.js") {
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(AGENTS_JS, "utf8") });
    } else {
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8"><style>${VSCODE_WEBVIEW_DEFAULT_BODY_STYLE}</style><style>${THEME_VARS}${AGENTS_STYLES}</style></head><body><div id="app"></div><script src="/agentsView.js"></script></body></html>`,
      });
    }
  });

  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto("http://agents.local/");

  const sentAll = () => (page.evaluate(() => (window as unknown as { __messages: unknown[] }).__messages)) as Promise<Record<string, unknown>[]>;
  const receive = (msg: Record<string, unknown>) => page.evaluate((m) => window.postMessage(m, "*"), msg);
  const snapshot = (snap: AgentsSnapshot) => receive({ t: "agents", snapshot: snap });

  return { page, pageErrors: () => errors, sent: sentAll, receive, snapshot };
}

export function makeAgentRow(name: string, extra: Partial<AgentsRowView> = {}): AgentsRowView {
  return {
    id: `agent:${name}`,
    type: "agent",
    level: 1,
    label: name,
    expanded: true,
    agentName: name,
    ...extra,
  };
}

export function makeSessionRow(
  name: string,
  sessionId: string,
  extra: Partial<AgentsRowView> = {},
): AgentsRowView {
  return {
    id: `session:${name}:/ws:${sessionId}`,
    type: "session",
    level: 2,
    label: `Session ${sessionId}`,
    source: "local",
    agentName: name,
    cwd: "/ws",
    sessionId,
    ...extra,
  };
}

export function makeSnapshot(rev: number, rows: readonly AgentsRowView[], extra: Partial<AgentsSnapshot> = {}): AgentsSnapshot {
  return { rev, rows, focusedRowId: null, ...extra };
}
