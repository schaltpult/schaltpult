// "Continue with another agent" on the standalone server: options, the new
// chat's draft, consent, the cut notice and a failed start.

import assert from "node:assert/strict";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { CONTINUE_TEXT_LIMIT } from "../src/domain/continueWith.js";
import { MAX_DRAFT_TEXT_LENGTH } from "../src/domain/wireLimits.js";
import { messageText } from "../src/messages/catalog.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
} from "./support/fakeRootChannel.js";

const PROJECT = "p1";
const SOURCE = "chat-1";
const TARGET = "chat-2";

const CATALOG: CatalogEntry[] = [
  { name: "agent-a", agentDefinition: { command: "agent-a", displayName: "Agent A" } },
  { name: "agent-b", agentDefinition: { command: "agent-b", displayName: "Agent B" } },
];

const SOURCE_ITEMS = [
  { type: "user", id: "u1", text: "hello from source" },
  { type: "agent", id: "a1", text: "hello back" },
];

async function presentSource(client: FakeClient): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId: PROJECT, chatId: SOURCE });
  await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === SOURCE,
    "source chat presented",
    from,
  );
}

function projectWith(options: { consentGranted?: boolean; items?: readonly TimelineItem[] } = {}) {
  return createFakeProject(PROJECT, [{
    chatId: SOURCE,
    agentName: "agent-a",
    cwd: "/work/project",
    sessionTitle: "Planning",
    items: options.items ?? (SOURCE_ITEMS as unknown as readonly TimelineItem[]),
  }], {
    catalog: CATALOG,
    consentGranted: options.consentGranted ?? true,
  });
}

describe("Continue with another agent (server)", () => {
  it("offers the other agents of the project and launches a new chat with the conversation in its draft", async () => {
    const project = projectWith();
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);

      const optionsFrom = client.frames.length;
      client.send({ command: "chat/continue-options", projectId: PROJECT, chatId: SOURCE });
      const options = await client.waitFor(frame => frame.t === "continue-options", "options answer", optionsFrom);
      assert.deepEqual(options, {
        t: "continue-options",
        chatId: SOURCE,
        agents: [{ name: "agent-b", displayName: "Agent B" }],
      });

      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "new chat presented",
        from,
      );
      const draft = await client.waitFor(
        frame => frame.t === "draft-recovered" && frame.chatId === TARGET,
        "draft recovered",
        from,
      );
      assert.equal(draft.source, "continue");
      assert.match(String(draft.text), /^# Planning\n\n## You\n\nhello from source\n\n## Agent A\n\nhello back\n$/);
      assert.deepEqual(project.roots(), [SOURCE, TARGET]);
      assert.equal(project.effects.launches.at(-1)?.agentName, "agent-b");
      assert.equal(project.effects.launches.at(-1)?.outcome, "started");
      assert.equal(project.effects.launches.at(-1)?.cwd, "/work/p1");
      assert.deepEqual(project.notices(TARGET), []);
      assert.deepEqual(project.notices(SOURCE), []);
      assert.equal(client.frames.some(frame => frame.t === "draft-recovered" && frame.chatId === SOURCE), false);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("leaves the beginning out over the limit and says so in the text and the chat", async () => {
    const longText = `start-${"x".repeat(100_500)}-tail`;
    const project = projectWith({ items: [{ type: "user", id: "u1", text: longText }] as unknown as readonly TimelineItem[] });
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      const draft = await client.waitFor(
        frame => frame.t === "draft-recovered" && frame.chatId === TARGET,
        "draft recovered",
        from,
      );
      assert.equal(draft.source, "continue");
      assert.ok(String(draft.text).length <= CONTINUE_TEXT_LIMIT);
      assert.ok(String(draft.text).includes("> Earlier part left out: the text reached the 90,000 character limit."));
      assert.deepEqual(project.notices(TARGET), [{
        text: messageText("continue.cut", { limit: CONTINUE_TEXT_LIMIT }),
        tone: "warning",
      }]);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("asks for consent first; declining leaves the source chat open and unchanged", async () => {
    const project = projectWith({ consentGranted: false });
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      const card = await client.waitFor(
        frame => frame.t === "view" && frame.view === "consent",
        "consent card",
        from,
      );
      assert.equal(project.effects.launches.length, 0, "nothing starts before the answer");

      const declinedFrom = client.frames.length;
      client.send({ command: "consent/decline", projectId: PROJECT, chatId: card.chatId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === SOURCE,
        "source chat restored",
        declinedFrom,
      );
      await client.settle(50);
      assert.equal(project.effects.launches.length, 0);
      assert.deepEqual(project.roots(), [SOURCE]);
      assert.equal(client.frames.slice(declinedFrom).some(frame => frame.t === "draft-recovered"), false);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("puts the conversation before a draft the new chat already has and sends the conversation alone", async () => {
    const project = projectWith();
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const application = project.runtime.application()!;
    const start = application.service.startConversation;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    (application.service as { startConversation: typeof start }).startConversation = async (entry, options) => {
      const outcome = await start(entry, options);
      await gate;
      return outcome;
    };
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "new chat presented",
        from,
      );
      client.send({ command: "chat/draft", projectId: PROJECT, chatId: TARGET, text: "existing draft" });
      const roundTrip = client.frames.length;
      client.send({ command: "chat/continue-options", projectId: PROJECT, chatId: TARGET });
      await client.waitFor(frame => frame.t === "continue-options", "draft written", roundTrip);
      release();
      const draft = await client.waitFor(
        frame => frame.t === "draft-recovered" && frame.chatId === TARGET,
        "draft recovered",
        from,
      );
      const conversation = String(draft.text);
      assert.equal(draft.source, "continue");
      assert.doesNotMatch(conversation, /existing draft/, "the frame carries the conversation alone");
      assert.deepEqual(project.notices(TARGET), []);

      const back = client.frames.length;
      client.send({ command: "overview/activate", projectId: PROJECT, chatId: SOURCE });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === SOURCE, "source again", back);
      const again = client.frames.length;
      client.send({ command: "overview/activate", projectId: PROJECT, chatId: TARGET });
      const shown = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "target again",
        again,
      );
      assert.equal(shown.draft, `${conversation.replace(/\n+$/, "")}\n\nexisting draft`);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("keeps the user's draft, reports why, and does not send the conversation over the cap", async () => {
    const project = projectWith();
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const application = project.runtime.application()!;
    const start = application.service.startConversation;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    (application.service as { startConversation: typeof start }).startConversation = async (entry, options) => {
      const outcome = await start(entry, options);
      await gate;
      return outcome;
    };
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "new chat presented",
        from,
      );
      const existing = "d".repeat(MAX_DRAFT_TEXT_LENGTH);
      client.send({ command: "chat/draft", projectId: PROJECT, chatId: TARGET, text: existing });
      const roundTrip = client.frames.length;
      client.send({ command: "chat/continue-options", projectId: PROJECT, chatId: TARGET });
      await client.waitFor(frame => frame.t === "continue-options", "draft written", roundTrip);
      release();
      await client.settle(100);

      assert.deepEqual(project.notices(TARGET), [{
        text: messageText("continue.draft-exists", { limit: MAX_DRAFT_TEXT_LENGTH }),
        tone: "warning",
      }]);
      assert.equal(client.frames.slice(from).some(frame => frame.t === "draft-recovered" && frame.chatId === TARGET), false);

      const back = client.frames.length;
      client.send({ command: "overview/activate", projectId: PROJECT, chatId: SOURCE });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === SOURCE, "source again", back);
      const again = client.frames.length;
      client.send({ command: "overview/activate", projectId: PROJECT, chatId: TARGET });
      const shown = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "target again",
        again,
      );
      assert.equal(shown.draft, existing);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("starts the new chat after consent is accepted", async () => {
    const project = projectWith({ consentGranted: false });
    project.setLaunchOutcome({ kind: "started", chatId: TARGET });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      const card = await client.waitFor(
        frame => frame.t === "view" && frame.view === "consent",
        "consent card",
        from,
      );
      const acceptedFrom = client.frames.length;
      client.send({ command: "consent/accept", projectId: PROJECT, chatId: card.chatId });
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === TARGET,
        "new chat presented",
        acceptedFrom,
      );
      const draft = await client.waitFor(
        frame => frame.t === "draft-recovered" && frame.chatId === TARGET,
        "draft recovered",
        acceptedFrom,
      );
      assert.equal(draft.source, "continue");
      assert.match(String(draft.text), /hello from source/);
      assert.equal(project.effects.launches.length, 1);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("a failed start says so on the source chat and returns to it with nothing half done", async () => {
    const project = projectWith();
    project.setLaunchOutcome({ kind: "failed", message: "boom" });
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => CATALOG, messages: true });
    const client = await channel.connect();
    try {
      await presentSource(client);
      const from = client.frames.length;
      client.send({ command: "chat/continue-with", projectId: PROJECT, chatId: SOURCE, agent: "agent-b", scope: "whole" });
      const message = await client.waitFor(
        frame => frame.t === "message/set" && (frame.message as { code?: unknown } | undefined)?.code === "continue.failed",
        "continue.failed message",
        from,
      );
      assert.deepEqual((message.message as { scope?: unknown }).scope, { kind: "chat", chatId: SOURCE });
      assert.equal((message.message as { text?: unknown }).text, "Could not start the new chat: boom.");
      await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === SOURCE,
        "source chat restored",
        from,
      );
      await client.settle(50);
      assert.deepEqual(project.roots(), [SOURCE]);
      assert.equal(project.effects.launches.length, 1);
      assert.equal(project.effects.launches[0]?.outcome, "failed");
      assert.equal(client.frames.slice(from).some(frame => frame.t === "draft-recovered"), false);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
