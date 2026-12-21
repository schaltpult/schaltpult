// Extracted from ./handlersSubagentControl.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E3 (R-1): fake-ctx unit tests for the directed-message and child-selection
// handler module. The aggregate revalidates grants; this module only maps its
// activation to the visible effect, so the effect arms and every "chat went
// away between authority and dispatch" refusal are pinned here. The directed
// counterpart lookup itself (unknown message, child-to-child, missing or root
// counterpart, unannounced peer) is pinned once in test/chatCommands.test.ts.


import type { CancelActivation } from "../src/subagents/cancellation.js";
import { childCancelEffect } from "../src/application/chatCommands.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import {
  createSubagentControlHandlers,
  type SubagentControlHandlersCtx,
} from "../src/server/handlers/subagentControl.js";
import type { ProjectRuntime } from "../src/server/projects.js";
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

describe("subagentControl handlers (8E3)", () => {

  it("rejects a command outside the subagent-control family at compile time", () => {
    const h = harness();
    const foreign: Extract<AuthorizedCommand, { command: "roots/ack" }> = {
      command: "roots/ack",
      target: { kind: "read", projectId: "p1", chatId: "chat-1", revision: 1 },
    };
    // @ts-expect-error roots/ack is not a subagent-control command
    h.handle(foreign);
  });
});
