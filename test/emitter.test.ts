import assert from "node:assert/strict";
import { createEmitter } from "../src/util/emitter.js";

describe("emitter", () => {
  describe("snapshot iteration (default)", () => {
    it("runs a listener added during emit only on the next emit", () => {
      const emitter = createEmitter<[number]>();
      const calls: string[] = [];
      let late = 0;
      const lateListener = (): void => { late++; };
      emitter.on(() => {
        calls.push("first");
        emitter.on(lateListener);
      });
      emitter.emit(1);
      assert.deepEqual(calls, ["first"]);
      assert.equal(late, 0, "a listener added during emit waits");
      emitter.emit(2);
      assert.equal(late, 1);
      assert.equal(emitter.size, 2);
    });

    it("still runs a listener removed during emit in that emit", () => {
      const emitter = createEmitter();
      const calls: string[] = [];
      let releaseSecond = (): void => {};
      emitter.on(() => {
        calls.push("first");
        releaseSecond();
      });
      releaseSecond = emitter.on(() => { calls.push("second"); });
      emitter.emit();
      assert.deepEqual(calls, ["first", "second"]);
      emitter.emit();
      assert.deepEqual(calls, ["first", "second", "first"]);
    });
  });

  describe("live iteration (snapshot: false)", () => {
    it("runs a listener added during emit in the same emit", () => {
      const emitter = createEmitter<[]>({ snapshot: false });
      const calls: string[] = [];
      emitter.on(() => {
        calls.push("first");
        emitter.on(() => { calls.push("late"); });
      });
      emitter.emit();
      assert.deepEqual(calls, ["first", "late"]);
    });

    it("skips a listener removed before its turn", () => {
      const emitter = createEmitter<[]>({ snapshot: false });
      const calls: string[] = [];
      let releaseSecond = (): void => {};
      emitter.on(() => {
        calls.push("first");
        releaseSecond();
      });
      releaseSecond = emitter.on(() => { calls.push("second"); });
      emitter.emit();
      assert.deepEqual(calls, ["first"]);
      assert.equal(emitter.size, 1);
    });
  });

  describe("propagated errors (default)", () => {
    it("stops the loop and throws the listener error to emit's caller", () => {
      const emitter = createEmitter<[]>();
      const boom = new Error("listener boom");
      let after = 0;
      emitter.on(() => { throw boom; });
      emitter.on(() => { after++; });
      assert.throws(
        () => emitter.emit(),
        (error: unknown) => error === boom,
      );
      assert.equal(after, 0, "a throwing listener starves later listeners");
    });
  });

  describe("isolated errors (isolateErrors: true)", () => {
    it("swallows the error and keeps running later listeners", () => {
      const emitter = createEmitter<[]>({ isolateErrors: true });
      let after = 0;
      emitter.on(() => { throw new Error("listener boom"); });
      emitter.on(() => { after++; });
      assert.doesNotThrow(() => emitter.emit());
      assert.equal(after, 1);
    });
  });

  describe("isolated errors (isolateErrors: callback)", () => {
    it("reports each listener error to the callback and keeps running", () => {
      const reported: unknown[] = [];
      const emitter = createEmitter<[]>({ isolateErrors: (error) => { reported.push(error); } });
      const boom = new Error("listener boom");
      let after = 0;
      emitter.on(() => { throw boom; });
      emitter.on(() => { after++; });
      emitter.emit();
      assert.equal(reported.length, 1);
      assert.equal(reported[0], boom);
      assert.equal(after, 1);
    });
  });

  describe("disposers and size", () => {
    it("is idempotent and never removes another listener", () => {
      const emitter = createEmitter<[]>();
      let first = 0;
      let second = 0;
      const releaseFirst = emitter.on(() => { first++; });
      emitter.on(() => { second++; });
      releaseFirst();
      releaseFirst();
      assert.equal(emitter.size, 1);
      emitter.emit();
      assert.deepEqual([first, second], [0, 1]);
    });

    it("removes a twice-registered listener once (Set identity)", () => {
      const emitter = createEmitter<[]>();
      let calls = 0;
      const listener = (): void => { calls++; };
      const release = emitter.on(listener);
      emitter.on(listener);
      assert.equal(emitter.size, 1);
      emitter.emit();
      assert.equal(calls, 1);
      release();
      assert.equal(emitter.size, 0);
    });

    it("reaches size zero after every disposer ran", () => {
      const emitter = createEmitter<[number]>();
      let calls = 0;
      const releases = [0, 1, 2].map(() => emitter.on(() => { calls++; }));
      assert.equal(emitter.size, 3);
      for (const release of releases) release();
      assert.equal(emitter.size, 0);
      emitter.emit(1);
      assert.equal(calls, 0);
    });

    it("clear drops every listener and later disposers stay no-ops", () => {
      const emitter = createEmitter<[]>();
      let calls = 0;
      const release = emitter.on(() => { calls++; });
      emitter.clear();
      assert.equal(emitter.size, 0);
      release();
      emitter.emit();
      assert.equal(calls, 0);
    });
  });

  describe("no listeners", () => {
    it("emit is a no-op", () => {
      const emitter = createEmitter<[number, string]>();
      assert.doesNotThrow(() => emitter.emit(1, "two"));
      assert.equal(emitter.size, 0);
    });
  });
});
