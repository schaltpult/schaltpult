// 4F: files, captured-body, attachment and paste refusals raise the same
// catalog message from the same producer event. Pure: a recording sink, no DOM.

import assert from "node:assert/strict";
import { MAX_MESSAGE_KEY_LENGTH } from "../src/messages/model.js";
import { messageText } from "../src/messages/catalog.js";
import { parseMessageDismiss } from "../src/messages/messageIntents.js";
import { composeMessage } from "../src/messages/compose.js";
import type { StatusSink } from "../src/messages/deliveryMessages.js";
import type { MessageCode, MessageScope, UserMessage } from "../src/messages/model.js";
import {
  attachmentCapKey,
  attachmentNotAddedKey,
  attachmentRefusedKey,
  attachmentUnknownKey,
  capturedCopyFailedKey,
  capturedRefusedKey,
  clearIngressNotices,
  filesRefusedFailure,
  filesRefusedKey,
  raiseAttachmentCap,
  raiseAttachmentNotAdded,
  raiseAttachmentRefused,
  raiseAttachmentUnknown,
  raiseAttachmentUploadCap,
  raiseCapturedCopyOutcome,
  raiseCapturedRefused,
  raiseSubmissionAttachmentRefusal,
  submissionRefusalCode,
  submissionRefusalKey,
} from "../src/messages/refusalMessages.js";

type Sink = ReturnType<typeof recordingSink>;

function recordingSink() {
  const raised: UserMessage[] = [];
  const cleared: string[] = [];
  const sink: Pick<StatusSink, "raise" | "clear"> = {
    raise: (code: MessageCode, scope: MessageScope, params?: unknown, opts?: { key?: string }) => {
      const message = composeMessage(code, scope, params as never, opts as never, 1_000);
      raised.push(message);
      return message;
    },
    clear: (key: string) => {
      cleared.push(key);
      return true;
    },
  };
  return { sink, raised, cleared };
}

describe("refusal messages (4F)", () => {
  describe("files drawer", () => {
    it("builds one project-scoped entry per request and path, carrying the drawer sentence", () => {
      const failure = filesRefusedFailure("tab-1", "p1", "read", "gone.txt", "missing");
      assert.equal(failure.code, "files.refused");
      assert.deepEqual(failure.scope, { kind: "project", projectId: "p1" });
      assert.equal(failure.key, "files-refused:tab-1:read:gone.txt");
      assert.deepEqual(failure.params, { reason: "missing", request: "read", path: "gone.txt" });
      assert.equal(
        messageText("files.refused", { reason: "missing", request: "read", path: "gone.txt" }),
        "File not found. gone.txt is no longer in this project.",
      );
    });

    it("keeps the key within the client bound for a very long path and distinct per path", () => {
      const long = `${"d/".repeat(500)}a.txt`;
      const other = `${"d/".repeat(500)}b.txt`;
      const key = filesRefusedKey("0123456789abcdef", "read", long);
      assert.ok(key.length <= MAX_MESSAGE_KEY_LENGTH, `key is ${key.length} long`);
      assert.notEqual(key, filesRefusedKey("0123456789abcdef", "read", other));
      assert.equal(key, filesRefusedKey("0123456789abcdef", "read", long), "stable");
    });

    it("keeps a nested folder and a stored-location refusal distinct", () => {
      assert.equal(filesRefusedKey("t", "list", "src"), "files-refused:t:list:src");
      assert.equal(filesRefusedKey("t", "read", undefined), "files-refused:t:read:");
      assert.equal(
        messageText("files.refused", { reason: "outside-project", request: "read" }),
        "Outside project. This location is outside the selected project and cannot be opened.",
      );
    });
  });

  describe("captured bodies", () => {
    it("a diff refusal is one chat entry with the fixed sentence", () => {
      const { sink, raised } = recordingSink();
      raiseCapturedRefused(sink, {
        chatId: "c1",
        toolCallId: "call_1",
        side: { kind: "diff", diffIndex: 0 },
        reason: "stale",
        targetTabId: "tab-1",
      });
      assert.deepEqual(raised.map((m) => [m.code, m.text]), [
        ["captured.refused", "Captured diff unavailable. Try Review diff again."],
      ]);
      assert.equal(raised[0]!.key, "captured-refused:c1:call_1:diff:0:tab:tab-1", "the acting tab owns its key");
      assert.deepEqual(raised[0]!.scope, { kind: "chat", chatId: "c1" });
    });

    it("a raw refusal and a failed copy outcome share the fixed Copy failed sentence", () => {
      const { sink, raised } = recordingSink();
      raiseCapturedRefused(sink, {
        chatId: "c1",
        childId: "k1",
        toolCallId: "call_1",
        side: { kind: "raw", field: "input" },
        reason: "unavailable",
      });
      raiseCapturedCopyOutcome(sink, { chatId: "c1", childId: "k1", toolCallId: "call_1", field: "input", outcome: "missing" });
      assert.deepEqual(raised.map((m) => m.text), ["Copy failed.", "Copy failed."]);
      assert.equal(raised[0]!.key, capturedCopyFailedKey("c1", "call_1", "input"));
      assert.deepEqual(raised[0]!.scope, { kind: "chat", chatId: "c1", childId: "k1" });
    });

    it("a copied outcome raises nothing", () => {
      const { sink, raised } = recordingSink();
      raiseCapturedCopyOutcome(sink, { chatId: "c1", toolCallId: "call_1", field: "output", outcome: "copied" });
      assert.deepEqual(raised, []);
    });

    it("bounds long or non-printable tool ids so the message stays dismissible", () => {
      const long = "call_" + "a".repeat(500) + "|fc_x";
      const chat = "0193a0f2-7c1e-7000-8000-000000000001";
      const tab = "0193a0f2-7c1e-7000-8000-000000000002";
      for (const key of [
        capturedRefusedKey(chat, long, { kind: "diff", diffIndex: 0 }, tab),
        capturedRefusedKey(chat, "call_" + "a".repeat(90) + "|fc_x", { kind: "diff", diffIndex: 0 }, tab),
        capturedCopyFailedKey(chat, long, "input", tab),
        capturedRefusedKey("c1", "call\n\t\u007f1", { kind: "diff", diffIndex: 0 }),
      ]) {
        assert.ok(key.length <= MAX_MESSAGE_KEY_LENGTH, `key is ${key.length} long: ${key}`);
        assert.equal(parseMessageDismiss({ key }).ok, true, `dismiss accepts ${JSON.stringify(key)}`);
      }
      assert.equal(capturedRefusedKey("c1", "call_1", { kind: "diff", diffIndex: 0 }), "captured-refused:c1:call_1:diff:0");
      assert.equal(capturedCopyFailedKey("c1", "call_1", "input"), "captured-copy-failed:c1:call_1:input");
      assert.notEqual(
        capturedCopyFailedKey("c1", long, "input"),
        capturedCopyFailedKey("c1", `${long}x`, "input"),
        "long ids stay distinct",
      );
      assert.equal(capturedCopyFailedKey("c1", long, "input"), capturedCopyFailedKey("c1", long, "input"), "stable");
    });

    it("bounds an attachment id and an option field id in their keys", () => {
      const long = "x".repeat(500);
      const chat = "0193a0f2-7c1e-7000-8000-000000000001";
      const tab = "0193a0f2-7c1e-7000-8000-000000000002";
      const attachmentKey = attachmentRefusedKey(chat, long, tab);
      assert.ok(attachmentKey.length <= MAX_MESSAGE_KEY_LENGTH);
      assert.equal(parseMessageDismiss({ key: attachmentKey }).ok, true);
      const optionKey = composeMessage(
        "option.rejected",
        { kind: "field", chatId: "c1", field: `option:${long}` },
        { optionName: "Mode", reason: "no" },
        undefined,
        1,
      ).key;
      assert.ok(optionKey.length <= MAX_MESSAGE_KEY_LENGTH);
      assert.equal(parseMessageDismiss({ key: optionKey }).ok, true);
    });

    it("keys every diff side of one call separately", () => {
      assert.notEqual(
        capturedRefusedKey("c1", "call_1", { kind: "diff", diffIndex: 0 }),
        capturedRefusedKey("c1", "call_1", { kind: "diff", diffIndex: 1 }),
      );
      assert.notEqual(
        capturedCopyFailedKey("c1", "call_1", "input"),
        capturedCopyFailedKey("c1", "call_1", "output"),
      );
    });
  });

  describe("attachment refusals", () => {
    it("uri-only marks the composer; named handles mark their chip", () => {
      const { sink, raised } = recordingSink();
      raiseAttachmentRefused(sink, { chatId: "c1", reason: "uri-only" });
      raiseAttachmentRefused(sink, { chatId: "c1", reason: "old-runtime", ids: ["a1"] });
      assert.equal(raised[0]!.code, "attachment.uri-only");
      assert.deepEqual(raised[0]!.scope, { kind: "field", chatId: "c1", field: "composer" });
      assert.equal(raised[0]!.key, attachmentRefusedKey("c1"));
      assert.equal(raised[1]!.code, "attachment.restart-unavailable");
      assert.deepEqual(raised[1]!.scope, { kind: "field", chatId: "c1", field: "attachment:a1" });
      assert.equal(raised[1]!.key, attachmentRefusedKey("c1", "a1"));
    });
  });

  describe("upload ingress", () => {
    it("wraps a picker rejection and accumulates by index", () => {
      const { sink, raised } = recordingSink();
      raiseAttachmentNotAdded(sink, { chatId: "c1", kind: "file", reason: "not audio", nth: 0 });
      raiseAttachmentNotAdded(sink, { chatId: "c1", kind: "file", reason: "too large", nth: 1 });
      assert.deepEqual(raised.map((m) => m.text), [
        "File not attached: not audio",
        "File not attached: too large",
      ]);
      assert.notEqual(raised[0]!.key, raised[1]!.key);
      assert.equal(raised[0]!.key, attachmentNotAddedKey("c1", "file", 0));
    });

    it("one paste slot: the same key for every paste rejection", () => {
      const { sink, raised } = recordingSink();
      raiseAttachmentNotAdded(sink, { chatId: "c1", kind: "image", reason: "one" });
      raiseAttachmentNotAdded(sink, { chatId: "c1", kind: "image", reason: "two" });
      assert.equal(raised[0]!.key, attachmentNotAddedKey("c1", "image"));
      assert.equal(raised[1]!.key, raised[0]!.key);
    });

    it("the upload cap names the ingress and the kind", () => {
      const { sink, raised } = recordingSink();
      raiseAttachmentUploadCap(sink, { chatId: "c1", kind: "file", via: "file" });
      raiseAttachmentUploadCap(sink, { chatId: "c1", kind: "image", via: "pasted-image" });
      assert.deepEqual(raised.map((m) => m.text), [
        "File not attached: Only 20 attachments per chat — the file was not added.",
        "Image not attached: Only 20 attachments per chat — the pasted image was not added.",
      ]);
      assert.equal(raised[0]!.key, attachmentNotAddedKey("c1", "file"));
    });

    it("the native picker's truncation and skipped ids have their own sentences", () => {
      const { sink, raised } = recordingSink();
      raiseAttachmentCap(sink, { chatId: "c1", dropped: 2 });
      raiseAttachmentUnknown(sink, { chatId: "c1", count: 1 });
      assert.deepEqual(raised.map((m) => m.text), [
        "Only 20 attachments per chat — 2 files were not added.",
        "One attachment could not be found and was not sent.",
      ]);
      assert.equal(raised[0]!.key, attachmentCapKey("c1"));
      assert.equal(raised[1]!.key, attachmentUnknownKey("c1"));
    });

    it("an accepted upload retires the keys it raised", () => {
      const { sink, cleared } = recordingSink();
      clearIngressNotices(sink, [attachmentNotAddedKey("c1", "file", 0), attachmentNotAddedKey("c1", "image")]);
      assert.deepEqual(cleared, ["attachment-not-added:c1:file:0", "attachment-not-added:c1:image"]);
    });
  });

  describe("whole-send refusals", () => {
    it("maps only the three attachment reasons and marks the composer", () => {
      assert.equal(submissionRefusalCode("attachment-unrepresentable"), "send.whole-refusal");
      assert.equal(submissionRefusalCode("attachment-unavailable"), "send.whole-refusal");
      assert.equal(submissionRefusalCode("attachment-old-runtime"), "send.restart-unavailable");
      assert.equal(submissionRefusalCode("prompt-too-large"), undefined);

      const { sink, raised } = recordingSink();
      raiseSubmissionAttachmentRefusal(sink, { chatId: "c1", reason: "attachment-unrepresentable" });
      assert.equal(raised[0]!.code, "send.whole-refusal");
      assert.deepEqual(raised[0]!.scope, { kind: "field", chatId: "c1", field: "composer" });
      assert.equal(raised[0]!.key, submissionRefusalKey("c1"));
      assert.equal(raised[0]!.text, messageText("send.whole-refusal"));
    });

    it("keys a tab-targeted refusal per tab so a second tab cannot replace or clear it", () => {
      assert.notEqual(submissionRefusalKey("c1", "tabA"), submissionRefusalKey("c1", "tabB"));
      assert.equal(submissionRefusalKey("c1"), "submission-refusal:c1", "no tab: the single-view key is unchanged");
      assert.notEqual(attachmentRefusedKey("c1", undefined, "tabA"), attachmentRefusedKey("c1", undefined, "tabB"));
      assert.notEqual(attachmentNotAddedKey("c1", "file", 0, "tabA"), attachmentNotAddedKey("c1", "file", 0, "tabB"));
      assert.notEqual(
        capturedCopyFailedKey("c1", "call_1", "input", "tabA"),
        capturedCopyFailedKey("c1", "call_1", "input", "tabB"),
      );
      const { sink, raised } = recordingSink();
      raiseSubmissionAttachmentRefusal(sink, { chatId: "c1", reason: "attachment-unavailable", targetTabId: "tabA" });
      assert.equal(raised[0]!.key, submissionRefusalKey("c1", "tabA"));
    });

    it("raises nothing for a generic refusal (the delivery sentence speaks)", () => {
      const { sink, raised } = recordingSink();
      raiseSubmissionAttachmentRefusal(sink, { chatId: "c1", reason: "unknown-chat" });
      assert.deepEqual(raised, []);
    });
  });
});
