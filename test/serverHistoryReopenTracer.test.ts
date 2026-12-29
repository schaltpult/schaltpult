import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rowsOf, sessionIds, startUploadServer, type UploadServer } from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { HISTORY_AGENT } from "./support/smokeAgents.js";
import { AGENT, expandAll, openCommand, sessionRow, stopChat } from "./support/historyReopenHarness.js";

describe("serverHistoryReopen: explicit reopen over the real channel (57-07)", function () {
  this.timeout(240_000);

  it("one open loads the session with the overlay, presents the chat, and a second tab joins it", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-reopen-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: HISTORY_AGENT,
        root,
        env: {
          HISTORY_MARKER: join(root, "upload-marker.log"),
          HISTORY_CAPS: "list,load,resume",
          HISTORY_SESSIONS: "3",
          HISTORY_PAGE: "2",
        },
      });
      // A real chat records the capability cache and the exact agent definition grant.
      const seed = await server.connect();
      const launched = await server.launch(seed);
      await server.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
      await server.waitForChatReady(launched.chatId);
      await server.waitForCapabilities(AGENT);
      await stopChat(server, seed, launched.chatId);

      const clientA = await server.connect();
      const listed = await expandAll(server, clientA);
      assert.deepEqual(sessionIds(rowsOf(listed)).sort(), ["hist-session-01", "hist-session-02", "hist-session-03"]);
      assert.equal(String(sessionRow(rowsOf(listed), "hist-session-01")?.label ?? "").includes("(open in Chat)"), false);

      const from = clientA.frames.length;
      clientA.send(openCommand(server.project, "hist-session-01"));

      // The opening tab gets the chat view with the overlay up, then the live
      // overlay transition pair, then the overlay down.
      const view = await clientA.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat",
        "the opening tab's chat",
        from,
        30_000,
      );
      assert.equal(view.loadInProgress, true, "the view frame carries the load overlay");
      assert.equal(typeof view.loadLabel, "string");
      assert.ok(String(view.loadLabel).length > 0, "the overlay carries a host label");
      const chatId = String(view.chatId);
      await clientA.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === true,
        "overlay up",
        from,
        30_000,
      );
      const down = await clientA.waitFor(
        frame => frame.t === "load/overlay" && frame.chatId === chatId && frame.up === false,
        "overlay down",
        from,
        30_000,
      );
      assert.equal(down.label, null, "the lifted overlay carries no label");

      const suffix = await clientA.waitFor(
        frame => frame.t === "agents"
          && String(sessionRow(rowsOf(frame), "hist-session-01")?.label ?? "").includes("(open in Chat)"),
        "the open suffix",
        from,
        30_000,
      );
      assert.ok(suffix.t === "agents");

      const lines = await server.markerLines();
      assert.deepEqual(
        lines.filter(line => line === "session-load hist-session-01"),
        ["session-load hist-session-01"],
        "exactly one load for the reopen",
      );
      assert.equal(lines.filter(line => line === "session-new").length, 0, "a reopen never creates a session");
      const runtime = server.runtime.server.projects.get(server.project.projectId)!;
      assert.equal(runtime.application()?.registry.all().length, 1, "one chat for the session");

      // A second tab opening the same session joins the same chat: no RPC, no
      // process, same chatId.
      const clientB = await server.connect();
      await expandAll(server, clientB);
      const pidsBefore = pidsOf(await server.markerLines()).length;
      const loadsBefore = (await server.markerLines()).filter(line => line.startsWith("session-load")).length;
      const joinFrom = clientB.frames.length;
      clientB.send(openCommand(server.project, "hist-session-01"));
      // A fresh tab of the bound project already presents the live chat (the
      // shipped re-ready rule); the open is a zero-RPC join of that same chat.
      const presented = clientB.frames
        .filter(frame => frame.t === "view" && frame.view === "show-chat")
        .at(-1);
      assert.ok(presented !== undefined, "the second tab presents a chat");
      assert.equal(String(presented!.chatId), chatId, "both tabs present the one chat");
      await clientB.sync();
      assert.equal(
        clientB.frames.slice(joinFrom).some(frame => frame.t === "view"),
        false,
        "a join switches no surface",
      );
      assert.equal(pidsOf(await server.markerLines()).length, pidsBefore, "no second process");
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("session-load")).length,
        loadsBefore,
        "no second load request",
      );
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
