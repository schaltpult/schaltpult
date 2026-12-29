import assert from "node:assert/strict";
import { disposable } from "./support/dispose.js";

describe("disposable memoized cleanup (SUP-F15)", () => {
  it("runs the cleanup once and shares the same promise across calls", async () => {
    let calls = 0;
    const dispose = disposable(async () => { calls += 1; });
    const first = dispose();
    const second = dispose();
    assert.equal(first, second, "later calls share the first promise");
    await Promise.all([first, second]);
    await dispose();
    assert.equal(calls, 1);
  });

  it("shares a rejection without retrying the cleanup", async () => {
    let calls = 0;
    const dispose = disposable(async () => {
      calls += 1;
      throw new Error("cleanup failed");
    });
    await assert.rejects(dispose, /cleanup failed/);
    await assert.rejects(dispose, /cleanup failed/);
    assert.equal(calls, 1);
  });
});
