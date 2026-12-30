// The terminal client for the website generators (tui.shot.ts, tui.video.ts,
// tui.tutorial.ts):
// the built program on a real pseudo-terminal (`script`, util-linux), parsed by
// a terminal emulator and drawn cell by cell in a Chromium page. Clicks on the
// page go back to the program as terminal mouse input.
import { spawn, type ChildProcess } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "@playwright/test";
import { Terminal, type IBufferCell } from "@xterm/headless";
import { COMMAND_COPY, SHARED_TERMS } from "../../src/presentation/commandCopy.js";
import { foldSign } from "../../src/tui/foldSign.js";
import { fontFile } from "../lib/fonts.mjs";
import { posixQuote } from "../lib/exec.mjs";
import {
  DEMO_AGENT,
  FOCUS_ASPECT,
  OTHER_PROJECT_NAME,
  OTHER_PROMPT,
  PROJECT_NAME,
  SHOTS_CLOCK_ISO,
  VIEWPORT,
  demoAgents,
  fixedClockHref,
  projectEntry,
  saveFocus,
  saveShot,
  writeDemoProject,
  type Box,
  type Scheme,
  type ShotCollection,
} from "./shared";

// 25 px gives a letter of exactly 15 px; Chromium rounds other widths.
const COLUMNS = 124;
const ROWS = 34;
const CELL = { width: 15, height: 30 } as const;
const FIXED_CLOCK = fixedClockHref();
const FONT = fontFile(process.cwd(), "mono");

/** Catppuccin's terminal colours: foreground, background, then ANSI 0-15. */
const PALETTES: Record<Scheme, Readonly<Palette>> = {
  dark: {
    fg: "#cdd6f4", bg: "#1e1e2e",
    ansi: ["#45475a", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#bac2de", "#585b70", "#f38ba8", "#a6e3a1", "#f9e2af", "#89b4fa", "#f5c2e7", "#94e2d5", "#a6adc8"],
  },
  light: {
    fg: "#4c4f69", bg: "#eff1f5",
    ansi: ["#5c5f77", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#acb0be", "#6c6f85", "#d20f39", "#40a02b", "#df8e1d", "#1e66f5", "#ea76cb", "#179299", "#bcc0cc"],
  },
};

export const KEYS = {
  enter: "\r", ctrlC: "\x03", escape: "\x1b", tab: "\t", end: "\x1b[F",
  f3: "\x1bOR", f4: "\x1bOS", f5: "\x1b[15~", f6: "\x1b[17~", f7: "\x1b[18~", f10: "\x1b[21~",
} as const;

export type TuiGallerySession = {
  readonly root: string;
  readonly page: Page;
  press(data: string): void;
  type(text: string, delayMs?: number): Promise<void>;
  text(): string;
  waitFor(text: string | RegExp, timeoutMs?: number): Promise<void>;
  /** Wait until no line shows `text` any more. */
  waitForNo(text: string | RegExp, timeoutMs?: number): Promise<void>;
  /** The page shows the emulator's current screen. */
  drawn(): Promise<void>;
  /** The centre of a cell, counted from 0. */
  cell(column: number, row: number): { x: number; y: number };
  /** An invisible box from the last (or first) place that shows `text`; as
   * large as the text unless `lines` and `columns` say otherwise. */
  at(text: string, lines?: number, columns?: number, first?: boolean): Promise<Locator>;
  /** An invisible box over the cell, counted from 0. */
  mark(column: number, row: number, lines?: number, columns?: number): Promise<Locator>;
  /** The thumbnail around `lines` lines from the last place that shows `text`. */
  focus(text: string, lines: number): FocusArea;
  /** Click the last (or first) place that shows `text`. */
  click(text: string, first?: boolean): Promise<void>;
  /** The same with the right button. */
  rightClick(text: string, first?: boolean): Promise<void>;
  /** Turn the wheel up over the transcript until it shows `wanted`. */
  wheelUpTo(wanted: RegExp, stepMs?: number): Promise<void>;
  dispose(): Promise<void>;
};

/** A thumbnail in cells, 16:10 in pixels: narrow enough to read in a card. */
const FOCUS_COLUMNS = 64;
const FOCUS_ROWS = 20;

/** In pixels: `clip` is the thumbnail; what lies outside `keep` is not shown in
 * it, because a neighbour cut in the middle of a word looks broken. */
type FocusArea = { readonly clip: Box; readonly keep: Box };
type Cells = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

/** The window or pane that holds this place, without its neighbours; `right`
 * and `bottom` are the first cells outside it. */
function regionAt(lines: readonly string[], row: number, column: number): Cells & { readonly framed: boolean } {
  const at = (r: number, c: number): string => lines[r]?.[c] ?? " ";
  const edge = lines[row]!.lastIndexOf("│", column);
  if (edge !== -1) {
    let top = row;
    while (at(top, edge) === "│") top--;
    let bottom = row;
    while (at(bottom, edge) === "│") bottom++;
    if (at(top, edge) === "┌" && at(bottom, edge) === "└") {
      return { framed: true, left: edge, top, right: lines[top]!.indexOf("┐", edge) + 1, bottom: bottom + 1 };
    }
  }
  // Below the border between the panes are the lines of the whole screen.
  const last = lines.findLastIndex(line => line.includes("│"));
  return { framed: false, left: edge + 1, top: 0, right: COLUMNS, bottom: last === -1 ? ROWS : last + 1 };
}

/** `focus`: text on the screen, and how many lines from it make the thumbnail. */
export async function captureTui(session: TuiGallerySession, collection: ShotCollection, scheme: Scheme, id: string, focus: string, lines: number): Promise<void> {
  await session.drawn();
  await saveShot(session.page, "tui", scheme, id, collection);
  const { clip, keep } = session.focus(focus, lines);
  await session.page.evaluate(box => {
    document.getElementById("screen")!.style.clipPath = `polygon(${[[box.x, box.y], [box.x + box.width, box.y], [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]]
      .map(([x, y]) => `${x! - document.getElementById("screen")!.offsetLeft}px ${y! - document.getElementById("screen")!.offsetTop}px`).join(",")})`;
  }, keep);
  try {
    await saveFocus(session.page, "tui", scheme, id, collection, clip);
  } finally {
    await session.page.evaluate(() => { document.getElementById("screen")!.style.clipPath = ""; });
  }
}

/** Open a second project and leave its agent waiting for an answer. */
export async function openOtherProject(session: TuiGallerySession): Promise<void> {
  const { press, type, waitFor, click } = session;
  const directory = join(session.root, OTHER_PROJECT_NAME);
  await writeDemoProject(directory);
  press(KEYS.f3);
  await waitFor("Add project…");
  await click("Add project…");
  await waitFor("Absolute path");
  await type(directory, 0);
  press(KEYS.enter);
  await waitFor(new RegExp(`^${OTHER_PROJECT_NAME} ▾`));
  await waitFor(`${foldSign(false)}Demo Agent`);
  press(KEYS.f4);
  await waitFor(/Start a new chat with[\s\S]*Demo Agent/);
  await click("Demo Agent");
  await waitFor("Allow and start");
  await pause(500); // the question ignores an early answer
  await click("Allow and start");
  await waitFor(/Ready \|/);
  await type(OTHER_PROMPT, 0);
  press(KEYS.enter);
  await waitFor("Always allow edits");
}

/** Switch the dense layout in the menu, and close the menu. */
export async function switchDense(session: TuiGallerySession, mark: "on" | "off"): Promise<void> {
  const { press, waitFor, click } = session;
  press(KEYS.f5);
  await waitFor(COMMAND_COPY["panel.sessionOptions"].label);
  await click("Display");
  await waitFor(COMMAND_COPY["panel.thisTerminalClient"].label);
  await click(COMMAND_COPY["panel.thisTerminalClient"].label);
  await waitFor("Dense: fewer");
  await click("Dense: fewer");
  await waitFor(new RegExp(`Dense: fewer.* ${SHARED_TERMS.marks[mark]}`));
  for (let step = 0; step < 5; step++) {
    const screen = session.text();
    if (!/Dense: fewer/.test(screen) && !screen.includes(COMMAND_COPY["panel.sessionOptions"].label)) break;
    press(KEYS.escape);
    await pause(200);
  }
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const plain = (text: string): boolean => /^[ -~]$/.test(text);
const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The colours now: a theme of the client replaces `fg` and `bg`. */
type Palette = { fg: string; bg: string; readonly ansi: readonly string[] };
const hex = (rgb: number): string => `#${rgb.toString(16).padStart(6, "0")}`;

/** Answer and obey the client's questions and requests about the text (10) and
 * background (11) colours, as a terminal does. */
function followScreenColors(emulator: Terminal, palette: Palette, answer: (data: string) => void): void {
  const usual = { ...palette };
  for (const [code, which] of [[10, "fg"], [11, "bg"]] as const) {
    emulator.parser.registerOscHandler(code, data => {
      if (data === "?") answer(`\x1b]${code};rgb:${palette[which].slice(1).match(/../g)!.join("/")}\x07`);
      else {
        const channels = /^(?:#|rgb:)([\da-f]{2})\/?([\da-f]{2})\/?([\da-f]{2})$/i.exec(data);
        if (channels === null) throw new Error(`Unknown screen colour: ${data}`);
        palette[which] = `#${channels.slice(1).join("")}`;
      }
      return true;
    });
    emulator.parser.registerOscHandler(100 + code, () => { palette[which] = usual[which]; return true; });
  }
}

function cellStyle(cell: IBufferCell, palette: Palette): string {
  let fg = cell.isFgRGB() ? hex(cell.getFgColor()) : cell.isFgPalette() ? palette.ansi[cell.getFgColor()] ?? palette.fg : palette.fg;
  let bg = cell.isBgRGB() ? hex(cell.getBgColor()) : cell.isBgPalette() ? palette.ansi[cell.getBgColor()] ?? palette.bg : palette.bg;
  if (cell.isInverse()) [fg, bg] = [bg, fg];
  return [
    `color:${cell.isDim() ? `color-mix(in srgb, ${fg} 62%, ${bg})` : fg}`,
    ...(bg === palette.bg ? [] : [`background:${bg}`]),
    ...(cell.isBold() ? ["font-weight:700"] : []),
    ...(cell.isItalic() ? ["font-style:italic"] : []),
    ...(cell.isUnderline() ? ["text-decoration:underline"] : []),
  ].join(";");
}

/** One row as HTML. Every cell keeps its column, so a shortened path is padded. */
function rowHtml(emulator: Terminal, row: number, palette: Palette, root: string): string {
  const line = emulator.buffer.active.getLine(emulator.buffer.active.viewportY + row);
  if (line === undefined) return "";
  const cells = Array.from({ length: COLUMNS }, (_, column) => {
    const cell = line.getCell(column)!;
    return { text: cell.getWidth() === 0 ? "" : cell.getChars() || " ", style: cellStyle(cell, palette) };
  });
  for (let at = cells.map(cell => cell.text).join("").indexOf(root); at !== -1; at = cells.map(cell => cell.text).join("").indexOf(root)) {
    const { style } = cells[at]!;
    const rest = cells.map(cell => cell.text).join("").slice(at + root.length);
    const tail = /^.*?(?= {2}| ?│|$)/.exec(rest)![0].length;
    const moved = cells.slice(at + root.length, at + root.length + tail);
    const short = [..."~/code"].map(text => ({ text, style }));
    const blanks = Array.from({ length: root.length - short.length }, () => ({ text: " ", style }));
    cells.splice(at, root.length + tail, ...short, ...moved, ...blanks);
  }
  // The font has no frame or symbol characters; the substitutes have another
  // width, so each of them gets its own span at its own column.
  let html = "";
  for (let from = 0; from < cells.length;) {
    let to = from + 1;
    if (plain(cells[from]!.text)) while (to < cells.length && cells[to]!.style === cells[from]!.style && plain(cells[to]!.text)) to++;
    const text = cells.slice(from, to).map(cell => cell.text).join("");
    html += `<span style="left:${from * CELL.width}px;width:${(to - from) * CELL.width}px;${cells[from]!.style}">${escapeHtml(text)}</span>`;
    from = to;
  }
  return html;
}

/** `join`: a running server to connect to, instead of a server of its own. */
export type TuiGalleryOptions = {
  scheme: Scheme;
  demoEnv?: Record<string, string>;
  join?: { readonly root: string; readonly project: string; readonly stateDir: string };
};

export async function openTuiGallery(browser: Browser, options: TuiGalleryOptions): Promise<TuiGallerySession> {
  const palette: Palette = { ...PALETTES[options.scheme] };
  const root = await realpath(await mkdtemp(join(tmpdir(), "schaltpult-tui-shots-")));
  const stateDir = options.join?.stateDir ?? join(root, "state");
  const project = options.join?.project ?? join(root, PROJECT_NAME);
  let child: ChildProcess | undefined;
  let context: BrowserContext | undefined;
  let timer: NodeJS.Timeout | undefined;

  const dispose = async (): Promise<void> => {
    clearInterval(timer);
    await context?.close().catch(() => {});
    if (child !== undefined && child.exitCode === null) {
      // The terminal goes away; the client then ends its own server.
      const gone = new Promise(resolve => child!.once("exit", resolve));
      child.kill("SIGHUP");
      await Promise.race([gone, pause(10_000).then(() => child!.kill("SIGKILL"))]);
    }
    await pause(300);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  try {
    const config = join(root, "agents.json");
    if (options.join === undefined) {
      await writeDemoProject(project);
      await mkdir(stateDir);
      await writeFile(join(stateDir, "projects.json"), JSON.stringify({
        version: 1,
        projects: [projectEntry(project)],
      }));
      // The consent question shows the literal command: make it a short one.
      const bin = join(root, "bin");
      await mkdir(bin);
      await writeFile(join(bin, "demo-agent"), `#!/bin/sh\nexec "${process.execPath}" "${DEMO_AGENT}"\n`);
      await chmod(join(bin, "demo-agent"), 0o755);
      // Agents get the environment of a login shell, which sets its own PATH.
      await writeFile(join(root, ".profile"), `PATH="${bin}:$PATH"; export PATH\n`);
      await writeFile(config, JSON.stringify(demoAgents(options.demoEnv, { variant: "tui" })));
    }

    const emulator = new Terminal({ cols: COLUMNS, rows: ROWS, allowProposedApi: true });
    const { NO_COLOR: _noColor, SSH_CONNECTION: _ssh, ...env } = process.env;
    const programFlag = options.join === undefined ? `--config ${posixQuote(config)}` : `--project ${posixQuote(project)}`;
    const command = `stty rows ${ROWS} cols ${COLUMNS}; exec ${posixQuote(process.execPath)} ${posixQuote(join(process.cwd(), "dist/tui/main.js"))} ${programFlag}`;
    const program = spawn("script", ["-qfec", command, "/dev/null"], {
      cwd: project,
      stdio: ["pipe", "pipe", "inherit"],
      env: {
        ...env, HOME: root, SHELL: "/bin/sh", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", TZ: "UTC",
        SCHALTPULT_STATE_DIR: stateDir, SCHALTPULT_SHOTS_CLOCK: SHOTS_CLOCK_ISO,
        NODE_OPTIONS: `--import=${FIXED_CLOCK}`, NODE_NO_WARNINGS: "1",
      },
    });
    child = program;
    let dirty = true;
    program.stdout.on("data", (chunk: Buffer) => emulator.write(chunk, () => { dirty = true; }));
    emulator.onData(data => program.stdin.write(data)); // answers to the program's questions
    followScreenColors(emulator, palette, data => program.stdin.write(data));

    context = await browser.newContext({ viewport: VIEWPORT, colorScheme: options.scheme });
    const page = await context.newPage();
    const font = (await readFile(FONT)).toString("base64");
    const left = Math.floor((VIEWPORT.width - COLUMNS * CELL.width) / 2);
    const top = Math.floor((VIEWPORT.height - ROWS * CELL.height) / 2);
    await page.setContent(`<!doctype html><style>
      @font-face { font-family: Shot; src: url(data:font/woff2;base64,${font}); font-weight: 100 800; }
      body { margin: 0; background: ${palette.bg}; overflow: hidden; }
      #screen { position: absolute; left: ${left}px; top: ${top}px; font: 25px/${CELL.height}px Shot, monospace; font-variant-ligatures: none; }
      .line { position: relative; height: ${CELL.height}px; white-space: pre; }
      .line span { position: absolute; top: 0; height: ${CELL.height}px; }
      .mark { position: absolute; }
      body { user-select: none; }
    </style><div id="screen">${"<div class=line></div>".repeat(ROWS)}</div>`);
    await page.evaluate(() => document.fonts.load("25px Shot").then(() => undefined));
    await page.exposeFunction("terminalMouse", (kind: "down" | "drag" | "up", button: number, x: number, y: number) => {
      const column = Math.floor((x - left) / CELL.width) + 1;
      const row = Math.floor((y - top) / CELL.height) + 1;
      program.stdin.write(`\x1b[<${button + (kind === "drag" ? 32 : 0)};${column};${row}${kind === "up" ? "m" : "M"}`);
    });
    await page.evaluate(() => {
      const { terminalMouse } = window as unknown as { terminalMouse(kind: string, button: number, x: number, y: number): Promise<void> };
      const send = (kind: string) => (event: MouseEvent): void => void terminalMouse(kind, kind === "drag" ? 0 : event.button, event.clientX, event.clientY);
      document.addEventListener("mousedown", send("down"));
      document.addEventListener("mouseup", send("up"));
      document.addEventListener("contextmenu", event => event.preventDefault());
      document.addEventListener("mousemove", event => { if (event.buttons === 1) send("drag")(event); });
    });

    let shown: string[] = [];
    let drawing: Promise<void> = Promise.resolve();
    const draw = (): Promise<void> => drawing = drawing.then(async () => {
      if (!dirty) return;
      dirty = false;
      const next = Array.from({ length: ROWS }, (_, row) => rowHtml(emulator, row, palette, options.join?.root ?? root));
      const changes = next.flatMap((html, row) => html === shown[row] ? [] : [[row, html] as const]);
      shown = next;
      await page.evaluate(({ rows, background }) => {
        document.body.style.background = background;
        const lines = document.querySelectorAll(".line");
        for (const [row, html] of rows) lines[row]!.innerHTML = html;
      }, { rows: changes, background: palette.bg });
    });
    timer = setInterval(() => { draw().catch(() => {}); }, 40);

    const lines = (): string[] => Array.from({ length: ROWS }, (_, row) =>
      emulator.buffer.active.getLine(emulator.buffer.active.viewportY + row)?.translateToString(true) ?? "");
    const text = (): string => lines().join("\n");
    const session: TuiGallerySession = {
      page, root, text, dispose,
      cell: (column, row) => ({ x: left + (column + 0.5) * CELL.width, y: top + (row + 0.5) * CELL.height }),
      press: data => { program.stdin.write(data); },
      async type(value, delayMs = 0) {
        for (const character of value) {
          program.stdin.write(character);
          await pause(delayMs);
        }
      },
      async waitFor(wanted, timeoutMs = 20_000) {
        const end = Date.now() + timeoutMs;
        while (!(typeof wanted === "string" ? text().includes(wanted) : wanted.test(text()))) {
          if (Date.now() > end || program.exitCode !== null) throw new Error(`No ${String(wanted)} on the screen:\n${text()}`);
          await pause(20);
        }
      },
      async waitForNo(wanted, timeoutMs = 20_000) {
        const end = Date.now() + timeoutMs;
        while (typeof wanted === "string" ? text().includes(wanted) : wanted.test(text())) {
          if (Date.now() > end || program.exitCode !== null) throw new Error(`Still ${String(wanted)} on the screen:\n${text()}`);
          await pause(20);
        }
      },
      focus(wanted, height) {
        const all = lines();
        const row = all.findLastIndex(line => line.includes(wanted));
        if (row === -1) throw new Error(`No ${wanted} on the screen:\n${text()}`);
        const region = regionAt(all, row, all[row]!.indexOf(wanted));
        const px = (cells: Cells): Box => ({
          x: left + cells.left * CELL.width, y: top + cells.top * CELL.height,
          width: (cells.right - cells.left) * CELL.width, height: (cells.bottom - cells.top) * CELL.height,
        });
        const keep = px(region);
        const rows = region.bottom - region.top;
        if (region.framed && rows > FOCUS_ROWS) {
          // A tall window is shown whole, with a margin.
          const width = Math.min(VIEWPORT.width, Math.max(keep.width + 2 * CELL.width, (keep.height + 2 * CELL.height) * FOCUS_ASPECT));
          const size = { width: Math.round(width), height: Math.round(width / FOCUS_ASPECT) };
          const inside = (from: number, length: number, limit: number): number => Math.round(Math.min(Math.max(0, from), limit - length));
          return { keep, clip: {
            ...size,
            x: inside(keep.x + (keep.width - size.width) / 2, size.width, VIEWPORT.width),
            y: inside(keep.y + (keep.height - size.height) / 2, size.height, VIEWPORT.height),
          } };
        }
        // One cell of margin at the left, and above the first line.
        const middle = region.framed ? region.top + rows / 2 : row + height / 2;
        const first = Math.max(-1, Math.min(Math.round(middle - FOCUS_ROWS / 2), (region.framed ? ROWS : region.bottom) - FOCUS_ROWS));
        return { keep, clip: px({ left: region.left - 1, top: first, right: region.left - 1 + FOCUS_COLUMNS, bottom: first + FOCUS_ROWS }) };
      },
      async click(wanted, first = false) {
        await session.drawn();
        await (await session.at(wanted, 1, wanted.length, first)).click();
      },
      async rightClick(wanted, first = false) {
        await session.drawn();
        await (await session.at(wanted, 1, wanted.length, first)).click({ button: "right" });
      },
      async wheelUpTo(wanted, stepMs = 40) {
        for (let step = 0; step < 60 && !wanted.test(text()); step++) {
          program.stdin.write("\x1b[<64;80;12M");
          await pause(stepMs);
        }
        if (!wanted.test(text())) throw new Error(`No ${String(wanted)} above:\n${text()}`);
      },
      async drawn() {
        await pause(150); // the client draws at most every 50 ms
        await draw();
      },
      async at(wanted, height = 1, width = wanted.length, first = false) {
        const all = lines();
        const row = first ? all.findIndex(line => line.includes(wanted)) : all.findLastIndex(line => line.includes(wanted));
        if (row === -1) throw new Error(`No ${wanted} on the screen:\n${text()}`);
        return session.mark(all[row]!.indexOf(wanted), row, height, width);
      },
      async mark(column, row, height = 1, width = 1) {
        const id = `mark-${row}-${column}-${width}-${height}`;
        await page.evaluate(({ id, style }) => {
          document.getElementById(id)?.remove();
          const mark = document.createElement("div");
          mark.id = id;
          mark.className = "mark";
          mark.style.cssText = style;
          document.body.append(mark);
        }, { id, style: `left:${left + column * CELL.width}px;top:${top + row * CELL.height}px;width:${Math.min(width, COLUMNS - column) * CELL.width}px;height:${height * CELL.height}px` });
        return page.locator(`#${id}`);
      },
    };
    if (options.join === undefined) await session.waitFor(COMMAND_COPY["projects.choose"].label);
    await session.waitFor(PROJECT_NAME);
    await session.drawn();
    return session;
  } catch (error) {
    await dispose();
    throw error;
  }
}
