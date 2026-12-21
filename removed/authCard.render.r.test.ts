// Extracted from ./authCard.render.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 46-05 (AUTH-02/AUTH-03/ACT-01): the browser auth card through the shared
// fake DOM. Every dynamic string is host-supplied inert text; collapsed
// disclosures must not leak executable/args/cwd/env/copyText into the DOM.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";
import type { InteractionCapabilities } from "../src/webview/interactionForms.js";
import type { AuthCardMessage, AuthManualMethodView } from "../src/wire/protocol.js";

interface Mounted {
  sent: Record<string, unknown>[];
  root: Element;
  document: { activeElement: Element | null };
  update(message: unknown): void;
}

const mountChat = (capabilities?: InteractionCapabilities): Mounted => {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const mount = module.mountChatView as (options: {
    root: HTMLElement;
    bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
    capabilities?: InteractionCapabilities;
  }) => { update(message: unknown): void; dispose(): void };
  const sent: Record<string, unknown>[] = [];
  const view = mount({
    root: env.root as unknown as HTMLElement,
    bridge: {
      post: (message) => sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
      subscribe: () => () => undefined,
      ready: () => undefined,
    },
    capabilities,
  });
  view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
  return { sent, root: env.root, document: env.document, update: (message) => view.update(message) };
};

const AGENT_METHODS: AuthCardMessage["methods"] = [
  { id: "agent-login", name: "Sign in with browser", type: "agent", description: "Opens the provider" },
];

const MANUAL_METHOD: AuthManualMethodView = {
  id: "terminal-login",
  name: "Terminal sign-in",
  description: "Runs the provider CLI",
  executable: "acme-agent",
  args: ["auth", "--profile", "o'brien"],
  cwd: "/home/user/project",
  env: [
    { name: "ACME_PROFILE", value: "work", source: "method" },
    { name: "ACME_HOME", value: "/home/user/.acme", source: "agentDefinition" },
  ],
  copyText: "cd '/home/user/project'\n"
    + "export ACME_PROFILE='work'\n"
    + "export ACME_HOME='/home/user/.acme'\n"
    + "'acme-agent' 'auth' '--profile' 'o'\\''brien'",
};

const cardOf = (root: Element): Element => {
  const card = root.querySelector("[data-role='auth-card']");
  assert.ok(card, "the auth card is mounted in the interaction slot");
  return card!;
};

describe("auth card rendering (46-05)", () => {


  it("renders the approved titles, guidance and failure tone for every browser state", () => {
    const view = mountChat();
    const cases: { message: AuthCardMessage; title: string; guidance?: string; failure: boolean }[] = [
      {
        message: { t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS },
        title: "Sign-in required. Choose a method:", failure: false,
      },
      {
        message: { t: "auth", chatId: "c", state: "agent-running", methods: AGENT_METHODS },
        title: "Authenticating…", failure: false,
      },
      {
        message: { t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true },
        title: "Manual sign-in required.",
        guidance: "The browser cannot run or observe this process. Run the command in an external terminal, then retry establishment.",
        failure: false,
      },
      {
        message: { t: "auth", chatId: "c", state: "setup-failed", methods: AGENT_METHODS },
        title: "Could not start sign-in. Retry sign-in or cancel.", failure: true,
      },
      {
        message: { t: "auth", chatId: "c", state: "auth-failed", methods: AGENT_METHODS, failure: "method-failed" },
        title: "Sign-in did not complete.",
        guidance: "The agent did not confirm a successful sign-in. Retry sign-in to try again, or cancel.",
        failure: true,
      },
      {
        message: { t: "auth", chatId: "c", state: "auth-failed", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true, failure: "establishment-failed" },
        title: "Establishment did not complete.",
        guidance: "Sign-in may have completed in the terminal, but the browser cannot observe the external process. The next establishment attempt is the only confirmation.",
        failure: true,
      },
      {
        message: { t: "auth", chatId: "c", state: "auth-failed", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: false, failure: "establishment-failed" },
        title: "Establishment did not complete.",
        guidance: "No establishment is retained, so there is nothing to retry. Sign in again from the agent's request, or dismiss this card.",
        failure: true,
      },
    ];
    for (const testCase of cases) {
      view.update(testCase.message);
      const card = cardOf(view.root);
      assert.equal(card.tag, "section");
      assert.equal(card.getAttribute("role"), "group");
      const title = card.querySelector("#auth-card-title");
      assert.ok(title, "the title carries the labelledby id");
      assert.equal(title!.textContent, testCase.title, `title for ${testCase.message.state}`);
      assert.equal(title!.className.includes("auth-title-failure"), testCase.failure);
      if (testCase.guidance !== undefined) {
        const guidance = card.find((el) => el.className.includes("auth-guidance"));
        assert.ok(guidance, `guidance for ${testCase.message.state}`);
        assert.equal(guidance!.textContent, testCase.guidance);
        assert.equal(guidance!.className.includes("auth-guidance-failure"), testCase.failure);
      }
      const text = textOf(card);
      assert.ok(!/\bSigned in\b|\bAuthenticated\b|\bcompleted successfully\b|\bexit status\b/i.test(text),
        `no success claim in ${testCase.message.state}: ${text}`);
    }
  });

  it("type-imports the auth wire shape from the protocol instead of a local duplicate", () => {
    const source = readFileSync(join(__dirname, "..", "..", "src", "webview", "chatMount.ts"), "utf8");
    assert.match(source, /import type \{[\s\S]*?AuthCardMessage[\s\S]*?\} from "\.\/protocol\.js"/);
    assert.match(source, /\| AuthCardMessage\b/);
    assert.ok(!/state:\s*"waiting-pick"\s*\|\s*"agent-running"/.test(source),
      "the local union no longer re-declares the auth state and fields");
  });
});
