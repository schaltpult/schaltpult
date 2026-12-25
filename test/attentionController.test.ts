// 08-01 Task 2: deterministic controller-unit coverage for the attention
// channel — bursts, dismissal suppression, queued forms, chat sign-in,
// presenter failure reporting and stale-generation Open revalidation, all
// against fake ports (no vscode, no aggregates).

import assert from "node:assert/strict";
import {
  createAttentionController,
  OPEN_ACTION,
  type AttentionController,
  type ChatAttention,
} from "../src/host/attentionController.js";
import { noopLog } from "../src/util/log.js";
import { tick } from "./support/ticks.js";

type World = {
  chats: Map<string, ChatAttention>;
  members: Set<string>;
  shown: { message: string; actions: string[] }[];
  errors: { chatId: string; error: unknown }[];
  opened: string[];
  openResult: (chatId: string) => boolean;
  set(chatId: string, patch: Partial<ChatAttention>): void;
  /** Observation for an id that is NOT a registry member (discovery target). */
  observeOnly(chatId: string, patch: Partial<ChatAttention>): void;
  drop(chatId: string): void;
  mode: { presenter: "ok" | "throw" | "reject" };
  resolve(choice: string | undefined): void;
  outstanding(): number;
  ctl: AttentionController;
};

function makeWorld(member = true): World {
  const chats = new Map<string, ChatAttention>();
  const members = new Set<string>();
  const shown: { message: string; actions: string[] }[] = [];
  const errors: { chatId: string; error: unknown }[] = [];
  const opened: string[] = [];
  const resolvers: ((choice: string | undefined) => void)[] = [];
  const mode = { presenter: "ok" as "ok" | "throw" | "reject" };
  const world: World = {
    chats,
    members,
    shown,
    errors,
    opened,
    openResult: () => true,
    mode,
    set(chatId, patch) {
      members.add(chatId);
      chats.set(chatId, {
        chatId,
        generation: 1,
        requests: 0,
        signIn: false,
        displayed: false,
        displayedInteractionIds: [],
        interactionIds: [],
        ...chats.get(chatId),
        ...patch,
      } as ChatAttention);
    },
    observeOnly(chatId, patch) {
      chats.set(chatId, {
        chatId, generation: 1, requests: 0, signIn: false, displayed: false, displayedInteractionIds: [] as string[], interactionIds: [],
        ...chats.get(chatId),
        ...patch,
      } as ChatAttention);
    },
    drop(chatId) {
      members.delete(chatId);
      chats.delete(chatId);
    },
    resolve(choice) {
      const settle = resolvers.shift();
      if (settle) settle(choice);
    },
    outstanding: () => resolvers.length,
    ctl: undefined as never,
  };
  const ctl = createAttentionController({
    chatIds: () => (member ? [...members] : []),
    observe: (chatId) => chats.get(chatId),
    show: (message, actions) => {
      if (mode.presenter === "throw") throw new Error("presenter unavailable");
      shown.push({ message, actions: [...actions] });
      return mode.presenter === "reject"
        ? Promise.reject(new Error("presenter rejected"))
        : new Promise<string | undefined>((resolve) => {
            resolvers.push(resolve);
          });
    },
    open: (chatId) => {
      if (!world.openResult(chatId)) return false;
      opened.push(chatId);
      return true;
    },
    titleOf: (chatId) => `Conversation ${chatId}`,
    chatAccess: () => "available",
    cancelInteraction: () => false,
    onPresenterError: (error, chatId) => errors.push({ chatId, error }),
    log: noopLog,
  });
  world.ctl = ctl;
  return world;
}


describe("attention controller", () => {
  it("bursts never replace or stack a pending toast; the count is a snapshot in the copy", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    assert.deepEqual(w.shown[0]!.actions, [OPEN_ACTION]);
    assert.match(w.shown[0]!.message, /Conversation a: 1 request needs your answer/);

    w.set("a", { requests: 3 });
    w.ctl.evaluate();
    w.set("a", { requests: 5 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "live count changes never reissue the toast");
    assert.match(w.shown[0]!.message, /1 request/, "the toast copy keeps its snapshot count");
    assert.equal(w.outstanding(), 1);
  });

  it("repeated unchanged events after dismissal never re-notify the same episode", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    w.resolve(undefined); // dismissed
    await tick();
    for (let i = 0; i < 5; i++) {
      w.set("a", { requests: 1 + i }); // count changes within the SAME episode
      w.ctl.evaluate();
    }
    assert.equal(w.shown.length, 1, "an offered/dismissed episode stays suppressed");
    assert.equal(w.opened.length, 0);
  });

  it("attention clearing ends the episode; a returning episode is offered once", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    w.resolve(undefined);
    await tick();
    w.set("a", { requests: 0 });
    w.ctl.evaluate();
    w.set("a", { requests: 2 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 2, "a fresh episode earns one new toast");
    assert.match(w.shown[1]!.message, /2 requests/);
    w.ctl.evaluate();
    assert.equal(w.shown.length, 2);
  });

  it("two chats hold independent slots", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.set("b", { requests: 2 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 2);
    w.resolve(undefined); // settles a
    await tick();
    assert.equal(w.outstanding(), 1, "b's slot survives a's settlement");
  });

  it("chat sign-in uses the same channel with distinct truthful copy; actively signing-in is the same episode", async () => {
    const w = makeWorld();
    w.set("a", { signIn: true }); // auth-required, hidden chat
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    assert.match(w.shown[0]!.message, /Conversation a: sign-in required/);
    w.resolve(undefined);
    await tick();
    w.set("a", { signIn: true }); // still signing in — unchanged episode
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    w.set("a", { signIn: false }); // signed in: episode ends
    w.ctl.evaluate();
    w.set("a", { signIn: true, requests: 2 }); // a later sign-in with queued requests
    w.ctl.evaluate();
    assert.equal(w.shown.length, 2);
    assert.match(w.shown[1]!.message, /sign-in required — 2 request\(s\) waiting/);
  });

  it("a visible first form does not imply queued forms are displayed", async () => {
    const w = makeWorld();
    // The chat IS displayed and shows its first card; the queue behind it is hidden.
    w.set("a", { requests: 3, displayed: true, displayedInteractionIds: ["a-1"] });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "hidden queued requests are notify-worthy");
    assert.match(w.shown[0]!.message, /3 requests/);
    // A single displayed request on a displayed chat is not hidden attention.
    w.set("b", { requests: 1, displayed: true, displayedInteractionIds: ["b-1"] });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
  });

  it("A-2 boundary: a child-pending request under a displayed root notifies; requests === displayed stays silent", async () => {
    const w = makeWorld();
    // A child-owned card pending under a DISPLAYED root view: displayed is
    // true but the id set is empty — the request is hidden attention.
    w.set("a", { requests: 1, displayed: true, displayedInteractionIds: [] });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "one toast with the full request count");
    assert.match(w.shown[0]!.message, /1 request/);

    // Every pending id displayed: nothing hidden, no toast.
    w.set("b", { requests: 1, displayed: true, displayedInteractionIds: ["b-1"], interactionIds: ["b-1"] });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1, "requests === displayed offers no toast");
  });

  it("presenter throws are reported and never treated as dismissal", async () => {
    const w = makeWorld();
    w.mode.presenter = "throw";
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 0);
    assert.equal(w.errors.length, 1);
    assert.equal(w.errors[0]!.chatId, "a");
    await tick();
    assert.equal(w.outstanding(), 0);
    // The episode was never offered — a later healthy presenter may offer it.
    w.mode.presenter = "ok";
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
  });

  it("presenter rejections are reported and release the slot", async () => {
    const w = makeWorld();
    w.mode.presenter = "reject";
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    await tick();
    assert.equal(w.errors.length, 1);
    assert.equal(w.outstanding(), 0);
    assert.equal(w.opened.length, 0);
  });

  it("a retired generation ends the episode; its captured Open result never navigates", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1, generation: 1 });
    w.ctl.evaluate();
    w.set("a", { requests: 1, generation: 2 }); // replaced connection
    w.ctl.evaluate();
    w.resolve(OPEN_ACTION); // the OLD toast settles after the replacement
    await tick();
    assert.equal(w.opened.length, 0, "stale generation has no Open authority");
    // The new generation's episode is offered once.
    assert.equal(w.shown.length, 2);
    w.resolve(OPEN_ACTION);
    await tick();
    assert.deepEqual(w.opened, ["a"]);
  });

  it("a settled episode's late Open result never navigates", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    w.set("a", { requests: 0 }); // answered while the toast is outstanding
    w.ctl.evaluate();
    w.resolve(OPEN_ACTION);
    await tick();
    assert.equal(w.opened.length, 0);
    assert.equal(w.shown.length, 1, "no re-offer for settled attention");
  });

  it("non-members (discovery auth targets) never notify", () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    w.drop("a");
    w.observeOnly("discovery-target", { requests: 1 }); // observed id, never a registry member
    w.ctl.evaluate();
    assert.equal(w.shown.length, 1);
    void w;
  });

  it("dispose makes every continuation inert", async () => {
    const w = makeWorld();
    w.set("a", { requests: 1 });
    w.ctl.evaluate();
    w.ctl.dispose();
    w.resolve(OPEN_ACTION);
    await tick();
    assert.equal(w.opened.length, 0);
  });
});
