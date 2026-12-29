// 4G: the web app gains the VS Code "may still be running" sentence. A stop
// whose teardown fails raises the same catalog message through the project's
// center, for the acting tab, next to the existing stop/unconfirmed state.

import assert from "node:assert/strict";
import {
  createFakeProject,
  createFakeProjects,
  startFakeChannel,
  type Frame,
} from "./support/fakeRootChannel.js";
import type { CardConfirmation } from "../src/agentOverview/contract.js";

const isMessage = (frame: Frame, code: string): boolean =>
  frame.t === "message/set" && (frame as { message?: { code?: unknown } }).message?.code === code;

describe("stop-and-close teardown failure (4G)", () => {
  it("raises chat.stop-close-failed for the acting tab when the close is unconfirmed", async () => {
    const project = createFakeProject("p1", [{ chatId: "chat-a", sessionTitle: "Chat A" }], {
      stop: "guarded",
      deferStops: true,
    });
    const channel = await startFakeChannel(createFakeProjects(project), { messages: true });
    const client = await channel.connect();
    try {
      client.send({ command: "overview/activate", projectId: "p1", chatId: "chat-a" });
      await client.waitFor(
        (frame) => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "chat-a",
        "the chat is presented",
      );
      const from = client.frames.length;
      client.send({ command: "chat/stop", projectId: "p1", chatId: "chat-a" });
      // The command runs asynchronously: wait for its deferred close, then settle it.
      const deadline = Date.now() + 5000;
      while (!project.stopCalls().some((call) => call.deferred) && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(project.resolveStop("chat-a", "unconfirmed"), true, "the close was deferred");
      await new Promise<void>((resolve) => setImmediate(resolve));

      const unconfirmed = await client.waitFor(
        (frame) => frame.t === "stop/unconfirmed",
        "the stop outcome",
        from,
      );
      assert.equal(unconfirmed.chatId, "chat-a");

      const message = await client.waitFor(
        (frame) => isMessage(frame, "chat.stop-close-failed"),
        "the stop-and-close failure message",
        from,
      );
      const raised = (message as {
        message: { text: string; scope: { kind: string; chatId?: string }; severity: string; needsAction?: boolean };
      }).message;
      assert.equal(raised.scope.kind, "chat");
      assert.equal(raised.scope.chatId, "chat-a");
      assert.equal(raised.severity, "warning");
      assert.equal(raised.needsAction, true);
      assert.match(raised.text, /^Stop and close failed for .+ — the agent process may still be running\.$/);

      // One live entry per chat in the project's center; a transient is an event,
      // so it is never replayed in a snapshot (4E).
      const center = channel.messages!.forProject("p1");
      assert.equal(center.get("chat.stop-close-failed:chat:chat-a")?.code, "chat.stop-close-failed");
    } finally {
      client.close();
      await channel.close();
    }
  });
});

type ConfirmationFrame = Frame & { snapshot: { confirmations?: readonly CardConfirmation[] } };

describe("server overview stop confirmation question (finding 3)", () => {
  it("a turn that ended between question and click gives the next overview snapshot a new question number", async () => {
    const project = createFakeProject("p1", [{ chatId: "a", turnPhase: "running", turnToken: 7 }], {
      stop: "guarded",
    });
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      const bound = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      await client.waitFor(
        (frame) => frame.t === "view" && frame.view === "show-chat" && frame.chatId === "a",
        "the root is presented",
        bound,
      );
      const asked = client.frames.length;
      client.send({ command: "overview/close-request", projectId: "p1", chatId: "a" });
      const firstFrame = await client.waitFor(
        (frame) => frame.t === "overview"
          && (frame as ConfirmationFrame).snapshot.confirmations?.some((conf) => conf.chatId === "a") === true,
        "initial confirmation snapshot",
        asked,
      ) as ConfirmationFrame;
      const first = firstFrame.snapshot.confirmations!.find((conf) => conf.chatId === "a")!;
      assert.equal(typeof first.question, "number", "the initial question is numbered");
      assert.equal(project.roots().includes("a"), true, "the root stays open pending approval");

      // The turn ends before the click; the displayed confirmation fields stay equal.
      project.setRootState("a", { turnPhase: "idle" });
      project.emitStateChange("a");
      await client.settle(50);
      const confirmed = client.frames.length;
      client.send({ command: "overview/close-confirm", projectId: "p1", chatId: "a" });
      const renewedFrame = await client.waitFor(
        (frame) => frame.t === "overview"
          && (frame as ConfirmationFrame).snapshot.confirmations?.some((conf) =>
            conf.chatId === "a" && conf.question !== first.question) === true,
        "renewed confirmation snapshot",
        confirmed,
      ) as ConfirmationFrame;
      const renewed = renewedFrame.snapshot.confirmations!.find((conf) => conf.chatId === "a")!;
      assert.equal(typeof renewed.question, "number");
      assert.notEqual(renewed.question, first.question, "the renewed question has a new number");
      assert.deepEqual(
        { ...renewed, question: undefined },
        { ...first, question: undefined },
        "the displayed counts are equal",
      );
      assert.equal(project.roots().includes("a"), true, "the renewal did not close the root");
    } finally {
      client.close();
      await channel.close();
    }
  });
});
