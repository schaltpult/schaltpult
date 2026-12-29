// Focused tests for the shared webview renderer harness (webviewHarness.ts).

import assert from "node:assert/strict";
import { asHTMLElement, minimalContext, renderer, serializeTree, type Element } from "./support/fakeDom.js";
import type { HostMessage } from "../src/wire/protocol.js";
import {
  loadTimeline,
  loadToolRow,
  plain,
  prefsFor,
  rowEnv,
  shapeD,
  timelineEnv,
} from "./support/webviewHarness.js";

describe("support/webviewHarness", () => {
  it("renderer receiveFrame delivers a wire-typed frame exactly like receive", () => {
    const typed = renderer(false);
    const loose = renderer(false);
    const frame: HostMessage = {
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Typed", availableCommands: null,
    };
    typed.receiveFrame(frame);
    loose.receive(frame);
    assert.equal(serializeTree(typed.root), serializeTree(loose.root));
    assert.deepEqual(
      JSON.parse(JSON.stringify(typed.sent)),
      JSON.parse(JSON.stringify(loose.sent)),
    );
  });

  it("prefsFor builds a production ViewPreferences with unset defaults", () => {
    const ctx = minimalContext();
    const prefs = prefsFor(ctx);
    assert.equal(prefs.isOpen({ chatId: "c1", scope: "root", itemId: "i1", kind: "tool" }), false);
    assert.notEqual(prefsFor(ctx), prefs, "each call mints its own store");
  });

  it("rowEnv fills defaults, records emitted intents, and honours overrides", () => {
    const ctx = minimalContext();
    const env = rowEnv(ctx);
    assert.equal(env.chatId(), "c1");
    assert.equal(env.scope(), "root");
    env.emit({ t: "open-session", childId: "c7" });
    assert.deepEqual(env.sent, [{ t: "open-session", childId: "c7" }]);

    const custom = rowEnv(ctx, { chatId: () => "c2", hostDiffReview: true });
    assert.equal(custom.chatId(), "c2");
    assert.equal(custom.hostDiffReview, true);
  });

  it("loadToolRow mounts the compiled row and disposes it", () => {
    const ctx = minimalContext();
    const handle = loadToolRow(ctx)({ id: "tool-1", toolCallId: "call_1", title: "Edit", kind: "edit", status: "done", html: "" }, rowEnv(ctx));
    assert.equal((handle.root as unknown as Element).tag, "div");
    assert.equal(typeof handle.update, "function");
    assert.equal(typeof handle.reResolve, "function");
    handle.dispose();
  });

  it("loadTimeline and timelineEnv build the compiled transcript", () => {
    const ctx = minimalContext();
    const el = ctx.mountPoint("timeline");
    const view = loadTimeline(ctx)(asHTMLElement(el), timelineEnv(ctx, { receipts: true }));
    view.append({ type: "user", id: "u1", text: "hello" });
    assert.equal(el.children.length, 1);
    view.dispose();
  });

  it("shapeD reads the production icon path and plain clones", () => {
    assert.equal(typeof shapeD("chevron-right"), "string");
    const value = { nested: { n: 1 } };
    const copy = plain(value);
    assert.deepEqual(copy, value);
    assert.notEqual(copy, value);
  });
});
