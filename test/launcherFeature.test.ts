// 8F5 (R-3): the launcher feature factory on the shared fake DOM. The launcher
// is one of the moved modules that can be driven without a browser: its DOM
// contract, the open routing, the closed-catalog projection, the directory
// fact and the focus restore are real behaviour, not UI text.

import assert from "node:assert/strict";
import { Element, minimalContext, type MinimalContext } from "./support/fakeDom.js";
import {
  createEscapeStack,
  createShellStub,
  loadFeature,
  recordedCalls,
  type EscapeStack,
} from "./support/featureHarness.js";

type Selection = { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string };

type CatalogRecord = { name: string; description?: string; agentDefinition: { command: string; displayName?: string } };

type Launcher = {
  mount(): void;
  open(sourceChatId?: string): void;
  close(restoreFocus?: boolean): void;
  applyCatalog(projectId: string, entries: readonly CatalogRecord[]): void;
  directoryAvailable(directory: string): boolean;
  isOpen(): boolean;
  isStarting(): boolean;
  hasPendingStart(): boolean;
  setStarting(next: boolean): void;
  reopenAfterFailure(reason: string | undefined): boolean;
  connectionLost(): void;
  conversationPresented(chatId: string, startId?: string): void;
  clearPendingPrompt(): void;
};

type Recent = { id: string; canonicalDir: string; directory: "available" | "missing" | "unreachable" };

type Setup = {
  env: MinimalContext;
  launcher: Launcher;
  region: Element;
  calls: string[];
  posts: Array<Record<string, unknown>>;
  stack: EscapeStack;
  session: { selection: Selection; currentChatId: string | undefined };
  setSelection(next: Selection): void;
  setConnectionLive(next: boolean): void;
};

function setup(
  recentRecords: readonly Recent[] = [{ id: "p1", canonicalDir: "/work/p1", directory: "missing" }],
  options: { currentChatId?: string } = {},
): Setup {
  const env = minimalContext();
  const region = new Element("section");
  region.dataset.role = "launcher";
  env.root.append(region);
  const { calls, note } = recordedCalls();
  const posts: Array<Record<string, unknown>> = [];
  const stack = createEscapeStack();
  let connectionLive = true;
  const shell = createShellStub({ launcher: region }, (surface) => { note(`surface:${surface}`); });
  const session: { selection: Selection; currentChatId: string | undefined } = {
    selection: { kind: "absent" },
    currentChatId: options.currentChatId,
  };
  const launcher = loadFeature<Launcher>("launcher", env, {
    shell,
    escapeStack: stack,
    navigation: { release: () => { note("navigate-release"); } },
    session,
    lastOverviewSnapshot: () => undefined,
    recentRecords: () => recentRecords,
    catalogEntries: () => undefined,
    launcherEntries: (entries: readonly CatalogRecord[]) => entries.map((entry: CatalogRecord) => ({
      agentKey: entry.name,
      displayName: entry.agentDefinition.displayName ?? entry.name,
      title: entry.name,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
    })),
    loadLauncherAgents: async (projectId: string) => { note(`load:${projectId}`); },
    scopeForAgent: () => undefined,
    chatView: () => undefined,
    setDisplay: (state: string) => { note(`display:${state}`); },
    clearLoadingConversation: () => { note("clear-loading"); },
    postToHost: (message: Record<string, unknown>) => { note(`post:${String(message.command)}`); posts.push(message); },
    connectionIsUsable: () => connectionLive,
    openDrawer: (key: string) => { note(`drawer:${key}`); },
    openAgentManagement: () => { note("agent-management"); },
  });
  return {
    env, launcher, region, calls, posts, stack, session,
    setSelection: next => { session.selection = next; },
    setConnectionLive: next => { connectionLive = next; },
  };
}

describe("launcher feature (compiled module via shared fakeDom)", () => {

  it("opens the Projects drawer instead of the launcher without a bound project", () => {
    const { launcher, calls, stack } = setup();
    launcher.mount();
    launcher.open();
    assert.deepEqual(calls, ["drawer:projects"]);
    assert.equal(stack.isOpen("launcher"), false);
  });

  it("opens over the empty surface, loads the catalog and restores the invoker on close", () => {
    const { env, launcher, calls, stack, setSelection } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    const invoker = new Element("button");
    invoker.ownerDocument = env.document;
    env.root.append(invoker);
    invoker.focus();
    launcher.mount();
    launcher.open();
    assert.equal(stack.isOpen("launcher"), true);
    assert.deepEqual(calls, ["surface:launcher", "display:launcher", "clear-loading", "load:p1"]);
    assert.ok(env.document.activeElement !== null && env.document.activeElement !== invoker, "focus enters the launcher");
    launcher.close(true);
    assert.equal(stack.isOpen("launcher"), false);
    assert.deepEqual(calls.slice(4), ["surface:empty", "display:empty", "clear-loading"]);
    assert.equal(env.document.activeElement, invoker, "Cancel restores the invoking control");
  });

  it("reports the saved-project directory fact for the launcher prefill", () => {
    const { launcher, setSelection } = setup();
    assert.equal(launcher.directoryAvailable("/work/p1"), false, "no bound project");
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    assert.equal(launcher.directoryAvailable(""), false, "no directory");
    assert.equal(launcher.directoryAvailable("/work/p1"), false, "the saved record is missing");
    assert.equal(launcher.directoryAvailable("/elsewhere"), true, "an unrecorded directory stays available");
  });

  it("keeps the closed launcher select as the project catalog projection", () => {
    const { launcher, region, setSelection } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.applyCatalog("p1", [
      { name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } },
      { name: "beta", agentDefinition: { command: "/bin/b" } },
    ]);
    const select = region.find(el => el.id === "launcher-agent");
    assert.deepEqual(select?.children.map(option => option.getAttribute("value") ?? option.value), ["alpha", "beta"]);
    assert.equal(select?.children[0]?.textContent, "Alpha");
    assert.equal(select?.value, "alpha", "first entry preselects when the captured key is absent");
  });

  it("ignores a catalog for another project", () => {
    const { launcher, region, setSelection } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.applyCatalog("p2", [{ name: "alpha", agentDefinition: { command: "/bin/a" } }]);
    const select = region.find(el => el.id === "launcher-agent");
    assert.equal(select?.children.length, 0);
  });

  it("starts from Enter on a focused card and from the Start button", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    const catalog = [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }];
    launcher.open();
    launcher.applyCatalog("p1", catalog);
    const cards = region.find(el => el.id === "launcher-agents")!;
    const card = cards.children[0]!;
    card.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    assert.equal(posts.at(-1)?.name, "alpha");

    // A fresh open: the Start button takes the same path.
    launcher.setStarting(false);
    launcher.open();
    launcher.applyCatalog("p1", catalog);
    region.find(el => el.id === "launcher-start")!.click();
    assert.equal(posts.at(-1)?.command, "welcome/click");
    assert.equal(posts.at(-1)?.name, "alpha");
  });

  it("sends the first message through chat/send when the new conversation is presented, and keeps it on failure", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    const catalog = [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }];
    launcher.open();
    launcher.applyCatalog("p1", catalog);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "first prompt";
    // Shift+Enter leaves the launcher open for a newline.
    textarea.dispatch("keydown", { key: "Enter", shiftKey: true });
    assert.equal(posts.some(post => post.command === "welcome/click"), false);
    // Enter starts, then the shown conversation receives the normal send frame.
    textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    assert.equal(posts.at(-1)?.name, "alpha");
    const startId = String(posts.at(-1)?.startId);
    assert.ok(startId.length > 0, "a start with a first message carries a startId");
    launcher.conversationPresented("chat-9", startId);
    assert.equal(posts.at(-1)?.command, "chat/send");
    assert.equal(posts.at(-1)?.chatId, "chat-9");
    assert.equal(posts.at(-1)?.text, "first prompt");
    launcher.conversationPresented("chat-10", startId);
    assert.equal(posts.filter(post => post.command === "chat/send").length, 1, "the prompt is sent once");

    // A failed start reopens the launcher with the text still in the field.
    launcher.setStarting(false);
    launcher.open();
    launcher.applyCatalog("p1", catalog);
    const reopened = region.find(el => el.id === "launcher-first-message")!;
    assert.equal(reopened.value, "", "a fresh open starts empty");
    posts.length = 0;
    reopened.value = "keep me";
    reopened.dispatch("keydown", { key: "Enter" });
    const discardedStartId = String(posts.at(-1)?.startId);
    launcher.reopenAfterFailure("spawn failed");
    assert.equal(region.find(el => el.id === "launcher-first-message")!.value, "keep me");
    // A later conversation does not consume the discarded pending prompt.
    posts.length = 0;
    launcher.conversationPresented("chat-late", discardedStartId);
    assert.deepEqual(posts, []);
  });

  it("sends the first message only to the chat its own start created", () => {
    const { launcher, region, posts, setSelection } = setup(
      [{ id: "p1", canonicalDir: "/work/p1", directory: "available" }],
    );
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "first prompt";
    textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    const startId = String(posts.at(-1)?.startId);
    assert.ok(startId.length > 0, "the start minted a startId");
    assert.equal(launcher.hasPendingStart(), true);

    // Another tab's new conversation is presented meanwhile: it neither
    // consumes nor sends the prompt.
    launcher.conversationPresented("foreign-chat", "some-other-start");
    launcher.conversationPresented("foreign-chat-2");
    assert.deepEqual(posts.map(post => post.command), ["welcome/click"]);

    // The start's newly created conversation claims it once.
    launcher.conversationPresented("new-chat", startId);
    assert.equal(posts.at(-1)?.command, "chat/send");
    assert.equal(posts.at(-1)?.chatId, "new-chat");
    assert.equal(posts.at(-1)?.text, "first prompt");
    launcher.conversationPresented("new-chat-2", startId);
    launcher.conversationPresented("new-chat", "another-start");
    assert.equal(posts.filter(post => post.command === "chat/send").length, 1);
  });

  it("sends no startId when the launcher start carries no first message", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const card = region.find(el => el.id === "launcher-agents")!.children[0]!;
    card.dispatch("keydown", { key: "Enter" });
    const post = posts.at(-1);
    assert.equal(post?.command, "welcome/click");
    assert.equal("startId" in (post ?? {}), false, "no first message sends no startId");
  });

  it("treats a whitespace-only first message as none and sends other text unchanged", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = " \n\t ";
    textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    assert.equal("startId" in (posts.at(-1) ?? {}), false, "a blank first message sends no startId");

    launcher.setStarting(false);
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const again = region.find(el => el.id === "launcher-first-message")!;
    again.value = "  first  ";
    again.dispatch("keydown", { key: "Enter" });
    const startId = String(posts.at(-1)?.startId);
    assert.ok(startId.length > 0);
    launcher.conversationPresented("chat-w", startId);
    assert.equal(posts.at(-1)?.text, "  first  ", "the first message is not trimmed");
  });

  it("refuses a start while the connection is not live and keeps the launcher and typed message", () => {
    const { launcher, region, posts, stack, setSelection, setConnectionLive } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "keep this for later";
    setConnectionLive(false);
    const prevented = textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(prevented, true, "the refused Enter is consumed, not a newline");
    assert.equal(posts.some(post => post.command === "welcome/click"), false, "no start was posted");
    assert.equal(launcher.isStarting(), false);
    assert.equal(launcher.hasPendingStart(), false);
    assert.equal(launcher.isOpen(), true, "the launcher stays open");
    assert.equal(stack.isOpen("launcher"), true);
    assert.equal(textarea.value, "keep this for later", "the typed first message stays");
    const status = region.find(el => el.id === "launcher-status")!;
    assert.equal(status.textContent, "Connection lost — start again.");
    assert.equal(status.dataset.result, "refused");

    // The Start button takes the same single path.
    region.find(el => el.id === "launcher-start")!.click();
    assert.equal(posts.some(post => post.command === "welcome/click"), false);

    // Once the connection is live again the same typed message starts once.
    setConnectionLive(true);
    textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    assert.equal(launcher.isStarting(), true);
    const startId = String(posts.at(-1)?.startId);
    launcher.conversationPresented("fresh-chat", startId);
    assert.equal(posts.at(-1)?.command, "chat/send");
    assert.equal(posts.at(-1)?.text, "keep this for later");
  });

  it("does not open the launcher while the connection is not live", () => {
    const { launcher, stack, setSelection, setConnectionLive } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    setConnectionLive(false);
    launcher.open();
    assert.equal(stack.isOpen("launcher"), false);
    assert.equal(launcher.isOpen(), false);
  });

  it("connection loss during a pending start releases it and keeps the typed message", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "not for the old chat";
    textarea.dispatch("keydown", { key: "Enter" });
    const startId = String(posts.at(-1)?.startId);
    assert.equal(launcher.isStarting(), true);
    launcher.connectionLost();
    assert.equal(launcher.isStarting(), false, "the pending start is released");
    assert.equal(launcher.hasPendingStart(), false);
    assert.equal(launcher.isOpen(), true, "the pre-start launcher reopens");
    assert.equal(textarea.value, "not for the old chat", "the typed message stays");
    const status = region.find(el => el.id === "launcher-status")!;
    assert.equal(status.textContent, `Could not start the conversation: Connection lost — start again.`);
    assert.equal(status.dataset.result, "refused");
    posts.length = 0;
    launcher.conversationPresented("old-chat", startId);
    launcher.conversationPresented("any-chat", startId);
    assert.deepEqual(posts, [], "the released start never sends later");
  });

  it("keeps the pending first message when the launcher is reopened during its start", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "first prompt";
    textarea.dispatch("keydown", { key: "Enter" });
    assert.equal(posts.at(-1)?.command, "welcome/click");
    const startId = String(posts.at(-1)?.startId);
    posts.length = 0;

    // Reopening during the start leaves the field empty and sends nothing new.
    launcher.open();
    assert.equal(region.find(el => el.id === "launcher-first-message")!.value, "", "the pending text is not offered again");
    assert.equal(posts.length, 0, "reopening sends nothing");
    // The reopened launcher cannot start the pending text a second time.
    region.find(el => el.id === "launcher-start")!.click();
    assert.equal(posts.length, 0);

    // The chat that the original start creates still receives it exactly once.
    launcher.conversationPresented("new-chat", startId);
    assert.equal(posts.at(-1)?.command, "chat/send");
    assert.equal(posts.at(-1)?.chatId, "new-chat");
    assert.equal(posts.at(-1)?.text, "first prompt");
    launcher.conversationPresented("new-chat", startId);
    assert.equal(posts.filter(post => post.command === "chat/send").length, 1, "sent once");
  });

  it("clearing the pending prompt also drops the pending start", () => {
    const { launcher, region, posts, setSelection } = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    launcher.mount();
    launcher.open();
    launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
    const textarea = region.find(el => el.id === "launcher-first-message")!;
    textarea.value = "first prompt";
    textarea.dispatch("keydown", { key: "Enter" });
    const startId = String(posts.at(-1)?.startId);
    assert.equal(launcher.hasPendingStart(), true);
    launcher.clearPendingPrompt();
    assert.equal(launcher.hasPendingStart(), false);
    launcher.conversationPresented("new-chat", startId);
    assert.equal(posts.some(post => post.command === "chat/send"), false);
  });

  describe("the first message of a start outlives the form", () => {
    const START = "launcher-start";
    function started(text: string) {
      const h = setup([{ id: "p1", canonicalDir: "/work/p1", directory: "available" }]);
      h.setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
      h.launcher.mount();
      const open = (): void => {
        h.launcher.open();
        h.launcher.applyCatalog("p1", [{ name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } }]);
      };
      const field = h.region.find(el => el.id === "launcher-first-message")!;
      const start = (message: string): string => {
        open();
        field.value = message;
        h.region.find(el => el.id === START)!.click();
        return String(h.posts.at(-1)?.startId);
      };
      const sent = (): unknown[] => h.posts.filter(post => post.command === "chat/send").map(post => [post.chatId, post.text]);
      return { ...h, open, field, start, sent, startId: start(text) };
    }

    it("closing a reopened form leaves the start its message", () => {
      const h = started("do the work");
      h.open();
      h.launcher.close(true);
      h.launcher.conversationPresented("c1", h.startId);
      assert.deepEqual(h.sent(), [["c1", "do the work"]]);
    });

    it("a declined start gives the text back to the next form", () => {
      const h = started("do the work");
      h.launcher.setStarting(false);
      h.launcher.clearPendingPrompt();
      h.open();
      assert.equal(h.field.value, "do the work");
      h.launcher.close(true);
      h.open();
      assert.equal(h.field.value, "", "offered once");
    });

    it("a failure after the form was closed is left to the caller, and the text is kept", () => {
      const h = started("do the work");
      h.open();
      h.launcher.close(true);
      assert.equal(h.launcher.hasPendingStart(), true);
      assert.equal(h.launcher.reopenAfterFailure("spawn failed"), false);
      assert.equal(h.launcher.isOpen(), false, "it does not cover what the user went to");
      h.open();
      assert.equal(h.field.value, "do the work");
    });

    it("a reopened failure form keeps its text once, not in a later fresh form", () => {
      const h = started("do the work");
      assert.equal(h.launcher.reopenAfterFailure("spawn failed"), true);
      assert.equal(h.field.value, "do the work", "the reopened form shows the text");
      h.launcher.close(true);
      h.open();
      assert.equal(h.field.value, "", "the failed text is not offered again in a fresh form");
      assert.equal(h.launcher.hasPendingStart(), false);
    });

    it("a connection-loss reopened form keeps its text once, not in a later fresh form", () => {
      const h = started("do the work");
      h.launcher.connectionLost();
      assert.equal(h.field.value, "do the work");
      h.launcher.close(true);
      h.open();
      assert.equal(h.field.value, "");
    });

    it("two starts keep their own messages", () => {
      const h = started("first");
      h.open();
      h.launcher.close(true);
      const second = h.start("second");
      h.launcher.conversationPresented("c2", second);
      h.launcher.conversationPresented("c1", h.startId);
      assert.deepEqual(h.sent(), [["c2", "second"], ["c1", "first"]]);
    });
  });
});
