// 05-02 Task 1: auto-approve state machine (D-05/D-06/D-07) — global
// schaltpult.autoApprovePermissions=allowAll plus a per-chat, chat-lifetime-only
// toggle. Auto-approval happens at request-registration time, so the request
// being answered when the toggle is enabled is never auto-answered.

import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPermissionRules, type PermissionRules } from "../src/chat/permissionRules.js";
import { noopLog } from "../src/util/log.js";
import type { PermissionOption } from "@agentclientprotocol/sdk/unstable";
import {
  flushTwice,
  loadHostPanel,
  startChat,
  requestClose,
  permitOnPrompt,
} from "./support/panelHostHarness.js";
import type { DurableAutoApproveSetting } from "../src/subagents/interactions.js";
import { waitFor } from "./support/waitFor.js";

type Card = {
  kind?: string;
  interactionId?: string;
  autoApprove?: boolean;
  settled?: {
    interactionId: string;
    chosenOptionId: string;
    autoPicked: boolean;
    outcome?: "answered" | "cancelled";
    autoApprovalSource?: "setting-global" | "setting-project" | "chat" | "rule";
  }[];
};

function lastInteractions(h: ReturnType<typeof loadHostPanel>): Card & { interactions?: Card[] } {
  const posts = h.posts.filter((p) => p.t === "interactions");
  return (posts[posts.length - 1] as (Card & { interactions?: Card[] }) | undefined) ?? {};
}

function pending(h: ReturnType<typeof loadHostPanel>): Card[] {
  return (lastInteractions(h).interactions ?? []) as Card[];
}

const MIXED: PermissionOption[] = [
  { optionId: "deny", name: "Deny", kind: "reject_once" },
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "always", name: "Always allow", kind: "allow_always" },
];

describe("auto-approve", () => {
  it("allowAll auto-settles a new request with allow_once and keeps an audit record (D-05/D-07)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 1, "auto-approval");
      assert.deepStrictEqual(script.answers[0], { outcome: { outcome: "selected", optionId: "allow" } },
        "the one-time grant is picked");
      await waitFor(() => pending(h).length === 0, "pending card cleared");
      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled.length, 1, "audit record retained");
      assert.equal(settled[0]!.autoPicked, true, "autoPicked flag set");
      assert.equal(settled[0]!.chosenOptionId, "allow");
      await flushTwice();
      assert.strictEqual(script.answers.length, 1, "answered exactly once");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("allowAll prefers allow_once over an earlier allow_always, and falls back to allow_always", async () => {
    for (const [options, expected] of [
      [[MIXED[2]!, MIXED[1]!], "allow"],
      [[MIXED[0]!, MIXED[2]!], "always"],
    ] as const) {
      const script = permitOnPrompt([...options]);
      const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
        autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
      });
      try {
        const chatId = await startChat(h);
        await h.receive({ command: "chat/send", chatId, text: "hi" });
        await waitFor(() => script.answers.length === 1, "auto-approval");
        assert.deepStrictEqual(script.answers[0], { outcome: { outcome: "selected", optionId: expected } });
      } finally {
        await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      }
    }
  });

  it("saves the rule the card offers and applies it to the next request, unless a problem stops it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "panel-rule-"));
    let document: unknown;
    let full = true;
    const stored = createPermissionRules({ load: () => document, save: async next => { if (full) throw new Error("disk full"); document = next; } }, noopLog);
    // The fixture's workspace directory does not exist, and a rule needs a real one.
    const rules: PermissionRules = { ...stored, forChat: (project, agent) => {
      const chat = stored.forChat(project, agent);
      return { ...chat, draft: (definition, request) => chat.draft(definition, { ...request, directory: cwd }) };
    } };
    const raw = () => ({ toolCall: { kind: "execute", rawInput: { command: "make", cwd } } });
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, { permissionRules: { rules, raw } });
    try {
      const chatId = await startChat(h);
      const answer = async (n: number): Promise<void> => {
        await h.receive({ command: "chat/send", chatId, text: "hi" });
        await waitFor(() => pending(h).length === 1, "the card");
        const [card] = pending(h) as { interactionId: string; rule?: { optionId: string; lines: string[] } }[];
        assert.equal(card!.rule?.optionId, "allow");
        assert.ok(card!.rule!.lines.includes("Command: make"));
        // The rule goes with its own answer only.
        await h.receive({ command: "chat/permission-answer", chatId, interactionId: card!.interactionId, optionId: "always", remember: true });
        assert.equal(script.answers.length, n - 1);
        await h.receive({ command: "chat/permission-answer", chatId, interactionId: card!.interactionId, optionId: "allow", remember: true });
        await waitFor(() => script.answers.length === n && pending(h).length === 0, "the answer");
        await flushTwice();
      };
      await answer(1);
      assert.ok(JSON.stringify(h.posts).includes("the rule was not saved. The permission rules could not be saved: disk full"));
      full = false;
      await answer(2);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 3, "the rule's answer");
      assert.deepStrictEqual(script.answers[2], { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(lastInteractions(h).settled?.at(-1)?.autoApprovalSource, "rule");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("an auto-approved request never publishes the waiting turn state (36-WR-05)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      const chatId = await startChat(h);
      const before = h.posts.length;
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 1, "auto-approval");
      await waitFor(() => pending(h).length === 0, "pending card cleared");
      await flushTwice();
      const phases = h.posts
        .slice(before)
        .filter((p) => p.t === "turn")
        .map((p) => p.phase as string);
      assert.equal(phases.includes("waiting"), false, "never claims a question that was already answered");
      assert.equal(phases.includes("running"), true, "the turn still reports running");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("per-chat toggle applies from the NEXT request onward; the currently-pending request stays pending (D-05)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "one" });
      await waitFor(() => pending(h).length === 1, "first card pending");
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: true });
      await flushTwice();
      assert.strictEqual(script.answers.length, 0, "the pending request is NOT auto-answered");
      assert.equal(pending(h).length, 1, "card stays pending");

      await h.receive({ command: "chat/permission-answer", chatId, interactionId: pending(h)[0]!.interactionId!, optionId: "deny" });
      await waitFor(() => script.answers.length === 1, "explicit answer");
      await waitFor(() => pending(h).length === 0, "turn settles");

      // Next request auto-approves; rapid off→on flips never touch the settled one.
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: false });
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: true });
      await h.receive({ command: "chat/send", chatId, text: "two" });
      await waitFor(() => script.answers.length === 2, "second request auto-approved");
      assert.deepStrictEqual(script.answers[1], { outcome: { outcome: "selected", optionId: "allow" } });
      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled.length, 2);
      assert.equal(settled[1]!.autoPicked, true);
      assert.equal(settled[0]!.autoPicked, false, "explicit answer recorded without the auto flag");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("the global setting is read at request time — a mid-session flip applies to the next request", async () => {
    const script = permitOnPrompt(MIXED);
    let setting: DurableAutoApproveSetting = { mode: "ask" };
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => setting,
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "one" });
      await waitFor(() => pending(h).length === 1, "ask keeps the card pending");
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: pending(h)[0]!.interactionId!, optionId: "deny" });
      await waitFor(() => script.answers.length === 1, "explicit answer");

      setting = { mode: "allowAll", layer: "global" };
      await h.receive({ command: "chat/send", chatId, text: "two" });
      await waitFor(() => script.answers.length === 2, "next request auto-approved after the flip");
      assert.deepStrictEqual(script.answers[1], { outcome: { outcome: "selected", optionId: "allow" } });
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("a project-layer Settings auto-approval names that layer (SET-03)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "project" }),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 1, "auto-approval");
      await waitFor(() => pending(h).length === 0, "pending card cleared");
      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled[0]!.autoPicked, true);
      assert.equal(settled[0]!.autoApprovalSource, "setting-project", "the project override names this project");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("a settings change after registration never settles a pending card (D-05, SET-03)", async () => {
    const script = permitOnPrompt(MIXED);
    let setting: DurableAutoApproveSetting = { mode: "ask" };
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => setting,
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "one" });
      await waitFor(() => pending(h).length === 1, "ask keeps the card pending");
      setting = { mode: "allowAll", layer: "project" };
      await flushTwice();
      assert.equal(pending(h).length, 1, "receipt-time ask still decides the pending card");
      assert.strictEqual(script.answers.length, 0, "no retroactive auto-answer");
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: pending(h)[0]!.interactionId!, optionId: "deny" });
      await waitFor(() => script.answers.length === 1, "explicit answer still settles it");
      assert.equal(lastInteractions(h).settled![0]!.autoApprovalSource, undefined, "an explicit answer claims no provenance");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("options with no allow_* kind never auto-answer — the card stays pending (visible fallback, 05-03)", async () => {
    const script = permitOnPrompt([{ optionId: "deny", name: "Deny", kind: "reject_once" }] as PermissionOption[]);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => pending(h).length === 1, "card pending");
      await flushTwice();
      assert.strictEqual(script.answers.length, 0, "no allow option — no auto-answer");
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: pending(h)[0]!.interactionId!, optionId: "deny" });
      await waitFor(() => script.answers.length === 1, "explicit answer still works");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("the toggle is chat-scoped: reset on close, never persists to another chat (T-5-04)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    try {
      const a = await startChat(h);
      await h.receive({ command: "chat/auto-approve-toggle", chatId: a, enabled: true });
      assert.equal(lastInteractions(h).autoApprove, true, "toggle state is pushed to the view");

      await requestClose(h, a); // idle → immediate close
      await waitFor(() => h.registry.all().length === 0, "chat closed");

      const b = await startChat(h);
      await h.receive({ command: "chat/send", chatId: b, text: "hi" });
      await waitFor(() => pending(h).length === 1, "new chat's card pending");
      await flushTwice();
      assert.strictEqual(script.answers.length, 0, "toggle died with the closed chat — never persisted");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("rejects auto-approve-toggle for unknown/foreign chatIds at the contract gate", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    try {
      const chatId = await startChat(h);
      const before = h.log.filter((l) => l.includes("rejected webview intent")).length;
      await h.receive({ command: "chat/auto-approve-toggle", chatId: "chat-forged", enabled: true });
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: "yes" as unknown as boolean });
      await flushTwice();
      const rejections = h.log.filter((l) => l.includes("rejected webview intent")).length - before;
      assert.strictEqual(rejections, 2, "forged chatId and non-boolean enabled both rejected");
      assert.equal(h.registry.get(chatId)!.chat.autoApprove(), false, "state unchanged");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  // --- 36-03 (UXR-02b): the automatic approval names its authority ----------

  it("a Settings-driven auto-approval records source: setting and freezes it at receipt (UXR-02b)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock), undefined, {
      autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }),
    });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 1, "auto-approval");
      await waitFor(() => pending(h).length === 0, "pending card cleared");
      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled.length, 1);
      assert.equal(settled[0]!.autoPicked, true);
      assert.equal(settled[0]!.autoApprovalSource, "setting-global", "the global setting alone names Settings (global)");
      // A later chat-toggle flip never mutates the frozen audit record.
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: true });
      await flushTwice();
      assert.equal(lastInteractions(h).settled![0]!.autoApprovalSource, "setting-global", "receipt-time source is frozen");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("a chat-toggle-only auto-approval records source: chat (UXR-02b)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: true });
      await h.receive({ command: "chat/send", chatId, text: "hi" });
      await waitFor(() => script.answers.length === 1, "auto-approval");
      await waitFor(() => pending(h).length === 0, "pending card cleared");
      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled.length, 1);
      assert.equal(settled[0]!.autoPicked, true);
      assert.equal(settled[0]!.autoApprovalSource, "chat", "only this conversation enabled it");
      // Receipt-time freeze: turning the toggle off never rewrites the audit record.
      await h.receive({ command: "chat/auto-approve-toggle", chatId, enabled: false });
      await flushTwice();
      assert.equal(lastInteractions(h).settled![0]!.autoApprovalSource, "chat", "source frozen at receipt");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("explicit and cancelled settles carry no auto-approval source (UXR-02b)", async () => {
    const script = permitOnPrompt(MIXED);
    const h = loadHostPanel((getMock) => script.overrides(getMock));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "one" });
      await waitFor(() => pending(h).length === 1, "first card pending");
      await h.receive({ command: "chat/permission-answer", chatId, interactionId: pending(h)[0]!.interactionId!, optionId: "deny" });
      await waitFor(() => script.answers.length === 1, "explicit answer");
      await waitFor(() => pending(h).length === 0, "explicit settle");

      await h.receive({ command: "chat/send", chatId, text: "two" });
      await waitFor(() => pending(h).length === 1, "second card pending");
      assert.equal(h.registry.get(chatId)!.chat.cancelInteraction(pending(h)[0]!.interactionId!), true);
      await waitFor(() => pending(h).length === 0, "cancelled settle");

      const settled = lastInteractions(h).settled ?? [];
      assert.equal(settled.length, 2);
      assert.equal(settled[0]!.autoPicked, false);
      assert.equal(settled[0]!.autoApprovalSource, undefined, "explicit answer claims no provenance");
      assert.equal(settled[1]!.outcome, "cancelled");
      assert.equal(settled[1]!.autoApprovalSource, undefined, "cancelled card claims no provenance");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });
});
