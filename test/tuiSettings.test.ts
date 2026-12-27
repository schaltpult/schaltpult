// The terminal client's own keys, colours and small files.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createKeymap } from "../src/tui/keymap.js";
import { editText } from "../src/tui/messageFile.js";
import { createTheme } from "../src/tui/theme.js";
import { parseTuiSettings, prepareTuiSettings, readTuiSettings } from "../src/tui/tuiSettings.js";
import { createUnreadLine } from "../src/tui/unreadLine.js";
import { openViewSettings } from "../src/tui/viewSettings.js";

describe("terminal client: own keys and colours", () => {
  const withKeys = (keys: unknown) => parseTuiSettings(JSON.stringify({ keys }));

  it("uses the chosen keys, and names them in the help and the status line", () => {
    const { keys, problems } = withKeys({ menu: "Ctrl+G", find: ["f10", "alt+f"] });
    assert.deepEqual(problems, []);
    assert.equal(keys.action("\x07"), "menu");
    assert.equal(keys.action("\x1b[15~"), undefined, "F5 is free now");
    assert.equal(keys.action("\x1b[21~"), "find");
    assert.equal(keys.action("\x1bf"), "find");
    assert.equal(keys.name("menu"), "Ctrl+G");
    assert.deepEqual(keys.statusHints().map(({ text }) => text.split(" ")[0]), ["F1", "F2", "F3", "F4", "F6", "F8", "Ctrl+G", "Ctrl+C"], "function keys by number, then the others");
    assert.ok(keys.statusHints().some(({ text }) => text === "Ctrl+G menu"));
    assert.ok(keys.helpRows().some(([names]) => names === "F10, Alt+F"));
  });

  it("gives a usual key of another action away, and says when none is left", () => {
    const { keys, problems } = withKeys({ find: "f5" });
    assert.equal(keys.action("\x1b[15~"), "find");
    assert.deepEqual(problems, ["No key is left for menu."]);
    assert.equal(withKeys({ find: "f2" }).keys.name("chats"), "Ctrl+P");
  });

  for (const [what, keys, reason] of [
    ["an unknown action", { jump: "f5" }, /There is no action "jump"/],
    ["something that is no key", { menu: "hyper+x" }, /is not a key/],
    ["a letter that is typed", { menu: "m" }, /needed for something else/],
    ["a capital letter", { menu: "shift+m" }, /needed for something else/],
    ["the key that quits", { menu: "ctrl+c" }, /needed for something else/],
    ["a key that is Enter", { menu: "ctrl+m" }, /send this for Enter/],
    ["a key chosen twice", { menu: "f12", find: "f12" }, /already the key for menu/],
    ["no key at all", { quit: [] }, undefined],
    ["a number", { menu: 5 }, /is not a key/],
  ] as const) {
    it(`leaves out ${what}, and the usual keys stay`, () => {
      const { keys: map, problems } = withKeys(keys);
      if (reason === undefined) assert.deepEqual(problems, []);
      else { assert.equal(problems.length, 1); assert.match(problems[0]!, reason); }
      assert.equal(map.action("\x03"), "quit");
      if (!("find" in keys)) assert.equal(map.action("\x1b[15~"), "menu");
    });
  }

  it("the usual table is complete and without two uses of one key", () => {
    const problems: string[] = [];
    const keys = createKeymap({}, problem => problems.push(problem));
    assert.deepEqual(problems, []);
    assert.equal(keys.helpRows()[0]![0], "F1");
    assert.equal(keys.action("\x1b[1;2A"), "previousMessage");
    assert.equal(keys.action("\x12"), "earlierMessages");
  });

  it("uses the chosen colours, but none with NO_COLOR", () => {
    const { colors, problems } = parseTuiSettings('{"colors":{"accent":"blue","error":208,"warning":"pink","border":"red"}}');
    assert.deepEqual(colors, { accent: "blue", error: 208 });
    assert.equal(problems.length, 2);
    const theme = createTheme({}, colors);
    assert.equal(theme.accent("x"), "\x1b[34mx\x1b[39m");
    assert.equal(theme.error("x"), "\x1b[38;5;208mx\x1b[39m");
    assert.equal(theme.warning("x"), "\x1b[33mx\x1b[39m");
    assert.equal(createTheme({ NO_COLOR: "1" }, colors).accent("x"), "x");
  });

  it("starts without a file and with a broken one, and never overwrites one", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "tui-settings-")), "deep", "tui-settings.json");
    try {
      assert.deepEqual(readTuiSettings(path).problems, []);
      prepareTuiSettings(path);
      assert.deepEqual(readTuiSettings(path).problems, []);
      await writeFile(path, "{ broken\x1b[31m");
      prepareTuiSettings(path);
      const { problems } = readTuiSettings(path);
      assert.match(problems.join(), /^The file is not used/);
      assert.doesNotMatch(problems.join(), /\x1b/);
      assert.equal(await readFile(path, "utf8"), "{ broken\x1b[31m");
    } finally {
      await rm(dirname(dirname(path)), { recursive: true });
    }
  });

  it("remembers the last place, and drops a broken one", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "tui-view-")), "tui-view.json");
    try {
      const view = await openViewSettings(path);
      view.set({ last: { directory: "/p", chatId: "c1" }, quiet: true, menuLayout: "flat" });
      await view.saved();
      const again = (await openViewSettings(path)).current();
      assert.deepEqual([again.last, again.quiet, again.menuLayout], [{ directory: "/p", chatId: "c1" }, true, "flat"]);
      await writeFile(path, '{"last":{"chatId":"c1"},"askProject":"yes","menuLayout":"diagonal"}');
      assert.deepEqual((await openViewSettings(path)).current(), { agentsHidden: false });
    } finally {
      await rm(dirname(path), { recursive: true });
    }
  });
});

describe("terminal client: the message in an editor", () => {
  it("gives the text in a private file and removes it, also after a failure", async () => {
    let used = "";
    const text = await editText("draft", async path => {
      used = path;
      assert.equal(await readFile(path, "utf8"), "draft");
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
      await writeFile(path, "a\nb\n");
    });
    assert.equal(text, "a\nb");
    assert.equal(existsSync(dirname(used)), false);
    await assert.rejects(editText("draft", async path => { used = path; throw new Error("no editor"); }), /no editor/);
    assert.equal(existsSync(dirname(used)), false);
  });
});

describe("terminal client: the line of new text", () => {
  const view = (chatId: string) => ({ t: "view", view: "show-chat", chatId }) as never;
  const snapshot = (firstUnseenItemId: string | null) => ({ t: "snapshot", chatId: "c", rev: 1, items: [], firstUnseenItemId }) as never;
  const append = (id: string) => ({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { id, type: "agent", text: "" } } }) as never;

  it("stays when the server takes its mark away, until the chat is left or answered", () => {
    const line = createUnreadLine();
    line.onFrame(view("c"), false);
    line.onFrame(snapshot("r5"), false);
    line.onFrame({ t: "unseen", chatId: "c", firstUnseen: null } as never, false);
    assert.equal(line.row(), "r5");
    line.onFrame({ t: "submission-state", chatId: "c", state: "accepted" } as never, false);
    assert.equal(line.row(), undefined);
    line.onFrame(snapshot("r6"), false);
    line.onFrame(view("other"), false);
    assert.equal(line.row(), undefined);
  });

  it("marks the first row of each absence, not what the user sees arrive", () => {
    const line = createUnreadLine();
    line.onFrame(view("c"), false);
    line.onFrame(snapshot(null), false);
    line.onFrame(append("r2"), false);
    assert.equal(line.row(), undefined);
    line.onFrame(append("r3"), true);
    line.onFrame(append("r4"), true);
    assert.equal(line.row(), "r3");
    line.onFrame(append("r5"), false);
    assert.equal(line.row(), "r3");
    line.onFrame(append("r6"), true);
    assert.equal(line.row(), "r6");
  });
});
