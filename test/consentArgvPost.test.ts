// 36-01 Task 2: the host consent post carries the exact agent definition argv, and no
// host log line ever receives an argument value (T-36-02).

import assert from "node:assert/strict";
import { flushTwice, loadHostPanel } from "./support/panelHostHarness.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { consentViewFrame } from "../src/host/consentView.js";

const SENTINEL_ARGS = ["SENTINEL_ARG_ONE", "SENTINEL ARG TWO", ""];

const SENTINEL_ENTRY = {
  name: "sentinel-agent",
  agentDefinition: {
    command: "sentinel-cmd",
    displayName: "Sentinel",
    args: SENTINEL_ARGS,
  },
} as CatalogEntry;

const CATALOG: CatalogEntry[] = [SENTINEL_ENTRY];

function consentPosts(h: ReturnType<typeof loadHostPanel>): Record<string, unknown>[] {
  return h.posts.filter((p) => p.t === "view" && p.view === "consent");
}

/** Every non-empty sentinel token; the empty argument has no searchable text. */
const TOKENS = SENTINEL_ARGS.filter((a) => a.length > 0);

describe("consent argv post", () => {
  it("posts the exact ordered agent definition argv and no log line carries a value", async () => {
    const h = loadHostPanel(undefined, undefined, {
      catalog: CATALOG,
      consent: { has: () => false, grant: () => undefined, revoke: () => {}, flush: async () => undefined },
    });
    try {
      await h.receive({ command: "welcome/click", name: SENTINEL_ENTRY.name });

      const posts = consentPosts(h);
      assert.equal(posts.length, 1, "exactly one consent view post");
      assert.deepEqual(posts[0]!.args, SENTINEL_ARGS, "argv copied verbatim, same order");

      for (const token of TOKENS) {
        for (const line of h.log) {
          assert.ok(!line.includes(token), `log line carried argv value: ${line}`);
        }
      }
    } finally {
      for (const entry of h.registry.all()) entry.chat.dispose();
      h.dispose();
    }
  });

  it("grant covers the same agent definition whose argv the card disclosed (36-IN-01)", async () => {
    const grants: { name: string; agentDefinition: { command: string; args?: string[] } }[] = [];
    const h = loadHostPanel(undefined, undefined, {
      catalog: CATALOG,
      consent: {
        has: () => false,
        grant: (name, agentDefinition) => { grants.push({ name, agentDefinition }); },
        revoke: () => {},
        flush: async () => undefined,
      },
    });
    try {
      await h.receive({ command: "welcome/click", name: SENTINEL_ENTRY.name });
      const post = consentPosts(h)[0]!;

      // The re-posted consent view (webview reload) carries the same argv.
      const beforeReplay = consentPosts(h).length;
      await h.receive({ command: "webview/ready" });
      await flushTwice();
      const replayed = consentPosts(h).slice(beforeReplay);
      assert.equal(replayed.length, 1, "reload replays the consent view");
      assert.deepEqual(replayed[0]!.args, post.args, "replayed view keeps the disclosed argv");

      await h.receive({ command: "consent/accept", chatId: post.chatId });
      assert.equal(grants.length, 1, "accept grants exactly once");
      assert.equal(grants[0]!.name, SENTINEL_ENTRY.name);
      assert.equal(grants[0]!.agentDefinition.command, post.command, "same command");
      assert.deepEqual(grants[0]!.agentDefinition.args, post.args, "granted tuple matches the disclosed argv");
    } finally {
      for (const entry of h.registry.all()) entry.chat.dispose();
      h.dispose();
    }
  });

  it("dispose and retry produce no additional argv-bearing post", async () => {
    const h = loadHostPanel(undefined, undefined, {
      catalog: CATALOG,
      consent: { has: () => false, grant: () => undefined, revoke: () => {}, flush: async () => undefined },
    });
    try {
      await h.receive({ command: "welcome/click", name: SENTINEL_ENTRY.name });
      const before = consentPosts(h).length;
      assert.equal(before, 1);

      h.dispose();
      await h.receive({ command: "welcome/click", name: SENTINEL_ENTRY.name });
      assert.equal(consentPosts(h).length, before, "no duplicate consent post after dispose");
    } finally {
      for (const entry of h.registry.all()) entry.chat.dispose();
      h.dispose();
    }
  });

  it("consentViewFrame sorts env key names, never carries values, and omits absent cwd", () => {
    const frame = consentViewFrame({
      chatId: "c1",
      agentName: "agent",
      displayName: "Agent",
      agentDefinition: {
        command: "npx",
        args: ["--x"],
        env: { ZED: "SENTINEL_VALUE_Z", ALPHA: "SENTINEL_VALUE_A", MID: "SENTINEL_VALUE_M" },
      },
      cwd: "/proj",
    });
    assert.deepEqual(frame.envKeys, ["ALPHA", "MID", "ZED"]);
    assert.equal(JSON.stringify(frame).includes("SENTINEL_VALUE"), false, "env values never reach the frame");
    assert.equal(frame.displayName, "Agent");
    assert.equal(frame.cwd, "/proj");
    assert.ok(frame.npxNote !== null, "npx note follows the command");

    const bare = consentViewFrame({
      chatId: "c2",
      agentName: "other",
      displayName: "Other",
      agentDefinition: { command: "cmd" },
    });
    assert.deepEqual(bare.envKeys, [], "no env gives an empty key list");
    assert.equal("cwd" in bare, false, "cwd is omitted unless supplied");
    assert.equal(bare.npxNote, null);
  });

  it("the panel posts env key names sorted and never the values", async () => {
    const entry = {
      name: "env-agent",
      agentDefinition: { command: "cmd", env: { ZED: "SENTINEL_ENV_Z", ALPHA: "SENTINEL_ENV_A" } },
    } as CatalogEntry;
    const h = loadHostPanel(undefined, undefined, {
      catalog: [entry],
      consent: { has: () => false, grant: () => undefined, revoke: () => {}, flush: async () => undefined },
    });
    try {
      await h.receive({ command: "welcome/click", name: entry.name });
      const post = consentPosts(h)[0]!;
      assert.deepEqual(post.envKeys, ["ALPHA", "ZED"]);
      assert.equal(JSON.stringify(post).includes("SENTINEL_ENV"), false, "env values never reach the webview");
      for (const line of h.log) assert.ok(!line.includes("SENTINEL_ENV"), `log line carried an env value: ${line}`);
    } finally {
      for (const entry of h.registry.all()) entry.chat.dispose();
      h.dispose();
    }
  });
});
