// The image in the user's clipboard, handed over by the terminal (OSC 5522,
// kitty's clipboard protocol). It works over SSH, where no clipboard program
// of this computer can see the user's desktop.
// https://sw.kovidgoyal.net/kitty/clipboard/

import { randomUUID } from "node:crypto";

const SUPPORT_QUERY = "\x1b[?5522$p";
const SUPPORT_REPLY = /^\x1b\[\?5522;(\d+)\$y$/;
const PACKET_START = "\x1b]5522;";
const PACKET = /^\x1b\]5522;([^;]*)(?:;([^]*?))?(?:\x07|\x1b\\)$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** A chunk has at most 4096 bytes before base64; this leaves room for more. */
const MAX_PACKET_LENGTH = 1024 * 1024;
const IMAGE_TYPE = "image/png";

const SUPPORT_TIMEOUT_MS = 2000;
/** The terminal may ask the user first. */
const PERMISSION_TIMEOUT_MS = 60_000;
const PACKET_TIMEOUT_MS = 10_000;

const REFUSALS: Readonly<Record<string, string>> = {
  EPERM: "the terminal did not allow it",
  ENOSYS: "the terminal has no clipboard here",
  EBUSY: "the clipboard is busy, try again",
};

export interface TerminalClipboard {
  /** One piece of input; answers what is left of it for the client. */
  input(data: string): readonly string[];
  /** Whether an answer is under way, which must not go to another program. */
  busy(): boolean;
  /** `unsupported` when the terminal does not know the protocol, undefined when the clipboard holds no PNG. */
  readImage(): Promise<Buffer | "unsupported" | undefined>;
}

export interface TerminalClipboardOptions {
  write(data: string): void;
  /** The most bytes to collect. */
  limit: number;
  tooLarge: string;
  timeouts?: { support?: number; permission?: number; packet?: number };
}

const encode = (text: string): string => Buffer.from(text, "utf8").toString("base64");

export function createTerminalClipboard(options: TerminalClipboardOptions): TerminalClipboard {
  const wait = { support: SUPPORT_TIMEOUT_MS, permission: PERMISSION_TIMEOUT_MS, packet: PACKET_TIMEOUT_MS, ...options.timeouts };
  // With a password and a name the terminal can offer to remember the answer
  // for as long as this client runs.
  const password = encode(randomUUID());
  const name = encode("Schaltpult");
  let supported: boolean | undefined;
  let answerSupport: ((supported: boolean) => void) | undefined;
  let reading: { id: string; chunks: Buffer[]; size: number; settle(result: Buffer | undefined | Error): void; expect(ms: number): void } | undefined;
  /** Packets that come after we gave up still have to be kept from the message box. */
  let lateUntil = 0;
  let previous = "";
  let held: { pieces: string[]; text: string } | undefined;

  const expecting = (): boolean => reading !== undefined || Date.now() < lateUntil;

  function packet(text: string): void {
    if (reading === undefined) { lateUntil = Date.now() + wait.packet; return; }
    const match = PACKET.exec(text);
    const metadata = new Map((match?.[1] ?? "").split(":").map(pair => {
      const at = pair.indexOf("=");
      return at === -1 ? [pair, ""] as const : [pair.slice(0, at), pair.slice(at + 1)] as const;
    }));
    // The answer to a request that was given up.
    if (metadata.get("type") !== "read" || metadata.get("id") !== reading.id) return;
    const status = metadata.get("status") ?? "";
    if (status === "OK") { reading.expect(wait.packet); return; }
    if (status === "DONE") { reading.settle(reading.size === 0 ? undefined : Buffer.concat(reading.chunks)); return; }
    if (status !== "DATA") { reading.settle(new Error(REFUSALS[status] ?? "the terminal reported an error")); return; }
    reading.expect(wait.packet);
    if (Buffer.from(metadata.get("mime") ?? "", "base64").toString("utf8") !== IMAGE_TYPE) return;
    const payload = match?.[2] ?? "";
    if (!BASE64.test(payload)) { reading.settle(new Error("the terminal sent damaged data")); return; }
    const chunk = Buffer.from(payload, "base64");
    reading.chunks.push(chunk);
    reading.size += chunk.length;
    if (reading.size > options.limit) reading.settle(new Error(options.tooLarge));
  }

  /**
   * pi-tui passes a packet on whole. If one stalls on its way for 50 ms, it
   * gives up and passes it on as Alt+] and single characters; those are put
   * together again here.
   */
  function hold(data: string): readonly string[] {
    const now = held!;
    now.pieces.push(data);
    now.text += data;
    if (!(now.text.startsWith(PACKET_START) || PACKET_START.startsWith(now.text))) {
      held = undefined;
      return now.pieces; // The user's own keys.
    }
    const ended = data.endsWith("\x07") || data.endsWith("\x1b\\") || (data === "\\" && previous === "\x1b");
    if (ended || now.text.length > MAX_PACKET_LENGTH) {
      held = undefined;
      packet(now.text);
    }
    return [];
  }

  return {
    busy: () => reading !== undefined || answerSupport !== undefined,
    input(data) {
      const before = previous;
      let result: readonly string[];
      const support = SUPPORT_REPLY.exec(data);
      if (support !== null) {
        supported = support[1] !== "0" && support[1] !== "4";
        answerSupport?.(supported);
        result = [];
      } else if (held !== undefined) {
        result = hold(data);
      } else if (data.startsWith(PACKET_START)) {
        packet(data);
        result = [];
      } else if (expecting() && data === "\x1b]") {
        held = { pieces: [data], text: data };
        result = [];
      } else if (expecting() && data === "]" && before === "\x1b") {
        held = { pieces: [data], text: "\x1b]" };
        result = [];
      } else {
        result = [data];
      }
      previous = data;
      return result;
    },
    async readImage() {
      if (reading !== undefined || answerSupport !== undefined) throw new Error("the terminal has not answered yet");
      if (supported === undefined) {
        const known = await new Promise<boolean>(resolve => {
          const timer = setTimeout(() => answerSupport?.(false), wait.support);
          answerSupport = answer => { clearTimeout(timer); answerSupport = undefined; resolve(answer); };
          options.write(SUPPORT_QUERY);
        });
        if (!known) return "unsupported";
      }
      if (supported !== true) return "unsupported";
      return await new Promise<Buffer | undefined>((resolve, reject) => {
        let timer: NodeJS.Timeout | undefined;
        const id = randomUUID();
        reading = {
          id, chunks: [], size: 0,
          settle(result) {
            clearTimeout(timer);
            reading = undefined;
            held = undefined;
            lateUntil = Date.now() + wait.packet;
            if (result instanceof Error) reject(result); else resolve(result);
          },
          expect(ms) {
            clearTimeout(timer);
            timer = setTimeout(() => reading?.settle(new Error("the terminal did not answer in time")), ms);
          },
        };
        reading.expect(wait.permission);
        options.write(`${PACKET_START}type=read:id=${id}:pw=${password}:name=${name};${encode(IMAGE_TYPE)}\x1b\\`);
      });
    },
  };
}
