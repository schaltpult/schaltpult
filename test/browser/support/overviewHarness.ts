// 06.3-10 (§16.2 browser group): load the REAL production overview renderer
// in a Chromium page — dist/src/webview/agentOverview.js + OVERVIEW_STYLES,
// under the same acquireVsCodeApi capture shell as rendererHarness (T-06.2-06:
// no app logic in the fixture, no claim of real VS Code CSP).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { OVERVIEW_STYLES } from "../../../src/webview/overviewStyles.js";
import type { CardSummary, ChildRowSummary, OverviewSnapshot } from "../../../src/agentOverview/contract.js";
import { installVsCodeShim, VSCODE_WEBVIEW_DEFAULT_BODY_STYLE } from "./vscodeShim.js";

export interface OverviewRenderer {
  page: Page;
  pageErrors(): string[];
  sent(): Record<string, unknown>[];
  receive(msg: Record<string, unknown>): Promise<void>;
  snapshot(snap: OverviewSnapshot): Promise<void>;
}

const OVERVIEW_JS = resolve(__dirname, "../../../dist/src/webview/agentOverview.js");

export async function openOverviewRenderer(context: BrowserContext): Promise<OverviewRenderer> {
  await installVsCodeShim(context);

  await context.route("http://overview.local/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/agentOverview.js") {
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(OVERVIEW_JS, "utf8") });
    } else {
      await route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8"><style>${VSCODE_WEBVIEW_DEFAULT_BODY_STYLE}</style><style>${OVERVIEW_STYLES}</style></head><body><div id="app"></div><script src="/agentOverview.js"></script></body></html>`,
      });
    }
  });

  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto("http://overview.local/");

  const sentAll = () => (page.evaluate(() => (window as unknown as { __messages: unknown[] }).__messages)) as Promise<Record<string, unknown>[]>;
  const receive = (msg: Record<string, unknown>) => page.evaluate((m) => window.postMessage(m, "*"), msg);
  const snapshot = (snap: OverviewSnapshot) => receive({ t: "overview", snapshot: snap });

  return {
    page,
    pageErrors: () => errors,
    sent: sentAll,
    receive,
    snapshot,
  };
}

export function makeCard(chatId: string, extra: Partial<CardSummary> = {}): CardSummary {
  return {
    chatId,
    title: `Conversation ${chatId}`,
    agentDisplayName: "demo-agent",
    agentKey: "demo-agent",
    directoryLabel: "ws",
    directoryFull: "/home/buz/code/some-rather-long-workspace-path/ws",
    primary: "working",
    unread: false,
    draft: false,
    permittedActions: ["rename", "cancel-turn", "stop-and-close", "new-with-agent"],
    ...extra,
  };
}

/** 21-06 (INSP-05): a nested child-row fixture — host-computed fields only. */
export function makeChild(
  childId: string,
  extra: Partial<ChildRowSummary> = {},
): ChildRowSummary {
  return {
    childId,
    title: `Subagent ${childId}`,
    stateLabel: "Running",
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: false,
    cancelPermitted: false,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...extra,
  };
}

export function makeSnapshot(rev: number, cards: readonly CardSummary[], extra: Partial<OverviewSnapshot> = {}): OverviewSnapshot {
  return {
    overviewRev: rev,
    selection: { t: "none" },
    cards,
    counts: { open: cards.length },
    ...extra,
  };
}
