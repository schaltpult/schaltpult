// 57 review CR-01: the Agents session's start/refresh/retry continue after an
// awaited release. The continuation must re-validate that the agent is still
// expanded, the session was not disposed and no other start took the slot
// meanwhile, so no discovery child is ever spawned for a row nobody can see
// and no slot is overwritten without releasing its operation.
import assert from "node:assert/strict";
import { AGENT, createHarness, tick } from "./support/agentsSessionHarness.js";

describe("agentsSession: slot lifecycle across an awaited release (57 CR-01)", () => {
  for (const action of ["agents/refresh"] as const) {
    it(`${action} then collapse during the release starts no operation for the collapsed row`, async () => {
      const h = createHarness();
      await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
      assert.deepEqual(h.started, ["op1"]);
      const hold = h.holdRelease("op1");
      const pending = h.session.handle({ command: action, agentName: AGENT } as never);
      await tick();
      // Collapse while the first operation is still being released.
      await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
      hold.open();
      await pending;
      assert.deepEqual(h.started, ["op1"], "no child is started for a collapsed agent");
      assert.deepEqual(h.live(), [], "every started operation was released");
    });
  }

  it("a collapse shows at once, while the agent still ends its listing", async () => {
    const h = createHarness();
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const hold = h.holdRelease("op1");
    const before = h.posts.length;
    const pending = h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    await tick();
    assert.equal(h.posts.length, before + 1);
    hold.open();
    await pending;
  });

  it("refresh then dispose (close or unbind) during the release starts no operation", async () => {
    const h = createHarness();
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const hold = h.holdRelease("op1");
    const pending = h.session.handle({ command: "agents/refresh", agentName: AGENT } as never);
    await tick();
    const disposed = h.session.dispose();
    hold.open();
    await Promise.all([pending, disposed]);
    assert.deepEqual(h.started, ["op1"], "a disposed session never spawns again");
    assert.deepEqual(h.live(), []);
  });

  it("a pending start from before dispose does not poison a later expand on the rebound session", async () => {
    const h = createHarness();
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const hold = h.holdRelease("op1");
    const pending = h.session.handle({ command: "agents/refresh", agentName: AGENT } as never);
    await tick();
    await h.session.dispose();
    // The same connection rebinds and expands again before the old release ends.
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    hold.open();
    await pending;
    assert.deepEqual(h.started, ["op1", "op2"], "only the new expand started an operation");
    assert.deepEqual(h.live(), ["op2"]);
  });

  it("two starts that both observed a previous slot never overwrite a live slot without releasing it", async () => {
    const h = createHarness();
    await h.session.handle({ command: "agents/toggle-expand", agentName: AGENT } as never);
    const hold1 = h.holdRelease("op1");
    const refresh = h.session.handle({ command: "agents/refresh", agentName: AGENT } as never);
    await tick();
    // A fact change starts a second operation while op1 is still releasing.
    h.session.onFactsChanged();
    await tick();
    assert.deepEqual(h.started, ["op1", "op2"]);
    const hold2 = h.holdRelease("op2");
    hold1.open();
    await tick();
    // refresh now replaces op2 and waits for its release; another fact change
    // starts a third operation in that window.
    h.session.onFactsChanged();
    await tick();
    hold2.open();
    await refresh;
    await tick();
    assert.equal(h.live().length, 1, `exactly one child remains alive (live: ${h.live().join(",")})`);
    assert.equal(h.started.length, 3, "the stale refresh did not start a fourth operation");
  });
});
