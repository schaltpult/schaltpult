// "Search earlier messages" and the waiting banner over the transcript panels:
// the shared panels, their connection handling and the shared banner.
import assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { byRole, Element, minimalContext } from "./support/fakeDom.js";

const WAITING = "The agent is waiting for your answer in the chat.";
const NOT_CONNECTED = "Not connected to the server.";
const LOADING = "Loading…";
const PERMISSION = {
  kind: "permission",
  interactionId: "p1",
  title: "Edit file",
  toolKind: "edit",
  rawInput: "{}",
  locations: [],
  options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }],
};

function mount(options: { connection?: string } = {}) {
  const env = minimalContext();
  if (options.connection !== undefined) env.root.dataset.connection = options.connection;
  const harness = mountChatViewHarness({
    env,
    root: env.mountPoint("chat-mount"),
    prime: { t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" },
  });
  return { env, root: harness.root, view: harness.view, sent: harness.sent };
}

afterEach(disposeChatMounts);

function menuAction(root: Element, role: string): void {
  const menu = byRole(root, "view-menu");
  assert.ok(menu, "the View menu is mounted");
  if (menu!.hidden) byRole(root, "view-menu-toggle")!.click();
  byRole(root, role)!.click();
}

function openSearch(root: Element): Element {
  menuAction(root, "search-prompts");
  const panel = byRole(root, "prompt-search");
  assert.ok(panel, "the search panel opened");
  return panel!;
}

function openReview(root: Element): Element {
  menuAction(root, "review-changes");
  const panel = byRole(root, "review-panel");
  assert.ok(panel, "the review panel opened");
  return panel!;
}

describe("search earlier messages panel", () => {
  it("says the connection is gone while waiting and asks again when it returns", () => {
    const m = mount({ connection: "live" });
    const panel = openSearch(m.root);
    const note = (): string => byRole(panel, "prompt-search-note")!.textContent;
    const requests = (): number => m.sent.filter(message => message.command === "chat/prompts").length;
    assert.equal(note(), LOADING);
    assert.equal(requests(), 1);

    m.env.root.dataset.connection = "reconnecting";
    m.view.setConnectionLive(false);
    assert.equal(note(), NOT_CONNECTED);

    m.env.root.dataset.connection = "live";
    m.view.setConnectionLive(true);
    assert.equal(note(), LOADING);
    assert.equal(requests(), 2);
  });

  it("leaves a shown answer usable when the connection is lost", () => {
    const m = mount({ connection: "live" });
    const panel = openSearch(m.root);
    const note = (): string => byRole(panel, "prompt-search-note")!.textContent;
    const requests = (): number => m.sent.filter(message => message.command === "chat/prompts").length;
    m.view.update({ t: "chat-prompts", chatId: "c1", saving: true, prompts: [{ text: "deploy", at: 1 }] });
    assert.equal(note(), "1 message");

    m.env.root.dataset.connection = "reconnecting";
    m.view.setConnectionLive(false);
    assert.equal(note(), "1 message");

    m.env.root.dataset.connection = "live";
    m.view.setConnectionLive(true);
    assert.equal(note(), "1 message");
    assert.equal(requests(), 1, "no new request over a shown answer");

    const row = panel.find(e => e.getAttribute("role") === "option");
    assert.ok(row, "the answered prompt is still listed");
    row!.click();
    assert.equal(byRole(m.root, "composer-input")!.value, "deploy");
  });

  it("keeps working where there is no connection attribute (VS Code)", () => {
    const m = mount();
    const panel = openSearch(m.root);
    assert.equal(byRole(panel, "prompt-search-note")!.textContent, LOADING);
    assert.equal(m.sent.filter(message => message.command === "chat/prompts").length, 1);
  });
});

describe("waiting banner over the transcript panels", () => {
  it("shows the same banner in both panels while an answer is pending", () => {
    const m = mount({ connection: "live" });
    const panel = openSearch(m.root);
    const searchBanner = byRole(panel, "review-waiting");
    assert.ok(searchBanner, "the search panel carries the waiting banner");
    assert.equal(searchBanner!.textContent, WAITING);
    assert.equal(searchBanner!.hidden, true);

    m.view.update({ t: "interactions", chatId: "c1", interactions: [PERMISSION], settled: [], autoApprove: false });
    assert.equal(searchBanner!.hidden, false);
    assert.equal(searchBanner!.textContent, WAITING);

    m.view.update({ t: "interactions", chatId: "c1", interactions: [], settled: [], autoApprove: false });
    assert.equal(searchBanner!.hidden, true);

    m.view.update({ t: "interactions", chatId: "c1", interactions: [PERMISSION], settled: [], autoApprove: false });
    const review = openReview(m.root);
    const reviewBanner = byRole(review, "review-waiting");
    assert.ok(reviewBanner, "the review panel carries the waiting banner");
    assert.equal(reviewBanner!.textContent, WAITING);
    assert.equal(reviewBanner!.hidden, false);
    assert.equal(reviewBanner!.className, searchBanner!.className);

    m.view.update({ t: "interactions", chatId: "c1", interactions: [], settled: [], autoApprove: false });
    assert.equal(reviewBanner!.hidden, true);
  });
});
