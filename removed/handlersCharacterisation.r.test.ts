// Extracted from ./handlersCharacterisation.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E1 (R-1): characterisation of the command families moved out of
// attachView. Every test drives the pre-move `attachView` dispatch through the
// real channel and pins a case or refusal arm that no existing test reaches.

import assert from "node:assert/strict";
import type { CatalogEntry, EffectiveAgentDefinition } from "../src/discovery/catalog.js";
import type { ToolItem } from "../src/timeline/reducer.js";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeClient,
  type FakeRoot,
  type Frame,
} from "./support/fakeRootChannel.js";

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

function toolItem(): ToolItem {
  return {
    type: "tool",
    id: "row-1",
    toolCallId: "tool-1",
    title: "",
    kind: "other",
    status: "done",
    content: "",
    html: "",
    canCancel: true,
    diffs: [{
      path: "a.ts",
      oldText: "old",
      newText: "new",
      oldTruncated: false,
      newTruncated: false,
      oldHtml: "old",
      newHtml: "new",
      previewHtml: "",
    }],
  };
}

async function ready(client: FakeClient): Promise<void> {
  const mark = client.frames.length;
  client.send({ command: "webview/ready", projectId: PROJECT });
  await client.waitFor(frame => frame.t === "tab/resume", "bound project", mark);
}

describe("8E1 launchConsent characterisation", () => {
  it("consent/decline returns to the launcher after the card", async () => {
    const project = createFakeProject(PROJECT);
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      await ready(client);
      client.send({ command: "welcome/click", projectId: PROJECT, name: "agent" });
      const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
      const mark = client.frames.length;
      client.send({ command: "consent/decline", projectId: PROJECT, chatId: consent.chatId });
      const welcome = await client.waitFor(frame => frame.t === "view" && frame.view === "welcome", "welcome after decline", mark);
      assert.deepEqual(welcome.catalog, [{ name: "agent", displayName: "agent" }]);
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("consent/accept refuses when the definition changed since the card", async () => {
    let entry: CatalogEntry = { name: "agent", agentDefinition: { command: "agent", args: [] } };
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT)), { catalogFor: () => [entry] });
    const client = await channel.connect();
    try {
      await ready(client);
      client.send({ command: "welcome/click", projectId: PROJECT, name: "agent" });
      const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
      entry = { name: "agent", agentDefinition: { command: "agent", args: ["--changed"] } };
      const mark = client.frames.length;
      client.send({ command: "consent/accept", projectId: PROJECT, chatId: consent.chatId });
      const notice = await client.waitFor(frame => frame.t === "notice", "changed-definition refusal", mark);
      assert.equal(typeof notice.text, "string");
      assert.match(notice.text as string, /changed since the consent card/);
      await client.waitFor(frame => frame.t === "view" && frame.view === "welcome", "welcome after refusal", mark);
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E1 settings characterisation", () => {
  it("answers nothing when the settings surface is not wired", async () => {
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT)));
    const client = await channel.connect();
    try {
      await ready(client);
      const mark = client.frames.length;
      client.send({ command: "settings/read", projectId: PROJECT });
      client.send({
        command: "settings/save",
        projectId: PROJECT,
        scope: "project",
        key: "inactivityWarningSeconds",
        value: 600,
        expectedRevision: null,
      });
      client.send({
        command: "settings/remove",
        projectId: PROJECT,
        scope: "project",
        key: "inactivityWarningSeconds",
        expectedRevision: null,
      });
      await client.settle(150);
      const answers = client.frames.slice(mark).filter(frame => String(frame.t ?? "").startsWith("settings/"));
      assert.deepEqual(answers, []);
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E1 filesCaptured characterisation", () => {
  it("captured/copy refuses a diff side as unavailable", async () => {
    const root: FakeRoot = { chatId: "chat-1", items: [toolItem()] };
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT, [root])), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      await ready(client);
      const tabId = client.frames[0]!.tabId as string;
      client.send({ command: "captured/body", projectId: PROJECT, chatId: "chat-1", toolCallId: "tool-1", diffIndex: 0, tabId });
      const answer = await client.waitFor(frame => frame.t === "captured/answer", "captured diff answer");
      const mark = client.frames.length;
      client.send({
        command: "captured/copy",
        projectId: PROJECT,
        chatId: "chat-1",
        toolCallId: "tool-1",
        token: answer.token,
        diffIndex: 0,
        tabId,
      });
      const refused = await client.waitFor(frame => frame.t === "captured/refused", "diff copy refusal", mark);
      assert.equal(refused.reason, "unavailable");
      assert.equal(refused.kind, "diff");
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("tool/cancel-item re-reads the advertised row and cancels once", async () => {
    const root: FakeRoot = { chatId: "chat-1", items: [toolItem()] };
    const project = createFakeProject(PROJECT, [root]);
    const channel = await startFakeChannel(createFakeProjects(project), { catalogFor: () => [ENTRY] });
    const client = await channel.connect();
    try {
      await ready(client);
      client.send({ command: "tool/cancel-item", projectId: PROJECT, chatId: "chat-1", toolRowId: "row-1" });
      await client.settle(150);
      assert.deepEqual(project.effects.cancels, ["row-1"]);
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E1 configuration characterisation", () => {
  it("agent-definition-remove answers a refused write", async () => {
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT)), {
      catalogFor: () => [ENTRY],
      snapshotFor: async () => [effectiveEntry()],
      removeAgentDefinition: async request => ({
        ok: false,
        reason: "stale",
        scope: request.scope,
        entryRevision: request.expectedRevision,
        revision: "rev-2",
        current: null,
      }),
    });
    const client = await channel.connect();
    try {
      await ready(client);
      const mark = client.frames.length;
      client.send({
        command: "configuration/agent-definition-remove",
        projectId: PROJECT,
        scope: "project",
        name: "agent",
        expectedRevision: "rev-1",
      });
      const rejected = await client.waitFor(frame => frame.t === "configuration/rejected", "refused override removal", mark);
      assert.equal(rejected.operation, "remove");
      assert.equal(rejected.reason, "stale");
    } finally {
      client.close();
      await channel.close();
    }
  });
});

describe("8E1 diagnostics characterisation", () => {
  it("report/read without a report source answers failed", async () => {
    const channel = await startFakeChannel(createFakeProjects(createFakeProject(PROJECT)));
    const client = await channel.connect();
    try {
      const mark = client.frames.length;
      client.send({ command: "report/read" });
      const report: Frame = await client.waitFor(frame => frame.t === "report", "failed report", mark);
      assert.equal(report.failed, true);
    } finally {
      client.close();
      await channel.close();
    }
  });
});
