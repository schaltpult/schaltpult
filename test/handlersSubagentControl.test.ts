// 8E3 (R-1): fake-ctx unit tests for the directed-message and child-selection
// handler module. The aggregate revalidates grants; this module only maps its
// activation to the visible effect, so the effect arms and every "chat went
// away between authority and dispatch" refusal are pinned here. The directed
// counterpart lookup itself (unknown message, child-to-child, missing or root
// counterpart, unannounced peer) is pinned once in test/chatCommands.test.ts.

import assert from "node:assert/strict";
import type { CancelActivation } from "../src/subagents/cancellation.js";
import { childCancelEffect } from "../src/application/chatCommands.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import {
  createSubagentControlHandlers,
  type SubagentControlHandlersCtx,
} from "../src/server/handlers/subagentControl.js";
import type { ProjectRuntime } from "../src/server/projectTypes.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { createFakeProject, createFakeProjects, type FakeRoot } from "./support/fakeRootChannel.js";

type SubagentAuthorized = Extract<AuthorizedCommand, {
  command: "directed/open" | "child/select" | "child/cancel-work";
}>;

type Harness = {
  runtime: ProjectRuntime;
  presentedChildren: Array<{ chatId: string; childId: string }>;
  presentedRoots: string[];
  stale: Array<{ chatId: string; childId: string | undefined }>;
  notices: unknown[];
  handle(authorized: SubagentAuthorized): void;
};

function harness(options: {
  cancelChildWork?: (chatId: string, childId: string) => CancelActivation;
  root?: Partial<FakeRoot>;
} = {}): Harness {
  const project = createFakeProject(
    "p1",
    [{ chatId: "chat-1", ...(options.root ?? {}) }],
    { cancelChildWork: options.cancelChildWork },
  );
  const presentedChildren: Harness["presentedChildren"] = [];
  const presentedRoots: string[] = [];
  const stale: Harness["stale"] = [];
  const notices: unknown[] = [];
  const ctx = {
    deps: { projects: createFakeProjects(project) },
    send: message => { notices.push(message); },
    authorizedRuntime: () => project.runtime,
    presentChild: (_runtime, _application, chatId, childId) => { presentedChildren.push({ chatId, childId }); },
    presentLiveChat: (_runtime, _application, chatId) => { presentedRoots.push(chatId); },
    postChildStaleNotice: (chatId, childId) => { stale.push({ chatId, childId }); },
    childCancelEffect,
  } satisfies SubagentControlHandlersCtx;
  return {
    runtime: project.runtime,
    presentedChildren,
    presentedRoots,
    stale,
    notices,
    handle: createSubagentControlHandlers(ctx).handle,
  };
}

function directedItem(messageId: string, participants: { sender?: string; recipient?: string }): TimelineItem {
  return {
    type: "sessionMessage",
    id: `id-${messageId}`,
    messageId,
    participants,
    references: { state: "none" },
    content: "",
    html: "",
    label: "",
    identity: "known",
    link: { linkable: true, linkTitle: "" },
  };
}

function chatTarget(): Extract<SubagentAuthorized["target"], { kind: "chat" }> {
  return { kind: "chat", projectId: "p1", chatId: "chat-1" };
}

describe("subagentControl handlers (8E3)", () => {
  it("directed/open is inert when the project has no active application", () => {
    const h = harness();
    Object.assign(h.runtime, { application: () => undefined } satisfies Pick<ProjectRuntime, "application">);
    h.handle({ command: "directed/open", target: chatTarget(), intent: { command: "directed/open", messageId: "m", chatId: "chat-1" } });
    assert.deepEqual(h.presentedChildren, []);
  });

  it("directed/open is inert when the counterpart is not a live child node", () => {
    const h = harness({
      root: {
        sessionId: "root-session",
        items: [directedItem("m", { sender: "root-session", recipient: "child-session" })],
      },
    });
    h.handle({ command: "directed/open", target: chatTarget(), intent: { command: "directed/open", messageId: "m", chatId: "chat-1" } });
    assert.deepEqual(h.presentedChildren, []);
  });

  it("directed/open is inert when the chat left the registry", () => {
    const h = harness();
    h.handle({
      command: "directed/open",
      target: { kind: "chat", projectId: "p1", chatId: "ghost" },
      intent: { command: "directed/open", messageId: "m", chatId: "chat-1" },
    });
    assert.deepEqual(h.presentedChildren, []);
  });

  it("child/select presents the named child or the root", () => {
    const h = harness();
    h.handle({ command: "child/select", target: chatTarget(), intent: { command: "child/select", childId: "child-1", chatId: "chat-1" } });
    h.handle({ command: "child/select", target: chatTarget(), intent: { command: "child/select", chatId: "chat-1" } });
    assert.deepEqual(h.presentedChildren, [{ chatId: "chat-1", childId: "child-1" }]);
    assert.deepEqual(h.presentedRoots, ["chat-1"]);
  });

  it("child/select is inert for a chat that left the registry", () => {
    const h = harness();
    h.handle({
      command: "child/select",
      target: { kind: "chat", projectId: "p1", chatId: "ghost" },
      intent: { command: "child/select", childId: "child-1", chatId: "chat-1" },
    });
    assert.deepEqual(h.presentedChildren, []);
    assert.deepEqual(h.presentedRoots, []);
  });

  it("child/cancel-work posts nothing for a sent or already-pending activation", () => {
    for (const activation of [
      { kind: "sent", childSessionId: "s" },
      { kind: "already-pending", childSessionId: "s" },
    ] satisfies CancelActivation[]) {
      const h = harness({ cancelChildWork: () => activation });
      h.handle({ command: "child/cancel-work", target: chatTarget(), intent: { command: "child/cancel-work", childId: "child-1", chatId: "chat-1" } });
      assert.deepEqual(h.stale, []);
      assert.deepEqual(h.notices, []);
    }
  });

  it("child/cancel-work answers a refusal with the stale-action notice", () => {
    const h = harness({ cancelChildWork: () => ({ kind: "refused", reason: "not-a-member" }) });
    h.handle({ command: "child/cancel-work", target: chatTarget(), intent: { command: "child/cancel-work", childId: "child-1", chatId: "chat-1" } });
    assert.deepEqual(h.stale, [{ chatId: "chat-1", childId: "child-1" }]);
  });

  it("child/cancel-work answers a failed send with the row-local sentence", () => {
    const h = harness({ cancelChildWork: () => ({ kind: "send-failed", childSessionId: "s" }) });
    h.handle({ command: "child/cancel-work", target: chatTarget(), intent: { command: "child/cancel-work", childId: "child-1", chatId: "chat-1" } });
    assert.equal(h.notices.length, 1);
    assert.equal((h.notices[0] as { t?: string }).t, "notice");
  });

  it("child/cancel-work is inert when the chat left the registry", () => {
    const h = harness();
    h.handle({
      command: "child/cancel-work",
      target: { kind: "chat", projectId: "p1", chatId: "ghost" },
      intent: { command: "child/cancel-work", childId: "child-1", chatId: "chat-1" },
    });
    assert.deepEqual(h.stale, []);
    assert.deepEqual(h.notices, []);
  });
});
