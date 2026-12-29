// F31: accepting launch consent while the same agent is already starting
// settles the consent card and starts no second process.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createFakeProject, createFakeProjects, startFakeChannel, type FakeClient } from "./support/fakeRootChannel.js";
import { settleTicks } from "./support/ticks.js";

const PROJECT = "p1";
const ENTRY: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };

async function ready(client: FakeClient): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT });
  await client.waitFor(frame => frame.t === "tab/resume", "bound project", mark);
}

describe("launch consent while the same agent is starting (F31)", () => {
  it("settles the accepted consent card without starting a second process", async () => {
    const project = createFakeProject(PROJECT, [], { catalog: [ENTRY] });
    project.setLaunchOutcome({ kind: "started", chatId: "chat-new" });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const a = await channel.connect();
    const b = await channel.connect();
    let releaseLaunch: (() => void) | undefined;
    try {
      await ready(a);
      await ready(b);
      const fromA = a.frames.length;
      const fromB = b.frames.length;
      a.send({ command: "welcome/click", projectId: PROJECT, name: "agent" });
      b.send({ command: "welcome/click", projectId: PROJECT, name: "agent" });
      const consentA = await a.waitFor(frame => frame.t === "view" && frame.view === "consent", "A consent", fromA);
      const consentB = await b.waitFor(frame => frame.t === "view" && frame.view === "consent", "B consent", fromB);

      // Hold A's launch in flight, as a slow agent initialization would.
      let launchStarted!: () => void;
      const started = new Promise<void>(resolve => { launchStarted = resolve; });
      const application = project.runtime.application()!;
      const start = application.service.startConversation.bind(application.service);
      let starts = 0;
      (application.service as { startConversation: typeof application.service.startConversation }).startConversation = async (...args) => {
        starts += 1;
        launchStarted();
        await new Promise<void>(resolve => { releaseLaunch = resolve; });
        return start(...args);
      };

      const acceptedA = a.frames.length;
      a.send({ command: "consent/accept", projectId: PROJECT, chatId: consentA.chatId });
      await started;

      const acceptedB = b.frames.length;
      b.send({ command: "consent/accept", projectId: PROJECT, chatId: consentB.chatId });
      const notice = await b.waitFor(
        frame => frame.t === "notice" && frame.code === "launch.already-starting",
        "already-starting notice",
        acceptedB,
      );
      assert.match(String(notice.text), /already starting/);
      await b.waitFor(frame => frame.t === "view" && frame.view === "welcome", "consent card settled", acceptedB);
      assert.equal(starts, 1, "only the first launch started a process");
      assert.equal(project.effects.launches.length, 0, "the second accept never reached startConversation");

      releaseLaunch!();
      await a.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-new", "A chat", acceptedA);
      await settleTicks();
      assert.equal(starts, 1, "no second process was started");
      assert.equal(project.effects.launches.length, 1);
      assert.equal(
        b.frames.slice(acceptedB).some(frame => frame.t === "view" && frame.view === "show-chat"),
        false,
        "the losing tab never gains the chat",
      );
    } finally {
      releaseLaunch?.();
      a.close();
      b.close();
      await channel.close();
    }
  });
});
