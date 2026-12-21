import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fsp from "node:fs/promises";
import { mkdir, mkdtemp, readFile, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MAX_FILE_BYTES } from "../src/files/contract.js";
import { listProjectDirectory, readProjectFile, type ProjectFilesIo } from "../src/server/projectFiles.js";

const defaultIo: ProjectFilesIo = {
  open: fsp.open,
  lstat: fsp.lstat,
  realpath: fsp.realpath,
  stat: fsp.stat,
  readdir: fsp.readdir,
};

async function tempRoot(prefix = "acp-files-root-"): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

function textOf(result: Awaited<ReturnType<typeof readProjectFile>>): string {
  assert.equal(result.ok, true, `expected a read, got ${JSON.stringify(result)}`);
  return result.ok ? result.text : "";
}

describe("projectFiles.readProjectFile containment", () => {
  it("refuses traversal and host-qualified paths with zero io calls (53-WR-13)", async () => {
    const calls: string[] = [];
    const deny = (name: string) => async (): Promise<never> => {
      calls.push(name);
      throw Object.assign(new Error("unexpected io"), { code: "ENOENT" });
    };
    const io: ProjectFilesIo = {
      open: deny("open"),
      lstat: deny("lstat"),
      realpath: deny("realpath"),
      stat: deny("stat"),
      readdir: deny("readdir"),
    } as ProjectFilesIo;
    for (const candidate of ["../secret.txt", "/etc/passwd", "C:\\Windows\\win.ini", "..\\..\\secret"]) {
      const result = await readProjectFile("/project", candidate, io);
      assert.equal(result.ok, false, candidate);
    }
    assert.deepEqual(calls, [], "the lexical gate performs no filesystem call");
  });

  it("reads a regular file inside the project root", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "notes.txt"), "hello\nworld");
    const result = await readProjectFile(root, "notes.txt");
    assert.deepEqual(result, { ok: true, text: "hello\nworld", bytes: 11, lineCount: 2 });
  });

  it("follows a contained symlink and a link-to-link chain", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "sub"));
    await writeFile(join(root, "sub", "a.txt"), "inside");
    await symlink("sub/a.txt", join(root, "link.txt"));
    await symlink("link.txt", join(root, "chain.txt"));
    assert.equal(textOf(await readProjectFile(root, "link.txt")), "inside");
    assert.equal(textOf(await readProjectFile(root, "chain.txt")), "inside");
  });

  it("refuses a symlink whose target is outside the project", async () => {
    const root = await tempRoot();
    const outside = await tempRoot("acp-files-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(join(outside, "secret.txt"), join(root, "out.txt"));
    assert.deepEqual(await readProjectFile(root, "out.txt"), { ok: false, reason: "outside-project" });
  });

  it("refuses a child reached through an escaping directory symlink", async () => {
    const root = await tempRoot();
    const outside = await tempRoot("acp-files-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(root, "dirlink"));
    assert.deepEqual(await readProjectFile(root, "dirlink/secret.txt"), { ok: false, reason: "outside-project" });
  });

  it("refuses a swapped symlink between open and realpath as changed", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "A");
    await writeFile(join(root, "b.txt"), "B");
    const link = join(root, "swap.txt");
    await symlink("a.txt", link);
    let swapped = false;
    const io: ProjectFilesIo = {
      ...defaultIo,
      open: async (candidate, flags) => {
        const handle = await fsp.open(candidate, flags);
        if (!swapped && candidate === link) {
          swapped = true;
          await unlink(link);
          await symlink("b.txt", link);
        }
        return handle;
      },
    };
    assert.deepEqual(await readProjectFile(root, "swap.txt", io), { ok: false, reason: "changed" });
  });

  it("refuses a retargeted project root as project-changed", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "A");
    await rename(root, `${root}-moved`);
    assert.deepEqual(await readProjectFile(root, "a.txt"), { ok: false, reason: "project-changed" });
  });

  it("fails closed with identity-unavailable when ino is 0n, reading zero bytes", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "hello");
    let readCalled = false;
    const io: ProjectFilesIo = {
      ...defaultIo,
      open: async (candidate, flags) => {
        const handle = await fsp.open(candidate, flags);
        return {
          stat: async () => ({ isFile: () => true, size: BigInt(5), dev: 1n, ino: 0n }),
          readFile: async () => { readCalled = true; return Buffer.from("hello"); },
          close: () => handle.close(),
        } as unknown as Awaited<ReturnType<typeof fsp.open>>;
      },
    };
    assert.deepEqual(await readProjectFile(root, "a.txt", io), { ok: false, reason: "identity-unavailable" });
    assert.equal(readCalled, false);
  });

  it("maps a descriptor stat failure to a typed refusal instead of rejecting (53-WR-10)", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "hello");
    let readCalled = false;
    let closed = false;
    const io: ProjectFilesIo = {
      ...defaultIo,
      open: async () => ({
        stat: async () => {
          const error = Object.assign(new Error("boom"), { code: "EIO" });
          throw error;
        },
        readFile: async () => { readCalled = true; return Buffer.from("hello"); },
        close: async () => { closed = true; },
      }) as unknown as Awaited<ReturnType<typeof fsp.open>>,
    };
    assert.deepEqual(await readProjectFile(root, "a.txt", io), { ok: false, reason: "unreadable" });
    assert.equal(readCalled, false);
    assert.equal(closed, true, "the handle is closed on the refusal path");
  });

  it("maps missing and unreadable targets to their own codes", async () => {
    const root = await tempRoot();
    assert.deepEqual(await readProjectFile(root, "nope.txt"), { ok: false, reason: "missing" });
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      await writeFile(join(root, "locked.txt"), "x");
      await fsp.chmod(join(root, "locked.txt"), 0o000);
      assert.deepEqual(await readProjectFile(root, "locked.txt"), { ok: false, reason: "unreadable" });
    }
  });

  it("refuses a FIFO before opening it", async () => {
    if (process.platform === "win32") return;
    const root = await tempRoot();
    execFileSync("mkfifo", [join(root, "pipe")]);
    assert.deepEqual(await readProjectFile(root, "pipe"), { ok: false, reason: "not-a-file" });
  });

  it("refuses a symlink to a FIFO instead of blocking on open (53-CR-02)", async () => {
    if (process.platform === "win32") return;
    const root = await tempRoot();
    execFileSync("mkfifo", [join(root, "pipe")]);
    await symlink("pipe", join(root, "link-to-pipe"));
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      readProjectFile(root, "link-to-pipe"),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ hung: true }), 1_500); }),
    ]);
    clearTimeout(timer);
    assert.deepEqual(outcome, { ok: false, reason: "not-a-file" }, "the followed target is classified before open");
  });
});

describe("projectFiles.readProjectFile classification", () => {
  it("refuses a file over the byte ceiling whole", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "big.txt"), Buffer.alloc(MAX_FILE_BYTES + 1, 0x61));
    assert.deepEqual(await readProjectFile(root, "big.txt"), { ok: false, reason: "too-large" });
  });

  it("refuses a file over the line ceiling whole", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "lines.txt"), `${"x\n".repeat(20_001)}`);
    assert.deepEqual(await readProjectFile(root, "lines.txt"), { ok: false, reason: "too-many-lines" });
  });

  it("accepts exactly 20,000 lines that end with a newline (53-IN-03)", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "exact.txt"), "x\n".repeat(20_000));
    const result = await readProjectFile(root, "exact.txt");
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.lineCount, 20_000);
  });

  it("refuses UTF-16 BOM content as unsupported-encoding", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "utf16.txt"), Buffer.from([0xff, 0xfe, 0x61, 0x00]));
    assert.deepEqual(await readProjectFile(root, "utf16.txt"), { ok: false, reason: "unsupported-encoding" });
  });

  it("refuses invalid UTF-8 as binary", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "bad.txt"), Buffer.from([0xc3, 0x28]));
    assert.deepEqual(await readProjectFile(root, "bad.txt"), { ok: false, reason: "binary" });
  });

  it("refuses a NUL inside the sniff window as binary", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "nul.txt"), Buffer.from("abc\0def", "utf8"));
    assert.deepEqual(await readProjectFile(root, "nul.txt"), { ok: false, reason: "binary" });
  });

  it("strips one leading UTF-8 BOM from decoded text", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "bom.txt"), Buffer.from("\uFEFFhello", "utf8"));
    assert.deepEqual(await readProjectFile(root, "bom.txt"), { ok: true, text: "hello", bytes: 8, lineCount: 1 });
  });
});

describe("projectFiles.listProjectDirectory", () => {
  it("lists directories first, case-insensitively, with symlink indicators", async () => {
    const root = await tempRoot();
    const outside = await tempRoot("acp-files-outside-");
    await mkdir(join(root, "Alpha"));
    await writeFile(join(root, "Alpha", "inner.txt"), "x");
    await writeFile(join(root, "alpha.txt"), "x");
    await writeFile(join(root, "beta.txt"), "x");
    await symlink("Alpha", join(root, "link-in"));
    await symlink(outside, join(root, "link-out"));
    await symlink("nope", join(root, "link-missing"));
    const result = await listProjectDirectory(root, "");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.entries.map(entry => entry.name), ["Alpha", "link-in", "alpha.txt", "beta.txt", "link-missing", "link-out"]);
    assert.deepEqual(result.entries[0], { name: "Alpha", kind: "dir", symlink: false });
    assert.deepEqual(result.entries[1], { name: "link-in", kind: "dir", symlink: true, linkTarget: "inside" });
    assert.deepEqual(result.entries[4], { name: "link-missing", kind: "file", symlink: true, linkTarget: "missing" });
    assert.deepEqual(result.entries[5], { name: "link-out", kind: "file", symlink: true, linkTarget: "outside" });
  });

  it("lists a nested directory and refuses a missing one", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "sub"));
    await writeFile(join(root, "sub", "a.txt"), "x");
    const nested = await listProjectDirectory(root, "sub");
    assert.equal(nested.ok, true);
    if (nested.ok) assert.deepEqual(nested.entries.map(e => e.name), ["a.txt"]);
    assert.deepEqual(await listProjectDirectory(root, "absent"), { ok: false, reason: "missing" });
  });

  it("refuses a file as not-a-directory and refuses children of an outside symlink", async () => {
    const root = await tempRoot();
    const outside = await tempRoot("acp-files-outside-");
    await writeFile(join(root, "a.txt"), "x");
    await symlink(outside, join(root, "link-out"));
    assert.deepEqual(await listProjectDirectory(root, "a.txt"), { ok: false, reason: "not-a-directory" });
    assert.deepEqual(await listProjectDirectory(root, "link-out"), { ok: false, reason: "outside-project" });
  });

  it("treats a symlink to the project root as an inside, expandable directory (53-WR-09)", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "x");
    await symlink(".", join(root, "self"));
    const listed = await listProjectDirectory(root, "");
    assert.equal(listed.ok, true);
    if (!listed.ok) return;
    assert.deepEqual(listed.entries.find((entry) => entry.name === "self"), {
      name: "self",
      kind: "dir",
      symlink: true,
      linkTarget: "inside",
    });

    const through = await listProjectDirectory(root, "self");
    assert.equal(through.ok, true);
    if (through.ok) assert.deepEqual(through.entries.map((entry) => entry.name), ["self", "a.txt"]);
  });

  it("revalidates the root after listing and refuses a retargeted root as project-changed", async () => {
    const root = await tempRoot();
    await writeFile(join(root, "a.txt"), "x");
    let moved = false;
    const io: ProjectFilesIo = {
      ...defaultIo,
      readdir: async (candidate, options) => {
        const entries = await fsp.readdir(candidate, options);
        if (!moved) {
          moved = true;
          await rename(root, `${root}-moved`);
        }
        return entries;
      },
    };
    assert.deepEqual(await listProjectDirectory(root, "", io), { ok: false, reason: "project-changed" });
  });

  it("refuses a directory swapped to an outside symlink during readdir (53-WR-08)", async () => {
    const root = await tempRoot();
    const outside = await tempRoot("acp-files-outside-");
    await writeFile(join(outside, "secret.txt"), "secret");
    await mkdir(join(root, "sub"));
    await writeFile(join(root, "sub", "a.txt"), "x");
    let swapped = false;
    const io: ProjectFilesIo = {
      ...defaultIo,
      readdir: async (candidate, options) => {
        if (!swapped && candidate === join(root, "sub")) {
          swapped = true;
          await rename(join(root, "sub"), join(root, "sub-real"));
          await symlink(outside, join(root, "sub"));
        }
        return fsp.readdir(candidate, options);
      },
    };
    assert.deepEqual(await listProjectDirectory(root, "sub", io), { ok: false, reason: "outside-project" });
  });
});

describe("projectFiles source discipline", () => {
  it("reads only through the opened descriptor", async () => {
    const source = await readFile(join(__dirname, "..", "..", "src", "server", "projectFiles.ts"), "utf8");
    assert.match(source, /fh\.readFile\(\)/);
    assert.doesNotMatch(source, /readFileSync|createReadStream/);
    assert.doesNotMatch(source, /[^.\w]readFile\(/);
  });
});
