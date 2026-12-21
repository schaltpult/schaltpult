// The browser shell as display-mode host: the stored last cycle stamps the
// frames that mount a transcript scope, a cycle persists and re-delivers the
// remembered session meta, and other tabs announce their writes.

import assert from "node:assert/strict";
import type { AppearanceStorage } from "../src/webapp/appearance.js";
import { createDisplayModesFeature } from "../src/webapp/features/displayModesFeature.js";
import { DISPLAY_MODES_STORAGE_KEY } from "../src/webapp/displayModes.js";

type MemoryStorage = AppearanceStorage & { entries: Map<string, string> };

function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  };
}

const META: Record<string, unknown> = { t: "session-meta", chatId: "c1", bannerTitle: "Chat", usage: null };
const SHOW_CHAT: Record<string, unknown> = { t: "view", view: "show-chat" };

function displayDefaultsOf(frame: unknown): unknown {
  return (frame as Record<string, unknown>).displayDefaults;
}

function setup(initial: Record<string, string> = {}, withSubscription = true) {
  const storage = memoryStorage(initial);
  const delivered: unknown[] = [];
  const listeners = new Set<(event: { key: string | null }) => void>();
  let unsubscribed = 0;
  const feature = createDisplayModesFeature({
    storage: () => storage,
    deliverLocal: frame => { delivered.push(frame); },
    ...(withSubscription ? {
      subscribeStorage: listener => {
        listeners.add(listener);
        return () => { unsubscribed += 1; listeners.delete(listener); };
      },
    } : {}),
  });
  return {
    storage,
    delivered,
    feature,
    unsubscribed: () => unsubscribed,
    storageEvent: (key: string | null) => { for (const listener of [...listeners]) listener({ key }); },
  };
}

describe("display modes feature", () => {
  it("stamps view show-chat, view show-child and session-meta with the current defaults", () => {
    const f = setup({ [DISPLAY_MODES_STORAGE_KEY]: '{"reasoningMode":"collapsed"}' });
    for (const view of [SHOW_CHAT, { t: "view", view: "show-child" }]) {
      const stamped = f.feature.stamp(view) as Record<string, unknown>;
      assert.notEqual(stamped, view);
      assert.deepEqual(stamped, { ...view, displayDefaults: { reasoningMode: "collapsed", toolMode: "auto" } });
    }
    const meta = f.feature.stamp(META) as Record<string, unknown>;
    assert.notEqual(meta, META);
    assert.deepEqual(meta, { ...META, displayDefaults: { reasoningMode: "collapsed", toolMode: "auto" } });
    assert.equal(META.displayDefaults, undefined, "the original frame is not mutated");
  });

  it("returns every other frame as the same object", () => {
    const f = setup();
    const frames: unknown[] = [
      { t: "view", view: "welcome" }, { t: "view", view: "consent" }, { t: "view", view: "add-form" },
      { t: "submission-state", chatId: "c1", state: "refused" }, "text", null, undefined, 42, [], ["x"],
    ];
    for (const frame of frames) {
      assert.equal(f.feature.stamp(frame), frame);
    }
  });

  it("a valid cycle persists the slot and delivers a defaults-only frame", () => {
    const f = setup({ [DISPLAY_MODES_STORAGE_KEY]: '{"reasoningMode":"hide"}' });
    f.feature.stamp(META);
    assert.equal(f.feature.cycled({ command: "ui/display-mode", kind: "tool", mode: "show" }), true);
    assert.equal(f.storage.entries.get(DISPLAY_MODES_STORAGE_KEY), '{"reasoningMode":"hide","toolMode":"show"}');
    assert.equal(f.delivered.length, 1);
    assert.deepEqual(f.delivered[0], { t: "display-defaults", displayDefaults: { reasoningMode: "hide", toolMode: "show" } });
    assert.equal(f.feature.cycled({ kind: "reasoning", mode: "auto" }), true);
    assert.equal(f.delivered.length, 2);
    assert.deepEqual(displayDefaultsOf(f.delivered[1]), { reasoningMode: "auto", toolMode: "show" });
  });

  it("an invalid cycle writes nothing and pushes nothing", () => {
    const before = '{"reasoningMode":"hide"}';
    const f = setup({ [DISPLAY_MODES_STORAGE_KEY]: before });
    f.feature.stamp(META);
    const invalid: unknown[] = [
      undefined, null, "x", {}, { kind: "reasoning" }, { kind: "reasoning", mode: "bogus" },
      { kind: "other", mode: "show" }, { mode: "show" }, [],
    ];
    for (const raw of invalid) {
      assert.equal(f.feature.cycled(raw), false);
    }
    assert.equal(f.storage.entries.get(DISPLAY_MODES_STORAGE_KEY), before);
    assert.equal(f.delivered.length, 0);
  });

  it("delivers without any remembered session meta, and never replays one", () => {
    const f = setup();
    assert.equal(f.feature.cycled({ kind: "tool", mode: "hide" }), true);
    assert.equal(f.delivered.length, 1);
    f.feature.stamp(META);
    f.feature.stamp(SHOW_CHAT);
    assert.equal(f.feature.cycled({ kind: "tool", mode: "show" }), true);
    assert.equal(f.delivered.length, 2);
    for (const frame of f.delivered) assert.equal((frame as Record<string, unknown>).t, "display-defaults");
  });

  it("a storage event for the key or for clear() pushes; another key does not", () => {
    const f = setup();
    f.feature.stamp(META);
    f.storageEvent("schaltpult.theme");
    assert.equal(f.delivered.length, 0);
    f.storage.entries.set(DISPLAY_MODES_STORAGE_KEY, '{"toolMode":"collapsed"}');
    f.storageEvent(DISPLAY_MODES_STORAGE_KEY);
    assert.equal(f.delivered.length, 1);
    assert.deepEqual(displayDefaultsOf(f.delivered[0]), { reasoningMode: "auto", toolMode: "collapsed" });
    f.storage.entries.set(DISPLAY_MODES_STORAGE_KEY, '{"toolMode":"collapsed","reasoningMode":"show"}');
    f.storageEvent(null);
    assert.equal(f.delivered.length, 2);
    assert.deepEqual(displayDefaultsOf(f.delivered[1]), { reasoningMode: "show", toolMode: "collapsed" });
  });

  it("dispose unsubscribes from storage events", () => {
    const f = setup();
    f.feature.dispose();
    assert.equal(f.unsubscribed(), 1);
    f.storageEvent(null);
    assert.equal(f.delivered.length, 0);
  });

  it("works without a storage subscription", () => {
    const f = setup({}, false);
    f.feature.stamp(META);
    assert.equal(f.feature.cycled({ kind: "reasoning", mode: "show" }), true);
    assert.equal(f.delivered.length, 1);
    f.feature.dispose();
  });

  it("defaults() reads the store live; a throwing storage never throws", () => {
    const f = setup();
    assert.deepEqual(f.feature.defaults(), { reasoningMode: "auto", toolMode: "auto" });
    f.feature.cycled({ kind: "tool", mode: "hide" });
    assert.deepEqual(f.feature.defaults(), { reasoningMode: "auto", toolMode: "hide" });

    const brokenDelivered: unknown[] = [];
    const broken = createDisplayModesFeature({
      storage: () => ({
        getItem: () => { throw new Error("denied"); },
        setItem: () => { throw new Error("denied"); },
        removeItem: () => {},
      }),
      deliverLocal: frame => { brokenDelivered.push(frame); },
    });
    broken.stamp(META);
    assert.equal(broken.cycled({ kind: "tool", mode: "hide" }), true);
    assert.deepEqual(broken.defaults(), { reasoningMode: "auto", toolMode: "auto" });
    assert.deepEqual(displayDefaultsOf(brokenDelivered[0]), { reasoningMode: "auto", toolMode: "auto" });
  });
});
