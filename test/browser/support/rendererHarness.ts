// T01 (06.2-04): load the REAL production renderer in a Chromium page.
// - dist/webview.js — the webpack webview bundle, unmodified
// - PANEL_STYLES — the actual production stylesheet string exported from the
//   same source the host panel injects (src/webview/panelContract.ts)
// - acquireVsCodeApi — installed via addInitScript BEFORE any document script
//   runs, capturing postMessage traffic and persisted state
// The fixture serves a minimal shell only (T-06.2-06: no app logic here, no
// claim of real VS Code CSP).
import { designationFor } from "./copy.js";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { CSP_IMG_SRC } from "../../../src/webview/csp.js";
import { PANEL_STYLES } from "../../../src/webview/styles.js";
import { installVsCodeShim, readMessages } from "./vscodeShim.js";
import { waitForSentMessage } from "./rendererAssertions.js";

export interface Renderer {
  page: Page;
  /** Uncaught page errors collected since context creation (must stay empty). */
  pageErrors(): string[];
  /** Messages the renderer sent through acquireVsCodeApi().postMessage. */
  sent(): Promise<Record<string, unknown>[]>;
  /** Resolve on the first outgoing message matching `pred`. */
  waitForMessage(pred: (m: Record<string, unknown>) => boolean, opts?: { timeout?: number }): Promise<Record<string, unknown>>;
  /** Push a host message into the page (window message event). */
  receive(msg: Record<string, unknown>): Promise<void>;
  /** Send a full show-chat view message. */
  showChat(overrides?: Record<string, unknown>): Promise<void>;
}

const WEBVIEW_JS = resolve(__dirname, "../../../dist/webview.js");

export interface BundleBootOptions {
  /** Document origin to serve (e.g. `http://webview.local/`). */
  host: string;
  /** Absolute path of the production bundle served at `/${scriptName}`. */
  scriptPath: string;
  scriptName: string;
  /** HTML served for every non-script request. */
  shellHtml: () => string;
}

export interface BootedBundleRenderer {
  page: Page;
  pageErrors(): string[];
  sent(): Promise<Record<string, unknown>[]>;
  receive(msg: Record<string, unknown>): Promise<void>;
}

/** Shared bundle boot: shim, bundle route, document load and message capture. */
export async function bootBundleRenderer(context: BrowserContext, opts: BundleBootOptions): Promise<BootedBundleRenderer> {
  await installVsCodeShim(context);

  await context.route(`${opts.host}**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/${opts.scriptName}`) {
      await route.fulfill({ contentType: "text/javascript", body: readFileSync(opts.scriptPath, "utf8") });
    } else {
      await route.fulfill({ contentType: "text/html", body: opts.shellHtml() });
    }
  });

  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto(opts.host);

  const sent = () => readMessages(page);
  const receive = (msg: Record<string, unknown>) => page.evaluate((m) => window.postMessage(m, "*"), msg);
  return { page, pageErrors: () => errors, sent, receive };
}

export async function openRenderer(context: BrowserContext): Promise<Renderer> {
  const base = await bootBundleRenderer(context, {
    host: "http://webview.local/",
    scriptPath: WEBVIEW_JS,
    scriptName: "webview.js",
    shellHtml: () => `<!doctype html><html><head><meta charset="utf-8"><style>${PANEL_STYLES}</style></head><body><div id="app"></div><script src="/webview.js"></script></body></html>`,
  });
  const showChat = (overrides: Record<string, unknown> = {}) => base.receive({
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
    ...base,
    waitForMessage: (pred, opts) => waitForSentMessage(base, pred, opts),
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
  const base = await bootBundleRenderer(context, {
    host: "http://webview.local/",
    scriptPath: WEBVIEW_JS,
    scriptName: "webview.js",
    shellHtml: () => {
      const nonce = randomBytes(16).toString("hex");
      return `<!doctype html><html><head><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src ${imgSrc};">` +
        `<style nonce="${nonce}">${PANEL_STYLES}</style></head>` +
        `<body><div id="app"></div><script nonce="${nonce}" src="/webview.js"></script></body></html>`;
    },
  });
  const showChat = (overrides: Record<string, unknown> = {}) => base.receive({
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
    ...base,
    waitForMessage: (pred, opts) => waitForSentMessage(base, pred, opts),
    showChat,
  };
}

/** A `show-child` view message for a researcher child under `root1`; tests override the fields they exercise. */
export function showChild(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    t: "view",
    view: "show-child",
    chatId: "root1",
    childId: "ch-1",
    cwd: "/workspace/repo",
    designation: designationFor("Researcher"),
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

export interface ChildViewOptions {
  items?: Record<string, unknown>[];
  view?: Record<string, unknown>;
}

/** Activate the child view on a booted renderer and send its snapshot. */
export async function openChildView(target: Renderer | BrowserContext, opts: ChildViewOptions = {}): Promise<Renderer> {
  const r = "page" in target ? target : await openRenderer(target);
  await r.receive(opts.view ?? showChild());
  await r.receive({ t: "snapshot", chatId: "root1", childId: "ch-1", rev: 1, items: opts.items ?? [] });
  return r;
}
