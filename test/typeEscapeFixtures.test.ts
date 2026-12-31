// Focused tests for the shared typed fixtures that replaced test-local casts:
// the full-surface MessageCenter fake, interaction-card builders, panel stubs,
// attachment drafts and the panel-host chat/binding accessors.
import assert from "node:assert/strict";
import type { ChatViewState } from "../src/chat/chatTypes.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import { createFakeMessageCenter } from "./support/fakeMessageCenter.js";
import { elicitationCard, permissionCard, settledElicitation } from "./support/interactionCards.js";
import { hostDepsStub, registryStub } from "./support/panelStubs.js";
import { descriptor } from "./support/attachmentDraft.js";
import { chatOf, waitForBinding, disposeAll, disposeHost, type HostHarness } from "./support/panelHostHarness.js";
import { disposeTrackedHosts, trackHost } from "./support/panelHostLifecycle.js";
import { chatViewState, fakeChat } from "./support/fakeChat.js";
import { catalogEntry } from "./support/agentFixtures.js";
import { agentProjectsStub, menuHostStub, tuiClientStub, tuiStub } from "./support/tuiStubs.js";
import { waitForTabResume } from "./support/standaloneApi.js";
import type { Frame, WsClient } from "./support/wsClient.js";
import { IDENTITY, acceptedRecord, failedRecord, memoryStore } from "./support/submissionFixtures.js";
import {
  appendFrame,
  failedWorkFrame,
  failedWorkOutcomeFrame,
  interactionsFrame,
  snapshotFrame,
  submissionStateFrame,
  turnFrame,
  unseenFrame,
  viewFrame,
} from "./support/frames.js";

describe("support/fakeMessageCenter", () => {
  it("implements all seven MessageCenter methods and records every call", () => {
    const center = createFakeMessageCenter();
    const scope = { kind: "project", projectId: "p1" } as const;
    assert.equal(center.raise("internal.unexpected", scope), undefined);
    center.raise("internal.unexpected", scope, undefined, { key: "custom", targetTabId: "tab-1" });
    assert.deepEqual(center.raised, [
      { code: "internal.unexpected", scope, params: undefined, opts: undefined },
      { code: "internal.unexpected", scope, params: undefined, opts: { key: "custom", targetTabId: "tab-1" } },
    ]);
    assert.equal(center.clear("k"), false);
    assert.deepEqual(center.cleared, ["k"]);
    assert.equal(center.clearScope({ kind: "chat", chatId: "c1" }), 0);
    assert.deepEqual(center.clearedScopes, [{ kind: "chat", chatId: "c1" }]);
    assert.deepEqual(center.snapshot({ chatId: "c1" }), []);
    assert.deepEqual(center.snapshotViews, [{ chatId: "c1" }]);
    assert.equal(center.clearTab("tab-1"), 0);
    assert.deepEqual(center.clearedTabs, ["tab-1"]);
    assert.equal(center.dismiss("k", 2), false);
    assert.deepEqual(center.dismissed, [{ key: "k", episode: 2 }]);
    assert.equal(center.get("k"), undefined);
    assert.deepEqual(center.getKeys, ["k"]);
  });
});

describe("support/interactionCards", () => {
  it("permissionCard fills the full RegisterPendingInteraction fields and applies overrides", () => {
    const card = permissionCard({ interactionId: "i2", options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }] });
    assert.equal(card.kind, "permission");
    assert.equal(card.requestId, "req-1");
    assert.equal(card.interactionId, "i2");
    assert.equal(card.title, "Run command");
    assert.deepEqual(card.options, [{ optionId: "allow", name: "Allow", kind: "allow_once" }]);
    assert.deepEqual(card.locations, []);
  });

  it("elicitationCard and settledElicitation carry their required mode/message fields", () => {
    const pending = elicitationCard({ interactionId: "e9", mode: "url", message: "open", url: "https://x.test/" });
    assert.equal(pending.kind, "elicitation");
    assert.equal(pending.requestId, "req-1");
    assert.equal(pending.mode, "url");
    assert.equal(pending.url, "https://x.test/");
    const settled = settledElicitation({ interactionId: "e10", outcome: "decline", finished: false });
    assert.equal(settled.outcome, "decline");
    assert.equal(settled.finished, false);
    assert.equal(settled.kind, "elicitation");
  });
});

describe("support/panelStubs", () => {
  it("registryStub supplies every ChatRegistry member and applies overrides", async () => {
    const registry = registryStub({
      get: (id) => id === "c1" ? { chatId: "c1", agentName: "a", cwd: "/w", chat: fakeChat({}) } : undefined,
    });
    assert.deepEqual(registry.all(), []);
    assert.equal(registry.get("c1")?.chatId, "c1");
    assert.equal(registry.get("missing"), undefined);
    assert.equal(registry.focused(), undefined);
    assert.equal(registry.closedRecently("c1"), false);
    await registry.close("c1");
    await registry.shutdownAll({ kind: "await-retirement" });
    assert.throws(() => registry.register({
      agentName: "a",
      cwd: "/w",
      agentDefinition: { command: "x" },
      deps: { ...hostDepsStub(), emit: () => {}, onStateChange: () => {} },
    }), /not configured/);
  });

  it("hostDepsStub supplies the required HostAggregateDeps seams and applies overrides", () => {
    const deps = hostDepsStub();
    assert.throws(() => deps.spawnAgent({ command: "x" }, "/w"), /spawnAgent is not configured/);
    assert.equal(typeof deps.createConnection, "function");
    assert.equal(typeof deps.initialize, "function");
    const override = hostDepsStub({ spawnAgent: () => { throw new Error("override"); } });
    assert.throws(() => override.spawnAgent({ command: "x" }, "/w"), /override/);
  });
});

describe("support/attachmentDraft", () => {
  it("descriptor pins the full AttachmentDraft shape", () => {
    const file = descriptor("a1", "one.txt");
    assert.deepEqual(file, { id: "a1", name: "one.txt", size: 0, kind: "file", bytes: new Uint8Array() });
    const image = descriptor("a2", "pic.png", "image");
    assert.equal(image.kind, "image");
  });
});

describe("support/panelHost chat accessors", () => {
  const viewState = (binding: SessionBinding): ChatViewState => ({
    lifecycle: { phase: "ready" },
    turn: { phase: "idle" },
    binding,
    background: [],
    sendNowOffered: false,
    sendNowDefault: false,
    turnIdentity: { status: "absent" },
  });

  it("chatOf returns the registered chat and throws for an unknown id", () => {
    let binding: SessionBinding = { state: "provisional", intent: { kind: "first-send" } };
    const chat = fakeChat({ state: () => viewState(binding) });
    const h = { registry: registryStub({
      get: (id) => id === "c1" ? { chatId: "c1", agentName: "a", cwd: "/w", chat } : undefined,
    }) };
    assert.equal(chatOf(h, "c1"), chat);
    assert.throws(() => chatOf(h, "missing"), /no chat registered/);
    assert.equal(binding.state, "provisional");
  });

  it("waitForBinding resolves with the binding once it reaches the requested state", async () => {
    let binding: SessionBinding = { state: "provisional", intent: { kind: "first-send" } };
    const chat = fakeChat({ state: () => viewState(binding) });
    const h = { registry: registryStub({
      get: (id) => id === "c1" ? { chatId: "c1", agentName: "a", cwd: "/w", chat } : undefined,
    }) };
    const waiting = waitForBinding(h, "c1", "established");
    binding = { state: "established", sessionId: "s1", intent: { kind: "first-send" } };
    const bindingNow = await waiting;
    assert.equal(bindingNow.state, "established");
  });
});

describe("support/panelHostHarness dispose helpers", () => {
  it("disposeHost awaits every registry chat then disposes the host subscriptions", async () => {
    const order: string[] = [];
    const h = {
      registry: {
        all: () => [
          { chat: { dispose: async () => { await Promise.resolve(); order.push("a"); } } },
          { chat: { dispose: async () => { order.push("b"); } } },
        ],
      },
      dispose: () => { order.push("host"); },
    } as unknown as HostHarness;
    await disposeHost(h);
    assert.deepEqual(order.slice().sort(), ["a", "b", "host"]);
    assert.equal(order.at(-1), "host", "host subscriptions dispose after the chats");
    assert.equal(disposeAll, disposeHost, "disposeAll is the legacy alias");
  });

  it("disposeHost still releases host subscriptions when a chat dispose rejects", async () => {
    let hostDisposed = false;
    const h = {
      registry: { all: () => [{ chat: { dispose: async () => { throw new Error("close failed"); } } }] },
      dispose: () => { hostDisposed = true; },
    } as unknown as HostHarness;
    await assert.rejects(() => disposeHost(h), /close failed/);
    assert.equal(hostDisposed, true);
  });

  it("trackHost disposers run once and a failing disposer does not skip the others", async () => {
    let first = 0;
    let second = 0;
    trackHost(async () => { first += 1; });
    await disposeTrackedHosts();
    assert.equal(first, 1);
    await disposeTrackedHosts();
    assert.equal(first, 1, "the tracked list is cleared after draining");

    trackHost(async () => { throw new Error("bad dispose"); });
    trackHost(async () => { second += 1; });
    await assert.rejects(disposeTrackedHosts(), /bad dispose/);
    assert.equal(second, 1, "later tracked hosts still dispose");
  });
});

describe("support/catalogEntry and fakeChat state", () => {
  it("catalogEntry fills a complete CatalogEntry and merges overrides", () => {
    const entry = catalogEntry("demo");
    assert.equal(entry.name, "demo");
    assert.deepEqual(entry.agentDefinition, { command: "mock" });
    assert.equal(catalogEntry("v2", { agentDefinition: { command: "x", args: ["-a"] }, scope: "project" }).scope, "project");
    const state = chatViewState({ sessionId: "s1" });
    assert.equal(state.sessionId, "s1");
    assert.equal(state.lifecycle.phase, "ready");
    assert.equal(fakeChat({ state: () => state }).state().sessionId, "s1");
  });
});

describe("support/submissionFixtures", () => {
  it("memoryStore/acceptedRecord/failedRecord capture the shared identity", () => {
    const store = memoryStore();
    const accepted = acceptedRecord(store.accept({ identity: IDENTITY, actionId: "a", text: "hello", draftRevision: 1 }));
    assert.equal(accepted.outcome, "accepted");
    assert.equal(accepted.identity.tabId, "tab-1");
    const failed = failedRecord(store, IDENTITY, "b", "two!");
    assert.equal(failed.outcome, "failed");
    assert.equal(store.byOwner(IDENTITY.tabId).length, 2);
  });
});

describe("support/frames", () => {
  it("builds typed frames with the contract's defaults and applies overrides", () => {
    assert.deepEqual(viewFrame("c1"), { t: "view", view: "show-chat", chatId: "c1", cwd: "/" });
    assert.equal(viewFrame("c1", { draft: "x" }).draft, "x");
    assert.deepEqual(turnFrame("c1", "running"), { t: "turn", chatId: "c1", phase: "running", ready: true });
    assert.equal(turnFrame("c1", "waiting", { ready: false }).ready, false);
    assert.equal(snapshotFrame("c1", []).rev, 1);
    assert.equal(snapshotFrame("c1", [], { rev: 4 }).rev, 4);
    const appended = appendFrame("c1", { type: "agent", id: "a1", text: "hi" }, { rev: 2 });
    assert.equal(appended.op.kind, "append");
    assert.equal(appended.rev, 2);
    assert.deepEqual(interactionsFrame("c1").interactions, []);
    assert.deepEqual(unseenFrame("c1", null).firstUnseen, null);
    assert.equal(submissionStateFrame("c1", "accepted").state, "accepted");
    assert.deepEqual(failedWorkFrame("c1", []).rows, []);
    assert.equal(failedWorkOutcomeFrame("c1", { kind: "pending", recoveryId: "r1" }).kind, "pending");
  });
});

describe("support/tuiStubs", () => {
  it("tuiStub fills every TUI member with inert defaults and the requested terminal size", () => {
    const tui = tuiStub({ rows: 40, columns: 120 });
    assert.equal(tui.terminal.rows, 40);
    assert.equal(tui.terminal.columns, 120);
    assert.deepEqual(tui.render(10), []);
    tui.requestRender();
    assert.equal(tui.hasOverlay(), false);
    const unsubscribe = tui.addInputListener(() => undefined);
    unsubscribe();
  });

  it("tuiClientStub fills every TuiClient member and applies typed overrides", async () => {
    const client = tuiClientStub();
    assert.deepEqual(client.project, { projectId: "p", canonicalDir: "/p" });
    assert.equal(client.connection(), "offline");
    assert.equal(client.usable(), false);
    assert.deepEqual(client.projects(), { groups: undefined, current: false });
    assert.deepEqual(client.cards(), []);
    assert.deepEqual(client.messages(), []);
    assert.equal(client.emptyText(), undefined);
    assert.equal(client.openChat("c"), false);
    assert.equal(typeof client.command, "function");
    assert.equal(client.starting(), false);
    assert.deepEqual(await client.listFiles(""), []);
    assert.deepEqual(await client.readFile("a"), { text: "" });
    assert.equal(await client.earlierPrompts(), undefined);
    assert.deepEqual(await client.savedPrompts({ command: "chat/saved-prompts" }), { prompts: [] });
    assert.equal(await client.continueOptions(), undefined);
    assert.deepEqual(await client.permissionRules(), { rules: [] });
    assert.equal(client.keepsUnsent(), false);
    assert.equal(await client.queuedText("q"), undefined);
    assert.equal(client.unreadRow(), undefined);
    assert.equal(client.openChild("c", "x"), false);
    assert.equal(client.history(), undefined);
    assert.equal(client.branch(), undefined);
    assert.equal(client.projectCommand({ command: "settings/read" }), true);
    assert.equal(client.reset("x"), false);
    assert.equal(client.canOpenBrowser, false);
    assert.equal(client.stopDecision(), undefined);
    assert.deepEqual(client.unsent(), []);
    assert.equal(client.failed.first(), undefined);
    assert.equal(client.uncertain(), 0);
    assert.equal(client.resumed(), false);
    await client.dispose();

    const overridden = tuiClientStub({
      project: { projectId: "q", canonicalDir: "/q" },
      openChat: () => true,
      agentProjects: { own: () => ({ unfolded: true, index: 2 }) },
    });
    assert.deepEqual(overridden.project, { projectId: "q", canonicalDir: "/q" });
    assert.equal(overridden.openChat("c"), true);
    assert.deepEqual(await overridden.listFiles(""), []);
    assert.equal(overridden.agentProjects.own().unfolded, true);
    assert.equal(overridden.agentProjects.send("p", { command: "settings/read" }), false);
  });

  it("agentProjectsStub fills every agentProjects member and merges overrides", () => {
    const projects = agentProjectsStub();
    assert.deepEqual(projects.list(), []);
    assert.deepEqual(projects.own(), { unfolded: false, index: 0 });
    assert.deepEqual(projects.saved(), []);
    assert.equal(projects.send("p", { command: "settings/read" }), false);
    const expanded: string[] = [];
    const overridden = agentProjectsStub({ setExpanded: (id, value) => { expanded.push(`${id}:${String(value)}`); } });
    overridden.setExpanded("o", true);
    assert.deepEqual(expanded, ["o:true"]);
  });

  it("menuHostStub fills every MenuHost member and applies typed overrides", async () => {
    const host = menuHostStub();
    assert.equal(host.message(), "");
    assert.equal(host.append("x"), false);
    assert.equal(host.runCommand("compact"), false);
    assert.equal(host.insert("x"), false);
    assert.equal(host.displayMode("reasoning"), "auto");
    assert.deepEqual(host.keptTexts(), []);
    assert.equal(host.newFilePath("a.txt"), "a.txt");
    assert.deepEqual(host.view(), { agentsHidden: false });
    assert.equal(host.waiting(), 0);
    assert.equal(host.themeRefused(), false);
    assert.equal(typeof host.keys.name, "function");
    assert.equal(host.writeInEditor, undefined);
    assert.equal(host.editSettings, undefined);
    assert.equal(host.memory(), host.memory());
    assert.deepEqual(await host.browserLink().urls, []);
    assert.equal(await host.saveNew("a.txt", "x"), undefined);

    const overridden = menuHostStub({
      message: () => "typed",
      view: () => ({ agentsHidden: false, menuLayout: "flat" }),
    });
    assert.equal(overridden.message(), "typed");
    assert.equal(overridden.view().menuLayout, "flat");
    assert.deepEqual(overridden.keptTexts(), []);
  });
});

describe("support/standaloneApi waitForTabResume", () => {
  const reply = (frame: Frame): Pick<WsClient, "frames" | "waitFor"> => ({
    frames: [],
    waitFor: async () => frame,
  });

  it("narrows a valid tab/resume answer and rejects malformed fields", async () => {
    assert.deepEqual(await waitForTabResume(reply({ t: "tab/resume", status: "fresh", token: "tok" }), 0), {
      status: "fresh", token: "tok",
    });
    assert.deepEqual(
      await waitForTabResume(reply({ t: "tab/resume", status: "resumed", token: "tok", reason: "duplicate" }), 0, { label: "resume" }),
      { status: "resumed", token: "tok", reason: "duplicate" },
    );
    await assert.rejects(waitForTabResume(reply({ t: "tab/resume", status: "weird", token: "tok" }), 0), /unexpected status/);
    await assert.rejects(waitForTabResume(reply({ t: "tab/resume", status: "fresh" }), 0), /missing token/);
    await assert.rejects(waitForTabResume(reply({ t: "tab/resume", status: "resumed", token: "tok", reason: "lost" }), 0), /unexpected reason/);
  });
});
