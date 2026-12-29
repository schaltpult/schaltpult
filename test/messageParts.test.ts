// The shared rules behind texts put into the message box.
import assert from "node:assert/strict";
import { win32 } from "node:path";
import { fenced, fileReference } from "../src/presentation/fileReferences.js";
import { filePart, problemPart, quoted, selectionPart, withPart } from "../src/presentation/messageParts.js";
import { createReviewNotes, notePlace, reviewNotesText } from "../src/presentation/reviewNotes.js";
import { linesOf, pathForAgent } from "../src/vscode/editorPlaces.js";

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
