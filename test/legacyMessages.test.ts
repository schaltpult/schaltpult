// Task 2C: the client adapter that translates timeline-record rows (and, in the web app,
// form-section pointers) into UserMessages. Pure functions with an injected clock value.
// The `notice` frame is covered by test/noticeFrames.test.ts (N-8).

import assert from "node:assert/strict";
import {
  recordFromItem,
  recordKey,
  recordMessage,
} from "../src/messages/legacyMessages.js";

const T = 12_345;

describe("legacy messages (2C adapter)", () => {
  describe("timeline records", () => {
    it("a toned notice row becomes a record entry with a Jump to anchor", () => {
      const source = recordFromItem("c", undefined, { type: "notice", id: "n1", text: "prompt failed: boom", tone: "error" })!;
      const message = recordMessage(source, T);
      assert.equal(message.text, "prompt failed: boom");
      assert.equal(message.severity, "error");
      assert.equal(message.lifetime, "record");
      assert.deepEqual(message.anchor, { kind: "timeline", rowId: "n1" });
      assert.deepEqual(message.scope, { kind: "chat", chatId: "c" });
      assert.equal(message.key, recordKey({ chatId: "c", rowId: "n1" }));
      const warning = recordFromItem("c", undefined, { type: "notice", id: "n2", text: "w", tone: "warning" })!;
      assert.equal(recordMessage(warning, T).severity, "warning");
    });

    it("a child row scopes the entry to the child and keys it apart from the root row", () => {
      const source = recordFromItem("c", "k", { type: "notice", id: "n1", text: "t", tone: "error" })!;
      assert.deepEqual(recordMessage(source, T).scope, { kind: "chat", chatId: "c", childId: "k" });
      assert.notEqual(recordKey(source), recordKey({ chatId: "c", rowId: "n1" }));
    });

    it("a crash row earns no entry here: the host raises the sticky recovery message", () => {
      assert.equal(recordFromItem("c", undefined, { type: "crash", id: "x1", text: "stderr tail" }), undefined);
    });

    it("a row the host raised the message for (raised) earns no entry here", () => {
      assert.equal(recordFromItem("c", undefined, { type: "notice", id: "n1", text: "t", tone: "error", raised: true }), undefined);
      assert.ok(recordFromItem("c", undefined, { type: "notice", id: "n1", text: "t", tone: "error", raised: false }));
    });

    it("rows without a tone, without an id, or of other types earn no entry", () => {
      assert.equal(recordFromItem("c", undefined, { type: "notice", id: "n", text: "plain" }), undefined);
      assert.equal(recordFromItem("c", undefined, { type: "notice", text: "t", tone: "error" }), undefined);
      assert.equal(recordFromItem("c", undefined, { type: "notice", id: "", text: "t", tone: "error" }), undefined);
      assert.equal(recordFromItem("c", undefined, { type: "assistant", id: "a", text: "t", tone: "error" }), undefined);
      assert.equal(recordFromItem("c", undefined, { type: "notice", id: "n", text: "t", tone: "info" }), undefined);
    });
  });
});
