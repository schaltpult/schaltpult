// R2-7 (F8): the consent card gains a refreshed surface — a centred card with
// an icon, the chosen agent's name, a muted command/cwd block and a chevron
// disclosure — while the native mount keeps its shipped markup and uses the
// same chevron.

import assert from "node:assert/strict";
import type { InteractionCapabilities } from "../src/webview/capabilities.js";
import { disposeChatMounts, type ChatMountViewHarness } from "./support/chatMountHarness.js";
import { findAll, minimalContext, textOf } from "./support/fakeDom.js";
import { mountChat as mountChatView } from "./support/webviewHarness.js";

afterEach(disposeChatMounts);

const mountChat = (capabilities: InteractionCapabilities = {}): ChatMountViewHarness =>
  mountChatView(minimalContext(), { capabilities });

function pushConsent(view: ChatMountViewHarness["view"]): void {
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

describe("R2-7 consent card (F8)", () => {
  it("one centred card names the agent, shows the facts and hides the composer", () => {
    const { view, root } = mountChat({});
    pushConsent(view);

    const card = findAll(root, "consent")[0];
    assert.ok(card, "consent card mounted");

    const title = findAll(root, "consent-title")[0];
    assert.ok(title, "refreshed heading");
    assert.equal(textOf(title!), "Run Demo Agent?");

    const iconSlot = findAll(root, "consent-icon")[0];
    assert.ok(iconSlot?.querySelector("svg"), "a warning icon leads the card");
    assert.equal(iconSlot!.querySelector("svg")!.getAttribute("aria-hidden"), "true");

    const warning = findAll(root, "consent-warning")[0];
    assert.equal(textOf(warning!), "This agent runs local code on your machine.");

    const facts = findAll(root, "consent-facts")[0];
    assert.ok(facts, "command and cwd block");
    assert.match(textOf(facts!), /command: demo-agent/);
    assert.match(textOf(facts!), /working directory: \/ws\/project/);

    const composer = findAll(root, "composer")[0];
    assert.equal(composer?.hidden, true, "no composer under an open consent");
    const hint = findAll(root, "composer-key-hint")[0];
    assert.ok(hint, "the refreshed key hint mounts under the consent shell");
    assert.equal(hint!.hidden, true, "no key hint under an open consent");

    const details = card!.querySelector(".consent-argv");
    assert.equal(details?.hasAttribute("open"), false, "still collapsed");
    const summary = details!.querySelector("summary")!;
    assert.equal(textOf(summary), "Show launch arguments (1)", "the count text is unchanged");
    assert.ok(findAll(summary, "consent-argv-chevron")[0]?.querySelector("svg"), "a chevron replaces the native marker");
    assert.ok(!textOf(summary).includes("▶"), "no native disclosure glyph in the text");

    view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws/project", draft: null });
    const restoredHint = findAll(root, "composer-key-hint")[0];
    assert.ok(restoredHint, "the real composer mounts its own hint");
    assert.equal(restoredHint!.hidden, false, "the hint returns with the composer");
  });

  it("native: no composer under an open consent either; the created chat mounts its own", () => {
    const { view, root } = mountChat();
    pushConsent(view);
    assert.equal(findAll(root, "composer")[0]?.hidden, true, "text typed under the consent would be lost");
    view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws/project", draft: null });
    assert.notEqual(findAll(root, "composer")[0]?.hidden, true);
  });
});
