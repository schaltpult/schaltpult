import assert from "node:assert/strict";
import { boundedWait, within } from "./support/async.js";

describe("within", () => {
  it("resolves with the value when the promise settles before the bound", async () => {
    assert.equal(await within(Promise.resolve("value"), 1_000), "value");
  });

  it("returns undefined when the bound wins", async () => {
    const pending = new Promise<string>(() => {});
    assert.equal(await within(pending, 10), undefined);
  });

  it("propagates a rejection before the bound", async () => {
    await assert.rejects(within(Promise.reject(new Error("boom")), 1_000), /boom/);
  });
});

describe("boundedWait", () => {
  it("returns false when the promise settles before the bound", async () => {
    assert.equal(await boundedWait(Promise.resolve(), 1_000), false);
  });

  it("returns true when the bound wins", async () => {
    const pending = new Promise<void>(() => {});
    assert.equal(await boundedWait(pending, 10), true);
  });
});
