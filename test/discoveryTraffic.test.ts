import type { AcpPeer } from "../src/protocol/peer.js";
// FIX-11 / A-15: discovery connections must be observable in Schaltpult Traffic from
// the first `initialize` frame. Driven through the PRODUCTION connector factory
// (`createDiscoveryConnector`) against a real child — no fake SDK, no local
// replica (27-RESEARCH Pitfall 3). AGENTS.md: kill the child when setup throws,
// dispose the listing in `finally`, so mocha exits on its own.
import assert from "node:assert";
import { describe, it } from "mocha";
import { spawnAgent } from "../src/connection/spawn.js";
import type { AgentDefinition, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { DiscoveryEvent } from "../src/discovery/discoveryListing.js";
import { createDiscoveryConnector } from "../src/discovery/discoveryConnection.js";
import { noopLog } from "../src/util/log.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";
import { CHILD_MOCK } from "./support/childMock.js";
import { fakeLogChannels, type FakeLogChannel } from "./support/fakeLogChannels.js";
import {
  discoveryTarget,
  realDiscoveryListingFixture,
} from "./support/discoveryListingFixture.js";

type Fixture = {
  channels: ReturnType<typeof fakeLogChannels>["channels"];
  traffic: () => FakeLogChannel;
  made: string[];
  spawned: SpawnedAgent[];
  events: DiscoveryEvent[];
};

function makeFixture(trafficOn: boolean): Fixture {
  const logs = fakeLogChannels({ logTraffic: trafficOn });
  const spawned: SpawnedAgent[] = [];
  const events: DiscoveryEvent[] = [];
  const fixture: Fixture = {
    channels: logs.channels,
    traffic: () => {
      const ch = logs.byName.get("Schaltpult Traffic");
      assert.ok(ch !== undefined, "Schaltpult Traffic channel was never created");
      return ch;
    },
    made: logs.created,
    spawned,
    events,
  };
  return fixture;
}

function listingFor(fixture: Fixture) {
  return realDiscoveryListingFixture({
    clientName: "discovery-traffic-test",
    spawnAgent: (agentDefinition, cwd) => {
      const spawned = spawnAgent(agentDefinition, cwd, { baseEnv: { ...process.env, MOCK_SCRIPT: "acp" } });
      fixture.spawned.push(spawned);
      return spawned;
    },
    // The production factory under test — same call shape `activate()` uses.
    connect: createDiscoveryConnector({
      channels: fixture.channels,
      clientVersion: TEST_CLIENT_VERSION,
      log: noopLog,
      logLine: () => {},
    }),
    initialize: (_agentName, peer: AcpPeer) => peer.initialize(),
    isAuthIntent: isAuthRequired,
    log: noopLog,
    onEvent: (_target, event) => fixture.events.push(event),
  }).listing;
}

const target = (agentName: string) => discoveryTarget(agentName, { cwd: process.cwd() });

const agentDefinition = (): AgentDefinition => ({ command: process.execPath, args: [CHILD_MOCK] });

async function expandAndDispose(
  fixture: Fixture,
  agentName: string,
): Promise<{ expanded: boolean }> {
  const listing = listingFor(fixture);
  try {
    await listing.expand(target(agentName), agentDefinition());
    return { expanded: true };
  } catch (error) {
    // A setup throw must not leak the child we already spawned.
    for (const spawned of fixture.spawned) await spawned.kill().catch(() => {});
    throw error;
  } finally {
    await listing.dispose();
  }
}

describe("discovery traffic (FIX-11/A-15)", () => {
  it("logs the initialize REQUEST and its RESPONSE under the discovery label", async () => {
    const fixture = makeFixture(true);
    await expandAndDispose(fixture, "probe-agent");
    const lines = fixture.traffic().lines;
    assert.ok(
      lines.some((line) => /^\[discovery agent=probe-agent\] client->agent REQUEST initialize id=/.test(line)),
      `initialize REQUEST must be classified; got: ${JSON.stringify(lines)}`,
    );
    assert.ok(
      lines.some((line) => /^\[discovery agent=probe-agent\] agent->client RESPONSE id=/.test(line)),
      `initialize response must be classified; got: ${JSON.stringify(lines)}`,
    );
    const init = lines.find((line) => line.includes("REQUEST initialize"));
    assert.ok(init !== undefined && init.includes('"method":"initialize"'), "the frame text is present");
    assert.ok(lines.every((line) => !line.includes("[chat=")), "discovery lines carry no chat identity");
  });

  it("produces no traffic when traffic logging is disabled", async () => {
    const fixture = makeFixture(false);
    await expandAndDispose(fixture, "probe-agent");
    assert.ok(!fixture.made.includes("Schaltpult Traffic"), "no traffic channel line when disabled");
  });
});
