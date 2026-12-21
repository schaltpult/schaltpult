// 8E1 (R-1): characterisation of the command families moved out of
// attachView. Every test drives the pre-move `attachView` dispatch through the
// real channel and pins a case or refusal arm that no existing test reaches.

import assert from "node:assert/strict";
import type { CatalogEntry, EffectiveAgentDefinition } from "../src/discovery/catalog.js";
import { ReconnectRefusedError } from "../src/application/chatService.js";
import { createFakeProject, createFakeProjects, startFakeChannel, type FakeClient } from "./support/fakeRootChannel.js";

const PROJECT = "p1";
const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };

function effectiveEntry(): EffectiveAgentDefinition {
  const layer = { agentDefinition: { command: "agent", args: [] }, revision: "rev-1" };
  return {
    name: "agent",
    scope: "project",
    agentDefinition: { command: "agent", args: [] },
    entryRevision: "rev-1",
    layers: { project: layer },
  };
}

async function ready(client: FakeClient): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT });
  await client.waitFor(frame => frame.t === "tab/resume", "bound project", mark);
}

describe("8E1 launchConsent characterisation", () => {

  it("consent/accept refuses the launch when the grant write fails", async () => {
    const project = createFakeProject(PROJECT, [], { consentFlush: async () => { throw new Error("disk full"); } });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      await ready(client);
      client.send({ command: "welcome/click", projectId: PROJECT, name: "agent" });
      const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
      const mark = client.frames.length;
      client.send({ command: "consent/accept", projectId: PROJECT, chatId: consent.chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "durability refusal", mark);
      assert.match(notice.text as string, /Consent could not be saved/);
      assert.equal(project.effects.launches.length, 0, "a non-durable grant never launches");
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E1 configuration characterisation", () => {

  it("agent-remove-confirm refuses when the recomputed plan is gone", async () => {
    let snapshots = 0;
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT)), {
      catalogFor: () => [ENTRY],
      snapshotFor: async () => {
        snapshots += 1;
        return snapshots === 1 ? [effectiveEntry()] : [];
      },
    });
    const client = await channel.connect();
    try {
      await ready(client);
      client.send({ command: "configuration/agent-remove-plan", projectId: PROJECT, name: "agent", scope: "project" });
      await client.waitFor(frame => frame.t === "configuration/removal-plan", "removal plan");
      const mark = client.frames.length;
      client.send({ command: "configuration/agent-remove-confirm", projectId: PROJECT, name: "agent" });
      const refused = await client.waitFor(frame => frame.t === "configuration/removal-refused", "removal re-plan refusal", mark);
      assert.equal(refused.reason, "not-found");
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E2 chatTurnRecovery characterisation", () => {
  it("a reconnect whose current definition is already granted skips the consent card and retries", async () => {
    let reconnects = 0;
    const project = createFakeProject(PROJECT, [{ chatId: "chat-1", lifecyclePhase: "crashed" }], {
      stateFacts: true,
      catalog: [ENTRY],
      consentGranted: true,
      reconnect: async () => {
        reconnects += 1;
        if (reconnects === 1) {
          throw new ReconnectRefusedError(
            "consent-required",
            `Reconnect refused: the current agent definition for "${ENTRY.name}" has not been consented.`,
            ENTRY,
          );
        }
      },
    });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      const boundFrom = client.frames.length;
      client.send({ command: "overview/activate", projectId: PROJECT, chatId: "chat-1" });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-1", "show-chat", boundFrom);
      const from = client.frames.length;
      client.send({ command: "chat/reconnect", projectId: PROJECT, chatId: "chat-1" });
      await client.settle(250);
      assert.equal(reconnects, 2, "the reconnect retried once consent resolved true");
      assert.equal(
        client.frames.slice(from).some(frame => frame.t === "view" && frame.view === "consent"),
        false,
        "no card for an already-granted definition",
      );
      assert.equal(client.frames.slice(from).some(frame => frame.t === "notice"), false, "no refusal notice");
    } finally {
      client.close();
      await channel.close();
    }
  });
});
