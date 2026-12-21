// 46-04 (ACT-01): the outcome matrix for the shared browser-action helper.
// Every outcome must come from the browser API result — an absent API, a
// rejected write, a null handle or a thrown opener is never a success claim.

import assert from "node:assert/strict";
import { createBrowserActions } from "../src/webapp/browserActions.js";
import { deferred } from "./support/deferred.js";

/** Replace a global for the duration of `body`, restoring the descriptor. */
async function withGlobal(name: "navigator" | "window", value: unknown, body: () => Promise<void> | void): Promise<void> {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    await body();
  } finally {
    if (descriptor === undefined) delete (globalThis as Record<string, unknown>)[name];
    else Object.defineProperty(globalThis, name, descriptor);
  }
}

describe("browserActions.copyText", () => {
  it("reports copied only after the clipboard write resolves", async () => {
    const write = deferred<void>();
    const actions = createBrowserActions({ writeText: () => write.promise });
    let settled: string | undefined;
    const pending = actions.copyText("hello").then((outcome) => { settled = outcome; return outcome; });

    await Promise.resolve();
    assert.equal(settled, undefined, "no outcome before the write settles");

    write.resolve();
    assert.equal(await pending, "copied");
  });

  it("passes the text through verbatim and writes exactly once", async () => {
    const seen: string[] = [];
    const actions = createBrowserActions({ writeText: async (text) => { seen.push(text); } });
    assert.equal(await actions.copyText("cd /tmp\nnpm run build"), "copied");
    assert.deepEqual(seen, ["cd /tmp\nnpm run build"]);
  });

  it("reports copy-failed when the clipboard API is absent", async () => {
    await withGlobal("navigator", {}, async () => {
      assert.equal(await createBrowserActions().copyText("x"), "copy-failed");
    });
  });

  it("falls back to the legacy copy path when the clipboard API is absent", async () => {
    const seen: string[] = [];
    await withGlobal("navigator", {}, async () => {
      const actions = createBrowserActions({
        legacyCopyText: (text) => { seen.push(text); return true; },
      });
      assert.equal(await actions.copyText("legacy text"), "copied");
    });
    assert.deepEqual(seen, ["legacy text"], "the fallback receives the exact text");
  });

  it("falls back to the legacy copy path after a rejected write", async () => {
    const seen: string[] = [];
    const actions = createBrowserActions({
      writeText: async () => { throw new Error("denied"); },
      legacyCopyText: (text) => { seen.push(text); return true; },
    });
    assert.equal(await actions.copyText("retry text"), "copied");
    assert.deepEqual(seen, ["retry text"]);
  });

  it("never calls the legacy fallback after a successful async write", async () => {
    let legacyCalls = 0;
    const actions = createBrowserActions({
      writeText: async () => undefined,
      legacyCopyText: () => { legacyCalls += 1; return true; },
    });
    assert.equal(await actions.copyText("x"), "copied");
    assert.equal(legacyCalls, 0, "the modern path wins when it works");
  });

  it("reports copy-failed when the legacy fallback also fails", async () => {
    const actions = createBrowserActions({
      writeText: async () => { throw new Error("denied"); },
      legacyCopyText: () => false,
    });
    assert.equal(await actions.copyText("x"), "copy-failed");
  });

  it("reports copy-failed when the legacy fallback throws", async () => {
    const actions = createBrowserActions({
      writeText: async () => { throw new Error("denied"); },
      legacyCopyText: () => { throw new Error("execCommand exploded"); },
    });
    assert.equal(await actions.copyText("x"), "copy-failed");
  });

  it("tries a rejected write exactly once before the legacy fallback", async () => {
    let calls = 0;
    const actions = createBrowserActions({
      writeText: async () => { calls += 1; throw new Error("denied"); },
    });
    assert.equal(await actions.copyText("x"), "copy-failed");
    assert.equal(calls, 1, "the async write is not retried behind the caller's back");
  });

  it("binds the clipboard as receiver for the default write", async () => {
    const clipboard = {
      seen: [] as string[],
      async writeText(text: string) {
        assert.equal(this, clipboard, "writeText must not run detached");
        this.seen.push(text);
      },
    };
    await withGlobal("navigator", { clipboard }, async () => {
      assert.equal(await createBrowserActions().copyText("pasted"), "copied");
    });
    assert.deepEqual(clipboard.seen, ["pasted"]);
  });
});

describe("browserActions.openSafeLink", () => {

  it("reports opened for both allowed schemes and severs the handle opener", () => {
    const handles: { opener: unknown }[] = [];
    const actions = createBrowserActions({
      openWindow: () => {
        const handle = { opener: { retained: true } as unknown };
        handles.push(handle);
        return handle;
      },
    });
    assert.equal(actions.openSafeLink("http://127.0.0.1:8080/"), "opened");
    assert.equal(actions.openSafeLink("https://example.com/"), "opened");
    assert.equal(handles.length, 2);
    for (const handle of handles) assert.equal(handle.opener, null, "opened window must lose its opener");
  });

  it("reports blocked for a null handle", () => {
    const actions = createBrowserActions({ openWindow: () => null });
    assert.equal(actions.openSafeLink("https://example.com/"), "blocked");
  });

  it("reports blocked when the opener throws", () => {
    const actions = createBrowserActions({
      openWindow: () => { throw new Error("popup blocked"); },
    });
    assert.equal(actions.openSafeLink("https://example.com/"), "blocked");
  });

  it("still reports opened when the opener cannot be severed", () => {
    const handle = {
      get opener(): unknown { return {}; },
      set opener(_value: unknown) { throw new Error("cross-origin"); },
    };
    const actions = createBrowserActions({ openWindow: () => handle });
    assert.equal(actions.openSafeLink("https://example.com/"), "opened");
  });

  it("reports blocked when no opener is available", async () => {
    await withGlobal("window", undefined, () => {
      assert.equal(createBrowserActions().openSafeLink("https://example.com/"), "blocked");
    });
  });

  it("refuses every non-http(s) scheme before calling the opener", () => {
    let calls = 0;
    const actions = createBrowserActions({ openWindow: () => { calls += 1; return { opener: null }; } });
    const refused = [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "mailto:someone@example.com",
      "ftp://example.com/",
      "./relative",
      "//example.com/protocol-relative",
      "example.com/no-scheme",
      "",
    ];
    for (const url of refused) assert.equal(actions.openSafeLink(url), "blocked", url);
    assert.equal(calls, 0, "a refused scheme never reaches the opener");
  });

  it("calls the default opener with the two-argument form and no noopener token", async () => {
    const calls: unknown[][] = [];
    const fakeWindow = {
      open: (...args: unknown[]) => { calls.push(args); return { opener: null }; },
    };
    await withGlobal("window", fakeWindow, () => {
      assert.equal(createBrowserActions().openSafeLink("https://example.com/"), "opened");
    });
    assert.deepEqual(calls, [["https://example.com/", "_blank"]]);
  });
});
