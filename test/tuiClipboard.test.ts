// The clipboard image over OSC 5522, through pi-tui's own input splitter.

import assert from "node:assert/strict";
import { StdinBuffer } from "@earendil-works/pi-tui";
import { createTerminalClipboard, type TerminalClipboard } from "../src/tui/terminalClipboard.js";
import { waitFor } from "./support/waitFor.js";
import { delay } from "./support/ticks.js";
import { readDesktopImage } from "../src/tui/desktopClipboard.js";

const b64 = (data: string | Buffer): string => Buffer.from(data).toString("base64");
const PNG = b64("image/png");

interface Rig { clipboard: TerminalClipboard; written: string[]; passed: string[]; send(data: string): void; id(): string; ready(): Promise<void> }

function rig(limit = 1024 * 1024, timeouts = {}): Rig {
  const written: string[] = [];
  const passed: string[] = [];
  const clipboard = createTerminalClipboard({ write: data => { written.push(data); }, limit, tooLarge: "too large", timeouts });
  const stdin = new StdinBuffer({});
  stdin.on("data", (data: string) => { passed.push(...clipboard.input(data)); });
  const id = (): string => /:id=([^:;]+)/.exec(written.at(-1) ?? "")?.[1] ?? "";
  return {
    clipboard, written, passed, send: data => stdin.process(data), id,
    async ready() {
      stdin.process("\x1b[?5522;2$y");
      await waitFor(() => id() !== "", "the request");
    },
  };
}

function answer(id: string, data: Buffer, end = "\x1b\\"): string {
  const packets = [`type=read:status=OK:id=${id}`];
  for (let at = 0; at < data.length; at += 4096) packets.push(`type=read:status=DATA:id=${id}:mime=${PNG};${b64(data.subarray(at, at + 4096))}`);
  packets.push(`type=read:status=DONE:id=${id}`);
  return packets.map(packet => `\x1b]5522;${packet}${end}`).join("");
}

const picture = (size: number): Buffer => Buffer.from(Array.from({ length: size }, (_, at) => (at * 31) % 251));

describe("terminal client: clipboard over OSC 5522", () => {
  it("asks once for support, then for a PNG, and collects the chunks", async () => {
    const r = rig();
    const data = picture(10_000);
    const first = r.clipboard.readImage();
    assert.deepEqual(r.written, ["\x1b[?5522$p"]);
    await r.ready();
    assert.match(r.written[1]!, new RegExp(`^\\x1b\\]5522;type=read:id=[\\w-]+:pw=[^:;]+:name=${b64("Schaltpult")};${PNG}\\x1b\\\\$`));
    r.send(answer(r.id(), data));
    assert.deepEqual(await first, data);
    const second = r.clipboard.readImage();
    await waitFor(() => r.written.length === 3, "the second request");
    r.send(answer(r.id(), data, "\x07"));
    assert.deepEqual(await second, data);
    assert.deepEqual(r.passed, []);
  });

  it("puts a packet together that stalled on its way, wherever it was cut", async function () {
    this.timeout(20_000);
    const data = picture(300);
    for (const cut of [1, 2, 5, 9, 60, 200, -1, -40]) {
      const r = rig();
      const image = r.clipboard.readImage();
      await r.ready();
      const text = answer(r.id(), data);
      const start = text.indexOf("\x1b]", 5);
      const at = cut > 0 ? start + cut : text.indexOf("\x1b]", start + 5) + cut;
      r.send(text.slice(0, at));
      // Give the partial packet time to reach the reader before the rest arrives.
      await delay(120);
      r.send(text.slice(at));
      assert.deepEqual(await image, data, `cut at ${cut}`);
      assert.deepEqual(r.passed.filter(piece => piece !== "\x1b"), [], `cut at ${cut}`);
    }
  });

  it("leaves the user's keys alone while it waits", async () => {
    const r = rig();
    const image = r.clipboard.readImage();
    await r.ready();
    for (const key of ["a", "\x1b]", "b", "]", "\x1b[A"]) r.passed.push(...r.clipboard.input(key));
    assert.deepEqual(r.passed, ["a", "\x1b]", "b", "]", "\x1b[A"]);
    r.send(answer(r.id(), picture(5)));
    assert.equal((await image as Buffer).length, 5);
  });

  it("knows a terminal without the protocol, whether it says so or not", async () => {
    const says = rig();
    const answered = says.clipboard.readImage();
    says.send("\x1b[?5522;0$y");
    assert.equal(await answered, "unsupported");
    assert.equal(await says.clipboard.readImage(), "unsupported");
    const silent = rig(1000, { support: 20 });
    assert.equal(await silent.clipboard.readImage(), "unsupported");
    assert.equal(silent.written.length, 1);
  });

  it("reports an empty clipboard, a refusal, damaged data, too much data and silence", async () => {
    const outcome = async (reply: (id: string) => string, limit?: number, timeouts?: object): Promise<unknown> => {
      const r = rig(limit, timeouts);
      const image = r.clipboard.readImage().catch((error: Error) => error.message);
      await r.ready();
      r.send(reply(r.id()));
      const result = await image;
      r.send(answer("an-old-one", picture(10))); // late packets never reach the message box
      assert.deepEqual(r.passed, []);
      assert.equal(r.clipboard.busy(), false);
      return result;
    };
    assert.equal(await outcome(id => answer(id, Buffer.alloc(0))), undefined);
    assert.equal(await outcome(id => `\x1b]5522;type=read:status=EPERM:id=${id}\x1b\\`), "the terminal did not allow it");
    assert.equal(await outcome(id => `\x1b]5522;type=read:status=DATA:id=${id}:mime=${PNG};ab!=\x1b\\`), "the terminal sent damaged data");
    assert.equal(await outcome(id => answer(id, picture(9000)), 5000), "too large");
    assert.equal(await outcome(() => answer("another", picture(10)), 5000, { permission: 40 }), "the terminal did not answer in time");
  });

  it("takes 8 MB in the pieces a terminal delivers", async function () {
    this.timeout(20_000);
    const r = rig(9 * 1024 * 1024);
    const data = Buffer.alloc(8 * 1024 * 1024, 7);
    const image = r.clipboard.readImage();
    await r.ready();
    const text = answer(r.id(), data);
    for (let at = 0; at < text.length; at += 65_536) r.send(text.slice(at, at + 65_536));
    assert.ok(data.equals(await image as Buffer));
    assert.deepEqual(r.passed, []);
  });
});

describe("terminal client: desktop clipboard image", () => {
  it("tells a too large clipboard image, a silent program and no image apart", async () => {
    const node = (code: string, timeoutMs?: number) => readDesktopImage({ command: process.execPath, args: ["-e", code] }, 1000, timeoutMs);
    assert.equal((await node("process.stdout.write('x'.repeat(1000))"))?.length, 1000);
    assert.ok((await node("process.stdout.write('x'.repeat(200000))"))!.length > 1000);
    assert.equal(await node("process.exit(1)"), undefined);
    await assert.rejects(node("setTimeout(() => {}, 20000)", 200), /gave no answer/);
    await assert.rejects(readDesktopImage({ command: "schaltpult-no-such-program", args: [] }, 1000), /is not installed/);
  });
});
