// N-8: the `notice` frame is typed by catalog code. The host builds it from the catalog
// (`noticeFrame`); the browser turns it into one bar entry (`noticeMessage`) whose severity,
// lifetime and dismissal come from the code's catalog entry, never from its text.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { CATALOG, messageText } from "../src/messages/catalog.js";
import type { CatalogParams } from "../src/messages/catalog.js";
import type { MessageCode } from "../src/messages/model.js";
import { NOTICE_KEY, noticeFrame, noticeMessage } from "../src/messages/noticeFrames.js";

const T = 12_345;

describe("notice frames (N-8)", () => {
  describe("the bar entry of a notice", () => {
    it("is a transient info entry under one stable key, stamped from the injected clock", () => {
      const message = noticeMessage(noticeFrame("chat.previous-not-live"), T);
      assert.equal(message.key, NOTICE_KEY);
      assert.equal(message.code, "chat.previous-not-live");
      assert.equal(message.severity, "info");
      assert.equal(message.lifetime, "transient");
      assert.deepEqual(message.scope, { kind: "app" });
      assert.equal(message.text, "The previous conversation is no longer live on this server.");
      assert.equal(message.createdAt, T);
      assert.equal(message.dismissible, true);
      // The next notice replaces this one in place, as the host-notice card did.
      assert.equal(noticeMessage(noticeFrame("overview.none-need-input"), T + 1).key, message.key);
    });

    it("takes its severity from the code: a success code is success, the same text under an info code is not", () => {
      const text = messageText("duplicate.opened");
      assert.equal(noticeMessage(noticeFrame("duplicate.opened"), T).severity, "success");
      assert.equal(noticeMessage({ t: "notice", code: "overview.announcement", text }, T).severity, "info");
    });

    it("scopes a chat-addressed notice to its chat and child", () => {
      const frame = { t: "notice" as const, code: "overview.announcement" as const, text: "x" };
      assert.deepEqual(noticeMessage({ ...frame, chatId: "c", childId: "k" }, T).scope, { kind: "chat", chatId: "c", childId: "k" });
      assert.deepEqual(noticeMessage({ ...frame, chatId: "c" }, T).scope, { kind: "chat", chatId: "c" });
    });
  });

  describe("the frame a host builds", () => {
    it("carries the code and the catalog sentence, and leaves absent address fields off", () => {
      assert.deepEqual(noticeFrame("launch.failed", { reason: "boom" }), {
        t: "notice",
        code: "launch.failed",
        text: "Launch failed (boom)",
      });
      assert.deepEqual(noticeFrame("child.stale-action", undefined, { chatId: "c", childId: "k", tone: "warning" }), {
        t: "notice",
        code: "child.stale-action",
        text: messageText("child.stale-action"),
        chatId: "c",
        childId: "k",
        tone: "warning",
      });
    });
  });
});

/** Every sentence a `notice` frame carried before it had a code, with the code that now owns it. */
const NOTICE_SENTENCES: { [C in MessageCode]?: { params: CatalogParams[C]; text: string } } = {
  "launch.failed": { params: { reason: "spawn ENOENT" }, text: "Launch failed (spawn ENOENT)" },
  "launch.already-starting": { params: { agent: "Claude" }, text: "Claude is already starting in this project." },
  "consent.identity-changed": {
    params: undefined,
    text: "The agent definition changed since the consent card was shown — consent again to launch the updated command.",
  },
  "consent.not-saved": {
    params: { reason: "disk full" },
    text: "Consent could not be saved (disk full) — the launch was refused. Retry after fixing the state directory.",
  },
  "chat.previous-not-live": { params: undefined, text: "The previous conversation is no longer live on this server." },
  "overview.none-need-input": { params: undefined, text: "No conversation needs input." },
  "agents.session-stale": { params: undefined, text: "That session is no longer shown here." },
  "agents.open-unknown-agent": { params: undefined, text: "That agent is no longer configured." },
  "agents.open-gone": {
    params: undefined,
    text: "This session no longer exists on the agent side. It was removed from local history.",
  },
  "restore.previous-unavailable": { params: undefined, text: "The previous conversation could not be restored." },
  "project.refused": { params: { reason: "open request failed" }, text: "Refused: open request failed" },
  "recovery.restart-stale": { params: undefined, text: "That restart confirmation is no longer valid. Nothing was restarted." },
  "recovery.new-session-stale": { params: undefined, text: "That new-session confirmation is no longer valid. Nothing was created." },
  "recovery.new-session-failed": {
    params: { reason: "boom" },
    text: "Could not start a new session: boom. Your unsent message is still in this chat.",
  },
  "session.fork-failed": { params: { reason: "boom" }, text: "Could not fork this chat: boom." },
  "session.rewind-failed": { params: { reason: "boom" }, text: "Could not go back to this message: boom." },
  "auth.signed-out": { params: undefined, text: "Signed out of the agent." },
  "auth.sign-out-failed": { params: { reason: "boom" }, text: "Could not sign out: boom." },
  "section.delivery": { params: undefined, text: "Delivery" },
  "section.rejected-work": { params: undefined, text: "Not sent" },
  "section.failed-work": { params: undefined, text: "Failed to send" },
};

/** Pass-through codes: the sentence is an error message or a timeline row, so it is the param. */
const PASS_THROUGH: { code: MessageCode; param: "text" | "reason" }[] = [
  { code: "overview.announcement", param: "text" },
  { code: "boundary.failure", param: "text" },
  { code: "timeline.record", param: "text" },
  { code: "recovery.reconnect-failed", param: "reason" },
  { code: "recovery.restart-failed", param: "reason" },
  { code: "recovery.retry-failed", param: "reason" },
  { code: "recovery.restart-refused", param: "reason" },
];

/** Codes whose frame, without a chat, is one transient info bar entry. */
const BAR_NOTICE_CODES: MessageCode[] = [
  "launch.failed",
  "launch.already-starting",
  "consent.identity-changed",
  "consent.not-saved",
  "chat.previous-not-live",
  "overview.none-need-input",
  "overview.announcement",
  "agents.session-stale",
  "agents.open-unknown-agent",
  "agents.open-gone",
  "boundary.failure",
  "restore.previous-unavailable",
];

/** Codes whose frame, with a chat and a tone, is one timeline row (the record follows its tone). */
const ROW_NOTICE_CODES: { code: MessageCode; tone: "error" | "warning" }[] = [
  { code: "recovery.reconnect-failed", tone: "error" },
  { code: "recovery.restart-failed", tone: "error" },
  { code: "recovery.retry-failed", tone: "error" },
  { code: "recovery.restart-refused", tone: "error" },
  { code: "recovery.new-session-failed", tone: "error" },
  { code: "session.fork-failed", tone: "error" },
  { code: "session.rewind-failed", tone: "error" },
  { code: "auth.sign-out-failed", tone: "error" },
  { code: "recovery.restart-stale", tone: "warning" },
  { code: "recovery.new-session-stale", tone: "warning" },
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("notice codes (N-8 catalog)", () => {
  it("every sentence a notice carried before it had a code is unchanged", () => {
    for (const [code, expected] of Object.entries(NOTICE_SENTENCES) as [MessageCode, { params: unknown; text: string }][]) {
      assert.equal((messageText as (c: MessageCode, p?: unknown) => string)(code, expected.params), expected.text, code);
    }
  });

  it("a pass-through code shows exactly its param", () => {
    for (const { code, param } of PASS_THROUGH) {
      const text = `a sentence for ${code}`;
      assert.equal((messageText as (c: MessageCode, p?: unknown) => string)(code, { [param]: text }), text, code);
    }
  });

  it("a bar notice code is transient, dismissible, and info (no notice text is a success sentence)", () => {
    for (const code of BAR_NOTICE_CODES) {
      const entry = CATALOG[code];
      assert.equal(entry.lifetime, "transient", code);
      assert.equal(entry.dismissible, true, code);
      assert.equal(entry.severity, "info", code);
      assert.notEqual(entry.needsAction, true, code);
    }
  });

  it("a row notice code is a record whose severity is the tone its producers send", () => {
    for (const { code, tone } of ROW_NOTICE_CODES) {
      assert.equal(CATALOG[code].lifetime, "record", code);
      assert.equal(CATALOG[code].severity, tone, code);
    }
  });

  it("a refused project open is one error entry, and the form-section pointers are quiet sticky info", () => {
    assert.equal(CATALOG["project.refused"].severity, "error");
    assert.equal(CATALOG["project.refused"].lifetime, "transient");
    for (const code of ["section.delivery", "section.rejected-work", "section.failed-work"] as const) {
      assert.deepEqual(
        { severity: CATALOG[code].severity, lifetime: CATALOG[code].lifetime, dismissible: CATALOG[code].dismissible },
        { severity: "info", lifetime: "sticky", dismissible: false },
        code,
      );
    }
  });

  it("the same sentence under two severities has two codes", () => {
    assert.equal(messageText("agents.open-gone"), messageText("session.gone-open"));
    assert.notEqual(CATALOG["agents.open-gone"].severity, CATALOG["session.gone-open"].severity);
  });

  it("no legacy pass-through code or success-text guess is left in the source", () => {
    const root = path.resolve(__dirname, "..", "..");
    const offenders: string[] = [];
    for (const file of sourceFiles(path.join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      if (/["']legacy\.(notice|record|field|card)["']/.test(text) || text.includes("SUCCESS_TEXTS")) offenders.push(path.relative(root, file));
    }
    assert.deepEqual(offenders, []);
  });

  it("no producer writes a notice frame with its own sentence: every frame is built by noticeFrame", () => {
    const root = path.resolve(__dirname, "..", "..");
    const offenders: string[] = [];
    for (const file of sourceFiles(path.join(root, "src"))) {
      if (file.endsWith(path.join("messages", "noticeFrames.ts"))) continue;
      if (/\bt:\s*["']notice["']/.test(readFileSync(file, "utf8"))) offenders.push(path.relative(root, file));
    }
    // The wire type declares the frame; every other file builds it through noticeFrame.
    assert.deepEqual(offenders, [path.join("src", "wire", "protocol.ts")]);
  });
});
