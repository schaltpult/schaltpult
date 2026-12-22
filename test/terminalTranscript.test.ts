// V6 P: the pure display-terminal transcript. Bytes are decoded per chunk
// through a streaming UTF-8 decoder, ANSI/VT sequences keep parser state
// across chunks, a lone CR rewrites the partial line, snapshots replace the
// whole state, and the text is bounded with the tail kept.

import assert from "node:assert/strict";
import { createTerminalTranscript, decodeBase64, TERMINAL_TEXT_CAP } from "../src/timeline/terminalTranscript.js";
import { createRecordingLog, type RecordingLog } from "./support/recordingLog.js";

const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
const b64Bytes = (bytes: readonly number[]): string => Buffer.from(bytes).toString("base64");

function transcript(recorded: RecordingLog = createRecordingLog()) {
  return createTerminalTranscript(recorded.log);
}

describe("terminal transcript (V6)", () => {
  it("decodes a UTF-8 code point split across two independently encoded chunks", () => {
    const t = transcript();
    const bytes = Buffer.from("a🎉b", "utf8");
    t.appendBase64(Buffer.from(bytes.subarray(0, 3)).toString("base64"));
    assert.equal(t.text(), "a");
    t.appendBase64(Buffer.from(bytes.subarray(3)).toString("base64"));
    assert.equal(t.text(), "a🎉b");
  });

  it("turns invalid UTF-8 bytes into U+FFFD", () => {
    const t = transcript();
    t.appendBase64(b64Bytes([0x61, 0xff, 0x62]));
    assert.equal(t.text(), "a\uFFFDb");
  });

  it("keeps ANSI/VT state across chunk boundaries", () => {
    const t = transcript();
    t.appendBase64(b64("before \u001b[3"));
    t.appendBase64(b64("1mred\u001b[0m after"));
    assert.equal(t.text(), "before red after");
  });

  it("strips OSC titles (BEL and ST terminated) and DCS payloads", () => {
    const t = transcript();
    t.appendBase64(b64("\u001b]0;a title\u0007one\n"));
    t.appendBase64(b64("\u001b]2;another\u001b\\two\n"));
    t.appendBase64(b64("\u001bP1;2;3qpayload\u001b\\three"));
    assert.equal(t.text(), "one\ntwo\nthree");
  });

  it("CRLF becomes LF and a lone CR rewrites the progress line", () => {
    const t = transcript();
    t.appendBase64(b64("line one\r\nprogress 10%\rprogress 99%\rdone\r\n"));
    assert.equal(t.text(), "line one\ndone\n", "the partial progress line never piles up");
  });

  it("a CR alone, repeated or followed by a colour code never erases the line", () => {
    for (const [input, expected] of [
      ["foo\r\r\nbar", "foo\nbar"],
      ["foo\r\u001b[0m\nbar", "foo\nbar"],
      ["50%\r\u001b[32m99%\n", "99%\n"],
      ["50%\r\u001b[K\ndone", "\ndone"],
    ] as const) {
      const t = transcript();
      t.appendBase64(b64(input));
      assert.equal(t.text(), expected, JSON.stringify(input));
    }
  });

  it("decides a trailing lone CR with the next chunk's first character", () => {
    const t = transcript();
    t.appendBase64(b64("stale\r"));
    t.appendBase64(b64("fresh\n"));
    assert.equal(t.text(), "fresh\n");
    t.appendBase64(b64("keep\r"));
    t.appendBase64(b64("\nnext"));
    assert.equal(t.text(), "fresh\nkeep\nnext");
  });

  it("a snapshot replaces held bytes and resets decoder and stripper state", () => {
    const t = transcript();
    t.appendBase64(b64("old output\n\u001b[31mred"));
    t.replaceBase64(b64("new snapshot\n"));
    assert.equal(t.text(), "new snapshot\n");
    // The truncated escape from before must not eat the replacement's text.
    t.appendBase64(b64("plain"));
    assert.equal(t.text(), "new snapshot\nplain");
  });

  it("ignores an invalid snapshot and keeps the held bytes", () => {
    const recorded = createRecordingLog();
    const t = transcript(recorded);
    t.appendBase64(b64("kept"));
    t.replaceBase64("***");
    assert.equal(t.text(), "kept");
    assert.equal(recorded.entries.length, 1);
    assert.equal(recorded.entries[0]!.level, "warn");
    assert.match(recorded.entries[0]!.line, /invalid base64 snapshot/);
  });

  it("a snapshot that ends mid-codepoint keeps the decoder for the next chunk", () => {
    const t = transcript();
    const bytes = Buffer.from("x🎉", "utf8");
    t.replaceBase64(Buffer.from(bytes.subarray(0, 3)).toString("base64"));
    t.appendBase64(Buffer.from(bytes.subarray(3)).toString("base64"));
    assert.equal(t.text(), "x🎉");
  });

  it("caps the transcript, keeps the tail and marks the truncation", () => {
    const t = transcript();
    t.appendBase64(b64("start"));
    t.appendBase64(b64("a".repeat(TERMINAL_TEXT_CAP)));
    t.appendBase64(b64("tail"));
    const text = t.text();
    assert.equal(text.length, TERMINAL_TEXT_CAP);
    assert.ok(text.endsWith("tail"));
    assert.equal(t.truncated(), true);
  });

  it("drops an invalid base64 chunk and keeps the bytes already held", () => {
    const recorded = createRecordingLog();
    const t = transcript(recorded);
    t.appendBase64(b64("kept"));
    t.appendBase64("not base64!");
    t.appendBase64("QUJD"); // "ABC", valid
    assert.equal(t.text(), "keptABC");
    assert.equal(recorded.entries.length, 1);
    assert.equal(recorded.entries[0]!.level, "warn");
    assert.match(recorded.entries[0]!.line, /invalid base64/);
  });

  it("holds the terminal exit status until it is cleared", () => {
    const t = transcript();
    assert.equal(t.exitStatus(), undefined);
    t.setExitStatus({ exitCode: 0, signal: null });
    assert.deepEqual(t.exitStatus(), { exitCode: 0, signal: null });
    t.setExitStatus({ exitCode: null, signal: "SIGTERM" });
    assert.deepEqual(t.exitStatus(), { exitCode: null, signal: "SIGTERM" });
    t.setExitStatus(undefined);
    assert.equal(t.exitStatus(), undefined);
  });

  it("rejects non-canonical base64 without decoding partial input", () => {
    assert.equal(decodeBase64("QQ"), undefined, "unpadded");
    assert.equal(decodeBase64("Q==="), undefined, "over-padded");
    assert.equal(decodeBase64("QQ==="), undefined, "length not a multiple of four");
    assert.equal(decodeBase64("QQ=A"), undefined, "padding before the final group");
    assert.deepEqual([...decodeBase64("QUJD")!], [65, 66, 67]);
    assert.deepEqual([...decodeBase64("QQ==")!], [65]);
  });

  it("still resets the partial line after the cap trimmed, with control-byte-heavy input", () => {
    const transcript = createTerminalTranscript();
    const noisy = `head\n${"a\u0001".repeat(TERMINAL_TEXT_CAP * 3)}`;
    transcript.appendBase64(Buffer.from(noisy, "utf8").toString("base64"));
    assert.equal(transcript.text(), "a".repeat(TERMINAL_TEXT_CAP));
    transcript.appendBase64(Buffer.from("\rdone", "utf8").toString("base64"));
    assert.equal(transcript.text(), "done");
    assert.equal(transcript.truncated(), true);
  });
});
