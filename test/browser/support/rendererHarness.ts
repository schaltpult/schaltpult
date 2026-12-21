// T01 (06.2-04): load the REAL production renderer in a Chromium page.
// - dist/webview.js — the webpack webview bundle, unmodified
// - PANEL_STYLES — the actual production stylesheet string exported from the
//   same source the host panel injects (src/webview/panelContract.ts)
// - acquireVsCodeApi — installed via addInitScript BEFORE any document script
//   runs, capturing postMessage traffic and persisted state
// The fixture serves a minimal shell only (T-06.2-06: no app logic here, no
// claim of real VS Code CSP).
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { CSP_IMG_SRC } from "../../../src/webview/csp.js";
import { PANEL_STYLES } from "../../../src/webview/styles.js";
import { installVsCodeShim } from "./vscodeShim.js";

export interface Renderer {
  page: Page;
  /** Uncaught page errors collected since context creation (must stay empty). */
  pageErrors(): string[];
  /** Messages the renderer sent through acquireVsCodeApi().postMessage. */
  sent(): Record<string, unknown>[];
  /** Resolve on the first outgoing message matching `pred`. */
  waitForMessage(pred: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
  /** Push a host message into the page (window message event). */
  receive(msg: Record<string, unknown>): Promise<void>;
  /** Send a full show-chat view message. */
  showChat(overrides?: Record<string, unknown>): Promise<void>;
}

const WEBVIEW_JS = resolve(__dirname, "../../../dist/webview.js");

export async function openRenderer(context: BrowserContext): Promise<Renderer> {
  return bootRenderer(context, () =>
    `<!doctype html><html><head><meta charset="utf-8"><style>${PANEL_STYLES}</style></head><body><div id="app"></div><script src="/webview.js"></script></body></html>`);
}

/** Shared boot: acquireVsCodeApi shim, /webview.js route, and the Renderer
 * assembly (init script, pageerror capture, waitForMessage poll loop) — the
 * only variation between the shells is the HTML served for the document. */
async function bootRenderer(context: BrowserContext, shellHtml: () => string): Promise<Renderer> {
  await installVsCodeShim(context);

  await context.route("http://webview.local/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/webview.js") {
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(WEBVIEW_JS, "utf8") });
    } else {
      await route.fulfill({
        contentType: "text/html",
        body: shellHtml(),
      });
    }
  });

  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto("http://webview.local/");

  const sentAll = () => (page.evaluate(() => (window as unknown as { __messages: unknown[] }).__messages)) as Promise<Record<string, unknown>[]>;
  const receive = (msg: Record<string, unknown>) => page.evaluate((m) => window.postMessage(m, "*"), msg);
  const showChat = (overrides: Record<string, unknown> = {}) => receive({
    t: "view",
    view: "show-chat",
    chatId: "c1",
    cwd: "/workspace/repo",
    bannerTitle: "agent",
    availableCommands: null,
    sessionOptions: { source: "none" },
    ...overrides,
  });

  return {
    page,
    pageErrors: () => errors,
    sent: sentAll,
    async waitForMessage(pred) {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const hit = (await sentAll()).find(pred);
        if (hit) return hit;
        if (Date.now() > deadline) throw new Error("timed out waiting for renderer message");
        await page.waitForTimeout(50);
      }
    },
    receive,
    showChat,
  };
}

/** 15-01: CSP variant — the shell mirrors the production htmlShell exactly:
 * per-serve random nonce, default-src 'none' meta with img-src CSP_IMG_SRC,
 * and nonce-gated <style>/<script> so the real bundle boots under the policy. */
export async function openRendererCsp(
  context: BrowserContext,
  /** 15-02: img-src override for the narrowed-CSP control case. */
  imgSrc: string = CSP_IMG_SRC,
): Promise<Renderer> {
  return bootRenderer(context, () => {
    const nonce = randomBytes(16).toString("hex");
    return `<!doctype html><html><head><meta charset="utf-8">` +
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src ${imgSrc};">` +
      `<style nonce="${nonce}">${PANEL_STYLES}</style></head>` +
      `<body><div id="app"></div><script nonce="${nonce}" src="/webview.js"></script></body></html>`;
  });
}

/** A `show-child` view message for a researcher child under `root1`; tests override the fields they exercise. */
export function showChild(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    t: "view",
    view: "show-child",
    chatId: "root1",
    childId: "ch-1",
    cwd: "/workspace/repo",
    designation: "Subagent · Researcher",
    breadcrumb: [
      { label: "Root conversation", chatId: "root1" },
      { label: "Researcher", chatId: "root1", childId: "ch-1" },
    ],
    pinnedNotice: "Work assigned by the parent agent — replies are not available here.",
    cancelPermitted: true,
    cancelPending: false,
    historical: false,
    usage: null,
    usageHistorical: false,
    dirs: { cwd: "/workspace/repo", additionalDirectories: [] },
    draft: null,
    ...overrides,
  };
}
