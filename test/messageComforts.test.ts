// The shared rules behind the texts that other places put into the message
// box, the context notice, the summary at the unread mark, saved prompts and
// files after an `@`.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { createSavedPrompts, savedPromptsAnswer, type SavedPromptsStorage } from "../src/chat/savedPrompts.js";
import { chatFilesFrame } from "../src/files/chatFiles.js";
import { awaySummary, awayText } from "../src/presentation/awaySummary.js";
import { createContextNotices } from "../src/presentation/contextNotice.js";
import { applyFileMatch, createFileMatcher, fenced, fileReference, typedFilePath } from "../src/presentation/fileReferences.js";
import { filePart, problemPart, quoted, selectionPart, withPart } from "../src/presentation/messageParts.js";
import { createReviewNotes, notePlace, reviewNotesText } from "../src/presentation/reviewNotes.js";
import { searchSavedPrompts } from "../src/presentation/savedPromptsView.js";
import { createReadStates } from "../src/server/readState.js";
import { linesOf, pathForAgent } from "../src/vscode/editorPlaces.js";

describe("files after an @", () => {
  const files: Record<string, { name: string; kind: "file" | "dir" }[]> = {
    "": [{ name: "src", kind: "dir" }, { name: "my-src.txt", kind: "file" }, { name: "a b.txt", kind: "file" }],
    src: [{ name: "main.ts", kind: "file" }],
  };

  it("finds names, those that begin with the typed text first, and lists only known directories", async () => {
    const asked: string[] = [];
    const match = createFileMatcher(async directory => { asked.push(directory); return (files[directory] ?? []) as never; });
    assert.deepEqual((await match("SRC")).map(found => found.value), ["@src/", "@my-src.txt"]);
    assert.deepEqual((await match("")).map(found => found.name), ["src/", "my-src.txt"], "a name with a space is no token");
    assert.deepEqual(await match("types/node"), []);
    assert.ok(!asked.includes("types"));
    assert.deepEqual((await match("src/ma")).map(found => found.value), ["@src/main.ts"]);
  });

  it("replaces the token at the cursor and goes on inside a directory", () => {
    assert.equal(typedFilePath("see @src/m"), "src/m");
    assert.equal(typedFilePath("mail a@b"), undefined);
    const file = { value: "@src/main.ts", name: "main.ts", directory: false };
    assert.deepEqual(applyFileMatch("see @ma now", 7, "ma", file), { text: "see @src/main.ts now", cursor: 17 });
    assert.deepEqual(applyFileMatch("@s", 2, "s", { value: "@src/", name: "src/", directory: true }), { text: "@src/", cursor: 5 });
  });

  it("answers the listing of the chat's directory and nothing outside it", async () => {
    const root = await mkdtemp(join(tmpdir(), "schaltpult-chat-files-"));
    try {
      await mkdir(join(root, "chat", "src"), { recursive: true });
      await writeFile(join(root, "secret.txt"), "x");
      await writeFile(join(root, "chat", "a.txt"), "x");
      await symlink(root, join(root, "chat", "out"));
      const names = async (path: string): Promise<string[]> => {
        const frame = await chatFilesFrame("c", join(root, "chat"), path);
        assert.ok(frame.t === "chat-files" && frame.path === path);
        return frame.entries.map(entry => entry.name);
      };
      assert.ok((await names("")).includes("src"));
      assert.ok((await names("")).includes("a.txt"));
      for (const path of ["..", "out", "/", "missing"]) assert.deepEqual(await names(path), [], path);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe("parts of a message", () => {
  it("quotes, and adds below what is there", () => {
    assert.equal(quoted("\none\r\n\ntwo  \n"), "> one\n>\n> two\n\n");
    assert.equal(quoted("  \n"), "");
    assert.equal(withPart("draft \n", "> q\n\n"), "draft\n\n> q\n\n");
    assert.equal(withPart(" ", "x"), "x");
  });

  it("names files, lines and problems so that the agent can read them", () => {
    assert.equal(fileReference("src/a.ts", { first: 3, last: 3 }), "@src/a.ts line 3");
    assert.equal(fileReference("my file.ts", { first: 3, last: 7 }), "`my file.ts` lines 3-7");
    assert.equal(filePart(["a", "b/"]), "@a @b/ ");
    assert.equal(selectionPart("a.ts", { first: 1, last: 2 }, "x\ny\n", "ts"), "@a.ts lines 1-2\n```ts\nx\ny\n```\n");
    assert.equal(fenced("a ```` b"), "`````\na ```` b\n`````");
    assert.equal(problemPart("a.ts", [{ severity: "error", message: "No\n  good", source: "ts", lines: { first: 4, last: 4 } }]), "@a.ts line 4: error (ts): No good\n");
  });

  it("names a place of the editor from the chat's directory", () => {
    assert.equal(pathForAgent("/w", "/w/src/a.ts"), "src/a.ts");
    assert.equal(pathForAgent("/w", "/w"), ".");
    assert.equal(pathForAgent("/w", "/other/a.ts"), "/other/a.ts");
    assert.equal(pathForAgent("/w", "/w/..a"), "..a");
    assert.equal(pathForAgent("C:\\w", "C:\\w\\src\\a.ts", win32), "src/a.ts");
    assert.equal(pathForAgent("C:\\w", "D:\\a.ts", win32), "D:/a.ts");
    assert.deepEqual(linesOf({ start: { line: 0 }, end: { line: 2, character: 0 } }), { first: 1, last: 2 });
    assert.deepEqual(linesOf({ start: { line: 4 }, end: { line: 4, character: 0 } }), { first: 5, last: 5 });
  });

  it("makes one message of the comments on changes", () => {
    const notes = createReviewNotes();
    assert.equal(notes.add({ path: "a.ts", lines: [], text: "x" }), undefined);
    assert.equal(notes.add({ path: "a.ts", lines: [{ op: "+", text: "x", newNo: 1 }], text: " " }), undefined);
    notes.add({ path: "a.ts", lines: [{ op: "-", text: "old", oldNo: 4 }, { op: "+", text: "new", newNo: 5 }], text: "Keep the old one" });
    const removed = notes.add({ path: "b.ts", lines: [{ op: "-", text: "gone", oldNo: 9 }], text: "Why?" })!;
    assert.equal(notePlace(removed), "@b.ts line 9 (removed)");
    assert.equal(reviewNotesText(notes.list()), "@a.ts line 5\n```diff\n-old\n+new\n```\nKeep the old one\n\n@b.ts line 9 (removed)\n```diff\n-gone\n```\nWhy?\n");
    notes.remove(removed.id);
    assert.equal(notes.list().length, 1);
  });
});

describe("context notice", () => {
  const usage = (used: number) => ({ used, size: 100 }) as never;

  it("comes at 80 percent, stays away once dismissed, and returns after the agent made room", () => {
    const notices = createContextNotices();
    const of = (used: number) => notices.of("c", usage(used), [{ name: "compact", description: "" }]);
    assert.equal(of(79), undefined);
    assert.match(of(80)!.text, /80% full/);
    assert.equal(of(80)!.compact, "compact");
    notices.dismiss("c");
    assert.equal(of(95), undefined);
    assert.notEqual(notices.of("other", usage(95), null), undefined);
    assert.equal(of(30), undefined);
    assert.notEqual(of(85), undefined);
  });

  it("says nothing without numbers and offers no command the agent lacks", () => {
    const notices = createContextNotices();
    assert.equal(notices.of("c", null, null), undefined);
    assert.equal(notices.of("c", usage(90), [{ name: "clear", description: "" }])!.compact, undefined);
  });
});

describe("summary since the last view", () => {
  const items = [
    { id: "0", type: "agent", text: "seen" },
    { id: "1", type: "agent", text: "a" },
    { id: "2", type: "tool", status: "done", title: "Edit", diffs: [{ path: "a.ts", oldText: "x\n", newText: "y\n" }] },
    { id: "3", type: "tool", status: "failed", title: "Run" },
    { id: "4", type: "agent", text: "b" },
    { id: "5", type: "user", text: "q" },
    { id: "6", type: "agent", text: "c" },
  ];

  it("counts answers, files, failures and questions from the marked row on", () => {
    assert.equal(awayText(awaySummary(items, "1", 1)), "New since your last view: 2 answers, 1 file changed, 1 tool failed, 1 question waiting");
    assert.equal(awayText(awaySummary(items, "6", 0)), "New since your last view: 1 answer");
  });

  it("stays the plain sentence when there is nothing to count or the row is gone", () => {
    assert.equal(awayText(awaySummary([{ id: "n", type: "notice" }], "n", 0)), "New since your last view");
    assert.equal(awayText(awaySummary(items, "gone", 3)), "New since your last view");
  });
});

describe("saved prompts", () => {
  function memory(first?: unknown) {
    const state: { document: unknown; writes: number } = { document: first, writes: 0 };
    const storage: SavedPromptsStorage = { load: async () => state.document, save: async document => { state.document = structuredClone(document); state.writes++; } };
    return { state, storage };
  }

  it("adds, replaces by name whatever its case, sorts and removes", async () => {
    const { storage } = memory();
    const store = createSavedPrompts(storage);
    await store.set("  Write   tests ", "one");
    await store.set("Fix", "two");
    assert.deepEqual(await store.set("write TESTS", "three"), { prompts: [{ name: "Fix", text: "two" }, { name: "write TESTS", text: "three" }] });
    assert.deepEqual((await savedPromptsAnswer(store, { command: "chat/saved-prompt-remove", name: "Fix" })).prompts.map(prompt => prompt.name), ["write TESTS"]);
    assert.deepEqual(searchSavedPrompts((await store.answer()).prompts, "three write").length, 1);
  });

  it("refuses an empty name or text, and never replaces a list it cannot read", async () => {
    const { state, storage } = memory({ version: 99, prompts: "?" });
    const store = createSavedPrompts(storage);
    assert.match((await store.set("a", "b")).problem!, /could not be changed/);
    assert.equal(state.writes, 0);
    state.document = undefined;
    assert.match((await store.set(" ", "b")).problem!, /name/);
    assert.match((await store.set("a", " ")).problem!, /empty/);
    assert.equal(state.writes, 0);
  });

  it("writes nothing after a reset began", async () => {
    const { state, storage } = memory();
    const store = createSavedPrompts(storage);
    store.latch();
    assert.match((await store.set("a", "b")).problem!, /reset/);
    assert.equal(state.writes, 0);
  });
});

describe("a chat marked as unread", () => {
  it("stays unread through acknowledgements until it is opened", () => {
    const states = createReadStates();
    states.noteAppend("c", 1, "i1");
    states.ack("c", 1);
    states.markUnread("c");
    assert.equal(states.unread("c"), true);
    states.ack("c", 1);
    states.noteAppend("c", 2, "i2");
    states.ack("c", 2);
    assert.equal(states.unread("c"), true);
    states.opened("c");
    assert.equal(states.unread("c"), false);
  });
});
