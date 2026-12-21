// AGT-07: consent remembered per workspace + agent definition fingerprint.

import assert from "node:assert";
import { createHash } from "node:crypto";
import { createConsentStore } from "../src/discovery/consent.js";
import { encodeConsentIdentity, parseTrustedIdentity, consentIdentity } from "../src/storage/consentIdentity.js";
import { memoryState } from "./support/memoryState.js";

const demoAgent = { command: "demo-agent", args: ["--acp"] };

// The legacy colon-delimited fingerprint shape that parseTrustedIdentity rejects.
const legacyFingerprint = (agentName: string, tuple: { command: string; args?: string[]; env?: Record<string, string> }): string => {
  const id = consentIdentity(agentName, tuple);
  return `${id.agent}:${id.command}:${JSON.stringify(id.args)}:${JSON.stringify(id.envKeys)}:${id.envDigest}`;
};

describe("createConsentStore", () => {
  it("same fingerprint: has() false before grant, true after", () => {
    const store = createConsentStore(memoryState());
    assert.strictEqual(store.has("demo-agent", demoAgent), false);
    store.grant("demo-agent", demoAgent);
    assert.strictEqual(store.has("demo-agent", demoAgent), true);
    assert.strictEqual(store.has("demo-agent", { ...demoAgent }), true);
  });

  it("changed args → new fingerprint → re-ask; old fingerprint still valid for itself", () => {
    const state = memoryState();
    const store = createConsentStore(state);
    store.grant("demo-agent", demoAgent);
    assert.strictEqual(store.has("demo-agent", { command: "demo-agent", args: ["--acp", "-v"] }), false);
    assert.strictEqual(store.has("demo-agent", demoAgent), true);
  });

  it("different workspace (different storage) → re-ask", () => {
    const storeA = createConsentStore(memoryState());
    storeA.grant("demo-agent", demoAgent);
    const storeB = createConsentStore(memoryState());
    assert.strictEqual(storeB.has("demo-agent", demoAgent), false);
  });

  it("decline records nothing", () => {
    const state = memoryState();
    const store = createConsentStore(state);
    assert.strictEqual(store.has("demo-agent", demoAgent), false);
    assert.strictEqual(state.get("consentedAgents"), undefined);
  });

  it("survives store reconstruction from the same workspace state (persistence)", () => {
    const state = memoryState();
    createConsentStore(state).grant("demo-agent", demoAgent);
    assert.strictEqual(createConsentStore(state).has("demo-agent", demoAgent), true);
  });

  it("onGranted fires once per grant, after has() already answers true — never for a read or a flush", async () => {
    const granted: Array<[string, { command: string; args?: string[] }]> = [];
    const store = createConsentStore(memoryState(), {
      onGranted: (agentName, launchTuple) => {
        // The write precedes the hook: a consumer gating on has() sees the grant.
        assert.strictEqual(store.has(agentName, launchTuple), true);
        granted.push([agentName, launchTuple]);
      },
    });
    assert.strictEqual(store.has("demo-agent", demoAgent), false);
    await store.flush();
    assert.deepEqual(granted, [], "reads and flushes never announce a grant");

    store.grant("demo-agent", demoAgent);
    assert.deepEqual(granted, [["demo-agent", demoAgent]]);
  });
});

// --- B11: structured versioned launch tuple (no delimiter collisions) ---

describe("B11 consentIdentity", () => {
  it("a:b/c and a/b:c are distinct identities (legacy colon-delimiter collision)", () => {
    const lhs = consentIdentity("a:b", { command: "c", args: [] });
    const rhs = consentIdentity("a/b", { command: "c", args: [] });
    assert.notStrictEqual(encodeConsentIdentity("a:b", { command: "c" }), encodeConsentIdentity("a/b", { command: "c" }));
    // the exact vectors from the review: agent/command boundary via ':' collides in legacy
    assert.notStrictEqual(encodeConsentIdentity("a", { command: "b:c" }), encodeConsentIdentity("a:b", { command: "c" }));
    assert.notStrictEqual(lhs.agent, rhs.agent);
  });

  it("missing args equals zero args; one empty argument differs", () => {
    const noArgs = encodeConsentIdentity("demo-agent", { command: "demo-agent" });
    const emptyList = encodeConsentIdentity("demo-agent", { command: "demo-agent", args: [] });
    const oneEmpty = encodeConsentIdentity("demo-agent", { command: "demo-agent", args: [""] });
    assert.strictEqual(noArgs, emptyList);
    assert.notStrictEqual(emptyList, oneEmpty);
  });

  it("distinguishes Unicode strings and delimiter-laden/drive-path vectors exactly", () => {
    const base = encodeConsentIdentity("café", { command: "C:\\tools\\agent.exe", args: ["--flag=a:b/c"] });
    assert.notStrictEqual(encodeConsentIdentity("cafe\u0301", { command: "C:\\tools\\agent.exe", args: ["--flag=a:b/c"] }), base);
    assert.notStrictEqual(encodeConsentIdentity("café", { command: "C:/tools/agent.exe", args: ["--flag=a:b/c"] }), base);
    assert.notStrictEqual(encodeConsentIdentity("café", { command: "C:\\tools\\agent.exe", args: ["--flag=a:b", "/c"] }), base);
    assert.notStrictEqual(encodeConsentIdentity("café", { command: "C:\\tools\\agent.exe", args: ["--flag", "a:b/c"] }), base);
  });

  it("env is part of consent identity: added, removed or changed values differ; key order and undefined/{} do not", () => {
    const base = encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"] });
    assert.strictEqual(encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: {} }), base);
    assert.notStrictEqual(encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { X: "1" } }), base);
    assert.notStrictEqual(
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { X: "1" } }),
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { X: "2" } }),
    );
    assert.notStrictEqual(
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { X: "1", Y: "2" } }),
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { X: "1" } }),
    );
    assert.strictEqual(
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { B: "2", A: "1" } }),
      encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { A: "1", B: "2" } }),
    );
  });

  it("identity carries sorted env keys and a SHA-256 digest, never env values", () => {
    const secret = "super-secret-env-value";
    const id = consentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { B: "2", A: secret } });
    assert.deepStrictEqual(id.envKeys, ["A", "B"]);
    assert.strictEqual(
      id.envDigest,
      createHash("sha256").update(JSON.stringify([["A", secret], ["B", "2"]])).digest("hex"),
    );
    assert.match(id.envDigest, /^[0-9a-f]{64}$/);
    assert.equal(encodeConsentIdentity("demo-agent", { command: "demo-agent", args: ["--acp"], env: { A: secret } }).includes(secret), false);
  });
});

describe("B11 parseTrustedIdentity", () => {
  it("roundtrips a versioned tuple", () => {
    const id = parseTrustedIdentity(encodeConsentIdentity("a:b", { command: "c", args: ["x"], env: { A: "1" } }));
    assert.ok(id);
    assert.strictEqual(id.agent, "a:b");
    assert.strictEqual(id.command, "c");
    assert.deepStrictEqual(id.args, ["x"]);
    assert.deepStrictEqual(id.envKeys, ["A"]);
    assert.match(id.envDigest, /^[0-9a-f]{64}$/);
    assert.strictEqual(id.v, 2);
  });

  it("legacy ambiguous fingerprint strings confer no trust", () => {
    assert.strictEqual(parseTrustedIdentity(legacyFingerprint("a", { command: "b:c" })), null);
    assert.strictEqual(parseTrustedIdentity("a:b:c:[]"), null);
  });

  it("unknown or corrupt versions yield null", () => {
    const digest = createHash("sha256").update("[]").digest("hex");
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 1, agent: "a", command: "c", args: [] })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 3, agent: "a", command: "c", args: [], envKeys: [], envDigest: digest })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [] })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: 7, command: "c", args: [], envKeys: [], envDigest: digest })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [3], envKeys: [], envDigest: digest })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [], envKeys: "A", envDigest: digest })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [], envKeys: [3], envDigest: digest })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [], envKeys: [], envDigest: digest.toUpperCase() })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [], envKeys: [], envDigest: digest.slice(0, 63) })), null);
    assert.strictEqual(parseTrustedIdentity(JSON.stringify({ v: 2, agent: "a", command: "c", args: [], envKeys: [], envDigest: `g${digest.slice(1)}` })), null);
    assert.strictEqual(parseTrustedIdentity("{not json"), null);
    assert.strictEqual(parseTrustedIdentity(undefined), null);
    assert.strictEqual(parseTrustedIdentity(42), null);
  });
});

describe("B11 createConsentStore refuses legacy trust", () => {
  it("legacy stored entries never satisfy new identity (same legacy-colliding tuples)", () => {
    const state = memoryState();
    // seed exactly what the old format stored for a/b:c and a:b/c colliding variants
    state.update("consentedAgents", [
      legacyFingerprint("a", { command: "b:c" }),
      legacyFingerprint("a:b", { command: "c" }),
    ]);
    const store = createConsentStore(state);
    assert.strictEqual(store.has("a", { command: "b:c" }), false);
    assert.strictEqual(store.has("a:b", { command: "c" }), false);
  });

  it("grant writes versioned entries, discards legacy, and persists across store reconstruction", () => {
    const state = memoryState();
    const legacyEntry = legacyFingerprint("a", { command: "b:c" });
    state.update("consentedAgents", [legacyEntry]);
    createConsentStore(state).grant("a", { command: "b:c" });
    const stored = state.get("consentedAgents") as string[];
    assert.strictEqual(stored.length, 1); // legacy record discarded (discard-confirmed)
    assert.ok(!stored.includes(legacyEntry));
    assert.ok(stored.some((e) => e.includes('"v":2')));
    assert.strictEqual(createConsentStore(state).has("a", { command: "b:c" }), true);
    assert.strictEqual(createConsentStore(state).has("a:b", { command: "c" }), false);
  });
});

describe("env changes revoke remembered consent (workspace store)", () => {
  it("adding, removing or changing an env var makes has() false for an earlier grant", () => {
    const base = { command: "demo-agent", args: ["--acp"] };
    const store = createConsentStore(memoryState());
    store.grant("demo-agent", base);
    assert.strictEqual(store.has("demo-agent", { ...base, env: { X: "1" } }), false, "adding an env var needs consent");
    assert.strictEqual(store.has("demo-agent", { ...base, env: {} }), true, "undefined env and {} are the same definition");

    const withEnv = { ...base, env: { X: "1", Y: "2" } };
    const envStore = createConsentStore(memoryState());
    envStore.grant("demo-agent", withEnv);
    assert.strictEqual(envStore.has("demo-agent", { ...base, env: { Y: "2", X: "1" } }), true, "key order does not matter");
    assert.strictEqual(envStore.has("demo-agent", { ...base, env: { X: "1" } }), false, "removing an env var needs consent");
    assert.strictEqual(envStore.has("demo-agent", { ...base, env: { X: "1", Y: "3" } }), false, "changing an env value needs consent");
  });

  it("stores env keys and digest, never an env value in clear text", () => {
    const secret = "clear-text-secret-value";
    const state = memoryState();
    createConsentStore(state).grant("demo-agent", { command: "demo-agent", args: ["--acp"], env: { SECRET: secret } });
    const stored = JSON.stringify(state.get("consentedAgents"));
    assert.equal(stored.includes(secret), false);
    assert.ok(stored.includes("SECRET"));
  });
});

// --- B11 Task 3: discard-confirmed migration policy (docs/CONSENT-MIGRATION.md) ---

describe("B11 discard-confirmed migration", () => {

  it("FIX-26: the grant-time path is the ONLY discard-confirmed rewrite — legacy entries are dropped, versioned entries retained, all through ConsentStore.grant over the shared versioned writer", () => {
    const state = memoryState();
    const versioned = encodeConsentIdentity("demo-agent", demoAgent);
    state.update("consentedAgents", [
      legacyFingerprint("a", { command: "b:c" }), // legacy fingerprint — discarded
      versioned, // versioned tuple — retained
      "{not json", // corrupt shape — discarded
    ]);
    createConsentStore(state).grant("demo-agent", demoAgent);
    const stored = state.get("consentedAgents") as unknown[];
    assert.deepStrictEqual(stored, [versioned]);
    assert.ok(stored.every((e) => parseTrustedIdentity(e) !== null));
  });

  it("old agent definitions reconsent once: legacy entries stay untrusted after grant until their own fresh grant", () => {
    const state = memoryState();
    state.update("consentedAgents", [legacyFingerprint("a", { command: "b:c" })]);
    assert.strictEqual(createConsentStore(state).has("a", { command: "b:c" }), false);
    createConsentStore(state).grant("demo-agent", demoAgent); // a different agent definition's grant drops the legacy entry
    assert.deepStrictEqual(state.get("consentedAgents"), [encodeConsentIdentity("demo-agent", demoAgent)]);
    createConsentStore(state).grant("a", { command: "b:c" });
    assert.strictEqual(createConsentStore(state).has("a", { command: "b:c" }), true);
  });
});

describe("consent A04 (awaited durable writes, plan 06.2-27)", () => {
  type Flushable = ReturnType<typeof createConsentStore> & { flush(): Promise<void> };

  function deferredState() {
    const pending: Array<{ resolve(): void; reject(e: unknown): void }> = [];
    return {
      get: () => undefined,
      update: () =>
        new Promise<void>((res, rej) => {
          pending.push({ resolve: res, reject: rej });
        }),
      settle: () => pending.shift()?.resolve(),
      rejectNext: (e: unknown) => pending.shift()?.reject(e),
    };
  }

  it("exposes flush() that stays pending until the real update thenable settles", async () => {
    const state = deferredState();
    const store = createConsentStore(state) as Flushable;
    assert.equal(typeof store.flush, "function", "consent must expose an awaited flush contract (A04)");
    store.grant("demo-agent", demoAgent);
    let flushed = false;
    const p = store.flush().then(() => { flushed = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(flushed, false, "flush must stay pending while the workspaceState update is deferred");
    state.settle();
    await p;
    assert.equal(flushed, true);
  });

  it("a rejected write is reported by flush; a later clean flush resolves", async () => {
    const state = deferredState();
    const store = createConsentStore(state) as Flushable;
    store.grant("demo-agent", demoAgent);
    state.rejectNext(new Error("state locked"));
    await assert.rejects(() => store.flush(), /state locked/);
    store.grant("other", { command: "other", args: [] });
    state.settle();
    await store.flush();
  });
});
