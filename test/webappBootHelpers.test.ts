// S03-F1: the pure boot-target resolution and pagehide resume-beacon helpers
// extracted from the web app's composition root.

import assert from "node:assert/strict";
import { SWITCH_TARGET_KEY, writeSwitchTarget } from "../src/client/switchTarget.js";
import { asksForProject, bootTarget, clearBootAddress } from "../src/webapp/bootTarget.js";
import { RESUME_BEACON_PATH, resumeBeaconBody, sendResumeBeacon, type ResumeBeaconTransport } from "../src/webapp/resumeBeacon.js";

function store() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe("boot target (S03-F1)", () => {
  it("follows the project and chat named by the address and marks the query for clearing", () => {
    const storage = store();
    assert.deepEqual(bootTarget("?project=p1&chat=c1", "", storage), {
      target: { projectId: "p1", chatId: "c1" },
      projectHint: null,
      fromAddress: true,
    });
  });

  it("follows a project in a sign-in link even without a chat", () => {
    const storage = store();
    assert.deepEqual(bootTarget("?project=p1", "#bootstrap-token", storage), {
      target: { projectId: "p1" },
      projectHint: null,
      fromAddress: true,
    });
  });

  it("only suggests a project without a chat or a sign-in link, ignoring any stored target", () => {
    const storage = store();
    assert.equal(writeSwitchTarget(storage, { projectId: "p2", chatId: "c2" }), true);
    assert.deepEqual(bootTarget("?project=p1", "", storage), {
      target: undefined,
      projectHint: "p1",
      fromAddress: false,
    });
    // The stored target was read and forgotten, so a later start does not follow it.
    assert.equal(storage.data.has(SWITCH_TARGET_KEY), false);
  });

  it("treats an empty chat parameter as absent", () => {
    assert.deepEqual(bootTarget("?project=p1&chat=", "", store()), {
      target: undefined,
      projectHint: "p1",
      fromAddress: false,
    });
  });

  it("does not treat a clone fragment as a sign-in link", () => {
    const hash = `#clone=${"A".repeat(43)}`;
    assert.deepEqual(bootTarget("?project=p1", hash, store()), {
      target: undefined,
      projectHint: "p1",
      fromAddress: false,
    });
  });

  it("uses the stored target once when the address names no project", () => {
    const storage = store();
    assert.equal(writeSwitchTarget(storage, { projectId: "p2", chatId: "c2" }), true);
    assert.deepEqual(bootTarget("", "", storage), {
      target: { projectId: "p2", chatId: "c2" },
      projectHint: null,
      fromAddress: false,
    });
    assert.equal(bootTarget("", "", storage).target, undefined);
  });

  it("knows an address that asks for the list of projects", () => {
    assert.equal(asksForProject("?choose"), true);
    assert.equal(asksForProject(""), false);
    assert.equal(asksForProject("?project=choose"), false);
  });

  it("ignores a store that refuses reads", () => {
    const storage = { ...store(), getItem: () => { throw new Error("denied"); } };
    assert.deepEqual(bootTarget("", "", storage), {
      target: undefined,
      projectHint: null,
      fromAddress: false,
    });
  });

  it("clears the query but keeps the path and fragment", () => {
    const calls: Array<{ data: unknown; unused: string; url: string | URL | null | undefined }> = [];
    const history = {
      replaceState: (data: unknown, unused: string, url?: string | URL | null) => { calls.push({ data, unused, url }); },
    };
    clearBootAddress(history, { pathname: "/app", hash: "#clone=abc" });
    assert.deepEqual(calls, [{ data: null, unused: "", url: "/app#clone=abc" }]);
  });
});

describe("resume beacon (S03-F1)", () => {
  it("builds the pagehide body, naming the tab only when known", () => {
    const withoutTab = resumeBeaconBody("p1", "tok", undefined);
    assert.deepEqual(JSON.parse(withoutTab), { projectId: "p1", token: "tok" });
    assert.equal(withoutTab.includes("tabId"), false);

    const withTab = resumeBeaconBody("p1", "tok", "t1");
    assert.deepEqual(JSON.parse(withTab), { projectId: "p1", token: "tok", tabId: "t1" });
  });

  it("sends the beacon and skips the fetch fallback when accepted", async () => {
    const beacons: Array<{ url: string; data: Blob }> = [];
    const fetches: Array<{ url: string; init: RequestInit }> = [];
    const transport: ResumeBeaconTransport = {
      sendBeacon: (url, data) => { beacons.push({ url, data }); return true; },
      fetch: (url, init) => { fetches.push({ url, init }); return undefined; },
    };
    sendResumeBeacon('{"projectId":"p1"}', transport);
    assert.equal(beacons.length, 1);
    assert.equal(beacons[0]!.url, RESUME_BEACON_PATH);
    assert.equal(beacons[0]!.url, "/api/tab/pagehide");
    assert.equal(beacons[0]!.data.type, "application/json");
    assert.equal(await beacons[0]!.data.text(), '{"projectId":"p1"}');
    assert.deepEqual(fetches, []);
  });

  it("falls back to a keepalive POST when the beacon is refused or throws", () => {
    for (const sendBeacon of [() => false, () => { throw new Error("refused"); }]) {
      const fetches: Array<{ url: string; init: RequestInit }> = [];
      sendResumeBeacon("body", {
        sendBeacon,
        fetch: (url, init) => { fetches.push({ url, init }); return undefined; },
      });
      assert.deepEqual(fetches, [{
        url: RESUME_BEACON_PATH,
        init: {
          method: "POST",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: "body",
        },
      }]);
    }
  });

  it("swallows a failing fallback while the page goes away", () => {
    sendResumeBeacon("body", {
      sendBeacon: () => false,
      fetch: () => { throw new Error("gone"); },
    });
  });
});
