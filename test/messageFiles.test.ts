// The message as a file in an editor tab.
import assert from "node:assert/strict";
import { createMessageFiles } from "../src/vscode/messageFiles.js";

describe("a message in an editor tab", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it("puts the saved text into the box without the editor's last line break", () => {
    const saved: string[] = [];
    const files = createMessageFiles({ save: (chatId, text) => { saved.push(`${chatId}:${text}`); return "saved"; } });
    const path = files.put("c/1", "Message.md", "draft");
    assert.equal(new TextDecoder().decode(files.read(path)), "draft");
    const before = files.stat(path)!.mtime;
    assert.equal(files.write(path, bytes("a\r\nb\n")), undefined);
    assert.deepEqual(saved, ["c/1:a\nb"]);
    assert.ok(files.stat(path)!.mtime > before);
    files.drop(path);
    assert.equal(files.read(path), undefined);
    assert.match(files.write(path, bytes("x"))!, /no longer open/);
  });

  it("keeps the text in the tab when the box cannot take it", () => {
    let outcome: "closed" | "too-long" = "closed";
    const files = createMessageFiles({ save: () => outcome });
    const path = files.put("c", "Message.md", "draft");
    assert.match(files.write(path, bytes("x"))!, /closed/);
    outcome = "too-long";
    assert.match(files.write(path, bytes("x"))!, /too long/);
    assert.equal(new TextDecoder().decode(files.read(path)), "draft");
  });
});
