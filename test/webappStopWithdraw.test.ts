// F37: a stop confirmation belongs to one chat. Presenting another chat (or
// no chat) withdraws it with a keep; the same chat's re-presentation keeps it.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";
import { stopFeatureCtx, viewPresentationCtx, webappSession } from "./support/webappFeatureFixtures.js";

type StopFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  onChatSurface(): void;
  onChatPresented(chatId: string | undefined): void;
};

type ViewPresentationFeature = {
  present(record: Record<string, unknown>): string;
};

function setup(): {
  env: ReturnType<typeof minimalContext>;
  stop: StopFeature;
  view: ViewPresentationFeature;
  posted: Record<string, unknown>[];
  card(): Element;
  showDecision(chatId?: string): void;
} {
  const env = minimalContext();
  const chatBody = new Element("section");
  const chatMount = new Element("div");
  const rejectedWork = new Element("div");
  const resumeEnded = new Element("p");
  resumeEnded.hidden = true;
  chatBody.append(chatMount, rejectedWork);
  env.root.append(chatBody);

  const session = webappSession({ currentChatId: "chat-b" });
  const posted: Record<string, unknown>[] = [];
  type StopCtx = ReturnType<typeof stopFeatureCtx>;
  type ViewCtx = ReturnType<typeof viewPresentationCtx>;
  const stopModule = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "stopFeature.js"),
  ) as { createStopFeature(ctx: StopCtx): StopFeature };
  const stop = stopModule.createStopFeature(stopFeatureCtx({
    shell: {
      regions: {
        chatBody: chatBody as unknown as HTMLElement,
        chatMount: chatMount as unknown as HTMLElement,
        rejectedWork: rejectedWork as unknown as HTMLElement,
        resumeEnded: resumeEnded as unknown as HTMLElement,
      },
      setSelection: () => undefined,
    },
    session,
    postToHost: (message: Record<string, unknown>) => { posted.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>); },
  }));
  stop.mount();

  const viewModule = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "client", "viewPresentation.js"),
  ) as { createViewPresentationFeature(ctx: ViewCtx): ViewPresentationFeature };
  const view = viewModule.createViewPresentationFeature(viewPresentationCtx({
    stop: {
      resetForChat: () => undefined,
      onChatPresented: (chatId) => { stop.onChatPresented(chatId); },
    },
    session,
    chatView: () => ({}),
  }));

  const card = (): Element => chatBody.querySelector("#stop-decision")!;
  const showDecision = (chatId = "chat-b"): void => {
    stop.handleMessage({ t: "stop/decision", chatId, consequences: ["Unsent text is retained."] });
  };
  return { env, stop, view, posted, card, showDecision };
}

describe("webapp stop decision withdrawal (F37)", () => {
  it("hides the card and sends one keep for its chat when another chat is presented", () => {
    const h = setup();
    h.showDecision("chat-b");
    assert.equal(h.card().hidden, false);
    assert.equal(h.card().querySelector("p")?.textContent, "Stop and close this chat?");
    assert.equal(h.card().querySelector("li")?.textContent, "Unsent text is retained.");
    const newFocus = new Element("button");
    h.env.root.append(newFocus);
    h.env.document.activeElement = newFocus;

    assert.equal(h.view.present({ view: "show-chat", chatId: "chat-a", cwd: "/w" }), "continue");
    assert.equal(h.card().hidden, true);
    assert.deepEqual(h.posted, [{ command: "chat/close-keep", chatId: "chat-b" }]);
    assert.equal(h.env.document.activeElement, newFocus, "focus is not stolen from the newly presented chat");

    h.view.present({ view: "show-chat", chatId: "chat-a", cwd: "/w" });
    assert.equal(h.posted.length, 1, "the keep is sent exactly once");
  });

  it("keeps the card when the same chat is presented again", () => {
    const h = setup();
    h.showDecision("chat-b");
    h.view.present({ view: "show-chat", chatId: "chat-b", cwd: "/w" });
    assert.equal(h.card().hidden, false);
    h.view.present({ view: "show-child", chatId: "chat-b", childId: "k1", cwd: "/w" });
    assert.equal(h.card().hidden, false);
    assert.deepEqual(h.posted, []);
  });

  it("withdraws the card with one keep when no chat is presented", () => {
    const h = setup();
    h.showDecision("chat-b");
    h.view.present({ view: "welcome" });
    assert.equal(h.card().hidden, true);
    assert.deepEqual(h.posted, [{ command: "chat/close-keep", chatId: "chat-b" }]);
  });

  it("sends nothing when the card's chat has already ended", () => {
    const ended = setup();
    ended.showDecision("chat-b");
    ended.stop.handleMessage({ t: "stop/ended", chatId: "chat-b" });
    assert.equal(ended.card().hidden, true);
    ended.view.present({ view: "welcome" });
    ended.view.present({ view: "show-chat", chatId: "chat-a", cwd: "/w" });
    assert.deepEqual(ended.posted, []);

    const stopped = setup();
    stopped.showDecision("chat-b");
    stopped.stop.handleMessage({
      t: "stop/stopped", chatId: "chat-b", recordId: "", draft: { kind: "absent" },
    });
    assert.equal(stopped.card().hidden, true);
    stopped.view.present({ view: "show-chat", chatId: "chat-a", cwd: "/w" });
    assert.deepEqual(stopped.posted, []);
  });

  it("leaves an unconfirmed stop to the message bar, and drops the expired line once stopped", () => {
    const h = setup();
    const expired = h.env.root.find(el => el.id === "stop-expired")!;
    const work = h.env.root.find(el => el.id === "stopped-work")!;
    h.stop.handleMessage({ t: "stop/decision-expired", chatId: "chat-b" });
    assert.equal(expired.hidden, false);
    h.stop.handleMessage({ t: "stop/unconfirmed", chatId: "chat-b", reason: "timeout" });
    assert.equal(work.hidden, true);
    h.stop.handleMessage({ t: "stop/stopped", chatId: "chat-b", draft: { kind: "absent" } });
    assert.equal(work.hidden, false);
    assert.equal(expired.hidden, true);
  });

  it("kept text goes from offer to conflict to recovered to discarded, and stays beside another chat until then", () => {
    const h = setup();
    const section = h.card().parent!.querySelector("#stopped-work")!;
    const shown = (): string[] => section.querySelectorAll("[data-role]").map(el => el.dataset.role!);
    const press = (role: string): void => section.querySelector(`[data-role='${role}']`)!.click();
    h.stop.handleMessage({ t: "stop/stopped", chatId: "chat-b", recordId: "r1", draft: { kind: "present" } });
    assert.deepEqual(shown(), ["stopped-summary", "stopped-recover", "stopped-discard"]);
    h.stop.onChatSurface();
    assert.equal(section.hidden, false, "another chat does not strand it");

    h.stop.handleMessage({ t: "stop/conflict", recordId: "r1" });
    h.stop.handleMessage({ t: "stop/conflict", recordId: "r1" });
    assert.deepEqual(shown(), ["stopped-summary", "stopped-recover", "stopped-discard", "stopped-overwrite"]);
    press("stopped-overwrite");
    assert.deepEqual(h.posted.at(-1), { command: "stop/recover", recordId: "r1", resolution: "overwrite" });

    h.stop.handleMessage({ t: "stop/recovered", recordId: "r2", text: "kept" });
    assert.deepEqual(shown(), ["stopped-summary", "stopped-hint", "stopped-text", "stopped-discard"]);
    press("stopped-discard");
    assert.deepEqual(h.posted.at(-1), { command: "stop/discard", recordId: "r2" });

    h.stop.handleMessage({ t: "stop/discarded", recordId: "r2" });
    assert.deepEqual(shown(), ["stopped-summary", "stopped-empty"]);
    h.stop.onChatSurface();
    assert.equal(section.hidden, true);
    h.stop.handleMessage({ t: "stop/no-work", recordId: "r2" });
    assert.equal(section.hidden, true, "a late answer does not bring it back");
  });
});
