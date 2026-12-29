// Agents discovery handlers: chat/fork and chat/rewind presentation.
import assert from "node:assert/strict";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import { createViewContext } from "../src/application/viewContext.js";
import {
  harness,
  projectWith,
  stateOf,
} from "./support/agentsDiscoveryHarness.js";

describe("agentsDiscovery handlers (8E3)", () => {
  it("chat/fork presents the copy, keeps its overlay label and restores the prompt to edit", async () => {
    const viewContext = createViewContext();
    const displayStore = viewContext.displayStore;
    const state = stateOf({ view: "show-chat", focusedChatId: "chat-1", viewContext });
    const requested: Array<{ chatId: string; rowId?: string; label: string }> = [];
    let refuse = false;
    const h = harness({
      state,
      project: projectWith({
        chats: [{ chatId: "chat-1" }],
        forkConversation: async (chatId, { rowId, label, onRegistered, onOverlay }) => {
          requested.push({ chatId, rowId, label });
          if (refuse) return { status: "refused", reason: "busy" };
          onRegistered?.("chat-fork");
          onOverlay?.("chat-fork", true);
          Object.assign(state, { focusedChatId: "chat-fork" });
          onOverlay?.("chat-fork", false);
          return { status: "forked", open: { status: "opened", chatId: "chat-fork" }, promptText: "edit me" };
        },
      }),
    });
    const fork = (rowId?: string): void => h.handle({
      command: "chat/fork", target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/fork", chatId: "chat-1", ...(rowId !== undefined ? { rowId } : {}) },
    });
    fork("user-1");
    await h.flush();
    assert.equal(requested[0]?.rowId, "user-1");
    assert.match(requested[0]!.label, /^Fork of /);
    assert.deepEqual(h.presented, ["chat-fork"]);
    assert.equal(h.overlays.size, 0);
    assert.equal(displayStore.draftOf("chat-fork"), "edit me");
    assert.deepEqual(h.sends.map((m) => (m as { t: string; draft?: string }).t + ":" + (m as { draft?: string }).draft), ["tab/restore:edit me"]);
    refuse = true;
    fork();
    await h.flush();
    assert.equal((h.sends[1] as { code?: string; chatId?: string }).code, "session.fork-failed");
    assert.equal((h.sends[1] as { chatId?: string }).chatId, "chat-1");
  });

  it("chat/rewind puts the removed prompt above the draft, and reports a refusal", async () => {
    const viewContext = createViewContext();
    const displayStore = viewContext.displayStore;
    displayStore.setDraft("chat-1", "typed");
    const state = stateOf({ view: "show-chat", focusedChatId: "chat-1", viewContext });
    const requested: string[] = [];
    let refuse = false;
    const chat = {
      rewindSession: async (rowId: string) => {
        requested.push(rowId);
        return refuse ? { ok: false, reason: "busy" } : { ok: true, promptText: "edit me" };
      },
    };
    const h = harness({
      state,
      project: projectWith({
        chats: [{ chatId: "chat-1" }],
        registryGet: (() => ({ chat })) as unknown as ChatRegistry["get"],
      }),
    });
    const rewind = (): void => h.handle({
      command: "chat/rewind", target: { kind: "chat", projectId: "p1", chatId: "chat-1" },
      intent: { command: "chat/rewind", chatId: "chat-1", rowId: "user-1" },
    });
    rewind();
    await h.flush();
    assert.deepEqual(requested, ["user-1"]);
    assert.deepEqual(h.sends[0], { t: "draft-recovered", chatId: "chat-1", text: "edit me\ntyped", source: "recovery" });
    assert.equal(displayStore.draftOf("chat-1"), "edit me\ntyped");
    refuse = true;
    rewind();
    await h.flush();
    assert.equal((h.sends[1] as { code?: string }).code, "session.rewind-failed");
    assert.equal(displayStore.draftOf("chat-1"), "edit me\ntyped");
  });
});
