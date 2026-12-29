// Shared child-view frames: the activation `show-child` view, the live
// `child-facts` patch and the strip's fact set, typed against the wire contract
// so a new required fact fails here once instead of in every child suite.

import type { ChildFactsView, ChildFrames } from "../../src/wire/protocol/children.js";

export type ChildStripViewFrame = Extract<ChildFrames, { t: "view" }>;
export type ChildStripFactsPatch = Extract<ChildFrames, { t: "child-facts" }>;

/** The inline cancel confirmation copy the browser host supplies. */
export const childStripConfirmation: NonNullable<ChildFactsView["cancelConfirmation"]> = {
  prompt: "Stop this subagent's current work?",
  confirm: "Cancel work",
  keep: "Keep waiting",
};

/** The child strip's fact set; tests override the fields they exercise. */
export function childStripFacts(patch: Partial<ChildFactsView> = {}): ChildFactsView {
  return {
    designation: "Subagent · Researcher",
    breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
    pinnedNotice: "This subagent's work is assigned by Root talk.",
    cancelPermitted: false,
    cancelPending: false,
    historical: false,
    usage: null,
    usageHistorical: false,
    dirs: {},
    ...patch,
  };
}

/** A `show-child` view frame for the child renderer suites. */
export function childStripView(
  chatId: string,
  childId: string,
  patch: Partial<ChildFactsView> = {},
): ChildStripViewFrame {
  return {
    t: "view",
    view: "show-child",
    chatId,
    childId,
    cwd: "/ws",
    draft: null,
    ...childStripFacts({
      ...patch,
      breadcrumb: patch.breadcrumb ?? [{ label: "Root talk", chatId }],
    }),
  };
}

/** A live `child-facts` patch frame for the child strip. */
export function childStripPatch(
  chatId: string,
  childId: string,
  patch: Partial<ChildFactsView> = {},
): ChildStripFactsPatch {
  return {
    t: "child-facts",
    chatId,
    childId,
    ...childStripFacts({
      ...patch,
      breadcrumb: patch.breadcrumb ?? [{ label: "Root talk", chatId }],
    }),
  };
}

/** A `show-child` view frame; untyped extra fields pass through for the suites
 * that also exercise additive frames (`unavailable`, `restored`, ...). */
export function showChildFrame(chatId: string, childId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...childStripView(chatId, childId, over as Partial<ChildFactsView>), ...over };
}
