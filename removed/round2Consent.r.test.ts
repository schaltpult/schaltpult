// Extracted from ./round2Consent.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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
    agentName: "nobs",
    displayName: "Nobs",
    command: "nobs",
    args: ["--acp"],
    cwd: "/ws/project",
    localCodeWarning: "This agent runs local code on your machine.",
    npxNote: null,
  });
}

const byClass = (root: FakeElement, name: string): FakeElement | undefined =>
  root.find(el => el.classList.contains(name));

describe("R2-7 consent card (F8)", () => {

  it("native: the shipped title and markup stay, with the chevron", () => {
    const { view, root } = mountChat();
    pushConsent(view);

    const card = byClass(root, "consent");
    assert.ok(card, "consent card mounted");
    assert.equal(card!.hasAttribute("data-presentation"), false, "no refreshed marker");
    assert.equal(byClass(root, "consent-icon"), undefined, "no icon");
    assert.equal(byClass(root, "consent-title"), undefined, "no refreshed heading class");
    assert.equal(byClass(root, "consent-facts"), undefined, "no facts block");
    assert.equal(byClass(root, "consent-warning"), undefined, "no refreshed warning class");
    assert.equal(textOf(card!), `Run "Nobs" (nobs)?command: nobsworking directory: /ws/projectThis agent runs local code on your machine.Show launch arguments (1)Consent covers this exact command and these arguments.1.--acpAcceptDecline`);

    const composer = byClass(root, "composer");
    assert.equal(composer?.hidden, false, "the native composer stays");
    const summary = card!.querySelector(".consent-argv")!.querySelector("summary")!;
    assert.ok(byClass(summary, "consent-argv-chevron")?.querySelector("svg"), "the chevron replaces the native marker");
    assert.equal(textOf(summary), "Show launch arguments (1)", "the count text is unchanged");
  });
});
