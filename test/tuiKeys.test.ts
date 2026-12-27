// The "Keys" menu: every key in one list, changed by pressing the new one.

import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeymap, pressedKey, type PressedKey } from "../src/tui/keymap.js";
import { withKeyAt } from "../src/tui/keysPage.js";
import { changeTuiKeys, readTuiSettings } from "../src/tui/tuiSettings.js";
import { joinTui, startTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { KEYS } from "./support/virtualTerminal.js";

const F11 = "\x1b[23~";
const pastGuard = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 450));

describe("terminal client: changing keys", () => {
  let directory = "";
  let path = "";
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "tui-keys-")); path = join(directory, "tui-settings.json"); });
  afterEach(() => rm(directory, { recursive: true }));

  it("names what the terminal sends, and nothing for the mouse", () => {
    assert.deepEqual([F11, "\x07", "\x1bt", KEYS.escape].map(data => pressedKey(data)?.label), ["F11", "Ctrl+G", "Alt+T", "Esc"]);
    assert.equal(pressedKey("\x1b[<0;3;4M"), undefined);
  });

  it("puts a key at its place, and exchanges two of one action", () => {
    const [a, b, c] = ["f1", "f2", "f3"].map(id => ({ id, label: id }) as PressedKey) as [PressedKey, PressedKey, PressedKey];
    assert.deepEqual(withKeyAt([a, b], 0, c), [c, b]);
    assert.deepEqual(withKeyAt([a], 1, c), [a, c]);
    assert.deepEqual(withKeyAt([a, b], 0, b), [b, a]);
    assert.deepEqual(withKeyAt([a], 1, a), [a]);
  });

  it("keeps the rest of the file, also behind a link, and takes a change back", async () => {
    const real = join(directory, "real.json");
    await writeFile(real, '{"colors":{"accent":"blue"},"keys":{"find":"f11"},"other":1}');
    await symlink(real, path);
    assert.equal(changeTuiKeys(path, { menu: ["ctrl+g", "f5"] }).name("menu"), "Ctrl+G");
    assert.deepEqual(JSON.parse(await readFile(real, "utf8")), { colors: { accent: "blue" }, keys: { find: "f11", menu: ["ctrl+g", "f5"] }, other: 1 });
    assert.ok((await lstat(path)).isSymbolicLink());
    assert.equal(changeTuiKeys(path, { menu: undefined }).name("menu"), "F5");
    assert.equal(readTuiSettings(path).keys.name("find"), "F11");
  });

  it("keeps the mode of the file", async () => {
    await writeFile(path, "{}");
    for (const mode of [0o664, 0o600]) {
      await chmod(path, mode);
      changeTuiKeys(path, { menu: ["ctrl+g", "f5"] });
      assert.equal((await stat(path)).mode & 0o777, mode);
    }
  });

  it("writes nothing when a key cannot be used, an action would have none, or the file is broken", async () => {
    await writeFile(path, "{}");
    for (const [changes, reason] of [
      [{ menu: ["m"] }, /needed for something else/], [{ find: ["f5"] }, /No key is left for menu/], [{ menu: ["ctrl+c"] }, /needed for something else/],
    ] as const) assert.throws(() => changeTuiKeys(path, changes), reason);
    assert.equal(await readFile(path, "utf8"), "{}");
    await writeFile(path, "{ broken");
    assert.throws(() => changeTuiKeys(path, { menu: ["f11"] }), /cannot be read/);
    assert.equal(await readFile(path, "utf8"), "{ broken");
  });

  it("lists every action with its first and other keys", () => {
    const rows = createKeymap({ menu: "f11" }).rows();
    assert.deepEqual(rows.find(({ action }) => action === "findInChat")!.keys.map(({ label }) => label), ["F12", "Alt+K", "Ctrl+Shift+F"]);
    const menu = rows.find(({ action }) => action === "menu")!;
    assert.deepEqual([menu.own, menu.keys[0]!.label, menu.usual[0]!.label], [true, "F11", "F5"]);
  });

  describe("in the menu", function () {
    this.timeout(40_000);
    let server: TuiServer;
    let tui: RunningTui | undefined;
    afterEach(async () => { await tui?.quit(); tui = undefined; await server.dispose(); });

    it("changes a key by pressing it, asks before it takes one, and cycles a display mode", async () => {
      server = await startTuiServer();
      tui = joinTui(server, { rows: 40, changeKeys: changes => changeTuiKeys(path, changes) });
      const { terminal } = tui;
      await terminal.waitForText("Connected");
      await terminal.click("F5 menu");
      await terminal.click("Display");
      await terminal.click("Keys: show and change");
      await terminal.waitForText(/F2 +Ctrl\+P +Go to the chat list/);
      await terminal.click("Go to the chat list");
      await terminal.waitForText(/Second key….*Ctrl\+P/);
      await terminal.click("First key");
      await terminal.waitForText("Press the new key");
      terminal.press("m");
      await terminal.waitForText("needed for something else");
      terminal.press(KEYS.f5);
      await terminal.waitForText("is the only key for");
      terminal.press(KEYS.ctrlO);
      await terminal.waitForText("Ctrl+O is in use");
      await pastGuard();
      await terminal.click("Choose another key");
      await terminal.waitForText("Press the new key");
      terminal.press(F11);
      await terminal.waitForText(/First key….*F11/);
      await terminal.waitForText("F11 chats");
      await terminal.click("Second key");
      await terminal.waitForText("Press the new key");
      terminal.press(KEYS.ctrlO);
      await terminal.waitForText("Ctrl+O is in use");
      await pastGuard();
      await terminal.click("Use it here instead");
      await terminal.waitForText(/Second key….*Ctrl\+O/);
      assert.deepEqual((JSON.parse(await readFile(path, "utf8")) as { keys: object }).keys, { chats: ["f11", "ctrl+o"], projects: "f3" });
      await terminal.click("Second key");
      await terminal.waitForText("Press the new key");
      terminal.press(KEYS.escape);
      await terminal.waitForText("Use the usual keys");
      await terminal.click("Use the usual keys");
      await terminal.waitForText("F2 chats");
      terminal.press(KEYS.escape);
      await terminal.waitForText(/F2 +Ctrl\+P +Go to the chat list/);
      terminal.press(KEYS.escape);
      terminal.press(KEYS.escape);
      terminal.press(KEYS.escape);
      await terminal.waitForNoText("Letters: filter");
      terminal.press("\x1bt");
      await terminal.waitForText("Tool calls: Collapsed");
      terminal.press("\x1br");
      await terminal.waitForText("Reasoning: Collapsed");
    });
  });
});
