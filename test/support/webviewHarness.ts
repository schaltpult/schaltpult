// Shared harness for the compiled timeline/tool-row renderer suites, typed
// against the production env/handle contracts so a rename fails at compile time.
import { ICON_SHAPES } from "../../src/webview/icons.js";
import type { TimelineEnv, TimelineView } from "../../src/webview/timelineTypes.js";
import type { ToolRowEnv, ToolRowHandle, ToolRowItem } from "../../src/webview/toolRowTypes.js";
import type { ViewPreferences } from "../../src/webview/viewPreferences.js";
import {
  mountChatViewHarness,
  type ChatMountViewHarnessOptions,
  type ChatMountViewHarness,
} from "./chatMountHarness.js";
import { asHTMLElement, loadSourceModule, plain, type Element, type MinimalContext } from "./fakeDom.js";

export { plain };

export type TimelineModule = {
  createTimelineView(el: HTMLElement, env: TimelineEnv): TimelineView;
  decorateCodeBlocks(body: HTMLElement, copyText?: (text: string) => Promise<"copied" | "copy-failed">): void;
};

/** Production handle with its fake-DOM root (the VM's HTMLElement is Element). */
export type FakeToolRowHandle = Omit<ToolRowHandle, "root"> & { root: Element };

export type ToolRowModule = {
  mountToolRow(item: ToolRowItem, env: ToolRowEnv): FakeToolRowHandle;
  createToolRowHost(env: ToolRowEnv): {
    build(item: ToolRowItem): HTMLElement;
    update(id: string, item: ToolRowItem): boolean;
    open(id: string): void;
    reResolve(id: string): void;
    dispose(id: string): boolean;
    copyOutcome(chatId: string, toolCallId: string, field: "input" | "output", outcome: "copied" | "missing" | "no-adapter" | "failed"): boolean;
  };
};

/** Load the compiled view-preferences module for a fake-DOM context. */
export function viewPreferencesModule(ctx: MinimalContext): { ViewPreferences: new () => ViewPreferences } {
  return loadSourceModule<{ ViewPreferences: new () => ViewPreferences }>(ctx, "src/webview/viewPreferences.js");
}

/** A fresh production ViewPreferences for a fake-DOM context. */
export function prefsFor(ctx: MinimalContext): ViewPreferences {
  const { ViewPreferences } = viewPreferencesModule(ctx);
  return new ViewPreferences();
}

/** Load the compiled timeline view module (create + decoration). */
export function loadTimelineModule(ctx: MinimalContext): TimelineModule {
  return loadSourceModule<TimelineModule>(ctx, "src/webview/timelineView.js");
}

/** The compiled createTimelineView factory. */
export function loadTimeline(ctx: MinimalContext): TimelineModule["createTimelineView"] {
  return loadTimelineModule(ctx).createTimelineView;
}

/** Load the compiled tool-row module (mount + host). */
export function loadToolRowModule(ctx: MinimalContext): ToolRowModule {
  return loadSourceModule<ToolRowModule>(ctx, "src/webview/toolRow.js");
}

/** The compiled mountToolRow factory. */
export function loadToolRow(ctx: MinimalContext): ToolRowModule["mountToolRow"] {
  return loadToolRowModule(ctx).mountToolRow;
}

/** A ToolRowEnv with the suite defaults; `sent` collects emitted intents. */
export function rowEnv(
  ctx: MinimalContext,
  overrides: Partial<ToolRowEnv> & { sent?: Record<string, unknown>[] } = {},
): ToolRowEnv & { sent: Record<string, unknown>[] } {
  const sent = overrides.sent ?? [];
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: (intent) => { sent.push(intent as unknown as Record<string, unknown>); },
    ...overrides,
    sent,
  };
}

/** A TimelineEnv with the suite defaults. */
export function timelineEnv(ctx: MinimalContext, overrides: Partial<TimelineEnv> = {}): TimelineEnv {
  return {
    chatId: () => "c1",
    scope: () => "root",
    prefs: prefsFor(ctx),
    emit: () => undefined,
    onCrashSeen: () => undefined,
    ...overrides,
  };
}

/** Mount the compiled timeline at a fresh mount point of `ctx`. */
export function mountTimeline(
  ctx: MinimalContext,
  overrides: Partial<TimelineEnv> = {},
): { el: Element; view: TimelineView } {
  const el = ctx.mountPoint("timeline");
  const view = loadTimelineModule(ctx).createTimelineView(asHTMLElement(el), timelineEnv(ctx, overrides));
  return { el, view };
}

/** Mount the compiled chat view on `ctx` (a fresh harness when none is given). */
export function mountChat(
  ctx: MinimalContext,
  options: Omit<ChatMountViewHarnessOptions, "env"> = {},
): ChatMountViewHarness {
  return mountChatViewHarness({ env: ctx, ...options });
}

/** The first path `d` attribute of a named production icon, or null. */
export function shapeD(name: keyof typeof ICON_SHAPES): string | null {
  const first = ICON_SHAPES[name][0];
  return first === undefined ? null : first[1].d ?? null;
}
