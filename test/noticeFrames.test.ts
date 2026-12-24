// N-8: the `notice` frame is typed by catalog code. The host builds it from the catalog
// (`noticeFrame`); the browser turns it into one bar entry (`noticeMessage`) whose severity,
// lifetime and dismissal come from the code's catalog entry, never from its text.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { messageText } from "../src/messages/catalog.js";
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

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith(".ts") ? [full] : [];
  });
}

describe("notice codes (N-8 catalog)", () => {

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
