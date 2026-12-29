import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOf, sessionIds, type UploadServer } from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { waitGone } from "./support/pids.js";
import { AGENT, expandAll, openCommand, projectRuntime, sessionRow, showRows, startStored, stopChat } from "./support/historyReopenHarness.js";

describe("serverHistoryReopen: open-in-chat consistency (57-07 Task 3)", function () {
  this.timeout(240_000);

  it("HIST-06: the open suffix follows the registry in every tab, and the stop clears it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-suffix-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const clientA = started.client;
      await expandAll(server, clientA);
      const clientB = await server.connect();
      await expandAll(server, clientB);

      const openFrom = clientA.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));
      const view = await clientA.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the chat", openFrom, 30_000);
      const chatId = String(view.chatId);

      // No agents command: the registry change alone re-projects both tabs.
      for (const [label, client] of [["A", clientA], ["B", clientB]] as const) {
        await client.waitFor(
          frame => frame.t === "agents"
            && String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
          `the suffix in ${label}`,
          0,
          15_000,
        );
      }

      const clearedFrom = { A: clientA.frames.length, B: clientB.frames.length };
      await stopChat(server, clientA, chatId);
      for (const [label, client] of [["A", clientA], ["B", clientB]] as const) {
        const from = clearedFrom[label];
        await client.waitFor(
          frame => frame.t === "agents"
            && sessionIds(rowsOf(frame)).length > 0
            && !String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
          `the cleared suffix in ${label}`,
          from,
          15_000,
        );
      }
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: open, stop and open again is two loads at two times, never two live chats", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-cycle-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_CAPS: "load" }, { seed: "hist-session-01" });
      server = started.server;
      const client = started.client;
      await showRows(server, client, "hist-session-01");
      const before = projectRuntime(server).stores().history.entriesFor(AGENT, server.project.canonicalDir)[0]!;

      const firstFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      const first = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the first open", firstFrom, 30_000);
      await server.waitForMarker(lines => lines.includes("session-load hist-session-01"), "the first load", 30_000);
      const firstPid = pidsOf(await server.markerLines()).at(-1)!;
      await stopChat(server, client, String(first.chatId));
      await waitGone(firstPid);

      const secondFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-01"));
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the second open", secondFrom, 30_000);
      await server.waitForMarker(
        lines => lines.filter(line => line === "session-load hist-session-01").length === 2,
        "the second load",
        30_000,
      );
      assert.equal(projectRuntime(server).application()?.registry.all().length, 1, "never two live chats");
      const after = projectRuntime(server).stores().history.entriesFor(AGENT, server.project.canonicalDir)[0]!;
      assert.equal(after.createdAt, before.createdAt, "a reopen never rewrites createdAt");
      assert.ok(after.lastActiveAt >= before.lastActiveAt, "activity never goes backwards");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("HIST-06: a listing refresh keeps the live suffix and never duplicates the row", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-refresh-"));
    let server: UploadServer | undefined;
    try {
      const started = await startStored(root, { HISTORY_SESSIONS: "3" }, { sessions: "3" });
      server = started.server;
      const client = started.client;
      await expandAll(server, client);
      const openFrom = client.frames.length;
      client.send(openCommand(server.project, "hist-session-02"));
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "the chat", openFrom, 30_000);

      const refreshFrom = client.frames.length;
      client.send({ command: "agents/refresh", projectId: server.project.projectId, agentName: AGENT });
      const refreshed = await client.waitFor(
        frame => frame.t === "agents"
          && sessionIds(rowsOf(frame)).length === 2
          && String(sessionRow(rowsOf(frame), "hist-session-02")?.label ?? "").includes("(open in Chat)"),
        "the refreshed listing",
        refreshFrom,
        30_000,
      );
      const rows = rowsOf(refreshed).filter(row => row.sessionId === "hist-session-02");
      assert.equal(rows.length, 1, "the open session is listed once");
      assert.ok(String(rows[0]!.label).includes("(open in Chat)"), "the suffix survives the refresh");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

});
