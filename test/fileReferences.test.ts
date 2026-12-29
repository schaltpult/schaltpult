// The shared rules behind files after an @ and message parts.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatFilesFrame } from "../src/files/chatFiles.js";
import { applyFileMatch, createFileMatcher, typedFilePath } from "../src/presentation/fileReferences.js";
import type { FilesEntryView } from "../src/files/contract.js";

describe("files after an @", () => {
  const files: Record<string, FilesEntryView[]> = {
    "": [
      { name: "src", kind: "dir", symlink: false },
      { name: "my-src.txt", kind: "file", symlink: false },
      { name: "a b.txt", kind: "file", symlink: false },
    ],
    src: [{ name: "main.ts", kind: "file", symlink: false }],
  };

  it("finds names, those that begin with the typed text first, and lists only known directories", async () => {
    const asked: string[] = [];
    const match = createFileMatcher(async directory => { asked.push(directory); return files[directory] ?? []; });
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

  it("keeps the space after a completed directory and puts the cursor right after its path", () => {
    const dir = { value: "@src/lib/", name: "lib/", directory: true };
    assert.deepEqual(applyFileMatch("see @sr now", 7, "sr", dir), { text: "see @src/lib/ now", cursor: 13 });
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
