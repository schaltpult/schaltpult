import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startChildServer } from "./support/childServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { rowsOf, sessionIds } from "./support/uploadServerHarness.js";
import { sessionRow, stopChat } from "./support/historyReopenHarness.js";

describe("serverHistoryReopen: Phase 56 parent recovery through an explicit open (57-07 Task 2)", function () {
  this.timeout(240_000);

  it("HIST-06: a reopen delivers the shipped recovery frames and restores no child", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-parent-"));
    let server: Awaited<ReturnType<typeof startChildServer>> | undefined;
    try {
      server = await startChildServer({ root, env: { SUB_LOAD: "1", SUB_RESTORE: "ok" } });
      const client = await server.connect();
      const launched = await server.launch(client, "subagent");
      const chatId = launched.chatId;
      await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready", 0, 30_000);
      client.send({ command: "chat/send", projectId: server.project.projectId, chatId, text: "child:recovery" });
      await server.waitForChildMarker(lines => lines.includes("child-announced:Researcher"), "the announced children", 30_000);
      const promptsBefore = (await server.childMarkerLines()).filter(line => line.startsWith("prompt-start")).length;
      await stopChat(server, client, chatId);

      const from = client.frames.length;
      client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: "subagent" });
      const listed = await client.waitFor(
        frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes("smoke-root"),
        "the local root row",
        from,
        30_000,
      );
      const localRow = sessionRow(rowsOf(listed), "smoke-root")!;
      assert.equal(String(localRow.description ?? "").includes("Cannot reopen"), false, "a load-capable row is openable");

      const openFrom = client.frames.length;
      client.send({
        command: "agents/open-session",
        projectId: server.project.projectId,
        agentName: "subagent",
        cwd: server.project.canonicalDir,
        sessionId: "smoke-root",
      });
      const view = await client.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the reopened root",
        openFrom,
        30_000,
      );
      const reopened = String(view.chatId);
      // The replayed announcement lands in the shared roots snapshot; the
      // opening tab never navigates into a child.
      const overview = await client.waitFor(
        frame => frame.t === "overview"
          && JSON.stringify(frame).includes("Researcher")
          && JSON.stringify(frame).includes(reopened),
        "the recovered child row",
        openFrom,
        30_000,
      );
      assert.ok(overview.t === "overview");
      assert.equal(
        client.frames.slice(openFrom).some(frame => frame.t === "view" && frame.view === "show-child"),
        false,
        "no automatic navigation into a child",
      );
      const lines = await server.childMarkerLines();
      assert.deepEqual(lines.filter(line => line === "session-load:smoke-root"), ["session-load:smoke-root"]);
      assert.equal(
        lines.filter(line => line.includes("smoke-child-researcher") && (line.startsWith("session-load") || line.startsWith("session-resume"))).length,
        0,
        "no child session is ever restored",
      );
      assert.equal(
        lines.filter(line => line.startsWith("prompt-start")).length,
        promptsBefore,
        "a reopen replays no prompt",
      );
      assert.equal(lines.filter(line => line === "session-new").length, 1, "no second session is created");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
