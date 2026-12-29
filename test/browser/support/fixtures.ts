// Shared Playwright fixtures for the built-renderer browser specs.
// Each fixture owns its browser context and closes it even when boot fails;
// tests request `renderer` / `overview` / `agents` / `backgroundHost` and
// configure context options through Playwright's built-in `test.use(...)`.
import {
  test as base,
  expect,
  type BrowserContext,
  type BrowserContextOptions,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
} from "@playwright/test";
import { openRenderer, openRendererCsp, type Renderer } from "./rendererHarness.js";
import { openOverviewRenderer, type OverviewRenderer } from "./overviewHarness.js";
import { openAgentsRenderer, type AgentsRenderer } from "./agentsHarness.js";
import { openBackgroundHost, type BackgroundHost } from "./backgroundHostHarness.js";
import { CSP_IMG_SRC } from "../../../src/webview/csp.js";

export interface BrowserFixtures {
  renderer: Renderer;
  overview: OverviewRenderer;
  agents: AgentsRenderer;
  cspRenderer: Renderer;
  backgroundHost: BackgroundHost;
  cspImgSrc: string | undefined;
}

type ContextOptionsInput = Pick<PlaywrightTestOptions, "viewport" | "reducedMotion" | "forcedColors" | "colorScheme" | "contrast" | "deviceScaleFactor" | "locale" | "timezoneId" | "userAgent" | "hasTouch" | "isMobile" | "javaScriptEnabled" | "offline" | "ignoreHTTPSErrors" | "permissions" | "extraHTTPHeaders" | "bypassCSP" | "baseURL" | "httpCredentials" | "storageState">;

function contextOptions(env: ContextOptionsInput): BrowserContextOptions {
  return {
    viewport: env.viewport,
    reducedMotion: env.reducedMotion,
    forcedColors: env.forcedColors,
    colorScheme: env.colorScheme,
    contrast: env.contrast,
    deviceScaleFactor: env.deviceScaleFactor,
    locale: env.locale,
    timezoneId: env.timezoneId,
    userAgent: env.userAgent,
    hasTouch: env.hasTouch,
    isMobile: env.isMobile,
    javaScriptEnabled: env.javaScriptEnabled,
    offline: env.offline,
    ignoreHTTPSErrors: env.ignoreHTTPSErrors,
    permissions: env.permissions,
    extraHTTPHeaders: env.extraHTTPHeaders,
    bypassCSP: env.bypassCSP,
    baseURL: env.baseURL,
    httpCredentials: env.httpCredentials,
    storageState: env.storageState,
  };
}

type FixtureEnv = PlaywrightTestArgs & PlaywrightTestOptions & PlaywrightWorkerArgs & PlaywrightWorkerOptions & BrowserFixtures;

export const test = base.extend<BrowserFixtures>({
  cspImgSrc: [undefined, { option: true }],
  renderer: async ({ browser, viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }, use) => {
    const context = await browser.newContext(contextOptions({ viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }));
    try {
      await use(await openRenderer(context));
    } finally {
      await context.close();
    }
  },
  overview: async ({ browser, viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }, use) => {
    const context = await browser.newContext(contextOptions({ viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }));
    try {
      await use(await openOverviewRenderer(context));
    } finally {
      await context.close();
    }
  },
  agents: async ({ browser, viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }, use) => {
    const context = await browser.newContext(contextOptions({ viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }));
    try {
      await use(await openAgentsRenderer(context));
    } finally {
      await context.close();
    }
  },
  cspRenderer: async ({ browser, cspImgSrc, viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }, use) => {
    const context = await browser.newContext(contextOptions({ viewport, reducedMotion, forcedColors, colorScheme, contrast, deviceScaleFactor, locale, timezoneId, userAgent, hasTouch, isMobile, javaScriptEnabled, offline, ignoreHTTPSErrors, permissions, extraHTTPHeaders, bypassCSP, baseURL, httpCredentials, storageState }));
    try {
      await use(await openRendererCsp(context, cspImgSrc ?? CSP_IMG_SRC));
    } finally {
      await context.close();
    }
  },
  backgroundHost: async ({ browser }, use) => {
    const host = await openBackgroundHost(browser);
    try {
      await use(host);
    } finally {
      await host.close();
    }
  },
});

export { expect };

/**
 * Register a test whose built-in Playwright context options differ from the
 * file default (`viewport`, `reducedMotion`, `forcedColors`, ...). The empty
 * describe keeps the test's title path unchanged in lists and the tier manifest.
 */
export function testWithOptions(
  name: string,
  options: Partial<PlaywrightTestOptions> & Partial<Pick<BrowserFixtures, "cspImgSrc">>,
  body: (fixtures: FixtureEnv) => Promise<void>,
): void {
  test.describe("", () => {
    test.use(options);
    test(name, body);
  });
}

/**
 * Run `fn` against a freshly booted renderer, closing its context on both
 * setup failure and completion. For tests that need several sequential or
 * simultaneous contexts where a single fixture cannot be used.
 */
export async function withRenderer<T>(
  browser: FixtureEnv["browser"],
  options: BrowserContextOptions,
  fn: (r: Renderer) => Promise<T>,
): Promise<T> {
  const context: BrowserContext = await browser.newContext(options);
  try {
    return await fn(await openRenderer(context));
  } finally {
    await context.close();
  }
}
