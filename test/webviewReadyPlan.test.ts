// S08-F18: the pure `webview/ready` plan. These pin the branch order without a
// channel: bind refusal, open-chat priority, restore fall-through, consent and
// the re-present rules.

import assert from "node:assert/strict";
import type { ConsentPending } from "../src/server/handlers/launchConsent.js";
import {
  planWebviewReady,
  planWebviewReadyBind,
  type ReadyAction,
  type ReadyRegistry,
  type WebviewReadyAuthorized,
  type WebviewReadySnapshot,
} from "../src/server/webviewReadyPlan.js";

type ProjectSpec = { readonly chats?: readonly string[] };

function fakeRegistry(projects: Record<string, ProjectSpec>): ReadyRegistry {
  const project = (id: string) => Object.prototype.hasOwnProperty.call(projects, id) ? projects[id] : undefined;
  return {
    hasRuntime: id => project(id) !== undefined,
    hasApplication: id => project(id) !== undefined,
    hasChat: (id, chatId) => project(id)?.chats?.includes(chatId) === true,
    lastChatId: id => project(id)?.chats?.at(-1),
  };
}

function ready(projectId: string | null): WebviewReadyAuthorized {
  return { target: { projectId } };
}

function snapshot(overrides: Partial<WebviewReadySnapshot> = {}): WebviewReadySnapshot {
  return {
    boundProjectId: "p1",
    resolution: undefined,
    view: "welcome",
    focusedChatId: "",
    displayedChild: undefined,
    tabContextProjectId: undefined,
    consent: undefined,
    ...overrides,
  };
}

const CONSENT: ConsentPending = {
  chatId: "consent-1",
  projectId: "p1",
  agentName: "agent",
  agentDefinition: { command: "agent", args: [] },
  purpose: { kind: "launch" },
};

const registry = fakeRegistry({
  p1: { chats: ["chat-1"] },
  p2: { chats: ["chat-2"] },
});

describe("webview ready plan (S08-F18)", () => {
  it("binds only when a project is selected, unbinding a stateless connection first", () => {
    assert.deepEqual(
      planWebviewReadyBind(null, { resumeToken: "tok" }, { boundProjectId: undefined, holdsNoProjectState: true }),
      { kind: "none" },
    );
    assert.deepEqual(
      planWebviewReadyBind("p1", {}, { boundProjectId: undefined, holdsNoProjectState: true }),
      { kind: "bind", projectId: "p1", resumeToken: undefined, unbind: false },
    );
    assert.deepEqual(
      planWebviewReadyBind("p1", { resumeToken: "tok" }, { boundProjectId: "p2", holdsNoProjectState: true }),
      { kind: "bind", projectId: "p1", resumeToken: "tok", unbind: true },
    );
  });

  it("refuses to rebind a connection that holds another project's conversation", () => {
    const plan = planWebviewReadyBind("p1", {}, { boundProjectId: "p2", holdsNoProjectState: false });
    assert.equal(plan.kind, "refuse");
    assert.match(plan.kind === "refuse" ? plan.warn : "", /already holds another project/);
  });

  it("opens the chosen chat and child first, and pushes receipts after a resume", () => {
    const actions = planWebviewReady(
      ready("p1"),
      { openChatId: "chat-1", openChildId: "child-1" },
      snapshot({ boundProjectId: "p1", resolution: { resumed: true } }),
      registry,
    );
    assert.deepEqual(actions, [
      { kind: "presentChat", projectId: "p1", chatId: "chat-1" },
      { kind: "restoreChild", projectId: "p1", chatId: "chat-1", childId: "child-1" },
      { kind: "postReceipts" },
    ] satisfies ReadyAction[]);
  });

  it("a gone open chat falls back to the recorded surface and then says it is gone", () => {
    const actions = planWebviewReady(
      ready("p1"),
      { openChatId: "ghost", mountedChatId: "chat-1" },
      snapshot({ boundProjectId: "p1", resolution: { resumed: true }, tabContextProjectId: "p1" }),
      registry,
    );
    assert.deepEqual(actions, [
      { kind: "restoreSurface", projectId: "p1", mountedChatId: "chat-1" },
      { kind: "postReceipts" },
      { kind: "postNotice", notice: "restore.origin-gone" },
    ]);
  });

  it("restores the recorded surface on a resumed context", () => {
    const actions = planWebviewReady(
      ready("p1"),
      { mountedChatId: "chat-1" },
      snapshot({ resolution: { resumed: true }, tabContextProjectId: "p1" }),
      registry,
    );
    assert.deepEqual(actions, [
      { kind: "restoreSurface", projectId: "p1", mountedChatId: "chat-1" },
      { kind: "postReceipts" },
    ]);
  });

  it("a resumed context whose runtime is gone falls through to the restore arms", () => {
    const actions = planWebviewReady(
      ready("p1"),
      { restoreChatId: "chat-1" },
      snapshot({ resolution: { resumed: true }, tabContextProjectId: "gone" }),
      registry,
    );
    assert.deepEqual(actions, [{ kind: "presentChat", projectId: "p1", chatId: "chat-1" }]);
  });

  it("restores a live chat, refuses a foreign binding, and logs an unknown chat", () => {
    assert.deepEqual(
      planWebviewReady(ready("p1"), { restoreChatId: "chat-1" }, snapshot(), registry),
      [{ kind: "presentChat", projectId: "p1", chatId: "chat-1" }],
    );
    assert.deepEqual(
      planWebviewReady(ready("p1"), { restoreChatId: "chat-1" }, snapshot({ boundProjectId: "p2" }), registry),
      [{ kind: "logWarn", message: "channel: webview/ready restore refused — the connection is bound to another project" }],
    );
    assert.deepEqual(
      planWebviewReady(ready("p1"), { restoreChatId: "ghost" }, snapshot(), registry),
      [
        { kind: "logWarn", message: "channel: webview/ready restore refused for unknown chat" },
        { kind: "postNotice", notice: "chat.previous-not-live" },
      ],
    );
  });

  it("an unknown restore still reaches the consent re-presentation", () => {
    const actions = planWebviewReady(
      ready("p1"),
      { restoreChatId: "ghost" },
      snapshot({ view: "consent", consent: CONSENT }),
      registry,
    );
    assert.deepEqual(actions, [
      { kind: "logWarn", message: "channel: webview/ready restore refused for unknown chat" },
      { kind: "postNotice", notice: "chat.previous-not-live" },
      { kind: "sendConsent", projectId: "p1", pending: CONSENT },
    ]);
  });

  it("a reload restore returns to the launcher", () => {
    assert.deepEqual(
      planWebviewReady(ready("p1"), { reloadRestore: true }, snapshot(), registry),
      [{ kind: "showLauncher" }, { kind: "postWelcome" }],
    );
  });

  it("keeps a displayed child and otherwise picks the focused then the latest chat", () => {
    assert.deepEqual(
      planWebviewReady(
        ready("p1"),
        {},
        snapshot({ view: "show-child", displayedChild: { chatId: "chat-1", childId: "child-1" }, focusedChatId: "chat-1" }),
        registry,
      ),
      [{ kind: "presentChild", projectId: "p1", chatId: "chat-1", childId: "child-1" }],
    );
    assert.deepEqual(
      planWebviewReady(ready("p1"), {}, snapshot({ focusedChatId: "chat-1" }), fakeRegistry({ p1: { chats: ["a", "chat-1", "b"] } })),
      [{ kind: "presentChat", projectId: "p1", chatId: "chat-1" }],
    );
    assert.deepEqual(
      planWebviewReady(ready("p1"), {}, snapshot({ focusedChatId: "ghost" }), fakeRegistry({ p1: { chats: ["a", "b"] } })),
      [{ kind: "presentChat", projectId: "p1", chatId: "b" }],
    );
  });

  it("re-presents a consent card only for a consent view with a live runtime", () => {
    assert.deepEqual(
      planWebviewReady(ready(null), {}, snapshot({ view: "consent", consent: CONSENT, boundProjectId: "p1" }), registry),
      [{ kind: "sendConsent", projectId: "p1", pending: CONSENT }],
    );
    assert.deepEqual(
      planWebviewReady(ready(null), {}, snapshot({ view: "consent", consent: CONSENT, boundProjectId: "gone" }), registry),
      [],
    );
  });

  it("re-presents the focused chat of a bound connection when the ready names no project", () => {
    assert.deepEqual(
      planWebviewReady(
        ready(null),
        {},
        snapshot({ boundProjectId: "p1", view: "show-chat", focusedChatId: "chat-1" }),
        registry,
      ),
      [{ kind: "presentChat", projectId: "p1", chatId: "chat-1" }],
    );
  });
});
