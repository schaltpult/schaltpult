// 46-05 (AUTH-02/AUTH-03/ACT-01): the browser auth card through the shared
// fake DOM. Every dynamic string is host-supplied inert text; collapsed
// disclosures must not leak executable/args/cwd/env/copyText into the DOM.

import assert from "node:assert/strict";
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

const buttonOf = (root: Element, label: string): Element | undefined =>
  root.find((el) => el.tag === "button" && textOf(el) === label);

const statusOf = (root: Element): Element => {
  const status = root.querySelector("[data-role='auth-status']");
  assert.ok(status, "the card has exactly one status region");
  return status!;
};

const expand = (button: Element): void => { button.click(); };

const settle = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("auth card rendering (46-05)", () => {
  it("keeps a permission card that arrives during sign-in above the auth card", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS });
    view.update({
      t: "interactions", chatId: "c", settled: [], autoApprove: false,
      interactions: [{ kind: "permission", interactionId: "p1", title: "Run", options: [] }],
    });
    const slot = view.root.querySelector("[data-role='interaction-slot']")!;
    const roles = slot.children.map((child) => child.dataset.role);
    assert.ok(roles.indexOf("permission-cards") >= 0, roles.join(","));
    assert.ok(roles.indexOf("permission-cards") < roles.indexOf("auth-card"), roles.join(","));
  });

  it("renders collapsible manual guidance and copies the exact host block", async () => {
    const copied: string[] = [];
    const view = mountChat({ copyText: (text) => { copied.push(text); return Promise.resolve("copied"); } });
    view.update({
      t: "auth", chatId: "c", state: "manual-waiting", methods: [],
      manualMethods: [MANUAL_METHOD], retainedEstablishment: true,
    });
    const card = cardOf(view.root);
    assert.ok(textOf(card).includes("Manual sign-in"), "the manual section heading is present");

    // Collapsed: no executable, args, cwd, env values or copy block anywhere.
    const collapsed = textOf(card);
    for (const secret of ["acme-agent", "/home/user/project", "ACME_PROFILE", "ACME_HOME", "cd '/home/user/project'"]) {
      assert.ok(!collapsed.includes(secret), `collapsed card leaks ${secret}`);
    }
    assert.equal(card.querySelector("[data-role='auth-manual-block']"), undefined);

    const instructions = buttonOf(card, "Show instructions — Terminal sign-in");
    assert.ok(instructions, "one real disclosure button per manual method");
    assert.equal(instructions!.getAttribute("aria-expanded"), "false");
    assert.equal(instructions!.getAttribute("aria-controls"), "auth-manual-0");
    const region = card.querySelector("#auth-manual-0");
    assert.ok(region, "the controlled region is id-derived from the index");
    assert.ok(region!.hasAttribute("hidden"));

    expand(instructions!);
    assert.equal(instructions!.getAttribute("aria-expanded"), "true");
    assert.ok(!region!.hasAttribute("hidden"));
    assert.equal(instructions!.textContent, "Hide instructions — Terminal sign-in");

    const expanded = textOf(region!);
    assert.ok(expanded.includes("acme-agent"));
    assert.ok(expanded.includes("o'brien"), "every literal argument is preserved");
    assert.ok(expanded.includes("/home/user/project"));
    assert.ok(!expanded.includes("ACME_PROFILE=work"), "env values stay behind the nested disclosure");
    const block = region!.querySelector("[data-role='auth-manual-block']");
    assert.ok(block, "the copy block is present inside the expanded region");
    assert.equal(block!.textContent, MANUAL_METHOD.copyText, "displayed copy is byte-identical");

    const envToggle = buttonOf(region!, "Show environment overlays");
    assert.ok(envToggle);
    assert.equal(envToggle!.getAttribute("aria-controls"), "auth-env-0");
    const envRegion = region!.querySelector("#auth-env-0");
    assert.ok(envRegion!.hasAttribute("hidden"));
    expand(envToggle!);
    const envText = textOf(envRegion!);
    assert.ok(envText.includes("ACME_PROFILE=work"));
    assert.ok(envText.includes("ACME_HOME=/home/user/.acme"));
    assert.ok(envText.includes("Effective launch environment only — method values override the agent definition's values."));

    const copy = buttonOf(region!, "Copy instructions");
    assert.ok(copy);
    copy!.click();
    await settle();
    assert.deepEqual(copied, [MANUAL_METHOD.copyText], "copy uses the one capability bridge with the exact text");
    const status = statusOf(card);
    assert.ok(!status.hasAttribute("hidden"));
    assert.equal(status.textContent, "Instructions copied.");
    assert.equal(status.getAttribute("data-result"), "copied");
  });

  it("reports copy failure truthfully and replaces, never appends, the status line", async () => {
    let resolve: (outcome: "copied" | "copy-failed") => void = () => undefined;
    const view = mountChat({ copyText: () => new Promise((r) => { resolve = r; }) });
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const card = cardOf(view.root);
    expand(buttonOf(card, "Show instructions — Terminal sign-in")!);
    const copy = buttonOf(card, "Copy instructions")!;
    copy.click();
    resolve("copy-failed");
    await settle();
    const status = statusOf(card);
    assert.equal(status.textContent, "Copy failed — select the instructions and copy them manually.");
    assert.equal(status.getAttribute("data-result"), "failed");
    copy.click();
    resolve("copied");
    await settle();
    assert.equal(status.textContent, "Instructions copied.");
    assert.equal(status.querySelectorAll("[data-role='auth-status']").length, 0);
  });

  it("shows copy-unavailable with no copy button when the bridge is absent", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const card = cardOf(view.root);
    expand(buttonOf(card, "Show instructions — Terminal sign-in")!);
    assert.equal(buttonOf(card, "Copy instructions"), undefined);
    assert.ok(card.querySelector("[data-role='auth-manual-block']"), "the block still renders");
    const status = statusOf(card);
    assert.ok(!status.hasAttribute("hidden"));
    assert.equal(status.textContent, "Copy is unavailable in this host — select the instructions and copy them manually.");
  });

  it("omits the block and copy action when the host has no copyText", () => {
    const view = mountChat({ copyText: () => Promise.resolve("copied") });
    const noCopy: AuthManualMethodView = { id: "terminal-login", name: "Terminal sign-in", executable: "acme-agent", args: [], cwd: "/w" };
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [noCopy], retainedEstablishment: false });
    const card = cardOf(view.root);
    expand(buttonOf(card, "Show instructions — Terminal sign-in")!);
    assert.equal(card.querySelector("[data-role='auth-manual-block']"), undefined);
    assert.equal(buttonOf(card, "Copy instructions"), undefined);
    assert.ok(textOf(card).includes("No appended arguments."));
    assert.ok(statusOf(card).hasAttribute("hidden"));
  });

  it("emits only host intents for actions and never picks a terminal method", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS, manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    let card = cardOf(view.root);
    buttonOf(card, "Sign in with browser — Opens the provider")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-pick", chatId: "c", methodId: "agent-login" });

    view.sent.length = 0;
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    card = cardOf(view.root);
    expand(buttonOf(card, "Show instructions — Terminal sign-in")!);
    assert.equal(view.sent.length, 0, "expanding or opening a terminal method emits nothing");
    buttonOf(card, "Retry establishment")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-retry", chatId: "c" });
    buttonOf(card, "Dismiss sign-in")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-dismiss", chatId: "c" });
    assert.ok(!view.sent.some((m) => m.command === "chat/auth-pick"), "no pick for a terminal id");

    view.update({ t: "auth", chatId: "c", state: "auth-failed", methods: AGENT_METHODS, failure: "method-failed" });
    card = cardOf(view.root);
    buttonOf(card, "Retry sign-in")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-pick", chatId: "c", methodId: "agent-login" });
    buttonOf(card, "Cancel sign-in")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-cancel", chatId: "c" });

    view.update({ t: "auth", chatId: "c", state: "auth-failed", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: false, failure: "establishment-failed" });
    card = cardOf(view.root);
    assert.equal(buttonOf(card, "Retry establishment"), undefined, "no retry without a retained establishment");
    assert.equal(buttonOf(card, "Cancel sign-in"), undefined);
    assert.ok(buttonOf(card, "Dismiss sign-in"), "dismissal is the only truthful exit");

    // REVIEW WR-02: an agent-only flow with a retained establishment still
    // offers explicit retry — it is not gated on terminal manual methods.
    view.sent.length = 0;
    view.update({ t: "auth", chatId: "c", state: "auth-failed", methods: AGENT_METHODS, retainedEstablishment: true, failure: "establishment-failed" });
    card = cardOf(view.root);
    buttonOf(card, "Retry establishment")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-retry", chatId: "c" });

    view.update({ t: "auth", chatId: "c", state: "setup-failed", methods: [] });
    card = cardOf(view.root);
    assert.equal(buttonOf(card, "Retry sign-in"), undefined);
    buttonOf(card, "Cancel sign-in")!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-cancel", chatId: "c" });
  });

  it("replaces the card with a chat-local sign-in row on dismissal", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    view.update({ t: "auth", chatId: "c", state: "dismissed", methods: [] });
    assert.equal(view.root.querySelector("[data-role='auth-card']"), undefined);
    const row = view.root.querySelector("[data-role='auth-required-row']");
    assert.ok(row, "the chat-local re-entry row replaces the card");
    assert.equal(textOf(row!), "Sign-in required.Sign in");
    const signIn = buttonOf(row!, "Sign in");
    assert.ok(signIn);
    signIn!.click();
    assert.deepEqual(view.sent.at(-1), { command: "chat/auth-open", chatId: "c" });
    assert.ok(view.root.querySelector("[data-role='timeline']"), "the chat is never closed");

    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS });
    assert.equal(view.root.querySelector("[data-role='auth-required-row']"), undefined, "a projection removes the stale row");
  });

  it("clears copy status on every re-projection", async () => {
    const view = mountChat({ copyText: () => Promise.resolve("copied") });
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const card = cardOf(view.root);
    expand(buttonOf(card, "Show instructions — Terminal sign-in")!);
    buttonOf(card, "Copy instructions")!.click();
    await settle();
    assert.ok(!statusOf(card).hasAttribute("hidden"));
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const fresh = statusOf(cardOf(view.root));
    assert.ok(fresh.hasAttribute("hidden"));
    assert.equal(fresh.textContent, "");
  });

  it("orders methods, disclosures, copy, status and exit actions by DOM order", () => {
    const view = mountChat({ copyText: () => Promise.resolve("copied") });
    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS, manualMethods: [MANUAL_METHOD], retainedEstablishment: true, failure: "method-failed" });
    let card = cardOf(view.root);
    const waiting = card.children.map((child) => child.className || child.dataset.role || child.tag);
    assert.equal(waiting[0], "auth-title");
    assert.equal(waiting[1], "btn-secondary", "agent method buttons come first");
    assert.ok(waiting.indexOf("auth-manual-group") > 1);
    assert.ok(waiting.indexOf("auth-manual-group") < waiting.indexOf("auth-status"));
    assert.equal(waiting.at(-1), "btn-secondary");
    assert.equal(textOf(card.children.at(-1)!), "Cancel sign-in");

    view.update({ t: "auth", chatId: "c", state: "auth-failed", methods: AGENT_METHODS, failure: "method-failed" });
    card = cardOf(view.root);
    const failed = card.children.map((child) => child.className || child.dataset.role || child.tag);
    assert.equal(failed[0], "auth-title auth-title-failure");
    assert.equal(failed[1], "auth-guidance auth-guidance-failure");
    assert.equal(failed[2], "auth-status");
    assert.equal(textOf(card.children[3]!), "Retry sign-in");
    assert.equal(textOf(card.children[4]!), "Cancel sign-in");
  });

  it("keeps disclosure state on the button and hides content when collapsed again", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const card = cardOf(view.root);
    const toggle = buttonOf(card, "Show instructions — Terminal sign-in")!;
    const region = card.querySelector("#auth-manual-0")!;
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.ok(region.hasAttribute("hidden"));
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.ok(!region.hasAttribute("hidden"));
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(toggle.textContent, "Show instructions — Terminal sign-in");
    assert.ok(region.hasAttribute("hidden"), "the controlled region hides again");
    toggle.click();
    assert.ok(!region.hasAttribute("hidden"), "re-expansion reuses the built content");
    assert.equal(region.querySelectorAll("[data-role='auth-manual-block']").length, 1);
  });

  it("keeps every host string inert — no markup, no handlers, no rendered elements", () => {
    const hostile: AuthManualMethodView = {
      id: "terminal-login",
      name: "<img src=x onerror=alert(1)>",
      description: "<b>bold</b>",
      executable: "<svg onload=alert(2)>",
      args: ["<script>alert(3)</script>"],
      cwd: "<iframe src=//evil>",
      env: [{ name: "ACME", value: "<a href=//evil>x</a>", source: "method" }],
      copyText: "<img src=x onerror=alert(4)>",
    };
    const view = mountChat({ copyText: () => Promise.resolve("copied") });
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [hostile], retainedEstablishment: true });
    const card = cardOf(view.root);
    const toggle = buttonOf(card, "Show instructions — <img src=x onerror=alert(1)>");
    assert.ok(toggle, "the hostile name is inert button text");
    toggle!.click();
    const region = card.querySelector("#auth-manual-0")!;
    buttonOf(region, "Show environment overlays")!.click();
    const rendered = textOf(card);
    for (const literal of ["<img src=x onerror=alert(1)>", "<b>bold</b>", "<svg onload=alert(2)>", "<script>alert(3)</script>", "<iframe src=//evil>", "<a href=//evil>x</a>", "<img src=x onerror=alert(4)>"]) {
      assert.ok(rendered.includes(literal), `literal text preserved: ${literal}`);
    }
    for (const tag of ["img", "b", "svg", "script", "iframe", "a"]) {
      assert.equal(card.find((el) => el.tag === tag), undefined, `no <${tag}> element is created`);
    }
    const allElements: Element[] = [];
    const walk = (el: Element): void => { allElements.push(el); el.children.forEach(walk); };
    walk(card);
    for (const el of allElements) assert.equal(el.innerHTML, "", "the renderer never writes innerHTML");
  });

  it("moves focus to the composer when the focused card is removed", () => {
    const view = mountChat();
    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS });
    const card = cardOf(view.root);
    const method = buttonOf(card, "Sign in with browser — Opens the provider")!;
    method.focus();
    assert.equal(view.document.activeElement, method);
    view.update({ t: "auth", chatId: "c", state: "none", methods: [] });
    assert.equal(view.root.querySelector("[data-role='auth-card']"), undefined);
    const input = view.root.querySelector("[data-role='composer-input']");
    assert.ok(input);
    assert.equal(view.document.activeElement, input, "focus lands on the composer textarea");
  });

  it("moves focus to the mount root when no composer exists", () => {
    const view = mountChat();
    view.update({
      t: "view", view: "show-child", chatId: "c", childId: "child", cwd: "/ws", draft: null,
      designation: "Subagent · work", breadcrumb: [], cancelPermitted: true, cancelPending: false,
    });
    assert.equal(view.root.querySelector("[data-role='composer-input']"), undefined);
    view.update({ t: "auth", chatId: "c", state: "manual-waiting", methods: [], manualMethods: [MANUAL_METHOD], retainedEstablishment: true });
    const toggle = buttonOf(cardOf(view.root), "Show instructions — Terminal sign-in")!;
    toggle.focus();
    view.update({ t: "auth", chatId: "c", state: "none", methods: [] });
    assert.equal(view.document.activeElement, view.root, "the mount root is the fallback focus target");
  });

  it("does not move focus when it was outside the replaced card", () => {
    const view = mountChat();
    const input = view.root.querySelector("[data-role='composer-input']")!;
    input.focus();
    view.update({ t: "auth", chatId: "c", state: "waiting-pick", methods: AGENT_METHODS });
    view.update({ t: "auth", chatId: "c", state: "none", methods: [] });
    assert.equal(view.document.activeElement, input);
  });
});
