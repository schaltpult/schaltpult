// F10: a discovery listing error after process death carries the exit code and
// a redacted, bounded stderr tail (including clean exits and transport close races).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { client } from "@agentclientprotocol/sdk/unstable";
import { spawnAgent } from "../src/connection/spawn.js";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { connectTransport } from "../src/connection/transport.js";
import { isAuthRequired } from "../src/util/errors.js";
import { createDiscoveryListing } from "../src/discovery/discoveryListing.js";
import type { DiscoveryEvent } from "../src/discovery/discoveryListing.js";
import type { DiscoveryTarget } from "../src/discovery/discoveryIdentity.js";
import { testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { createRecordingLog } from "./support/recordingLog.js";

function makeFixture() {
  const events: Array<{ target: DiscoveryTarget; event: DiscoveryEvent }> = [];
  const recorded = createRecordingLog();
  const listing = createDiscoveryListing({
    isTrusted: () => true,
    hasConsent: () => true,
    spawnAgent,
    connect: (child) => {
      const app = client({ name: "discovery-error-detail-test" });
      const conn = app.connect(connectTransport(child));
      return testV1Connection(conn);
    },
    initialize: (_agentName, peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    log: recorded.log,
    onEvent: (target, event) => events.push({ target, event }),
  });
  return { listing, events, recorded };
}

const target = (): DiscoveryTarget => ({
  agentName: "hostile",
  cwd: process.cwd(),
  generation: 1,
  launchIdentity: "hostile",
});

describe("discovery process-death error detail", () => {
  it("keeps the exit code and redacted stderr tail in the error and log", async () => {
    const f = makeFixture();
    const secret = "discovery-s3cr3t-value";
    const definition: AgentDefinition = {
      command: "sh",
      args: ["-c", `echo "boom ${secret}" >&2; exit 3`, secret],
    };
    try {
      const outcome = await f.listing.expand(target(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const error = outcome.error as Error;
      assert.match(error.message, /boom/);
      assert.match(error.message, /\[redacted\]/);
      assert.ok(!error.message.includes(secret), "the error message carries no secret");
      assert.match(error.message, /code 3/);
      assert.match(error.message, /signal none/);
      const terminal = f.recorded.entries.filter((entry) => entry.line.includes("discoveryListing[hostile]: listing failed"));
      assert.equal(terminal.length, 1);
      assert.match(terminal[0]!.line, /boom/);
      assert.match(terminal[0]!.line, /\[redacted\]/);
      assert.match(terminal[0]!.line, /code 3/);
      assert.ok(!terminal[0]!.line.includes(secret));
      const emitted = f.events.find((entry) => entry.event.type === "error");
      assert.ok(emitted !== undefined && emitted.event.type === "error");
      const emittedError = emitted.event.error as Error;
      assert.match(emittedError.message, /boom/);
      assert.match(emittedError.message, /\[redacted\]/);
      assert.ok(!emittedError.message.includes(secret));
    } finally {
      await f.listing.dispose();
    }
  });

  it("bounds a long stderr tail to the last characters like the chat crash row", async () => {
    const f = makeFixture();
    const script = "process.stderr.write('HEAD-' + 'x'.repeat(5000) + '-TAIL\\n'); process.exit(3);";
    const definition: AgentDefinition = { command: process.execPath, args: ["-e", script] };
    try {
      const outcome = await f.listing.expand(target(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const message = (outcome.error as Error).message;
      assert.match(message, /TAIL/);
      assert.match(message, /code 3/);
      assert.ok(!message.includes("HEAD-"), "the error keeps the tail, not the head");
      assert.ok(message.length < 2500, `error message is bounded (${message.length} chars)`);
    } finally {
      await f.listing.dispose();
    }
  });

  it("a clean exit keeps exit code 0 and the stderr tail", async () => {
    const f = makeFixture();
    const definition: AgentDefinition = { command: "sh", args: ["-c", "echo clean-boom >&2; exit 0"] };
    try {
      const outcome = await f.listing.expand(target(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const message = (outcome.error as Error).message;
      assert.match(message, /clean-boom/);
      assert.match(message, /code 0/);
      assert.match(message, /signal none/);
    } finally {
      await f.listing.dispose();
    }
  });
});
