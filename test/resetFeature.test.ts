// The web app's reset dialog and restart choreography, driven through the
// shared fake DOM: a stray refusal must not replace a dialog the tab did not
// answer, and the reload waits for a server that is not the dying one.

import assert from "node:assert/strict";
import { minimalContext, type Element } from "./support/fakeDom.js";
import { createResetFeature, type ResetFeature } from "../src/webapp/features/resetFeature.js";
import { RESET_PHRASE } from "../src/wire/resetPhrase.js";

type Probe = { ok: boolean; runtime?: string };

function setup(probes: Probe[] = [{ ok: true }]) {
  const env = minimalContext();
  const holder = globalThis as { document?: unknown; HTMLElement?: unknown };
  const backup = { document: holder.document, HTMLElement: holder.HTMLElement };
  holder.document = env.context.document;
  holder.HTMLElement = env.context.HTMLElement;
  const sent: Record<string, unknown>[] = [];
  const log = { reloads: 0, probes: 0, halted: 0 };
  const queue = [...probes];
  let clock = 0;
  const store = new Map<string, string>();
  const feature: ResetFeature = createResetFeature({
    sendRaw: (frame) => { sent.push(frame); return true; },
    haltConnection: () => { log.halted++; },
    localStorage: { removeItem: () => {} },
    sessionStorage: { removeItem: (k) => { store.delete(k); }, setItem: (k, v) => { store.set(k, v); }, getItem: (k) => store.get(k) ?? null },
    probe: async () => { log.probes++; return queue.length > 1 ? queue.shift()! : queue[0]!; },
    reload: () => { log.reloads++; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  });
  const body = env.context.document as { body: Element };
  return {
    feature, sent, log, body: body.body,
    restore: () => { holder.document = backup.document; holder.HTMLElement = backup.HTMLElement; },
    frame: (type: string, payload: Record<string, unknown> = {}) => {
      const handler = feature.frames.get(type)!;
      handler.handle({ t: type, ...payload } as never);
    },
    texts: () => body.body.querySelectorAll("h2").map((h) => h.textContent),
    confirm: () => {
      feature.open();
      const input = body.body.querySelector("input")!;
      input.value = RESET_PHRASE;
      input.dispatch("input");
      body.body.querySelector(".reset-confirm")!.dispatch("click");
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve));
}

describe("web app reset feature", () => {
  it("a refusal that is not a verdict on this tab's request leaves its open dialog alone", () => {
    const t = setup();
    try {
      t.feature.open();
      t.frame("app/reset-refused", { reason: "reset in progress" });
      assert.deepEqual(t.texts(), ["Reset Schaltpult settings and state"]);
      assert.ok(t.feature.isOpen());
    } finally { t.restore(); }
  });

  it("a refusal of this tab's own reset request is shown", () => {
    const t = setup();
    try {
      t.confirm();
      assert.equal(t.sent.length, 1);
      t.frame("app/reset-refused", { reason: "reset in progress" });
      assert.deepEqual(t.texts(), ["Reset refused"]);
    } finally { t.restore(); }
  });

  it("does not reload against the dying server: waits until the probe names another process", async () => {
    const t = setup([{ ok: true, runtime: "old" }, { ok: true, runtime: "old" }, { ok: true, runtime: "new" }]);
    try {
      t.frame("app/reset-done", { ok: true, failures: [], initiator: true, runtime: "old" });
      await settle();
      assert.equal(t.log.reloads, 1);
      assert.equal(t.log.probes, 3, "two answers from the old process were not accepted");
    } finally { t.restore(); }
  });

  it("still reloads when the dying process or the answer carries no tag", async () => {
    const noFrameTag = setup([{ ok: true, runtime: "any" }]);
    try {
      noFrameTag.frame("app/reset-done", { ok: true, failures: [], initiator: false });
      await settle();
      assert.equal(noFrameTag.log.reloads, 1);
    } finally { noFrameTag.restore(); }
    const noAnswerTag = setup([{ ok: true }]);
    try {
      noAnswerTag.frame("app/reset-done", { ok: true, failures: [], initiator: false, runtime: "old" });
      await settle();
      assert.equal(noAnswerTag.log.reloads, 1);
    } finally { noAnswerTag.restore(); }
  });

  it("gives up with the stopped screen when only the old process ever answers", async () => {
    const t = setup([{ ok: true, runtime: "old" }]);
    try {
      t.frame("app/reset-done", { ok: true, failures: [], initiator: false, runtime: "old" });
      await settle();
      assert.equal(t.log.reloads, 0);
      assert.deepEqual(t.texts(), ["Schaltpult was reset and the server has stopped."]);
    } finally { t.restore(); }
  });

  it("a dropped connection leaves Resetting…, says the result is unknown, and lets Cancel close the dialog", () => {
    const t = setup();
    try {
      t.confirm();
      assert.equal(t.sent.length, 1);
      const status = (): Element => t.body.querySelector(".reset-status")!;
      const cancel = (): Element => t.body.find((el) => el.tag === "button" && el.textContent === "Cancel")!;
      assert.equal(status().textContent, "Resetting…");

      t.feature.connectionLost();

      assert.notEqual(status().textContent, "Resetting…");
      assert.match(status().textContent, /unknown/i);
      assert.equal(t.body.querySelector(".reset-confirm")!.disabled, true, "the dialog cannot send the reset again");
      assert.equal(cancel().disabled, false, "Cancel is usable");
      cancel().click();
      assert.equal(t.feature.isOpen(), false);
      assert.equal(t.sent.length, 1, "a dropped connection or a later reconnect repeats nothing");
    } finally { t.restore(); }
  });

  it("a dropped connection leaves Escape usable on the focused Cancel without resending", () => {
    const t = setup();
    try {
      t.confirm();
      t.feature.connectionLost();
      t.feature.connectionLost();
      const cancel = t.body.find((el) => el.tag === "button" && el.textContent === "Cancel")!;
      assert.equal(t.body.ownerDocument?.activeElement, cancel, "focus moves to the enabled Cancel");
      cancel.dispatchBubbling("keydown", { key: "Escape" });
      assert.equal(t.feature.isOpen(), false);
      assert.equal(t.sent.length, 1);
    } finally { t.restore(); }
  });
});
