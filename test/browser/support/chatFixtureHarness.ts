// Playwright side of the in-page chat fixture: load a built fixture bundle,
// mount it, and expose the Renderer-shaped operations the specs use.
import { readFileSync } from "node:fs";
import type { Browser, BrowserContext, BrowserContextOptions, Page } from "@playwright/test";
import { PANEL_STYLES } from "../../../src/webview/styles.js";
import { waitForSentMessage } from "./rendererAssertions.js";
import type { Renderer } from "./rendererHarness.js";
import type { ChatFixtureMountOptions } from "./chatFixtureApi.js";

export interface ChatFixturePage {
  page: Page;
  pageErrors(): string[];
  mount(id: string, options?: ChatFixtureMountOptions): Promise<void>;
  receive(id: string, message: unknown): Promise<void>;
  dispose(id: string): Promise<void>;
  reset(id?: string): Promise<void>;
  sent(id: string): Promise<Record<string, unknown>[]>;
}

/** Attach the chat fixture bundle to an existing page. */
export async function installChatFixturePage(
  page: Page,
  opts: { bundlePath: string; html: string; errors?: string[] },
): Promise<ChatFixturePage> {
  const errors = opts.errors ?? [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.setContent(opts.html);
  await page.addScriptTag({ content: readFileSync(opts.bundlePath, "utf8") });
  return {
    page,
    pageErrors: () => errors,
    mount: (id, options) => page.evaluate(([rootId, mountOptions]) => {
      window.__chatFixture!.mount(rootId, mountOptions);
    }, [id, options] as const),
    receive: (id, message) => page.evaluate(([rootId, msg]) => {
      window.__chatFixture!.receive(rootId, msg);
    }, [id, message] as const),
    dispose: (id) => page.evaluate((rootId) => {
      window.__chatFixture!.dispose(rootId);
    }, id),
    reset: (id) => page.evaluate((rootId) => {
      window.__chatFixture!.reset(rootId);
    }, id),
    sent: (id) => page.evaluate((rootId) => window.__chatFixture!.sent(rootId), id),
  };
}

/** Open a fresh page with the fixture bundle and optional body/styles. */
export async function openChatFixturePage(
  context: BrowserContext,
  opts: { bundlePath: string; bodyHtml?: string; styles?: string },
): Promise<ChatFixturePage> {
  const errors: string[] = [];
  const page = await context.newPage();
  return installChatFixturePage(page, {
    bundlePath: opts.bundlePath,
    errors,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>${opts.styles ?? PANEL_STYLES}</style></head><body>${opts.bodyHtml ?? '<div id="app"></div>'}</body></html>`,
  });
}

/** Mount the fixture and return the shared Renderer surface. */
export async function openFixtureRenderer(
  context: BrowserContext,
  opts: {
    bundlePath: string;
    id?: string;
    mountOptions?: ChatFixtureMountOptions;
    chatDefaults?: Record<string, unknown>;
  },
): Promise<Renderer> {
  const id = opts.id ?? "app";
  const fixturePage = await openChatFixturePage(context, {
    bundlePath: opts.bundlePath,
    bodyHtml: `<div id="${id}"></div>`,
  });
  await fixturePage.mount(id, opts.mountOptions);
  const receive = (msg: Record<string, unknown>) => fixturePage.receive(id, msg);
  const sent = () => fixturePage.sent(id);
  const showChat = (overrides: Record<string, unknown> = {}) => receive({
    t: "view",
    view: "show-chat",
    chatId: "c1",
    cwd: "/workspace/repo",
    bannerTitle: "agent",
    availableCommands: null,
    sessionOptions: { source: "none" },
    ...opts.chatDefaults,
    ...overrides,
  });
  return {
    page: fixturePage.page,
    pageErrors: () => fixturePage.pageErrors(),
    sent,
    waitForMessage: (pred, waitOpts) => waitForSentMessage({ sent }, pred, waitOpts),
    receive,
    showChat,
  };
}

/** Run `fn` against a fixture renderer in a leak-safe fresh context. */
export async function withFixtureRenderer<T>(
  browser: Browser,
  opts: {
    bundlePath: string;
    id?: string;
    mountOptions?: ChatFixtureMountOptions;
    chatDefaults?: Record<string, unknown>;
    contextOptions?: BrowserContextOptions;
  },
  fn: (r: Renderer) => Promise<T>,
): Promise<T> {
  const context = await browser.newContext(opts.contextOptions);
  try {
    return await fn(await openFixtureRenderer(context, opts));
  } finally {
    await context.close();
  }
}
