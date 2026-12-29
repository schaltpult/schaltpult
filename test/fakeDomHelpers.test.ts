// Focused tests for the shared fake-DOM helpers and web-app feature fixtures.

import assert from "node:assert/strict";
import {
  allElements,
  byClass,
  byRole,
  byTag,
  byText,
  findByText,
  findVisible,
  installDocument,
  installGlobalDocument,
  loadSourceModule,
  minimalContext,
  plain,
  pressEnter,
  requireByClass,
  requireByRole,
  typeInto,
  withDocument,
  withGlobalDocument,
  Element,
} from "./support/fakeDom.js";
import {
  attentionFeatureCtx,
  stopFeatureCtx,
  tabLifecycleCtx,
  viewPresentationCtx,
  webappSession,
} from "./support/webappFeatureFixtures.js";

const holder = globalThis as { document?: unknown; HTMLElement?: unknown };

describe("fakeDom document surface", () => {
  it("exposes documentElement, visibilityState, querySelector, execCommand and element factories", () => {
    const env = minimalContext();
    const doc = env.document;
    assert.equal(doc.documentElement.tag, "html");
    assert.equal(doc.visibilityState, "visible");
    assert.equal(doc.execCommand("copy"), false);
    const button = doc.createElement("button");
    button.id = "go";
    env.root.append(button);
    assert.equal(doc.querySelector("#go"), button);
    assert.equal(doc.querySelector(".missing"), null);
    assert.equal(doc.createTextNode("hi").textContent, "hi");
    assert.equal(doc.createElementNS("http://www.w3.org/2000/svg", "svg").tag, "svg");
    assert.equal(doc.createElement("p").ownerDocument, doc);
  });

  it("merges supplied globals and timers into the context", () => {
    const calls: number[] = [];
    const env = minimalContext({
      globals: { marker: "custom" },
      timers: {
        setTimeout: (_run: () => void, ms: number) => { calls.push(ms); return 1; },
        clearTimeout: (handle: number) => { calls.push(-handle); },
      },
    });
    assert.equal(env.context.marker, "custom");
    const set = env.context.setTimeout as (run: () => void, ms: number) => number;
    const clear = env.context.clearTimeout as (handle: number) => void;
    assert.equal(set(() => undefined, 25), 1);
    clear(1);
    assert.deepEqual(calls, [25, -1]);
  });
});

describe("fakeDom ambient document helpers", () => {
  it("installDocument restores the previous global document", () => {
    const sentinel = { sentinel: true };
    const previous = holder.document;
    holder.document = sentinel;
    try {
      const doc = minimalContext().document;
      const restore = installDocument(doc);
      assert.equal(holder.document, doc);
      restore();
      assert.equal(holder.document, sentinel);
    } finally {
      holder.document = previous;
    }
  });

  it("withDocument restores the previous document even when fn throws", () => {
    const previous = holder.document;
    const doc = minimalContext().document;
    assert.throws(() => withDocument(doc, () => {
      assert.equal(holder.document, doc);
      throw new Error("boom");
    }), /boom/);
    assert.equal(holder.document, previous);
  });

  it("withGlobalDocument and installGlobalDocument set and restore document and HTMLElement", () => {
    const previousDocument = holder.document;
    const previousHTMLElement = holder.HTMLElement;
    const env = minimalContext();
    withGlobalDocument(env, () => {
      assert.equal(holder.document, env.document);
      assert.equal(holder.HTMLElement, env.context.HTMLElement);
    });
    assert.equal(holder.document, previousDocument);
    assert.equal(holder.HTMLElement, previousHTMLElement);
    const restore = installGlobalDocument(env);
    restore();
    assert.equal(holder.document, previousDocument);
    assert.equal(holder.HTMLElement, previousHTMLElement);
  });
});

describe("fakeDom traversal helpers", () => {
  const root = new Element("div");
  const hidden = new Element("span");
  hidden.className = "item";
  hidden.hidden = true;
  const visible = new Element("span");
  visible.className = "item";
  visible.textContent = "Visible";
  root.append(hidden, visible);

  it("allElements and byTag walk depth-first including the root", () => {
    assert.equal(allElements(root)[0], root);
    assert.deepEqual(byTag(root, "span"), [hidden, visible]);
    assert.equal(byTag(root, "div").length, 1);
  });

  it("findVisible skips hidden matches", () => {
    assert.deepEqual(findVisible(root, "item"), [visible]);
  });

  it("findByText and byText find descendants by own textContent", () => {
    assert.equal(findByText(root, "Visible"), visible);
    assert.equal(findByText(root, "nope"), undefined);
    assert.equal(byText(root, "Visible"), visible);
    assert.throws(() => byText(root, "nope"), /element with text nope exists/);
  });

  it("plain deep-clones across the VM boundary", () => {
    const value = { t: "x", nested: { n: 1 } };
    const copy = plain(value);
    assert.deepEqual(copy, value);
    assert.notEqual(copy, value);
  });

  it("loadSourceModule resolves a compiled module relative to the repo root", () => {
    const env = minimalContext();
    const submission = loadSourceModule<{ MESSAGE_CAP: number }>(env, "src/client/composerSubmission.js");
    assert.equal(typeof submission.MESSAGE_CAP, "number");
    assert.ok(submission.MESSAGE_CAP > 0);
  });
});

describe("fakeDom role/class and event helpers", () => {
  const root = new Element("div");
  const input = new Element("textarea");
  input.dataset.role = "composer-input";
  input.className = "composer box";
  root.append(input);

  it("byRole and requireByRole find a data-role and assert with a custom message", () => {
    assert.equal(byRole(root, "composer-input"), input);
    assert.equal(byRole(root, "missing"), undefined);
    assert.equal(requireByRole(root, "composer-input"), input);
    assert.throws(() => requireByRole(root, "missing"), /data-role "missing"/);
    assert.throws(() => requireByRole(root, "missing", "input mounted"), /input mounted/);
  });

  it("byClass and requireByClass find by class and assert on absence", () => {
    assert.equal(byClass(root, "composer"), input);
    assert.equal(byClass(root, "nope"), undefined);
    assert.equal(requireByClass(root, "box"), input);
    assert.throws(() => requireByClass(root, "nope"), /class "nope"/);
  });

  it("typeInto sets the value and dispatches input; pressEnter dispatches keydown with modifiers", () => {
    const events: Array<Record<string, unknown>> = [];
    input.addEventListener("input", () => { events.push({ type: "input" }); });
    input.addEventListener("keydown", (event) => {
      events.push({ type: "keydown", key: event.key, altKey: event.altKey, shiftKey: event.shiftKey });
    });
    typeInto(input, "hello");
    assert.equal(input.value, "hello");
    pressEnter(input);
    pressEnter(input, { altKey: true });
    assert.equal(events.length, 3);
    assert.deepEqual(events[0], { type: "input" });
    assert.equal(events[1]!.key, "Enter");
    assert.equal(events[1]!.altKey, undefined);
    assert.equal(events[2]!.altKey, true);
  });
});

describe("web app feature fixtures", () => {
  it("webappSession and tabLifecycleCtx provide complete typed defaults with overrides", () => {
    const session = webappSession({ currentChatId: "c1" });
    assert.deepEqual(session.selection, { kind: "absent" });
    assert.equal(session.currentChatId, "c1");
    assert.equal(session.restoring, false);

    const ctx = tabLifecycleCtx({ lastChatKey: "custom-chat", agentManagementOpen: () => true });
    assert.equal(ctx.lastChatKey, "custom-chat");
    assert.equal(ctx.agentManagementOpen?.(), true);
    assert.equal(ctx.lastProjectKey, "last-project");
    assert.equal(ctx.session.currentChatId, undefined);
  });

  it("viewPresentationCtx, stopFeatureCtx and attentionFeatureCtx expose complete defaults", () => {
    const view = viewPresentationCtx({ chatView: () => false });
    assert.equal(view.chatView(), false);
    assert.equal(view.stop.onChatPresented !== undefined, true);

    const stop = stopFeatureCtx({ forgetChat: () => undefined });
    assert.ok(stop.shell.regions.chatBody);
    assert.ok(stop.shell.regions.resumeEnded);

    const attention = attentionFeatureCtx();
    assert.ok(attention.shell.regions.headerActions);
    assert.equal(attention.pendingAuthority.size, 0);
  });
});
