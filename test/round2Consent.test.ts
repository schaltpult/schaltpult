// R2-7 (F8): the consent card gains a refreshed surface — a centred card with
// an icon, the chosen agent's name, a muted command/cwd block and a chevron
// disclosure — while the native mount keeps its shipped markup and uses the
// same chevron.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element as FakeElement, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";

const CHAT_MOUNT = join(__dirname, "..", "src", "webview", "chatMount.js");

type Mounted = { view: { update(message: unknown): void }; root: FakeElement };

function mountChat(capabilities: Record<string, unknown> = {}): Mounted {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, CHAT_MOUNT);
  const view = (module.mountChatView as (o: unknown) => { update(message: unknown): void })({
    root: env.root,
    bridge: {
      post: () => undefined,
      subscribe: () => () => undefined,
      ready: () => undefined,
      getState: () => ({}),
      setState: () => undefined,
    },
    capabilities,
  });
  return { view, root: env.root };
}

function pushConsent(view: Mounted["view"]): void {
  view.update({
    t: "view",
    view: "consent",
    chatId: "k",
    agentName: "demo-agent",
    displayName: "Demo Agent",
    command: "demo-agent",
    args: ["--acp"],
    cwd: "/ws/project",
    localCodeWarning: "This agent runs local code on your machine.",
    npxNote: null,
  });
}

const byClass = (root: FakeElement, name: string): FakeElement | undefined =>
  root.find(el => el.classList.contains(name));

describe("R2-7 consent card (F8)", () => {
  it("refreshed: one centred card names the agent, shows the facts and hides the composer", () => {
    const { view, root } = mountChat({ presentation: "refreshed" });
    pushConsent(view);

    const card = byClass(root, "consent");
    assert.ok(card, "consent card mounted");
    assert.equal(card!.dataset.presentation, "refreshed");

    const title = byClass(root, "consent-title");
    assert.ok(title, "refreshed heading");
    assert.equal(textOf(title!), "Run Demo Agent?");

    const iconSlot = byClass(root, "consent-icon");
    assert.ok(iconSlot?.querySelector("svg"), "a warning icon leads the card");
    assert.equal(iconSlot!.querySelector("svg")!.getAttribute("aria-hidden"), "true");

    const warning = byClass(root, "consent-warning");
    assert.equal(textOf(warning!), "This agent runs local code on your machine.");

    const facts = byClass(root, "consent-facts");
    assert.ok(facts, "command and cwd block");
    assert.match(textOf(facts!), /command: demo-agent/);
    assert.match(textOf(facts!), /working directory: \/ws\/project/);

    const composer = byClass(root, "composer");
    assert.equal(composer?.hidden, true, "no composer under an open consent");
    const hint = byClass(root, "composer-key-hint");
    assert.ok(hint, "the refreshed key hint mounts under the consent shell");
    assert.equal(hint!.hidden, true, "no key hint under an open consent");

    const details = card!.querySelector(".consent-argv");
    assert.equal(details?.hasAttribute("open"), false, "still collapsed");
    const summary = details!.querySelector("summary")!;
    assert.equal(textOf(summary), "Show launch arguments (1)", "the count text is unchanged");
    assert.ok(byClass(summary, "consent-argv-chevron")?.querySelector("svg"), "a chevron replaces the native marker");
    assert.ok(!textOf(summary).includes("▶"), "no native disclosure glyph in the text");

    view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws/project", draft: null });
    const restoredHint = byClass(root, "composer-key-hint");
    assert.ok(restoredHint, "the real composer mounts its own hint");
    assert.equal(restoredHint!.hidden, false, "the hint returns with the composer");
  });

  it("native: no composer under an open consent either; the created chat mounts its own", () => {
    const { view, root } = mountChat();
    pushConsent(view);
    assert.equal(byClass(root, "composer")?.hidden, true, "text typed under the consent would be lost");
    view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws/project", draft: null });
    assert.notEqual(byClass(root, "composer")?.hidden, true);
  });
});
