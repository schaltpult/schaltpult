// Characterisation of the refused-verdict answers in dispatch: every command
// branch's frames (including the message-center raises and snapshot answers)
// pinned before the answer table is extracted.

import { strict as assert } from "node:assert";
import { isDeepStrictEqual } from "node:util";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type FakeChannel,
  type FakeClient,
  type FakeProject,
} from "./support/fakeRootChannel.js";
import { settleTicks } from "./support/ticks.js";

function withClosedRecently(fake: FakeProject): FakeProject {
  const base = fake.runtime;
  return {
    ...fake,
    runtime: {
      ...base,
      application: () => {
        const application = base.application();
        if (application === undefined) return undefined;
        return {
          ...application,
          registry: {
            ...application.registry,
            closedRecently: () => false,
          },
        };
      },
    } as typeof base,
  };
}

function normalized(frames: ReadonlyArray<Record<string, unknown>>, tabId: string): unknown[] {
  const replaceTab = (value: unknown): unknown =>
    typeof value === "string" ? value.replaceAll(tabId, "<tab>") : value;
  return frames.map(frame => {
    if (frame.t !== "message/set") return frame;
    const message = { ...(frame.message as Record<string, unknown>) };
    for (const key of Object.keys(message)) {
      if (key === "createdAt") message[key] = "T";
      else message[key] = replaceTab(message[key]);
    }
    return { t: "message/set", message };
  });
}

const AGENTS_SNAPSHOT = (rev: number) => ({
  rows: [],
  focusedRowId: null,
  permittedActions: ["toggle-expand", "refresh", "copy-session-id", "forget-session", "delete-session", "load-more", "open-session", "consent", "authenticate", "retry", "add"],
  rev,
});

const MESSAGE_BASE = {
  severity: "warning",
  lifetime: "transient",
  dismissible: true,
  owner: "host",
};

const normalizedFrame = (frame: Record<string, unknown>, tabId: string): unknown => normalized([frame], tabId)[0];

describe("refused command answers characterisation", () => {
  let channel: FakeChannel | undefined;
  let client: FakeClient | undefined;
  let tabId = "";

  before(async function () {
    this.timeout(10_000);
    const project = withClosedRecently(createFakeProject("p1", [{ chatId: "chat-1" }]));
    channel = await startFakeChannel(createFakeProjects(project), { messages: true, catalogFor: () => [] });
    client = await channel.connect();
    client.send({ command: "webview/ready", projectId: "p1" });
    await client.waitFor(frame => frame.t === "tab/resume", "bind");
    await client.waitFor(frame => frame.t === "overview", "present");
    // A same-socket round trip drains the post-bind frames without a wall-clock sleep.
    client.send({ command: "diagnostics/read", projectId: "p1" });
    await client.waitFor(frame => frame.t === "diagnostics", "post-bind round trip");
    const found = client.frames.find(frame => frame.type === "session/status")?.tabId;
    assert.equal(typeof found, "string");
    tabId = found as string;
  });

  after(async () => {
    client?.close();
    await channel?.close();
  });

  const cases: Array<{ label: string; envelope: Record<string, unknown>; expected: unknown[] }> = [
    {
      label: "overview/activate matching refusal",
      envelope: { command: "overview/activate", projectId: "p1", chatId: "missing" },
      expected: [{ t: "notice", code: "chat.previous-not-live", text: "The previous conversation is no longer live on this server." }],
    },
    {
      label: "overview/activate other refusal",
      envelope: { command: "overview/activate", projectId: "p1" },
      expected: [],
    },
    {
      label: "agents/open-session",
      envelope: { command: "agents/open-session", projectId: "p1", agentName: "ghost" },
      expected: [
        { t: "agents", snapshot: AGENTS_SNAPSHOT(2) },
        { t: "notice", code: "agents.open-unknown-agent", text: "That agent is no longer configured.", tone: "error" },
      ],
    },
    {
      label: "agents prefix fallback",
      envelope: { command: "agents/refresh", projectId: "p1", bogus: true },
      expected: [{ t: "agents", snapshot: AGENTS_SNAPSHOT(3) }],
    },
    {
      label: "chat/cancel-load",
      envelope: { command: "chat/cancel-load", projectId: "p1", chatId: "chat-1" },
      expected: [{ t: "agents", snapshot: AGENTS_SNAPSHOT(4) }],
    },
    {
      label: "tab/clone",
      envelope: { command: "tab/clone", ticket: "bad" },
      expected: [{ t: "tab/clone-refused", reason: "foreign" }],
    },
    {
      label: "tab/duplicate",
      envelope: { command: "tab/duplicate", projectId: "p1", extra: true },
      expected: [{ t: "tab/clone-result", outcome: "failed" }],
    },
    {
      label: "recovery/new-session-confirm",
      envelope: { command: "recovery/new-session-confirm", projectId: "p1", chatId: "chat-1" },
      expected: [{ t: "notice", code: "recovery.new-session-stale", text: "That new-session confirmation is no longer valid. Nothing was created.", chatId: "chat-1", tone: "warning" }],
    },
    {
      label: "files/read",
      envelope: { command: "files/read", projectId: "p1" },
      expected: [
        { t: "files/refused", projectId: "p1", request: "read", reason: "malformed" },
        {
          t: "message/set",
          message: {
            key: "files-refused:<tab>:read:",
            code: "files.refused",
            scope: { kind: "project", projectId: "p1" },
            text: "Files unavailable. The server did not answer the file request. Try Refresh files.",
            ...MESSAGE_BASE,
            createdAt: "T",
          },
        },
      ],
    },
    {
      label: "files/list",
      envelope: { command: "files/list", projectId: "p1" },
      expected: [
        { t: "files/refused", projectId: "p1", request: "list", reason: "malformed" },
        {
          t: "message/set",
          message: {
            key: "files-refused:<tab>:list:",
            code: "files.refused",
            scope: { kind: "project", projectId: "p1" },
            text: "Files unavailable. The server did not answer the file request. Try Refresh files.",
            ...MESSAGE_BASE,
            createdAt: "T",
          },
        },
      ],
    },
    ...["body", "copy"].map((kind, index) => {
      const toolCallId = `t-${kind}`;
      return {
        label: `captured/${kind}`,
        envelope: { command: `captured/${kind}`, projectId: "p1", chatId: "chat-1", toolCallId },
        expected: [
          { t: "captured/refused", projectId: "p1", chatId: "chat-1", toolCallId, reason: "unavailable", field: "input" },
          {
            t: "message/set",
            message: {
              key: `captured-copy-failed:chat-1:${toolCallId}:input:tab:<tab>`,
              code: "captured.copy-failed",
              scope: { kind: "chat", chatId: "chat-1" },
              severity: "warning",
              lifetime: "sticky",
              text: "Copy failed.",
              dismissible: true,
              owner: "host",
              createdAt: "T",
            },
          },
        ],
        index,
      };
    }).map(({ label, envelope, expected }) => ({ label, envelope, expected })),
    {
      label: "captured/copy-result",
      envelope: { command: "captured/copy-result", projectId: "p1", chatId: "chat-1", toolCallId: "t-result", field: "input", outcome: "bogus" },
      expected: [
        { t: "captured/copy-outcome", chatId: "chat-1", toolCallId: "t-result", field: "input", outcome: "failed" },
        {
          t: "message/set",
          message: {
            key: "captured-copy-failed:chat-1:t-result:input:tab:<tab>",
            code: "captured.copy-failed",
            scope: { kind: "chat", chatId: "chat-1" },
            severity: "warning",
            lifetime: "sticky",
            text: "Copy failed.",
            dismissible: true,
            owner: "host",
            createdAt: "T",
          },
        },
      ],
    },
  ];

  for (const entry of cases) {
    it(entry.label, async function () {
      this.timeout(10_000);
      if (client === undefined) throw new Error("fixture not started");
      const from = client.frames.length;
      client.send(entry.envelope);
      // A same-socket round trip sentinel bounds the wait; any frame the
      // command sends must arrive too (sync or async), and no wall-clock
      // sleep guesses the window.
      client.send({ command: "diagnostics/read", projectId: "p1" });
      const sentinel = await client.waitFor(frame => frame.t === "diagnostics", `${entry.label}: round trip`, from);
      const last = entry.expected.at(-1);
      if (last !== undefined) {
        await client.waitFor(
          frame => frame !== sentinel && isDeepStrictEqual(normalizedFrame(frame, tabId), last),
          `${entry.label}: last expected frame`,
          from,
        );
      }
      await settleTicks(4);
      const responseFrames = client.frames.slice(from).filter(frame => frame !== sentinel);
      assert.deepEqual(normalized(responseFrames, tabId), entry.expected, entry.label);
    });
  }
});
