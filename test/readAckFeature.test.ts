// B5: the read-ack feature registers its visibility and viewport listeners once
// (in mount()), never a second time at construction.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type ReadAckFeature = { mount(): void };

function setup() {
  const env = minimalContext();
  const chatMount = env.mountPoint("chat-mount");
  const chat = env.mountPoint("chat");
  chat.dataset.display = "live";
  const scrim = env.mountPoint("scrim");
  scrim.hidden = true;
  let visibilityChanges = 0;
  (env.context.document as { visibilityState?: string }).visibilityState = "hidden";
  env.context.requestAnimationFrame = () => 0;
  const ctx: Record<string, unknown> = {
    shell: {
      regions: { chatMount, chat, scrim },
      drawerKey: () => undefined,
    },
    session: { currentChatId: undefined, currentChildId: undefined },
    reconnectState: () => undefined,
    postToHost: () => undefined,
    onVisibilityChange: () => { visibilityChanges += 1; },
    forgetChildFrame: () => undefined,
    forgetChildResync: () => undefined,
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "readAckFeature.js"),
  ) as { createReadAckFeature(input: Record<string, unknown>): ReadAckFeature };
  const feature = module.createReadAckFeature(ctx);
  return { env, feature, visibilityChanges: () => visibilityChanges };
}

describe("webapp read-ack listeners (B5)", () => {
  it("runs the visibility half once per visibilitychange after create + mount", () => {
    const fx = setup();
    fx.feature.mount();
    assert.equal(fx.env.dispatchDocument("visibilitychange"), false);
    assert.equal(fx.visibilityChanges(), 1, "one visibilitychange event must call onVisibilityChange exactly once");
    assert.equal(fx.env.dispatchDocument("visibilitychange"), false);
    assert.equal(fx.visibilityChanges(), 2, "each later event is still observed exactly once");
  });
});
