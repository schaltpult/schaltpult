// 56-13 (SUB-15, T-56-38): the per-tab child half of the view context.
// Viewports are stored one level deeper than the root (chat + child), so two
// children of one chat keep independent reading positions, and the browser-only
// child/viewport authority command has strict keys, bounds and membership.
//
// Pure: no sockets, no timers, no renderer.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createViewContext } from "../src/application/viewContext.js";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = randomBytes(8).toString("hex");
const ANNOUNCED = "c-child-researcher";

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 7 : undefined),
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    restartOfferedChatIds: () => [],
    childIdsByChat: projectId => (projectId === "p1" ? { c1: [ANNOUNCED], c2: ["c-other-announced"] } : {}) as Record<string, readonly string[]>,
    ...overrides,
  };
}

/** A root view state: a switch-away report is accepted while the child is gone. */
function rootState(): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: false,
    openChatIds: ["c1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

const present = (anchorItemId: string, pinned: boolean) => ({ kind: "present" as const, anchorItemId, pinned });
const anchor = (id: string, pinned = false) => ({ command: "child/viewport", projectId: "p1", tabId, chatId: "c1", childId: ANNOUNCED, anchorItemId: id, pinned });

/** RED (56-13): the child-id seam does not exist yet; the cast lets the
 * behaviour test compile and fail on its assertions instead of the build. */
type ChildViewportContext = {
  viewportOf(chatId: string, childId?: string): { kind: string; anchorItemId?: string; pinned?: boolean };
  setViewportOf(chatId: string, value: unknown, childId?: string): void;
};
const withChildViewport = (): ReturnType<typeof createViewContext> & ChildViewportContext =>
  createViewContext() as ReturnType<typeof createViewContext> & ChildViewportContext;

describe("child view context (56-13)", () => {
  it("stores independent viewports for the root, each child and the same anchor id", () => {
    const context = withChildViewport();
    context.setViewportOf("c1", present("root-anchor", true));
    context.setViewportOf("c1", present("shared-anchor", false), ANNOUNCED);
    context.setViewportOf("c1", present("shared-anchor", true), "c-child-silent");

    assert.deepEqual(context.viewportOf("c1"), present("root-anchor", true), "the one-argument root read is unchanged");
    assert.deepEqual(context.viewportOf("c1", ANNOUNCED), present("shared-anchor", false));
    assert.deepEqual(context.viewportOf("c1", "c-child-silent"), present("shared-anchor", true), "same anchor id, separate entry");
    assert.equal(context.viewportOf("c1", "c-child-unknown").kind, "absent");
  });

  it("clears only the named child viewport and keeps the one-argument behaviour exact", () => {
    const context = withChildViewport();
    context.setViewportOf("c1", present("root-anchor", false));
    context.setViewportOf("c1", present("child-anchor", false), ANNOUNCED);
    context.setViewportOf("c1", { kind: "absent" }, ANNOUNCED);
    assert.equal(context.viewportOf("c1", ANNOUNCED).kind, "absent");
    assert.deepEqual(context.viewportOf("c1"), present("root-anchor", false), "the root entry is untouched");

    context.select({ kind: "chat", chatId: "c1" });
    context.setViewport(present("selected-anchor", true));
    assert.deepEqual(context.viewport(), present("selected-anchor", true));
  });

  it("accepts child/viewport for an announced child of a known chat, even from the root view", () => {
    const verdict = validateCommandAuthority(anchor("child-anchor"), facts(), rootState());
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    const accepted = verdict.command as unknown as { command: string; target: unknown; payload?: unknown };
    assert.equal(accepted.command, "child/viewport");
    assert.deepEqual(accepted.target, { kind: "chat", projectId: "p1", chatId: "c1" });
    assert.deepEqual(
      accepted.payload,
      { childId: ANNOUNCED, anchorItemId: "child-anchor", pinned: false },
    );
  });

  it("accepts an absent anchor and a pinned boolean, and the 256-character anchor bound", () => {
    const absent = validateCommandAuthority({ ...anchor("x"), anchorItemId: undefined }, facts(), rootState());
    assert.equal(absent.ok, true);
    const longest = validateCommandAuthority(anchor("a".repeat(256), true), facts(), rootState());
    assert.equal(longest.ok, true);
  });

  it("refuses unknown, unannounced, foreign-chat, extra-key, bad-pinned, over-long, foreign-project and inactive-lease reports", () => {
    const refusals: [string, Record<string, unknown>, Partial<AuthorityFacts>?][] = [
      ["unknown child", { ...anchor("x"), childId: "c-not-here" }],
      ["unannounced child", { ...anchor("x"), childId: "ig:ignored" }],
      ["child of another chat", { ...anchor("x"), chatId: "c2", childId: ANNOUNCED }],
      ["extra key", { ...anchor("x"), values: { note: "x" } }],
      ["non-boolean pinned", { ...anchor("x"), pinned: "yes" }],
      ["over-long anchor", anchor("a".repeat(257))],
      ["foreign project", { ...anchor("x"), projectId: "p2" }],
      ["unknown chat", { ...anchor("x"), chatId: "c-missing" }],
    ];
    for (const [label, envelope, overrides] of refusals) {
      const verdict = validateCommandAuthority(envelope, facts(overrides), rootState());
      assert.equal(verdict.ok, false, label);
    }
    const inactive = validateCommandAuthority(anchor("x"), facts({ lease: () => "disconnected" }), rootState());
    assert.equal(inactive.ok, false, "no lease");
  });
});
