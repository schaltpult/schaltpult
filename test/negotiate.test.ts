// V8 P: protocol negotiation branches — explicit versions, the one `auto`
// fallback, the per-definition cache (including a definition edit), and the
// clear explicit-v2 error. No child process: attempts are hand-built.

import assert from "node:assert/strict";
import {
  agentProtocolFingerprint,
  initializeFailureOutcome,
  isV1Mismatch,
  negotiateProtocol,
  protocolGreeting,
  type NegotiateAttempt,
} from "../src/protocol/negotiate.js";
import type { NegotiatedProtocol } from "../src/domain/agentProtocol.js";
import { negotiatedProtocolLabel } from "../src/presentation/protocolLabel.js";
import { mapPeerCapabilities, ProtocolVersionMismatchError } from "../src/connection/connection.js";
import type { InitializeResult } from "../src/connection/initializeTypes.js";
import {
  CAPABILITY_CACHE_STORAGE_KEY,
  createCapabilityCache,
} from "../src/discovery/capabilityCache.js";
import type { ProtocolVersion } from "../src/domain/agentProtocol.js";
import { noopLog } from "../src/util/log.js";
import { memoryState } from "./support/memoryState.js";

function initializeResult(version: number): InitializeResult {
  return {
    protocolVersion: version,
    agentInfo: { name: "fake", version: "1" },
    capabilities: mapPeerCapabilities({}),
    authMethods: [],
  };
}

type AttemptHarness = {
  versions: ProtocolVersion[];
  information: NegotiatedProtocol[];
  discarded: ProtocolVersion[];
  attempt(version: ProtocolVersion, info: NegotiatedProtocol): NegotiateAttempt;
};

function harness(outcomes: Array<number | Error>): AttemptHarness {
  const versions: ProtocolVersion[] = [];
  const information: NegotiatedProtocol[] = [];
  const discarded: ProtocolVersion[] = [];
  return {
    versions,
    information,
    discarded,
    attempt(version, info) {
      versions.push(version);
      information.push(info);
      const outcome = outcomes.shift();
      return {
        initialize: async () => {
          if (outcome instanceof Error) throw outcome;
          return initializeResult(outcome ?? version);
        },
        discard: async () => {
          discarded.push(version);
        },
      };
    },
  };
}

const DEFINITION = { command: "agent", args: ["--acp"], env: { TOKEN: "one" }, protocol: "auto" as const };

function negotiate(
  attempt: AttemptHarness["attempt"],
  overrides: Partial<Parameters<typeof negotiateProtocol>[0]> = {},
) {
  const fallbacks: number[] = [];
  return negotiateProtocol({
    protocol: "auto",
    agentName: "demo-agent",
    definition: DEFINITION,
    attempt,
    onFallback: () => fallbacks.push(1),
    log: noopLog,
    ...overrides,
  }).then((result) => ({ result, fallbacks }));
}

describe("negotiateProtocol (V8 D5)", () => {
  it("an explicit v1 definition connects v1 once and never probes v2", async () => {
    const h = harness([1]);
    const { result } = await negotiate(h.attempt, { protocol: "v1" });
    assert.equal(result.version, 1);
    assert.equal(result.fellBackFromV2, false);
    assert.deepEqual(h.versions, [1]);
    assert.deepEqual(h.discarded, []);
  });

  it("an explicit v2 definition connects v2 and caches the version", async () => {
    const cache = createCapabilityCache(memoryState({ clone: true }));
    const h = harness([2]);
    const { result } = await negotiate(h.attempt, { protocol: "v2", cache });
    assert.equal(result.version, 2);
    assert.deepEqual(h.versions, [2]);
    const fingerprint = agentProtocolFingerprint(DEFINITION);
    assert.deepEqual(cache.negotiatedVersion("demo-agent", fingerprint), { version: 2, fellBackFromV2: false });
  });

  it("an explicit v2 definition rejects a v1 reply with the actionable error and no respawn", async () => {
    const h = harness([new ProtocolVersionMismatchError(1), 1]);
    await assert.rejects(
      negotiate(h.attempt, { protocol: "v2" }),
      (error: unknown) =>
        error instanceof Error &&
        error.message === "Agent only speaks ACP v1; set protocol to v1 or auto",
    );
    assert.deepEqual(h.versions, [2], "exactly one attempt");
    assert.deepEqual(h.discarded, [2], "the failed probe is retired");
  });

  it("auto tries v2 first and stays there when the agent selects v2", async () => {
    const h = harness([2]);
    const { result, fallbacks } = await negotiate(h.attempt);
    assert.equal(result.version, 2);
    assert.equal(result.fellBackFromV2, false);
    assert.deepEqual(h.versions, [2]);
    assert.deepEqual(fallbacks, []);
  });

  it("auto falls back once: discard v2, reconnect with v1, notice, cache v1", async () => {
    const cache = createCapabilityCache(memoryState({ clone: true }));
    const h = harness([new ProtocolVersionMismatchError(1), 1]);
    const { result, fallbacks } = await negotiate(h.attempt, { cache });
    assert.equal(result.version, 1);
    assert.equal(result.fellBackFromV2, true);
    assert.deepEqual(h.versions, [2, 1]);
    assert.deepEqual(h.discarded, [2], "only the v2 probe is discarded");
    assert.deepEqual(h.information, [
      { version: 2, fellBackFromV2: false },
      { version: 1, fellBackFromV2: true },
    ]);
    assert.deepEqual(fallbacks, [1]);
    assert.deepEqual(
      cache.negotiatedVersion("demo-agent", agentProtocolFingerprint(DEFINITION)),
      { version: 1, fellBackFromV2: true },
    );
  });

  it("a cached v1 is used directly; a definition edit makes auto probe v2 again", async () => {
    const cache = createCapabilityCache(memoryState({ clone: true }));
    const first = harness([new ProtocolVersionMismatchError(1), 1]);
    await negotiate(first.attempt, { cache });

    const second = harness([1]);
    const reused = await negotiate(second.attempt, { cache });
    assert.equal(reused.result.version, 1);
    assert.deepEqual(second.versions, [1], "cached v1 never probes v2");

    const edited = harness([2]);
    const editedResult = await negotiate(edited.attempt, {
      cache,
      definition: { ...DEFINITION, command: "agent-next" },
    });
    assert.equal(editedResult.result.version, 2);
    assert.deepEqual(edited.versions, [2], "a command edit clears the cache entry");
  });

  it("a cached v2 that now answers v1 is overwritten through the same one fallback", async () => {
    const cache = createCapabilityCache(memoryState({ clone: true }));
    await negotiate(harness([2]).attempt, { cache });
    const h = harness([new ProtocolVersionMismatchError(1), 1]);
    const { result } = await negotiate(h.attempt, { cache });
    assert.equal(result.version, 1);
    assert.deepEqual(
      cache.negotiatedVersion("demo-agent", agentProtocolFingerprint(DEFINITION)),
      { version: 1, fellBackFromV2: true },
    );
  });

  it("auto does not retry a -32022-style failure and keeps the supported versions in the error", async () => {
    const h = harness([new Error("Agent does not support ACP v2 — it supports protocol version(s) 1, 2")]);
    await assert.rejects(negotiate(h.attempt), /supports protocol version\(s\) 1, 2/);
    assert.deepEqual(h.versions, [2]);
  });

  it("a second mismatch during the fallback is an error, not a second fallback", async () => {
    const h = harness([new ProtocolVersionMismatchError(1), new ProtocolVersionMismatchError(2), 1]);
    await assert.rejects(negotiate(h.attempt), /changed again during the ACP v1 fallback/);
    assert.deepEqual(h.versions, [2, 1], "exactly one fallback attempt");
    assert.deepEqual(h.discarded, [2, 1]);
  });

  it("a successful initialize result with the wrong version is treated as a mismatch", async () => {
    const h = harness([1, 1]);
    const { result } = await negotiate(h.attempt);
    assert.equal(result.version, 1);
    assert.equal(result.fellBackFromV2, true);
    assert.deepEqual(h.versions, [2, 1]);
  });

  it("initializeFailureOutcome classifies the protocol, attempt and error table", () => {
    const v2Probe: NegotiatedProtocol = { version: 2, fellBackFromV2: false };
    const v1Attempt: NegotiatedProtocol = { version: 1, fellBackFromV2: true };
    const v1Mismatch = new ProtocolVersionMismatchError(1);
    const outcome = initializeFailureOutcome;

    assert.equal(outcome("auto", v2Probe, v1Mismatch), "version-fallback");
    assert.equal(outcome("auto", v1Attempt, v1Mismatch), "initialize-failed");
    assert.equal(outcome("auto", undefined, v1Mismatch), "initialize-failed");
    assert.equal(outcome("v2", v2Probe, new ProtocolVersionMismatchError(2)), "initialize-failed");
    assert.equal(outcome("v1", v1Attempt, v1Mismatch), "initialize-failed");
    assert.equal(outcome("auto", v2Probe, new Error("not a version mismatch")), "initialize-failed");
    assert.equal(outcome(undefined, v1Attempt, v1Mismatch), "initialize-failed");

    assert.equal(isV1Mismatch(v1Mismatch), true);
    assert.equal(isV1Mismatch(new ProtocolVersionMismatchError(2)), false);
    assert.equal(isV1Mismatch(new Error("other")), false);
  });

  it("protocolGreeting always names the negotiated protocol", () => {
    assert.equal(protocolGreeting("agent 1.0", { version: 1, fellBackFromV2: false }), "agent 1.0 · ACP v1");
    assert.equal(protocolGreeting("agent 1.0", { version: 2, fellBackFromV2: false }), "agent 1.0 · ACP v2");
    assert.equal(
      protocolGreeting("agent 1.0", { version: 1, fellBackFromV2: true }),
      "agent 1.0 · ACP v1 (fell back from v2)",
    );
    assert.equal(negotiatedProtocolLabel({ version: 1, fellBackFromV2: false }), "ACP v1");
  });

  it("the fingerprint covers command, args, env keys and protocol, never env values", () => {
    const base = agentProtocolFingerprint(DEFINITION);
    assert.equal(agentProtocolFingerprint({ ...DEFINITION, env: { TOKEN: "two" } }), base);
    assert.notEqual(agentProtocolFingerprint({ ...DEFINITION, env: { TOKEN: "one", EXTRA: "x" } }), base);
    assert.notEqual(agentProtocolFingerprint({ ...DEFINITION, args: ["--acp", "--x"] }), base);
    assert.notEqual(agentProtocolFingerprint({ ...DEFINITION, protocol: "v2" }), base);
    assert.notEqual(agentProtocolFingerprint({ ...DEFINITION, command: "other" }), base);
  });

  it("a cache write keeps the capability record and vice versa", () => {
    const state = memoryState({ clone: true });
    const cache = createCapabilityCache(state);
    cache.update("demo-agent", { sessionList: true, loadSession: true, sessionResume: false });
    cache.recordNegotiatedVersion("demo-agent", "fp", { version: 1, fellBackFromV2: true });
    assert.deepEqual(cache.get("demo-agent"), { sessionList: true, loadSession: true, sessionResume: false });
    cache.update("demo-agent", { sessionList: false, loadSession: false, sessionResume: true });
    assert.deepEqual(cache.negotiatedVersion("demo-agent", "fp"), { version: 1, fellBackFromV2: true });
    const persisted = state.get(CAPABILITY_CACHE_STORAGE_KEY) as { version: number };
    assert.equal(persisted.version, 2);
  });
});
