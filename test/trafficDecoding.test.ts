// Traffic decoding (WR-01, OBS-01): per-direction persistent UTF-8 decoding
// for the diagnostic traffic tap. Frames travel through production
// connectTransport over controlled piped child stdio (PassThrough stubs, the
// 01-09 audit harness pattern); the SDK's own ndJsonStream independently
// decodes the protocol, so observer text and delivered messages are asserted
// separately.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { ChildProcess } from "node:child_process";
import { connectTransport } from "../src/connection/transport.js";
import { redactTrafficFrameText } from "../src/util/logging.js";
import { delay } from "./support/ticks.js";
import { fakeLogChannels } from "./support/fakeLogChannels.js";

type StubChild = {
  child: ChildProcess;
  stdin: PassThrough;
  stdout: PassThrough;
};

function stubChild(): StubChild {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  // A real ChildProcess carrier for the piped stdio; no process was spawned.
  const child = new ChildProcess();
  // Bun makes ChildProcess.stdin/stdout read-only.
  Object.defineProperty(child, "stdin", { value: stdin, configurable: true });
  Object.defineProperty(child, "stdout", { value: stdout, configurable: true });
  return { child, stdin, stdout };
}

/** Splits `text`'s UTF-8 bytes after byte offset `at` into two chunks. */
function splitAtByte(text: string, at: number): [Uint8Array, Uint8Array] {
  const full = Buffer.from(text, "utf8");
  return [full.subarray(0, at), full.subarray(at)];
}

async function readN(reader: ReadableStreamDefaultReader<unknown>, n: number): Promise<unknown[]> {
  const out: unknown[] = [];
  while (out.length < n) {
    const { value, done } = await reader.read();
    if (done) break;
    out.push(value);
  }
  return out;
}

describe("traffic decoding", () => {
  it("inbound: a euro split across chunks logs the same character the SDK receives", async () => {
    const { child, stdout } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
    const reader = stream.readable.getReader();

    const line = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { text: "€" } });
    const euroAt = Buffer.from(line, "utf8").indexOf(Buffer.from("€", "utf8"));
    assert.ok(euroAt > 0, "fixture must contain a multibyte character");
    // Split inside the euro's 3 UTF-8 bytes: first chunk ends after E2.
    const [head, tail] = splitAtByte(line + "\n", euroAt + 1);
    stdout.write(head);
    stdout.write(tail);
    stdout.end();

    const delivered = await readN(reader, 1);
    assert.strictEqual(delivered.length, 1, "SDK must receive exactly one message");
    assert.deepStrictEqual(
      delivered[0],
      JSON.parse(line),
      "SDK delivery must match the sent frame",
    );
    assert.strictEqual(frames.length, 1, "observer must see exactly one complete frame");
    assert.strictEqual(
      JSON.parse(frames[0]).params.text,
      "€",
      `logged frame text must equal SDK-delivered text, got ${JSON.parse(frames[0]).params.text}`,
    );
    await reader.cancel();
  });

  it("inbound: multiple chunks preserve byte order and forward unchanged bytes for several frames", async () => {
    const { child, stdout } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
    const reader = stream.readable.getReader();

    const line1 = JSON.stringify({ jsonrpc: "2.0", method: "a", params: { n: 1 } });
    const line2 = JSON.stringify({ jsonrpc: "2.0", method: "b", params: { text: "日本語€" } });
    const blob = line1 + "\n" + line2 + "\n";
    // Split at three arbitrary points, none aligned with frame boundaries; one
    // split lands inside a multibyte character.
    const full = Buffer.from(blob, "utf8");
    const yenAt = full.indexOf(Buffer.from("日", "utf8"));
    for (const chunk of [
      full.subarray(0, 4),
      full.subarray(4, yenAt + 2),
      full.subarray(yenAt + 2),
    ]) {
      stdout.write(chunk);
    }
    stdout.end();

    const delivered = await readN(reader, 2);
    assert.deepStrictEqual(delivered, [JSON.parse(line1), JSON.parse(line2)]);
    assert.deepStrictEqual(frames, [line1, line2], "observed frames must equal the full lines");
    await reader.cancel();
  });

  it("outbound: SDK-written frames with multibyte text are observed verbatim and delivered byte-identical", async () => {
    const { child, stdin } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));

    const msg1 = { jsonrpc: "2.0" as const, method: "session/prompt", params: { text: "héllo € 日本" } };
    const msg2 = { jsonrpc: "2.0" as const, method: "session/prompt", params: { text: "héllo € 日本" } };
    const writer = stream.writable.getWriter();
    await writer.write(msg1);
    await writer.write(msg2); // repeat: no deduplication, observed twice
    writer.releaseLock();
    stdin.end(); // close the agent-side pipe; the test reads what was forwarded

    const agentBytes: Buffer[] = [];
    for await (const chunk of stdin) agentBytes.push(Buffer.from(chunk as Buffer));
    const expected = Buffer.from(
      JSON.stringify(msg1) + "\n" + JSON.stringify(msg2) + "\n",
      "utf8",
    );
    assert.ok(Buffer.concat(agentBytes).equals(expected), "agent stdin bytes must be byte-identical to SDK encoding");
    assert.deepStrictEqual(frames, [JSON.stringify(msg1), JSON.stringify(msg2)]);
  });

  it("inbound: normal close flushes a final nonempty unterminated fragment exactly once", async () => {
    const { child, stdout } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
    const reader = stream.readable.getReader();

    const fragment = JSON.stringify({ jsonrpc: "2.0", method: "diag", params: { text: "tail €" } });
    stdout.write(Buffer.from(fragment, "utf8")); // no trailing newline
    stdout.end();

    const delivered: unknown[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      delivered.push(value);
    }
    // The SDK flushes its own line buffer at end-of-stream; the observer must
    // see the same fragment once, as raw text, with no synthetic frame added.
    assert.deepStrictEqual(delivered, [JSON.parse(fragment)]);
    assert.deepStrictEqual(frames, [fragment], "final fragment must be observed exactly once");
    // Repeated completion (post-done cancel) must not duplicate it.
    await reader.cancel();
    assert.deepStrictEqual(frames, [fragment]);
  });

  it("inbound: close with no pending partial emits no extra frame; empty chunks change nothing", async () => {
    const { child, stdout } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
    const reader = stream.readable.getReader();

    const line = JSON.stringify({ jsonrpc: "2.0", method: "x", params: {} });
    stdout.write(Buffer.alloc(0));
    stdout.write(Buffer.from(line + "\n", "utf8"));
    stdout.write(Buffer.alloc(0));
    stdout.end();

    const delivered: unknown[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      delivered.push(value);
    }
    assert.deepStrictEqual(delivered, [JSON.parse(line)]);
    assert.deepStrictEqual(frames, [line], "no synthetic empty or duplicate frames");
  });

  it("inbound: cancel discards the incomplete observation; already-observed complete frames remain", async () => {
    const { child, stdout } = stubChild();
    const frames: string[] = [];
    const stream = connectTransport(child, (_dir, frame) => frames.push(frame));
    const reader = stream.readable.getReader();

    const line1 = JSON.stringify({ jsonrpc: "2.0", method: "done", params: {} });
    const line2 = JSON.stringify({ jsonrpc: "2.0", method: "partial", params: { text: "€" } });
    stdout.write(Buffer.from(line1 + "\n", "utf8"));
    const partial = Buffer.from(line2 + "\n", "utf8");
    stdout.write(partial.subarray(0, partial.length - 4)); // incomplete tail, no newline yet
    await delay(20); // let the chunk flow through the transform before cancel
    await reader.cancel();

    assert.deepStrictEqual(frames, [line1], "cancelled partial must not be presented as a completed frame");
  });

  describe("traffic decoding permission boundaries", () => {
    async function drain(reader: ReadableStreamDefaultReader<unknown>): Promise<unknown[]> {
      const out: unknown[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        out.push(value);
      }
      return out;
    }

    it("frames completed while disabled are discarded and never replayed on re-enable", async () => {
      const { child, stdout } = stubChild();
      const { lines, channels } = fakeLogChannels({ logTraffic: true });
      const stream = connectTransport(child, channels.tap);
      const reader = stream.readable.getReader();
      const frame = (n: number) => JSON.stringify({ jsonrpc: "2.0", method: "m", params: { n } });

      stdout.write(Buffer.from(frame(1) + "\n", "utf8"));
      await delay(10); // let frame 1 pass the transform before the toggle
      channels.setTrafficEnabled(false);
      stdout.write(Buffer.from(frame(2) + "\n", "utf8"));
      await delay(10); // let frame 2 pass the transform while disabled
      channels.setTrafficEnabled(true);
      stdout.write(Buffer.from(frame(3) + "\n", "utf8"));
      stdout.end();
      const delivered = await drain(reader);

      assert.strictEqual(delivered.length, 3, "SDK receives all frames regardless of permission");
      assert.deepStrictEqual(lines.get("Schaltpult Traffic")!.slice(1), [
        `agent->client NOTIFICATION m ${frame(1)}`,
        `agent->client NOTIFICATION m ${frame(3)}`,
      ], "frame 2 completed while disabled must never appear");
    });

    it("a partial frame crossing false→true is logged when it completes after re-enable", async () => {
      const { child, stdout } = stubChild();
      const { lines, channels } = fakeLogChannels({ logTraffic: false });
      const stream = connectTransport(child, channels.tap);
      const reader = stream.readable.getReader();
      const frame = JSON.stringify({ jsonrpc: "2.0", method: "m", params: { text: "€ crossing" } });

      const bytes = Buffer.from(frame + "\n", "utf8");
      const euroAt = Buffer.from(frame, "utf8").indexOf(Buffer.from("€", "utf8"));
      stdout.write(bytes.subarray(0, euroAt + 1)); // first half, still incomplete, while disabled
      channels.setTrafficEnabled(true);
      stdout.write(bytes.subarray(euroAt + 1)); // completes the frame after re-enable
      stdout.end();
      await drain(reader);

      assert.deepStrictEqual(lines.get("Schaltpult Traffic")!.slice(1), [
        `agent->client NOTIFICATION m ${frame}`,
      ], "permission is decided at observation completion, not chunk receipt");
    });

    it("a partial frame completing while disabled is suppressed permanently, including at final flush", async () => {
      const { child, stdout } = stubChild();
      const { lines, channels } = fakeLogChannels({ logTraffic: false });
      const stream = connectTransport(child, channels.tap);
      const reader = stream.readable.getReader();
      const frame = JSON.stringify({ jsonrpc: "2.0", method: "m", params: { text: "off €" } });

      channels.setTrafficEnabled(true);
      const full = Buffer.from(frame, "utf8"); // no trailing newline: final flush
      stdout.write(full.subarray(0, full.length - 3));
      channels.setTrafficEnabled(false);
      stdout.write(full.subarray(full.length - 3)); // fragment completes at close while disabled
      stdout.end();
      await drain(reader);
      channels.setTrafficEnabled(true);

      const logged = (lines.get("Schaltpult Traffic") ?? []).filter((l) => !/sensitive/i.test(l));
      assert.deepStrictEqual(logged, [], "disabled-completed fragment never logged or replayed");
    });

    it("a final fragment flush while enabled is logged exactly once, and outbound writes follow the same permission", async () => {
      const { child, stdin, stdout } = stubChild();
      const { lines, channels } = fakeLogChannels({ logTraffic: false });
      const stream = connectTransport(child, channels.tap);
      const reader = stream.readable.getReader();

      channels.setTrafficEnabled(true);
      const msg = { jsonrpc: "2.0" as const, method: "ping", params: { text: "€" } };
      const writer = stream.writable.getWriter();
      await writer.write(msg); // enabled: logged
      channels.setTrafficEnabled(false);
      await writer.write({ jsonrpc: "2.0", method: "pong", params: {} }); // disabled: suppressed
      writer.releaseLock();
      channels.setTrafficEnabled(true);

      const fragment = JSON.stringify({ jsonrpc: "2.0", method: "flushed", params: { text: "tail €" } });
      stdout.write(Buffer.from(fragment, "utf8")); // enabled final fragment: logged once
      stdout.end();
      const delivered = await drain(reader);
      stdin.readable && stdin.destroy(); // stop the agent-side pipe

      assert.ok(delivered.length >= 1, "SDK delivery independent of tap permission");
      assert.deepStrictEqual(lines.get("Schaltpult Traffic")!.slice(1), [
        `client->agent NOTIFICATION ping ${JSON.stringify(msg)}`,
        `agent->client NOTIFICATION flushed ${fragment}`,
      ]);
    });
  });

  describe("traffic log base64 redaction (09-06, T-9-15)", () => {
    const b64 = (n: number): string => {
      const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      let s = "";
      for (let i = 0; i < n; i++) s += alphabet[i % alphabet.length];
      return s;
    };

    it("a prompt frame with >4096-char ImageContent data is logged as a length marker, never verbatim", () => {
      const { lines, channels } = fakeLogChannels({ logTraffic: true });
      const data = b64(5000);
      const frame = JSON.stringify({
        jsonrpc: "2.0",
        method: "session/prompt",
        params: { prompt: [{ type: "image", data, mimeType: "image/png" }] },
      });
      channels.tap("client->agent", frame);
      const logged = lines.get("Schaltpult Traffic")!.slice(1).join("\n");
      assert.ok(!logged.includes(data), "raw base64 payload must never appear in the log");
      assert.ok(
        logged.includes("[5000 base64 chars omitted]"),
        `log must carry the original run length marker, got: ${logged.slice(0, 200)}`,
      );
    });

    it("values at or under 4096 chars and base64-free frames are logged unchanged", () => {
      const { lines, channels } = fakeLogChannels({ logTraffic: true });
      const frame = JSON.stringify({
        jsonrpc: "2.0",
        method: "session/prompt",
        params: { prompt: [{ type: "image", data: b64(4096), mimeType: "image/png" }] },
      });
      channels.tap("client->agent", frame);
      const plain = JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { text: "€ plain" } });
      channels.tap("agent->client", plain);
      assert.deepStrictEqual(lines.get("Schaltpult Traffic")!.slice(1), [
        `client->agent NOTIFICATION session/prompt ${frame}`,
        `agent->client NOTIFICATION session/update ${plain}`,
      ]);
    });

    it("truncation is generic: any long base64 run in any field (blob, nested resources) is truncated", () => {
      const { lines, channels } = fakeLogChannels({ logTraffic: true });
      const blob = b64(9000);
      const nested = b64(6000);
      const frame = JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: { blob, resource: { contents: { text: nested } } },
      });
      channels.bindTraffic({ chatId: "c1", generation: 1 })("agent->client", frame);
      const logged = lines.get("Schaltpult Traffic")!.slice(1).join("\n");
      assert.ok(!logged.includes(blob) && !logged.includes(nested), "no long base64 run survives");
      assert.ok(logged.includes("[9000 base64 chars omitted]"));
      assert.ok(logged.includes("[6000 base64 chars omitted]"));
      assert.ok(logged.includes("[chat=c1 generation=1]"), "identity prefix preserved");
      assert.ok(logged.includes("agent->client NOTIFICATION session/update"), "class token survives redaction");
    });

    it("WR-004: a payload split into just two whitespace-separated chunks is redacted (no {15,} chunk-count floor)", () => {
      const { lines, channels } = fakeLogChannels({ logTraffic: true });
      const chunkA = b64(3000);
      const chunkB = b64(3000);
      const frame = `{"jsonrpc":"2.0","params":{"blob":"${chunkA} ${chunkB}"}}`;
      channels.tap("agent->client", frame);
      const logged = lines.get("Schaltpult Traffic")!.slice(1).join("\n");
      assert.ok(!logged.includes(chunkA) && !logged.includes(chunkB), "2-chunk wrapped base64 must not survive");
      assert.ok(logged.includes("[6001 base64 chars omitted]"), `length marker covers both chunks + separator: ${logged.slice(0, 200)}`);
      // A JSON object with neither method nor id is RAW: no fabricated direction or class.
      assert.ok(logged.startsWith("RAW "), `object without method/id must be RAW: ${logged.slice(0, 60)}`);
    });

    it("megabyte-scale image base64 redacts in linear time (session-load hang regression)", () => {
      // An 8 MiB image ≈ 10.7 M base64 chars; the old regex alternation
      // backtracked quadratically and froze the extension host.
      const data = b64(4_000_000);
      const frame = `{"jsonrpc":"2.0","params":{"prompt":[{"type":"image","data":"${data}"}]}}`;
      const start = Date.now();
      const redacted = redactTrafficFrameText(frame);
      const elapsed = Date.now() - start;
      assert.ok(!redacted.includes(data.slice(0, 4097)), "raw base64 payload must never survive redaction");
      assert.ok(redacted.includes("[4000000 base64 chars omitted]"), `length marker present: ${redacted.slice(0, 200)}`);
      assert.ok(elapsed < 1000, `redaction must be near-linear, took ${elapsed}ms`);
    });

    it("traffic logging off: the tap skips frame redaction entirely", () => {
      const { lines, channels } = fakeLogChannels({ logTraffic: false });
      channels.tap("client->agent", JSON.stringify({ jsonrpc: "2.0", params: { blob: b64(9000) } }));
      assert.deepStrictEqual(lines.get("Schaltpult Traffic"), undefined, "no traffic channel materialized");
    });
  });
});
