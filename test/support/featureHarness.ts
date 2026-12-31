// Shared harness for the compiled webapp feature factories: loads one feature
// module through the fake DOM, builds the real escape stack and a shell stub,
// and records observable calls for the suite's assertions.
import { join } from "node:path";
import { createEscapeStack, type EscapeStack } from "../../src/webapp/escapeStack.js";
import { loadWebviewModule, type MinimalContext } from "./fakeDom.js";

export { createEscapeStack, type EscapeStack } from "../../src/webapp/escapeStack.js";

export type RecordedCalls = {
  calls: string[];
  /** Record one already-formatted call label. */
  note(label: string): void;
};

export function recordedCalls(): RecordedCalls {
  const calls: string[] = [];
  return {
    calls,
    note: (label) => { calls.push(label); },
  };
}

export type ShellStub<Regions extends Record<string, unknown>> = {
  regions: Regions;
  showSurface(surface: string): void;
};

/** A shell-shaped stub owning the given region elements. */
export function createShellStub<Regions extends Record<string, unknown>>(
  regions: Regions,
  showSurface: (surface: string) => void = () => {},
): ShellStub<Regions> {
  return { regions, showSurface };
}

const FEATURE_MODULES = {
  launcher: ["launcherFeature.js", "createLauncherFeature"],
  palette: ["paletteFeature.js", "createPaletteFeature"],
  chatMount: ["chatMountFeature.js", "createChatMountFeature"],
  chatsFilter: ["chatsFilterFeature.js", "createChatsFilterFeature"],
} as const;

export type FeatureName = keyof typeof FEATURE_MODULES;

/** Load a compiled webapp feature module and call its factory with `ctx`. */
export function loadFeature<T>(
  name: FeatureName,
  env: MinimalContext,
  ctx: Record<string, unknown>,
): T {
  const [file, factory] = FEATURE_MODULES[name];
  const loaded = loadWebviewModule(
    env.context,
    join(__dirname, "..", "..", "src", "webapp", "features", file),
  ) as Record<string, (input: Record<string, unknown>) => unknown>;
  const create = loaded[factory];
  if (typeof create !== "function") throw new Error(`${file} does not export ${factory}`);
  return create(ctx) as T;
}
