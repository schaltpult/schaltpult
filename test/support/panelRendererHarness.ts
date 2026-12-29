// Shared plumbing for the panel-host suites that also drive the real compiled
// renderer in the fake DOM: the vscode namespace, the cache-safe panel loader
// and the renderer bundle bootstrap.

import { createVscodeApi, loadWithVscodeStub, PANEL_MODULE_PATTERNS } from "./vscodeStub.js";
import { loadWebviewModule, type MinimalContext } from "./fakeDom.js";

/** The vscode namespace for a panel driven beside the fake-DOM renderer. */
export function createRendererPanelVscodeApi(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return createVscodeApi(overrides);
}

function matches(key: string, patterns: readonly (string | RegExp)[]): boolean {
  return patterns.some((pattern) =>
    pattern instanceof RegExp ? pattern.test(key) : key === pattern || key.endsWith(pattern));
}

/** Require the compiled panel with `api` as `vscode`, saving and restoring the
 * panel module cache entries even when loading or `fn` throws. */
export function loadPanelWithFreshModules<T>(
  options: { api: unknown; bust?: readonly (string | RegExp)[] },
  fn: (panelModule: { createPanel(context: unknown, deps: unknown): T }) => T,
): T {
  const patterns = options.bust ?? PANEL_MODULE_PATTERNS;
  const cache = require.cache as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  for (const key of Object.keys(cache)) {
    if (!matches(key, patterns)) continue;
    saved.set(key, cache[key]);
    delete cache[key];
  }
  try {
    return loadWithVscodeStub({ api: options.api, bust: patterns }, () => {
      const panelPath = require.resolve("../../src/vscode/panel.js");
      const panelModule = require(panelPath) as {
        createPanel(context: unknown, deps: unknown): T;
      };
      return fn(panelModule);
    });
  } finally {
    for (const key of Object.keys(cache)) {
      if (matches(key, patterns)) delete cache[key];
    }
    for (const [key, entry] of saved) cache[key] = entry;
  }
}

/** Load the compiled webview renderer into `env`, wiring its host channel. */
export function mountRendererBundle(
  env: MinimalContext,
  options: {
    acquireVsCodeApi(): unknown;
    onWindowMessage(handler: (event: { data: unknown }) => void): void;
  },
): void {
  loadWebviewModule({
    ...env.context,
    acquireVsCodeApi: options.acquireVsCodeApi,
    window: {
      ...(env.context.window as Record<string, unknown>),
      addEventListener: (type: string, handler: (event: { data: unknown }) => void) => {
        if (type !== "message") return;
        options.onWindowMessage(handler);
      },
    },
  });
}
