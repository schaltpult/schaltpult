// Extracted from ./handlersFilesCaptured.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): files/captured/tool handler unit tests through a fake ctx.

import assert from "node:assert/strict";
import { createCapturedBodyStore } from "../src/host/capturedBodyStore.js";
import type { AuthorizedCommand } from "../src/server/authority/types.js";
import type { ToolItem } from "../src/timeline/reducer.js";
import { createFakeProject, createFakeProjects } from "./support/fakeRootChannel.js";
import {
  createFilesCapturedHandlers,
  type FilesCapturedHandlers,
  type FilesCapturedHandlersCtx,
} from "../src/server/handlers/filesCaptured.js";

type Authorized<C extends AuthorizedCommand["command"]> = Extract<AuthorizedCommand, { command: C }>;

function toolItem(): ToolItem {
  return {
    type: "tool",
    id: "row-1",
    toolCallId: "tool-1",
    title: "",
    kind: "other",
    status: "done",
    content: "",
    html: "",
    rawInput: "input",
    canCancel: true,
    locations: [{ path: "/work/p1/a.ts", line: 3 }],
    diffs: [{
      path: "a.ts",
      oldText: "old",
      newText: "new",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: "old",
      newHtml: "new",
      previewHtml: "",
    }],
  };
}

type Fixture = {
  handlers: FilesCapturedHandlers;
  frames: unknown[];
  logs: string[];
};

function fixture(withRoot = true): Fixture {
  const frames: unknown[] = [];
  const logs: string[] = [];
  const project = createFakeProject("p1", withRoot ? [{ chatId: "chat-1", items: [toolItem()] }] : []);
  const ctx: FilesCapturedHandlersCtx = {
    deps: {
      projects: createFakeProjects(project),
    },
    capturedStore: createCapturedBodyStore(),
    tabId: "tab-1",
    send: message => { frames.push(message); },
    post: message => { frames.push(message); },
    log: line => { logs.push(line); },
    runSafely: (_label, work) => { void work; },
    projectPathField: raw => (typeof raw === "string" ? { path: raw } : {}),
    capturedRetry: () => {},
    capturedRefusal: (projectId, chatId, toolCallId, side, reason) => {
      frames.push({ t: "captured/refused", projectId, chatId, toolCallId, side, reason });
    },
    capturedCopyOutcome: () => {},
    displayedChildIdFor: () => undefined,
  };
  const handlers = createFilesCapturedHandlers(ctx);
  return { handlers, frames, logs };
}

describe("8E1 filesCaptured handlers", () => {

  it("rejects a command outside the family at compile time", () => {
    const fx = fixture();
    const outside: Authorized<"settings/read"> = { command: "settings/read", target: { kind: "settings", projectId: "p1" } };
    // @ts-expect-error settings/read is outside the files/captured family
    fx.handlers.handle(outside);
    assert.ok(fx.handlers);
  });
});
