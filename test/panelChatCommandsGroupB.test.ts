// N-1 unification, group B (user decision 2026-12-11, docs/CHAT-COMMANDS-DRIFT.md
// "Resolved"): the VS Code panel runs the same checks as the server for
// directed/open, recovery/new-session-confirm, recovery/restart-request,
// consent/accept and child/cancel-work. These tests drive the REAL compiled panel
// on the panelHostHarness and pin the panel's wiring of the shared functions in
// src/application/chatCommands.ts and what the user sees when one refuses.

import assert from "node:assert/strict";
import type { AcpPeer } from "../src/protocol/peer.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import { activateChat, flushTwice, loadHostPanel, startChat, waitFor, type HostHarness } from "./support/panelHostHarness.js";

type Post = Record<string, unknown> & { t?: string };
const posts = (h: HostHarness, t: string): Post[] => h.posts.filter((p) => p.t === t) as Post[];
const lastPost = (h: HostHarness, pred: (p: Post) => boolean): Post | undefined =>
  [...h.posts].reverse().find((p) => pred(p as Post)) as Post | undefined;
const notices = (h: HostHarness): Post[] => posts(h, "notice");

const entryOf = (command: string, args: string[] = []): CatalogEntry =>
  ({ name: "demo-agent", agentDefinition: { command, args } }) as unknown as CatalogEntry;

describe("panel chat commands unified on server behaviour, group B (N-1, user decision 2026-12-11)", () => {
  const harnesses: HostHarness[] = [];
  afterEach(async () => {
    await Promise.all(harnesses.splice(0).flatMap((h) => h.registry.all().map((e) => e.chat.dispose())));
  });
  const load: typeof loadHostPanel = (...args) => {
    const h = loadHostPanel(...args);
    harnesses.push(h);
    return h;
  };

  // --- directed/open: the store's linkable verdict decides ---------------------------------------

  describe("directed/open", () => {
    async function rootWithChild(): Promise<{ h: HostHarness; chatId: string }> {
      const h = load();
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "root turn" });
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
      await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      return { h, chatId };
    }

    function directed(h: HostHarness, chatId: string, messageId: string, refs: boolean): Promise<unknown> {
      h.toolsFor(chatId).mock.emitSessionMessage("s1", {
        messageId,
        senderSessionId: "child-1",
        recipientSessionId: "s1",
        ...(refs ? { senderMessageId: `${messageId}-c`, recipientMessageId: `${messageId}-r` } : {}),
        content: [{ type: "text", text: "peer report" }],
      });
      return waitFor(() => {
        const chat = h.registry.get(chatId)!.chat as unknown as { snapshot(): { items: Record<string, unknown>[] } };
        return chat.snapshot().items.find((i) => i.type === "sessionMessage" && i.messageId === messageId);
      });
    }

    it("a root-to-child row the store did not mark linkable stays inert and is logged", async () => {
      const { h, chatId } = await rootWithChild();
      const item = (await directed(h, chatId, "dm-unlinked", false)) as { link: { linkable: boolean } };
      assert.equal(item.link.linkable, false, "a row without references is not linkable, though its counterpart is announced");
      const viewBefore = lastPost(h, (p) => p.t === "view");
      await h.receive({ command: "directed/open", chatId, messageId: "dm-unlinked" });
      await flushTwice();
      assert.equal(lastPost(h, (p) => p.t === "view"), viewBefore, "no view switch");
      assert.ok(h.log.includes("panel: directed/open ignored — message dm-unlinked is not linkable"));
    });

    it("a linkable row still opens its counterpart child and logs nothing", async () => {
      const { h, chatId } = await rootWithChild();
      await directed(h, chatId, "dm-linked", true);
      await h.receive({ command: "directed/open", chatId, messageId: "dm-linked" });
      assert.equal((lastPost(h, (p) => p.t === "view") as Post).view, "show-child");
      assert.equal(h.log.some((l) => l.includes("directed/open ignored")), false);
    });
  });

  // --- recovery/new-session-confirm: armed and still needing recovery ------------------------

  describe("recovery/new-session-confirm", () => {
    /** The first session creation fails (the chat lands in a recovery state); later ones succeed. */
    function failingOnce(): Parameters<typeof loadHostPanel>[0] {
      let calls = 0;
      return () => ({
        newSession: () => {
          calls += 1;
          if (calls === 1) throw new Error("session creation exploded");
          return { sessionId: `s${calls}` } as never;
        },
      });
    }

    async function armedFailedChat(h: HostHarness): Promise<string> {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "failed-open" ? true : undefined));
      await h.receive({ command: "recovery/new-session", chatId });
      assert.equal(lastPost(h, (p) => p.t === "recovery")!.confirmNewSession, true);
      return chatId;
    }

    it("an armed chat that still needs recovery starts the replacement session", async () => {
      const h = load(failingOnce());
      const chatId = await armedFailedChat(h);
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      await waitFor(() => (h.registry.all().length === 2 ? true : undefined));
      assert.equal(notices(h).length, 0, "no refusal notice");
    });

    it("a draft edited while the replacement starts moves in its edited form", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const h = load(failingOnce(), undefined, {
        aggregateDeps: (index: number) => index === 0
          ? {}
          : { initialize: async (peer: AcpPeer) => { await gate; return peer.initialize(); } },
      });
      const chatId = await armedFailedChat(h);
      await h.receive({ command: "chat/draft", chatId, text: "unsent" });
      const confirmed = h.receive({ command: "recovery/new-session-confirm", chatId });
      const started = await waitFor(() => h.registry.all()[1]);
      // Only the chat on screen accepts draft edits: go back to the old one.
      h.panel.activateChat(chatId, "overview");
      await h.receive({ command: "chat/draft", chatId, text: "unsent, edited" });
      release();
      await confirmed;
      const view = await waitFor(() => lastPost(h, (p) => p.t === "view" && p.chatId === started.chatId && p.draft !== null));
      assert.equal(view.draft, "unsent, edited");
    });

    it("a confirm after the binding recovered is refused: nothing is created, a warning notice and a log say so", async () => {
      const h = load(failingOnce());
      const chatId = await armedFailedChat(h);
      // The binding recovers while the confirmation is still armed (not through the panel's retry intent).
      const chat = h.registry.get(chatId)!.chat as unknown as { state: () => Record<string, unknown> };
      const realState = chat.state.bind(chat);
      chat.state = () => ({ ...realState(), binding: { state: "established" } });
      const chatsBefore = h.registry.all().length;
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      await flushTwice();
      assert.equal(h.registry.all().length, chatsBefore, "the late confirm creates no session");
      assert.deepEqual(notices(h).at(-1), {
        t: "notice",
        code: "recovery.new-session-stale",
        chatId,
        tone: "warning",
        text: "That new-session confirmation is no longer valid. Nothing was created.",
      });
      assert.ok(h.log.includes(`panel: new-session confirm for ${chatId} refused (no-recovery)`));
    });
  });

  // --- recovery/restart-request: armed only under current launch authority --------------------

  describe("recovery/restart-request", () => {
    async function runningChat(h: HostHarness): Promise<string> {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hang" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      return chatId;
    }
    const hang = () => ({ prompt: () => new Promise<never>(() => {}) });

    it("with the agent definition in the catalog and consented it arms and posts the confirmation", async () => {
      const h = load(hang);
      const chatId = await runningChat(h);
      await h.receive({ command: "recovery/restart-request", chatId });
      assert.ok(posts(h, "restart").some((p) => p.chatId === chatId && p.confirmRestart === true));
      assert.equal(notices(h).length, 0);
    });

    it("an agent definition gone from the effective catalog arms nothing and shows one error", async () => {
      const catalog = [entryOf("mock")];
      const h = load(hang, undefined, { catalog });
      const chatId = await runningChat(h);
      catalog.length = 0;
      await h.receive({ command: "recovery/restart-request", chatId });
      assert.equal(posts(h, "restart").some((p) => p.confirmRestart === true), false, "nothing armed");
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "recovery.restart-refused",
        chatId,
        tone: "error",
        text: 'Reconnect refused: agent definition "demo-agent" is not in the current effective catalog. Add or restore it in the agent management surface, then reconnect.',
      }]);
      assert.ok(h.log.includes("panel: recovery/restart-request refused (missing-agent-definition)"));
      // The refusal armed no lease: a confirm has nothing to consume.
      await h.receive({ command: "recovery/restart-confirm", chatId });
      assert.equal(h.toolsFor(chatId).mock.received.initialize.length, 1, "no restart ran");
    });

    it("a definition whose consent was withdrawn arms nothing and shows one error", async () => {
      let consented = true;
      const consent: ConsentStore = { has: () => consented, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() };
      const h = load(hang, undefined, { consent });
      const chatId = await runningChat(h);
      consented = false;
      await h.receive({ command: "recovery/restart-request", chatId });
      assert.equal(posts(h, "restart").some((p) => p.confirmRestart === true), false);
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "recovery.restart-refused",
        chatId,
        tone: "error",
        text: 'Reconnect refused: the current agent definition for "demo-agent" has not been consented. Launch it again to review the command and grant consent.',
      }]);
      assert.ok(h.log.includes("panel: recovery/restart-request refused (consent-required)"));
    });
  });

  // --- the overview card and the confirm go through the same launch authority -----------------

  describe("restart through the overview card and the confirm", () => {
    async function runningChat(h: HostHarness): Promise<string> {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hang" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      return chatId;
    }
    const hang = () => ({ prompt: () => new Promise<never>(() => {}) });

    it("overview Restart with the agent definition gone from the catalog arms nothing and shows one error", async () => {
      const catalog = [entryOf("mock")];
      const h = load(hang, undefined, { catalog });
      const chatId = await runningChat(h);
      catalog.length = 0;
      h.panel.overviewActions.restartRequest(chatId);
      await flushTwice();
      assert.equal(posts(h, "restart").some((p) => p.confirmRestart === true), false, "nothing armed");
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "recovery.restart-refused",
        chatId,
        tone: "error",
        text: 'Reconnect refused: agent definition "demo-agent" is not in the current effective catalog. Add or restore it in the agent management surface, then reconnect.',
      }]);
      assert.ok(h.log.includes("panel: overview/restart-request refused (missing-agent-definition)"));
    });

    it("a confirm after the consent was withdrawn spawns nothing (the guarded service reconnect)", async () => {
      let consented = true;
      const consent: ConsentStore = { has: () => consented, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() };
      const h = load(hang, undefined, { consent });
      const chatId = await runningChat(h);
      await h.receive({ command: "recovery/restart-request", chatId });
      assert.ok(posts(h, "restart").some((p) => p.chatId === chatId && p.confirmRestart === true), "armed");
      consented = false;
      await h.receive({ command: "recovery/restart-confirm", chatId });
      await flushTwice();
      assert.equal(h.toolsFor(chatId).mock.received.initialize.length, 1, "no second launch");
    });

    it("a failed restart port posts recovery.restart-failed with the reason and suppresses the stale warning", async () => {
      let consented = true;
      const consent: ConsentStore = { has: () => consented, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() };
      const h = load(hang, undefined, { consent });
      const chatId = await runningChat(h);
      await h.receive({ command: "recovery/restart-request", chatId });
      consented = false;
      const before = notices(h).length;
      await h.receive({ command: "recovery/restart-confirm", chatId });
      await waitFor(() => notices(h).slice(before).find((notice) => notice.code === "recovery.restart-failed"));
      await flushTwice();
      assert.deepEqual(notices(h).slice(before), [{
        t: "notice",
        code: "recovery.restart-failed",
        chatId,
        tone: "error",
        text: 'Reconnect refused: the current agent definition for "demo-agent" has not been consented. Launch it again to review the command and grant consent.',
      }], "the reason is shown instead of the stale-confirmation warning");
    });

    it("overview restart failure posts the reason notice and the next overview arming clears the refusal", async () => {
      let consented = true;
      let releasePrompt!: () => void;
      const consent: ConsentStore = { has: () => consented, grant: () => {}, revoke: () => {}, flush: () => Promise.resolve() };
      const h = load(() => ({
        prompt: () => new Promise((resolve) => { releasePrompt = () => resolve({ stopReason: "end_turn" } as never); }),
      }), undefined, { consent });
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hang" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      h.panel.overviewActions.restartRequest(chatId);
      await flushTwice();
      consented = false;
      const before = notices(h).length;
      await h.receive({ command: "recovery/restart-confirm", chatId });
      await waitFor(() => notices(h).slice(before).find((notice) => notice.code === "recovery.restart-failed"));
      assert.deepEqual(notices(h).slice(before).map((notice) => notice.code), ["recovery.restart-failed"]);
      // A later overview arming clears the refusal flag; settling the turn then yields the stale warning.
      consented = true;
      h.panel.overviewActions.restartRequest(chatId);
      await flushTwice();
      releasePrompt();
      await waitFor(() => (h.registry.get(chatId)!.chat.state().turn.phase === "idle" ? true : undefined));
      await flushTwice();
      const staleBefore = notices(h).length;
      await h.receive({ command: "recovery/restart-confirm", chatId });
      await waitFor(() => notices(h).slice(staleBefore).find((notice) => notice.code === "recovery.restart-stale"));
      assert.deepEqual(notices(h).slice(staleBefore).map((notice) => notice.code), ["recovery.restart-stale"]);
    });
  });

  // --- consent/accept: the identity shown is the identity granted -----------------------------

  describe("consent/accept", () => {
    function consentHarness(opts: { flush?: () => Promise<void> } = {}) {
      const order: string[] = [];
      let granted = false;
      const grants: Array<{ name: string; command: string; args: readonly string[] }> = [];
      const catalog = [entryOf("mock", ["--one"])];
      const consent: ConsentStore = {
        has: () => granted,
        grant: (name, tuple) => {
          granted = true;
          order.push("grant");
          grants.push({ name, command: tuple.command, args: tuple.args ?? [] });
        },
        revoke: () => { granted = false; order.push("revoke"); grants.pop(); },
        flush: async () => {
          order.push(`flush:${h.registry.all().length} chats`);
          await opts.flush?.();
        },
      };
      const h = load(() => ({}), undefined, { catalog, consent });
      return { h, catalog, grants, order };
    }

    async function showCard(h: HostHarness): Promise<string> {
      await h.receive({ command: "welcome/click", name: "demo-agent" });
      return (lastPost(h, (p) => p.t === "view" && p.view === "consent") as Post).chatId as string;
    }

    it("an unchanged definition is granted, flushed BEFORE the start, and the chat starts", async () => {
      const { h, grants, order } = consentHarness();
      const cardChat = await showCard(h);
      await h.receive({ command: "consent/accept", chatId: cardChat });
      assert.deepEqual(grants, [{ name: "demo-agent", command: "mock", args: ["--one"] }]);
      assert.deepEqual(order, ["grant", "flush:0 chats"], "the grant is durable before any chat exists");
      await waitFor(() => (h.registry.all().length === 1 ? true : undefined));
      assert.equal(notices(h).length, 0);
    });

    it("a definition whose args changed since the card was shown withdraws the grant, with a notice", async () => {
      const { h, catalog, grants } = consentHarness();
      const cardChat = await showCard(h);
      catalog[0] = entryOf("mock", ["--two"]);
      await h.receive({ command: "consent/accept", chatId: cardChat });
      await flushTwice();
      assert.deepEqual(grants, [], "nothing granted");
      assert.equal(h.registry.all().length, 0, "nothing started");
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "consent.identity-changed",
        text: "The agent definition changed since the consent card was shown — consent again to launch the updated command.",
      }]);
      assert.equal((lastPost(h, (p) => p.t === "view") as Post).view, "welcome");
      assert.ok(h.log.includes("panel: consent identity changed since display — grant withdrawn"));
    });

    it("an agent that left the catalog since the card was shown withdraws the grant too", async () => {
      const { h, catalog, grants } = consentHarness();
      const cardChat = await showCard(h);
      catalog.length = 0;
      await h.receive({ command: "consent/accept", chatId: cardChat });
      await flushTwice();
      assert.deepEqual(grants, []);
      assert.equal(h.registry.all().length, 0);
      assert.equal(notices(h).length, 1);
    });

    it("a grant that cannot be made durable refuses the launch with a notice", async () => {
      const { h, order, grants } = consentHarness({ flush: () => Promise.reject(new Error("disk full")) });
      const cardChat = await showCard(h);
      await h.receive({ command: "consent/accept", chatId: cardChat });
      await flushTwice();
      assert.deepEqual(order, ["grant", "flush:0 chats", "revoke", "flush:0 chats"]);
      assert.deepEqual(grants, [], "a consent that cannot be saved is withdrawn");
      assert.equal(h.registry.all().length, 0, "never launched on an unwritten grant");
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "consent.not-saved",
        text: "Consent could not be saved (disk full) — the launch was refused. Retry after fixing the state directory.",
      }]);
      assert.equal((lastPost(h, (p) => p.t === "view") as Post).view, "welcome");
      assert.ok(h.log.some((l) => l.startsWith("panel: consent could not be saved")));
    });
  });

  // --- child/cancel-work: the activation is shown, as on the server ---------------------------

  describe("child/cancel-work", () => {
    const hang = () => ({ prompt: () => new Promise<never>(() => {}) }); // the root turn never settles
    const cancellable = { state: { state: "running" }, capabilities: { cancel: {} } };

    async function displayedChild(h: HostHarness, fields: Record<string, unknown>): Promise<{ chatId: string; childId: string }> {
      const chatId = await startChat(h);
      const tools = h.toolsFor(chatId);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", ...fields });
      const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      h.panel.overview.activateChild(chatId, childId);
      await flushTwice();
      return { chatId, childId };
    }

    /** Replace what the aggregate answers, to pin the mapping of every activation kind. */
    function activationOf(h: HostHarness, chatId: string, activation: unknown): void {
      (h.registry.get(chatId)!.chat as unknown as { cancelChildWork: () => unknown }).cancelChildWork = () => activation;
    }

    it("a sent cancel shows nothing", async () => {
      const h = load(hang);
      const { chatId, childId } = await displayedChild(h, cancellable);
      await h.receive({ command: "child/cancel-work", chatId, childId });
      await waitFor(() => (h.toolsFor(chatId).mock.received.cancel.length === 1 ? true : undefined));
      assert.equal(notices(h).length, 0);
    });

    it("an already-pending cancel shows nothing", async () => {
      const h = load(hang);
      const { chatId, childId } = await displayedChild(h, cancellable);
      activationOf(h, chatId, { kind: "already-pending", childSessionId: "child-1" });
      await h.receive({ command: "child/cancel-work", chatId, childId });
      assert.equal(notices(h).length, 0);
    });

    it("a refused cancel (the aggregate's own authorization) posts the stale-action notice for that child", async () => {
      const h = load(hang);
      const { chatId, childId } = await displayedChild(h, { state: { state: "running" } }); // no cancel grant advertised
      await h.receive({ command: "child/cancel-work", chatId, childId });
      await flushTwice();
      assert.equal(h.toolsFor(chatId).mock.received.cancel.length, 0, "nothing was sent");
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "child.stale-action",
        chatId,
        childId,
        tone: "warning",
        text: "That action is no longer available for this subagent. Open an ancestor to continue.",
      }]);
    });

    it("a failed send posts the send-failed error notice for that child", async () => {
      const h = load(hang);
      const { chatId, childId } = await displayedChild(h, cancellable);
      activationOf(h, chatId, { kind: "send-failed", childSessionId: "child-1" });
      await h.receive({ command: "child/cancel-work", chatId, childId });
      assert.deepEqual(notices(h), [{
        t: "notice",
        code: "child.cancel-send-failed",
        chatId,
        childId,
        tone: "error",
        text: "Could not request cancellation. No outcome was reported; you can try again while work is still active.",
      }]);
    });
  });

  // --- recovery notices: the panel reports failures as the server does --------------------------

  describe("recovery notices", () => {
    function failingOnce(): Parameters<typeof loadHostPanel>[0] {
      let calls = 0;
      return () => ({
        newSession: () => {
          calls += 1;
          if (calls === 1) throw new Error("session creation exploded");
          return { sessionId: `s${calls}` } as never;
        },
      });
    }

    async function armedFailedChat(h: HostHarness): Promise<string> {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "turn one" });
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "failed-open" ? true : undefined));
      await h.receive({ command: "recovery/new-session", chatId });
      return chatId;
    }

    it("recovery/retry keeps the view on a chat the user moved to while the retry was running", async () => {
      const h = load(failingOnce());
      const retryId = await startChat(h);
      await h.receive({ command: "chat/send", chatId: retryId, text: "turn one" });
      await waitFor(() => (h.registry.get(retryId)!.chat.state().binding.state === "failed-open" ? true : undefined));
      const otherId = await startChat(h);
      await activateChat(h, retryId);
      let finish!: () => void;
      (h.registry.get(retryId)!.chat as unknown as { retryEstablishment: () => Promise<void> }).retryEstablishment =
        () => new Promise<void>((resolve) => { finish = resolve; });
      await h.receive({ command: "recovery/retry", chatId: retryId });
      await activateChat(h, otherId);
      const movedFrom = h.posts.length;
      finish();
      await waitFor(() => h.posts.slice(movedFrom).find(
        (p) => p.t === "load/overlay" && p.chatId === retryId && p.up === false,
      ));
      assert.equal(
        h.posts.slice(movedFrom).some((p) => p.t === "view" && p.view === "show-chat" && p.chatId === retryId),
        false,
        "the newer chat selection survives the completed retry",
      );
    });

    it("recovery/retry posts the retry-failed notice on a failed retry", async () => {
      const h = load(failingOnce());
      const chatId = await armedFailedChat(h);
      (h.registry.get(chatId)!.chat as unknown as { retryEstablishment: () => Promise<void> }).retryEstablishment =
        async () => { throw new Error("retry exploded"); };
      const before = notices(h).length;
      await h.receive({ command: "recovery/retry", chatId });
      await waitFor(() => notices(h).slice(before).find((notice) => notice.code === "recovery.retry-failed"));
      assert.deepEqual(notices(h).slice(before).find((notice) => notice.code === "recovery.retry-failed"), {
        t: "notice",
        code: "recovery.retry-failed",
        chatId,
        tone: "error",
        text: "retry exploded",
      });
    });

    it("recovery/new-session-confirm posts the failed outcome notice and creates nothing", async () => {
      const h = load(failingOnce());
      const chatId = await armedFailedChat(h);
      h.service.chatService.startConversation = async () => ({ status: "failed" as const, error: new Error("launch exploded") });
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      await waitFor(() => notices(h).find((notice) => notice.code === "recovery.new-session-failed"));
      assert.deepEqual(notices(h).at(-1), {
        t: "notice",
        code: "recovery.new-session-failed",
        chatId,
        tone: "error",
        text: "Could not start a new session: launch exploded. Your unsent message is still in this chat.",
      });
      assert.equal(h.registry.all().length, 1, "no replacement chat was created");
    });

    it("recovery/new-session-confirm posts the consent-required notice and keeps the re-begin", async () => {
      const entry = entryOf("mock", ["--one"]);
      let granted = true;
      const consent: ConsentStore = {
        has: () => granted,
        grant: () => { granted = true; },
        revoke: () => {},
        flush: async () => undefined,
      };
      const h = load(failingOnce(), undefined, { catalog: [entry], consent });
      const chatId = await armedFailedChat(h);
      granted = false;
      h.service.chatService.startConversation = async () => ({ status: "consent-required" as const, entry });
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      await waitFor(() => notices(h).find((notice) => notice.code === "recovery.new-session-failed"));
      assert.equal(
        notices(h).at(-1)?.text,
        'Could not start a new session: launch consent is required for "demo-agent". Your unsent message is still in this chat.',
      );
      const view = lastPost(h, (p) => p.t === "view" && p.view === "consent");
      assert.equal(view?.agentName, "demo-agent", "consent was revoked mid-flight and the card re-begins");
      assert.deepEqual(view?.args, ["--one"]);
      assert.equal(h.registry.all().length, 1, "no replacement chat was created");
    });

    it("recovery/new-session-confirm posts the missing-catalog-entry notice", async () => {
      const catalog = [entryOf("mock")];
      const h = load(failingOnce(), undefined, { catalog });
      const chatId = await armedFailedChat(h);
      catalog.length = 0;
      await h.receive({ command: "recovery/new-session-confirm", chatId });
      await waitFor(() => notices(h).find((notice) => notice.code === "recovery.new-session-failed"));
      assert.equal(
        notices(h).at(-1)?.text,
        'Could not start a new session: agent definition "demo-agent" is not in the current effective catalog. Your unsent message is still in this chat.',
      );
    });

    it("recovery/restart-confirm posts the stale warning once when the turn settled before confirm", async () => {
      let settle!: () => void;
      const h = load(() => ({
        prompt: () => new Promise((resolve) => { settle = () => resolve({ stopReason: "end_turn" } as never); }),
      }));
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hang" });
      await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
      await h.receive({ command: "recovery/restart-request", chatId });
      settle();
      await waitFor(() => (h.registry.get(chatId)!.chat.state().turn.phase === "idle" ? true : undefined));
      await flushTwice();
      const before = notices(h).length;
      await h.receive({ command: "recovery/restart-confirm", chatId });
      await waitFor(() => notices(h).slice(before).find((notice) => notice.code === "recovery.restart-stale"));
      assert.deepEqual(notices(h).slice(before), [{
        t: "notice",
        code: "recovery.restart-stale",
        chatId,
        tone: "warning",
        text: "That restart confirmation is no longer valid. Nothing was restarted.",
      }]);
    });
  });
});
