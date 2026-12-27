// The web app's themes in the terminal client: colours, choosing, going back.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LATTE, MOCHA } from "../src/presentation/themes.js";
import { SearchingTui } from "../src/tui/searchingTui.js";
import { createTheme, nearest256 } from "../src/tui/theme.js";
import { joinTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { createVirtualTerminal, KEYS, type VirtualTerminal } from "./support/virtualTerminal.js";

const PROFILE = { text: "rgb:cc/cc/cc", background: "rgb:00/00/00" };
const LATTE_COLORS = { text: "rgb:4c/4f/69", background: "rgb:ef/f1/f5" };
const MOCHA_COLORS = { text: "rgb:cd/d6/f4", background: "rgb:1e/1e/2e" };
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

describe("the colours of a terminal theme", () => {
  it("take the web app's values, in 24 bits or the nearest of 256", () => {
    const exact = createTheme({}, {}, true);
    assert.equal(exact.accent("x"), "\x1b[36mx\x1b[39m", "the terminal's own before a choice");
    assert.equal(exact.dim("x"), "\x1b[2mx\x1b[22m");
    exact.use(MOCHA);
    assert.equal(exact.accent("x"), "\x1b[38;2;250;179;135mx\x1b[39m");
    assert.equal(exact.dim("x"), "\x1b[38;2;147;153;178mx\x1b[39m");
    exact.use(LATTE);
    assert.equal(exact.markdown.link("x"), "\x1b[38;2;170;68;7mx\x1b[39m", "whoever kept the function draws the new colour");
    exact.use(undefined);
    assert.equal(exact.accent("x"), "\x1b[36mx\x1b[39m");

    const coarse = createTheme({}, {}, false);
    coarse.use(MOCHA);
    assert.equal(coarse.accent("x"), "\x1b[38;5;216mx\x1b[39m");
    assert.deepEqual(["#000000", "#ffffff", "#ff0000", "#808080"].map(nearest256), [16, 231, 196, 244]);
  });

  it("mark borders, the selected row and changes like the web app, and as before without a theme", () => {
    const theme = createTheme({}, {}, true);
    assert.deepEqual([theme.border("x"), theme.selected("x"), theme.added("x"), theme.removed("x")],
      ["\x1b[2mx\x1b[22m", "\x1b[7mx\x1b[27m", "\x1b[32mx\x1b[39m", "\x1b[31mx\x1b[39m"]);
    theme.use(MOCHA);
    assert.deepEqual([theme.border("x"), theme.selected("x"), theme.added("x"), theme.removed("x")], [
      "\x1b[38;2;69;71;90mx\x1b[39m",
      "\x1b[48;2;49;50;68m\x1b[1mx\x1b[22m\x1b[49m",
      "\x1b[48;2;49;58;62m\x1b[38;2;166;227;161mx\x1b[39m\x1b[49m",
      "\x1b[48;2;60;45;63m\x1b[38;2;243;139;168mx\x1b[39m\x1b[49m",
    ]);
  });

  it("leave the user's own colours and NO_COLOR in force", () => {
    const own = createTheme({}, { accent: "blue" }, true);
    own.use(MOCHA);
    assert.equal(own.accent("x"), "\x1b[34mx\x1b[39m");
    assert.equal(own.error("x"), "\x1b[38;2;243;139;168mx\x1b[39m");
    const none = createTheme({ NO_COLOR: "1" }, {}, true);
    none.use(MOCHA);
    assert.equal(none.error("x"), "x");
    assert.equal(none.dim("x"), "\x1b[2mx\x1b[22m");
  });

  it("are taken back even when the process ends without stopping the screen", () => {
    const tui = new SearchingTui(createVirtualTerminal());
    const last = (): string => (tui as unknown as { getExitRestoreSuffix(): string }).getExitRestoreSuffix();
    tui.setScreenColors({ text: LATTE.text, background: LATTE.surface });
    assert.doesNotMatch(last(), /\x1b\]11/, "it does not have the terminal yet");
    tui.start();
    assert.match(last(), /\x1b\]110\x07\x1b\]111\x07$/);
    tui.stop();
    assert.doesNotMatch(last(), /\x1b\]11/);
  });

  it("go on after a word in another colour", () => {
    const theme = createTheme({}, {}, true);
    theme.use(MOCHA);
    assert.equal(theme.dim(`a ${theme.error("b")} c`), "\x1b[38;2;147;153;178ma \x1b[38;2;243;139;168mb\x1b[38;2;147;153;178m c\x1b[39m");
  });
});

describe("terminal client: themes", function () {
  this.timeout(40_000);
  let server: TuiServer;
  let tui: RunningTui | undefined;
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "tui-theme-"));
    server = await startTuiServer();
  });
  afterEach(async () => {
    await tui?.quit();
    tui = undefined;
    await server.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  async function open(options: Parameters<typeof joinTui>[1] = {}): Promise<VirtualTerminal> {
    tui = joinTui(server, { rows: 40, columns: 130, viewSettingsPath: join(directory, "tui-view.json"), ...options });
    await tui.terminal.waitForText("Connected");
    return tui.terminal;
  }
  async function themes(terminal: VirtualTerminal): Promise<void> {
    await terminal.click("F5 menu");
    await terminal.click("Display");
    await terminal.click("This terminal client…");
    await terminal.click("Theme…");
    await terminal.waitForText("Catppuccin Latte");
  }
  async function until(terminal: VirtualTerminal, wanted: typeof PROFILE): Promise<void> {
    for (let tries = 0; tries < 200 && (await terminal.colors()).background !== wanted.background; tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(await terminal.colors(), wanted);
  }

  it("changes text and background at once, keeps the choice, and gives the terminal its colours back", async () => {
    let during: typeof PROFILE | undefined;
    const editFile = async (): Promise<void> => { during = await tui!.terminal.colors(); };
    const terminal = await open({ editFile });
    assert.deepEqual(await terminal.colors(), PROFILE);
    await terminal.click("F4 new");
    await terminal.waitForText(/Start a new chat with[\s\S]*Scripted/);
    await terminal.click("Scripted");
    await terminal.waitForText("Allow and start");
    await pastGuard();
    await terminal.click("Allow and start");
    await terminal.waitForText(/Ready \|/);
    terminal.type("hello");
    terminal.press(KEYS.enter);
    await terminal.waitForText("Answer to: hello");

    await themes(terminal);
    await terminal.click("Catppuccin Latte");
    await until(terminal, LATTE_COLORS);
    await terminal.waitForText(/Catppuccin Latte +chosen/);
    const before = terminal.written().length;
    await terminal.click("Catppuccin Mocha");
    await until(terminal, MOCHA_COLORS);
    for (let at = 0; at < 4; at++) terminal.press(KEYS.escape);
    await terminal.waitForNoText("Catppuccin");
    // The chat was drawn before the choice; "You" stands there in the new accent.
    assert.match(terminal.written().slice(before), /\x1b\[38;(?:2;250;179;135|5;216)m[^\n]*You/);

    terminal.press("\x1be"); // Alt+E
    await until(terminal, MOCHA_COLORS);
    for (let tries = 0; tries < 200 && during === undefined; tries++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(during, PROFILE, "the editor has the usual colours");
    await until(terminal, MOCHA_COLORS);

    await tui!.quit();
    assert.deepEqual(await terminal.colors(), PROFILE);
    assert.equal((JSON.parse(await readFile(join(directory, "tui-view.json"), "utf8")) as { theme?: string }).theme, "mocha");

    const again = await open();
    await until(again, MOCHA_COLORS);
    await themes(again);
    await again.click("The terminal's own colours");
    await until(again, PROFILE);
  });

  it("stays with the terminal's colours where the background cannot change, and says so", async () => {
    const terminal = await open({ fixedColors: true });
    await themes(terminal);
    const before = terminal.written().length;
    await terminal.click("Catppuccin Latte");
    await terminal.waitForText("This terminal did not change its background");
    assert.match(terminal.written().slice(before), /\x1b\]111\x07/);
    const after = terminal.written().length;
    terminal.press(KEYS.escape);
    await terminal.waitForText("Show scrollbars");
    assert.doesNotMatch(terminal.written().slice(after), /38;2;|38;5;/);
  });

  it("changes nothing with NO_COLOR", async () => {
    const terminal = await open({ theme: createTheme({ NO_COLOR: "1" }) });
    await themes(terminal);
    await terminal.waitForText("NO_COLOR is set");
    await terminal.click("Catppuccin Latte");
    await terminal.waitForText(/Catppuccin Latte +chosen/);
    assert.deepEqual(await terminal.colors(), PROFILE);
  });
});
