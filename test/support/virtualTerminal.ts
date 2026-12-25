// A real terminal emulator in memory: what the client writes is parsed as a
// terminal would parse it, and a test reads the resulting screen.

import { Terminal as Emulator } from "@xterm/headless";
import type { ProgramStatus, Terminal } from "@earendil-works/pi-tui";

export type VirtualTerminal = Terminal & {
  /** The visible rows, without trailing blanks. */
  screen(): Promise<string[]>;
  text(): Promise<string>;
  waitForText(text: string | RegExp, timeoutMs?: number): Promise<string>;
  waitForNoText(text: string, timeoutMs?: number): Promise<string>;
  press(data: string): void;
  type(text: string): void;
  /** Click the last place on the screen that shows `text`, once it does. */
  click(text: string): Promise<void>;
  /** The same with the right button. */
  rightClick(text: string): Promise<void>;
  /** Paste as a terminal does, in one piece. */
  paste(text: string): void;
  resize(columns: number, rows: number): void;
  /** Everything ever written, for checks on raw sequences. */
  written(): string;
  /** The usual text and background colour now. */
  colors(): Promise<{ text: string; background: string }>;
  /** Every status reported to the terminal (OSC 7501). */
  statuses(): readonly ProgramStatus[];
  /** Is the alternate screen up? */
  alternate(): boolean;
  scrollbackText(): string;
};

export const KEYS = {
  enter: "\r", escape: "\x1b", tab: "\t", up: "\x1b[A", down: "\x1b[B", end: "\x1b[F",
  pageUp: "\x1b[5~", pageDown: "\x1b[6~", f1: "\x1bOP", f2: "\x1bOQ", f3: "\x1bOR", f4: "\x1bOS", f5: "\x1b[15~", f6: "\x1b[17~", f7: "\x1b[18~", f9: "\x1b[20~",
  altEnter: "\x1b\r", altS: "\x1bs", space: " ", left: "\x1b[D",
  ctrlC: "\x03", ctrlF: "\x06", ctrlO: "\x0f", ctrlP: "\x10", focusIn: "\x1b[I", focusOut: "\x1b[O",
} as const;

/** Poll a screen until it is right; the last one is in the failure. */
async function waitForScreen(read: () => Promise<string>, right: (screen: string) => boolean, what: string, timeoutMs = 8000): Promise<string> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const screen = await read();
    if (right(screen)) return screen;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. Last screen:\n${screen}`);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

/** `fixedColors`: like a terminal that ignores the request for other colours. */
export function createVirtualTerminal(columns = 120, rows = 30, fixedColors = false): VirtualTerminal {
  const emulator = new Emulator({ cols: columns, rows, allowProposedApi: true, scrollback: 5000 });
  let raw = "";
  let input: ((data: string) => void) | undefined;
  const statuses: ProgramStatus[] = [];
  let resized: (() => void) | undefined;
  const write = (data: string): void => { raw += data; emulator.write(data); };
  const PROFILE = { 10: "rgb:cc/cc/cc", 11: "rgb:00/00/00" } as const;
  const colors: { 10: string; 11: string } = { ...PROFILE };
  let asked = false;
  for (const which of [10, 11] as const) {
    emulator.parser.registerOscHandler(which, data => {
      if (data === "?") { asked = true; input?.(`\x1b]${which};${colors[which]}\x07`); }
      else if (!fixedColors) colors[which] = data;
      return true;
    });
    emulator.parser.registerOscHandler(100 + which, () => { colors[which] = PROFILE[which]; return true; });
  }
  // It ends the answers to a question about colours.
  emulator.parser.registerCsiHandler({ final: "c" }, () => {
    if (asked) input?.("\x1b[?62;c");
    asked = false;
    return true;
  });
  const settled = (): Promise<void> => new Promise(resolve => emulator.write("", resolve));
  const lines = (from: number, count: number): string[] =>
    Array.from({ length: count }, (_, row) => emulator.buffer.active.getLine(from + row)?.translateToString(true, 0, emulator.cols) ?? "");

  async function pressOn(text: string, button: number): Promise<void> {
    // The place can be redrawn since the caller saw it, e.g. a list row that
    // is cut while its chat starts.
    const rows = (await waitForScreen(() => terminal.text(), screen => screen.includes(text), `something to click: ${text}`)).split("\n");
    const row = rows.map(line => line.includes(text)).lastIndexOf(true);
    for (const end of ["M", "m"]) terminal.press(`\x1b[<${button};${rows[row]!.indexOf(text) + 1};${row + 1}${end}`);
  }

  const terminal: VirtualTerminal = {
    start(onInput, onResize) { input = onInput; resized = onResize; },
    stop() { input = undefined; resized = undefined; },
    drainInput: async () => {},
    write,
    get columns() { return emulator.cols; },
    get rows() { return emulator.rows; },
    get kittyProtocolActive() { return false; },
    moveBy: count => write(count > 0 ? `\x1b[${count}B` : count < 0 ? `\x1b[${-count}A` : ""),
    hideCursor: () => write("\x1b[?25l"),
    showCursor: () => write("\x1b[?25h"),
    clearLine: () => write("\x1b[K"),
    clearFromCursor: () => write("\x1b[J"),
    clearScreen: () => write("\x1b[2J\x1b[H"),
    setTitle: () => {},
    setProgress: () => {},
    setProgramStatus: status => { statuses.push(status); },
    statuses: () => statuses,
    click: text => pressOn(text, 0),
    rightClick: text => pressOn(text, 2),
    paste: text => terminal.press(`\x1b[200~${text}\x1b[201~`),
    async screen() {
      await settled();
      return lines(emulator.buffer.active.viewportY, emulator.rows);
    },
    text: async () => (await terminal.screen()).join("\n"),
    waitForText: (text, timeoutMs) => waitForScreen(() => terminal.text(), screen => typeof text === "string" ? screen.includes(text) : text.test(screen), `the text ${String(text)}`, timeoutMs),
    waitForNoText: (text, timeoutMs) => waitForScreen(() => terminal.text(), screen => !screen.includes(text), `the text ${text} to go`, timeoutMs),
    press: data => input?.(data),
    type: text => { for (const character of text) input?.(character); },
    resize(nextColumns, nextRows) { emulator.resize(nextColumns, nextRows); resized?.(); },
    written: () => raw,
    async colors() { await settled(); return { text: colors[10], background: colors[11] }; },
    alternate: () => emulator.buffer.active.type === "alternate",
    scrollbackText: () => lines(0, emulator.buffer.active.length).join("\n"),
  };
  return terminal;
}
