// Agents discovery handlers: the six slot operations and openSavedSession refusal arms.
import assert from "node:assert/strict";
import { AGENTS_STATUS_TEXT } from "../src/server/agentsCopy.js";
import { createFakeProjects } from "./support/fakeRootChannel.js";
import type { ChatService } from "../src/application/chatService.js";
import { createViewContext } from "../src/application/viewContext.js";
import {
  CATALOG,
  agentsCommand,
  harness,
  projectWith,
  registryEntry,
  stateOf,
} from "./support/agentsDiscoveryHarness.js";

describe("agentsDiscovery handlers (8E3)", () => {
  it("dispatches the six slot operations through the per-connection session", async () => {
    const h = harness();
    const commands = [
      { command: "agents/toggle-expand", agentName: "agent" },
      { command: "agents/refresh", agentName: "agent" },
      { command: "agents/load-more", agentName: "agent" },
      { command: "agents/retry", agentName: "agent" },
      { command: "agents/consent", agentName: "agent" },
      { command: "agents/authenticate", agentName: "agent" },
    ] as const;
    for (const intent of commands) {
      h.handle(agentsCommand(intent.command, intent));
    }
    await h.flush();
    assert.deepEqual(h.calls, commands.map(intent => `handle:${intent.command}`));
  });

  it("agents/copy-result echoes the page's row outcome", () => {
    const h = harness();
    h.handle(agentsCommand("agents/copy-result", {
      command: "agents/copy-result",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
      outcome: "copied",
    }));
    assert.deepEqual(h.calls, ["copy:agent"]);
  });

  it("agents/forget-session runs the metadata forget through runSafely", async () => {
    const h = harness();
    h.handle(agentsCommand("agents/forget-session", {
      command: "agents/forget-session",
      agentName: "agent",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["forget:agent"]);
  });

  it("agents/delete-session runs through runSafely", async () => {
    const h = harness();
    h.handle(agentsCommand("agents/delete-session", {
      command: "agents/delete-session",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["delete:session-1"]);
  });

  it("agents/open-session clears the row status before opening", async () => {
    const h = harness();
    h.setOpenTarget(undefined);
    h.handle(agentsCommand("agents/open-session", {
      command: "agents/open-session",
      agentName: "agent",
      cwd: "/work",
      sessionId: "session-1",
    }));
    await h.flush();
    assert.deepEqual(h.calls, ["clear:agent"]);
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.sessionStale }]);
  });

  it("openSavedSession refuses an unknown project", async () => {
    const h = harness({ project: projectWith(), projects: createFakeProjects() });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnknownAgent }]);
  });

  it("openSavedSession refuses an unsupported open target and raises the list-only message", async () => {
    const h = harness({ project: projectWith({ application: false }) });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.raised, [{
      code: "session.list-only",
      scope: { kind: "project", projectId: "p1" },
      params: undefined,
      opts: { targetTabId: "tab-1" },
    }]);
  });

  it("openSavedSession raises the list-only message when the service answers unsupported", async () => {
    const h = harness({
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        openSession: async () => ({ status: "unsupported" }),
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.raised.map(r => r.code), ["session.list-only"]);
  });

  it("openSavedSession refuses a missing agent definition", async () => {
    const h = harness({ project: projectWith({ application: false }) });
    h.setOpenTarget({ kind: "refuse", reason: "unknown-agent" });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnknownAgent }]);
  });

  it("openSavedSession refuses a definition whose consent was revoked", async () => {
    const h = harness({ project: projectWith({ catalog: CATALOG, consentGranted: false, application: false }) });
    h.setOpenTarget({ kind: "refuse", reason: "consent-revoked", entry: CATALOG[0]! });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openConsentRevoked }]);
  });

  it("openSavedSession reports a gone session open", async () => {
    const h = harness({
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        openSession: async () => ({ status: "failed", reason: "gone", error: new Error("gone") }),
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openGone }]);
    assert.equal(h.sends.length, 1);
    assert.ok(h.snapshots >= 1);
  });

  it("openSavedSession reports a failed unsupported open without a notice", async () => {
    const h = harness({
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        openSession: async () => ({ status: "failed", reason: "unsupported", error: new Error("unsupported") }),
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "label", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.statuses, [{ agentName: "agent", text: AGENTS_STATUS_TEXT.openUnsupported }]);
    assert.deepEqual(h.sends, []);
    assert.ok(h.snapshots >= 1);
  });

  it("openSavedSession opens with the planned label and carries it on the load overlay", async () => {
    const opened: Array<{ label?: string }> = [];
    const h = harness({
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        registryGet: () => undefined,
        openSession: async (ref) => {
          opened.push(ref);
          ref.onRegistered?.("chat-opened");
          ref.onOverlay?.("chat-opened", true);
          return { status: "opened", chatId: "chat-opened" };
        },
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved title · project", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work/project", sessionId: "session-1" }));
    await h.flush();
    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.label, "Saved title · project");
    const up = h.posts.find(post => {
      const frame = post as { t?: string; up?: boolean; label?: string };
      return frame.t === "load/overlay" && frame.up === true;
    }) as { label?: string } | undefined;
    assert.equal(up?.label, "Saved title · project");
    assert.deepEqual(h.presented, ["chat-opened"]);
  });

  it("openSavedSession does not pull the view back when the user moved to another chat during the load", async () => {
    const viewContext = createViewContext();
    const state = stateOf({ view: "show-chat", focusedChatId: "chat-opened", viewContext });
    let finish!: (outcome: { status: "opened"; chatId: string }) => void;
    const h = harness({
      state,
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        registryGet: (chatId) => (chatId === "chat-opened" ? registryEntry("chat-opened") : undefined),
        openSession: (ref) => {
          ref.onRegistered?.("chat-opened");
          return new Promise<{ status: "opened"; chatId: string }>((resolve) => { finish = resolve; });
        },
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await Promise.resolve();
    viewContext.select({ kind: "chat", chatId: "chat-other" });
    Object.assign(state, { view: "show-chat", focusedChatId: "chat-other" });
    finish({ status: "opened", chatId: "chat-opened" });
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened"], "only the registration presentation; no pull back");
    assert.ok(h.snapshots >= 1, "the loaded chat is still published to the Agents rail");
  });

  it("openSavedSession does not pull a displayed subagent view back to the root during the load", async () => {
    const viewContext = createViewContext();
    viewContext.select({ kind: "chat", chatId: "chat-opened" });
    const state = stateOf({ view: "show-child", focusedChatId: "chat-opened", viewContext });
    let finish!: (outcome: { status: "opened"; chatId: string }) => void;
    const h = harness({
      state,
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        registryGet: (chatId) => (chatId === "chat-opened" ? registryEntry("chat-opened") : undefined),
        openSession: (ref) => {
          ref.onRegistered?.("chat-opened");
          return new Promise<{ status: "opened"; chatId: string }>((resolve) => { finish = resolve; });
        },
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await Promise.resolve();
    viewContext.select({ kind: "chat", chatId: "chat-opened", childId: "child-1" });
    finish({ status: "opened", chatId: "chat-opened" });
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened"], "only the registration presentation; the subagent view survives");
  });

  it("openSavedSession presents the loaded chat when nothing else is selected", async () => {
    const h = harness({
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        findBySession: () => undefined,
        registryGet: (chatId) => (chatId === "chat-opened" ? registryEntry("chat-opened") : undefined),
        openSession: async (ref) => {
          ref.onRegistered?.("chat-opened");
          return { status: "opened" as const, chatId: "chat-opened" };
        },
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.presented, ["chat-opened", "chat-opened"], "registration and completion present the chat");
  });

  it("openSavedSession shows an already open session while another chat is selected", async () => {
    const viewContext = createViewContext();
    viewContext.select({ kind: "chat", chatId: "chat-other" });
    const state = stateOf({ view: "show-chat", focusedChatId: "chat-other", viewContext });
    const h = harness({
      state,
      project: projectWith({
        catalog: CATALOG,
        consentGranted: true,
        registryGet: (chatId) => (chatId === "chat-live" ? registryEntry("chat-live") : undefined),
        openSession: async () => ({ status: "focused" as const, chatId: "chat-live" }),
      }),
    });
    h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: true });
    h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
    await h.flush();
    assert.deepEqual(h.presented, ["chat-live"]);
  });

  it("openSavedSession tells a client that browses once where the chat is", async () => {
    for (const open of ["loaded", "already open", "failed"] as const) {
      const h = harness({
        state: stateOf({ browsing: true }),
        project: projectWith({
          catalog: CATALOG,
          consentGranted: true,
          findBySession: () => undefined,
          registryGet: () => registryEntry("chat-1"),
          openSession: (async (ref: Parameters<ChatService["openSession"]>[0]) => {
            if (open !== "already open") ref.onRegistered?.("chat-1");
            return open === "failed" ? { status: "failed" as const } : { status: open === "loaded" ? "opened" as const : "focused" as const, chatId: "chat-1" };
          }) as unknown as ChatService["openSession"],
        }),
      });
      h.setOpenTarget({ kind: "open", via: "load", label: "Saved", alreadyOpen: false });
      h.handle(agentsCommand("agents/open-session", { command: "agents/open-session", agentName: "agent", cwd: "/work", sessionId: "session-1" }));
      await h.flush();
      assert.deepEqual(h.posts.filter(post => (post as { t?: string }).t === "agents/opened"), [{ t: "agents/opened", projectId: "p1", chatId: "chat-1" }], open);
      assert.equal(h.snapshots, 1, open);
    }
  });
});
