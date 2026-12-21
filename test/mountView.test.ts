// mountView owns the shared component lifecycle: create, attach, subscribe,
// signal ready; dispose unsubscribes first and then disposes the view. These
// tests drive the real helper against the shared fake DOM.

import assert from "node:assert/strict";
import { mountView } from "../src/webview/mountView.js";
import type { ViewBridge } from "../src/webview/viewBridge.js";
import { Element, minimalContext } from "./support/fakeDom.js";

type Snapshot = { value: number };
type Intent = { command: "test/ping" };

function makeHarness() {
  const events: string[] = [];
  const host = minimalContext().mountPoint("host");
  const viewRoot = new Element("div");
  const updates: Snapshot[] = [];
  let listener: ((snapshot: Snapshot) => void) | undefined;
  let unsubscribes = 0;
  const view = {
    root: viewRoot as unknown as HTMLElement,
    update(snapshot: Snapshot): void {
      updates.push(snapshot);
      events.push("update");
    },
    dispose(): void {
      events.push("dispose");
    },
  };
  const bridge: ViewBridge<Intent, Snapshot> = {
    post: () => {
      events.push("post");
    },
    subscribe: (next) => {
      events.push("subscribe");
      // The view is attached before the bridge can deliver a snapshot.
      assert.ok(host.children.includes(viewRoot), "view root attached before subscribe");
      listener = next;
      return () => {
        unsubscribes += 1;
        events.push("unsubscribe");
      };
    },
    ready: () => {
      events.push("ready");
    },
  };
  return {
    host,
    view,
    viewRoot,
    updates,
    events,
    unsubscribeCount: () => unsubscribes,
    mount: () =>
      mountView({
        root: host as unknown as HTMLElement,
        bridge,
        create: () => {
          events.push("create");
          return view;
        },
      }),
    emit: (snapshot: Snapshot) => listener?.(snapshot),
  };
}

describe("mountView", () => {
  it("creates the view, attaches it, subscribes, then signals ready", () => {
    const harness = makeHarness();
    const mounted = harness.mount();
    assert.equal(mounted.view, harness.view);
    assert.deepEqual(harness.events, ["create", "subscribe", "ready"]);
    assert.deepEqual(harness.host.children, [harness.viewRoot]);
  });

  it("delivers updates until dispose, then ignores them", () => {
    const harness = makeHarness();
    const mounted = harness.mount();
    harness.emit({ value: 1 });
    assert.deepEqual(harness.updates, [{ value: 1 }]);
    mounted.dispose();
    harness.emit({ value: 2 });
    assert.deepEqual(harness.updates, [{ value: 1 }]);
  });

  it("disposes idempotently: unsubscribe before view.dispose, each exactly once", () => {
    const harness = makeHarness();
    const mounted = harness.mount();
    harness.events.length = 0;
    mounted.dispose();
    mounted.dispose();
    assert.equal(harness.unsubscribeCount(), 1);
    assert.deepEqual(harness.events, ["unsubscribe", "dispose"]);
  });
});
