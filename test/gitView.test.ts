// The git state of a project: what the server reads, that it changes nothing,
// and what stays when git is missing, refuses or is too slow.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRunGit, type GitResult, type RunGit } from "../src/server/gitCommand.js";
import { parseStatus } from "../src/server/gitStatus.js";
import { createGitView } from "../src/server/gitView.js";
import { joinChanges } from "../src/server/gitWorktrees.js";
import { decodeGitChanges, decodeGitStatus, type GitChanges, type GitFileDiff } from "../src/wire/gitView.js";
import { tempDirs } from "./support/tempDir.js";

const ok = (out: string): GitResult => ({ kind: "ok", out: Buffer.from(out) });
const lines = (file: GitFileDiff | undefined): string[] => (file?.hunks ?? []).flatMap(hunk => hunk.lines.map(line => `${line.op}${line.text}`));

function fileOf(changes: GitChanges, path: string): GitFileDiff | undefined {
  assert.equal(changes.state, "ready");
  return changes.state === "ready" ? changes.files.find(file => file.path === path) : undefined;
}

describe("the git view of a real repository", function () {
  this.timeout(30_000);
  const temp = tempDirs();
  let root: string;
  let repo: string;
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const put = async (path: string, text: string | Buffer): Promise<void> => {
    await mkdir(join(repo, path, ".."), { recursive: true });
    await writeFile(join(repo, path), text);
  };
  const view = () => createGitView({ approved: () => true, note: () => {} });

  beforeEach(async () => {
    root = await temp.dir("git-view-");
    repo = join(root, "repo");
    await mkdir(repo);
    git("init", "-q", "-b", "main");
    git("config", "core.autocrlf", "false");
    await put("a.txt", "one\ntwo\n");
    await put("gone.txt", "bye\n");
    await put("old name.txt", "1\n2\n3\n4\n5\n");
    await put("sub/b.txt", "b\n");
    await put(".gitignore", "ignored\n");
    git("add", ".");
    git("commit", "-qm", "first");
  });
  afterEach(temp.afterEachCleanup);

  it("lists every kind of change with its lines", async () => {
    await put("a.txt", "one\n2\n");
    await rm(join(repo, "gone.txt"));
    git("mv", "old name.txt", "new name.txt");
    await put("staged.txt", "s\n");
    git("add", "staged.txt");
    await put("ü new.txt", "n\n");
    await put("ignored", "x");
    await put("bin", Buffer.from([0, 1, 2]));
    const changes = await view().changes("p", repo);
    assert.deepEqual(changes.state === "ready" && changes.files.map(file => [file.path, file.kind, file.note]).sort(), [
      ["a.txt", "modified", undefined], ["bin", "untracked", "binary"], ["gone.txt", "deleted", undefined],
      ["new name.txt", "moved", undefined], ["staged.txt", "added", undefined], ["ü new.txt", "untracked", undefined],
    ]);
    assert.deepEqual(lines(fileOf(changes, "a.txt")), [" one", "-two", "+2"]);
    assert.deepEqual(lines(fileOf(changes, "gone.txt")), ["-bye"]);
    assert.deepEqual(lines(fileOf(changes, "ü new.txt")), ["+n"]);
    assert.equal(fileOf(changes, "new name.txt")?.oldPath, "old name.txt");
    assert.deepEqual(decodeGitChanges(JSON.parse(JSON.stringify(changes))), changes, "the wire keeps it");
  });

  it("does not write to the repository, also when only a file's time changed", async () => {
    await utimes(join(repo, "a.txt"), new Date(1_000_000), new Date(1_000_000));
    await put("sub/b.txt", "changed\n");
    const index = readFileSync(join(repo, ".git/index"));
    const one = view();
    assert.equal((await one.status("p", repo)).state, "ready");
    assert.equal((await one.changes("p", repo)).state, "ready");
    assert.deepEqual(readFileSync(join(repo, ".git/index")), index);
    assert.equal(existsSync(join(repo, ".git/index.lock")), false);
  });

  it("does not start the repository's fsmonitor", async function () {
    if (process.platform === "win32") this.skip();
    const hook = join(root, "monitor");
    await writeFile(hook, `#!/bin/sh\ntouch '${join(root, "ran")}'\nexit 1\n`);
    await chmod(hook, 0o755);
    git("config", "core.fsmonitor", hook);
    await view().changes("p", repo);
    assert.equal(existsSync(join(root, "ran")), false);
  });

  it("shows a project in a subdirectory only its own files", async () => {
    await put("a.txt", "x\n");
    await put("sub/b.txt", "c\n");
    const status = await view().status("p", join(repo, "sub"));
    assert.deepEqual(status, { state: "ready", changed: 1, files: [{ path: "b.txt", kind: "modified" }] });
  });

  it("counts the commits before and behind the upstream", async () => {
    git("clone", "-q", repo, join(root, "clone"));
    git("commit", "-q", "--allow-empty", "-m", "theirs");
    repo = join(root, "clone");
    git("commit", "-q", "--allow-empty", "-m", "a");
    git("commit", "-q", "--allow-empty", "-m", "b");
    git("fetch", "-q");
    assert.deepEqual(await view().status("p", repo), { state: "ready", changed: 0, files: [], ahead: 2, behind: 1 });
  });

  it("reads a repository without a commit, a linked worktree and a conflict", async () => {
    git("worktree", "add", "-q", "-b", "side", join(root, "tree"));
    const main = repo;
    repo = join(root, "tree");
    await put("a.txt", "side\n");
    assert.deepEqual(lines(fileOf(await view().changes("p", repo), "a.txt")), ["-one", "-two", "+side"]);
    git("commit", "-qam", "side");
    repo = main;
    await put("a.txt", "main\n");
    git("commit", "-qam", "main");
    assert.throws(() => git("merge", "-q", "side"));
    const conflict = fileOf(await view().changes("p", repo), "a.txt");
    assert.equal(conflict?.kind, "conflict");
    assert.ok(lines(conflict).includes(" main"), "compared with the user's own side");
    repo = join(root, "fresh");
    await mkdir(repo);
    git("init", "-q");
    await put("x", "x\n");
    assert.deepEqual(await view().status("p", repo), { state: "ready", changed: 1, files: [{ path: "x", kind: "untracked" }] });
  });

  it("shows a worktree with its commits and what is not committed, and not as a new folder", async () => {
    const main = repo;
    git("worktree", "add", "-q", "-b", "idle", join(main, "trees/idle"));
    git("worktree", "add", "-q", "-b", "fix", join(main, "trees/fix"));
    repo = join(main, "trees/fix");
    await put("a.txt", "one\n2\n");
    await put("sub/new.txt", "n\n");
    await put("brief.txt", "x\n");
    git("add", ".");
    git("commit", "-qm", "work");
    await rm(join(repo, "brief.txt"));
    await put("a.txt", "one\n3\n");
    await put("sub/b.txt", "bb\n");
    const index = readFileSync(join(main, ".git/worktrees/fix/index"));
    repo = main;
    await put("gone.txt", "later\n");
    git("commit", "-qam", "main went on");

    const changes = await view().changes("p", repo);
    assert.ok(changes.state === "ready");
    assert.equal(changes.changed, 0, "neither worktree is an untracked folder");
    const [tree, ...others] = changes.worktrees ?? [];
    assert.equal(others.length, 0, "one without a difference is left out");
    assert.ok(tree?.state === "ready");
    assert.deepEqual([tree.name, tree.path, tree.commits, tree.changed], ["fix", "trees/fix", 1, 3]);
    assert.deepEqual(tree.files.map(file => [file.path, file.kind, lines(file)]).sort(), [
      ["a.txt", "modified", [" one", "-two", "+3"]], ["sub/b.txt", "modified", ["-b", "+bb"]], ["sub/new.txt", "added", ["+n"]],
    ], "compared with where it began, not with what main did later");
    assert.deepEqual(decodeGitChanges(JSON.parse(JSON.stringify(changes))), changes, "the wire keeps it");
    assert.deepEqual(readFileSync(join(main, ".git/worktrees/fix/index")), index);

    const below = await view().status("p", join(main, "sub"));
    assert.ok(below.state === "ready" && below.worktrees?.[0]?.state === "ready");
    assert.deepEqual(below.worktrees[0].files.map(file => file.path).sort(), ["b.txt", "new.txt"], "a project in a folder sees that folder");
    const own = await view().status("p", join(main, "trees/fix"));
    assert.ok(own.state === "ready" && own.worktrees === undefined, "a worktree opened as a project shows itself only");

    git("merge", "-q", "--no-edit", "fix");
    await rm(join(main, "trees/fix/.git"));
    const lost = await view().status("p", repo);
    assert.ok(lost.state === "ready");
    assert.deepEqual(lost.worktrees ?? [], [], "a worktree whose link is gone is prunable");
    await mkdir(join(main, "trees/fix/.git"), { recursive: true });
    repo = join(main, "trees/fix");
    git("init", "-q");
    repo = main;
    const other = await view().status("p", repo);
    assert.deepEqual(other.state === "ready" && other.worktrees?.filter(each => each.state === "ready"), other.state === "ready" && other.worktrees === undefined ? undefined : [], "another repository in its place is not read");
  });

  it("joins what was committed with what was not", () => {
    const blob = "b".repeat(40);
    const later = "c".repeat(40);
    assert.deepEqual(joinChanges(
      [{ path: "new", kind: "added" }, { path: "gone", kind: "deleted", blob }, { path: "brief", kind: "added" }, { path: "both", kind: "modified", blob }],
      [{ path: "gone", kind: "untracked" }, { path: "brief", kind: "deleted", blob: later }, { path: "both", kind: "deleted", blob: later }, { path: "new", kind: "modified", blob: later }],
    ), [{ path: "new", kind: "added" }, { path: "gone", kind: "modified", blob }, { path: "both", kind: "deleted", blob }]);
  });

  it("compares a long file with a small change, and leaves out what has no lines", async () => {
    const long = Array.from({ length: 5_000 }, (_, at) => `line ${at}`);
    await put("long.txt", `${long.join("\n")}\n`);
    await put("lfs.bin", "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n");
    git("add", ".");
    git("commit", "-qm", "long");
    long[2_500] = "new";
    await put("long.txt", `${long.join("\n")}\n`);
    await put("lfs.bin", "content\n");
    await put("huge.txt", "x".repeat(300_000));
    if (process.platform !== "win32") await symlink("/etc/hostname", join(repo, "link"));
    const changes = await view().changes("p", repo);
    const changed = fileOf(changes, "long.txt");
    assert.deepEqual(lines(changed).filter(line => !line.startsWith(" ")), ["-line 2500", "+new"]);
    assert.equal(changed?.hunks[0]?.lines.find(line => line.op === "+")?.newNo, 2_501);
    assert.equal(fileOf(changes, "lfs.bin")?.note, "lfs");
    assert.equal(fileOf(changes, "huge.txt")?.note, "too-large");
    if (process.platform !== "win32") assert.deepEqual([fileOf(changes, "link")?.note, lines(fileOf(changes, "link"))], ["unreadable", []]);
  });

  it("offers nothing outside of a repository or without git", async () => {
    const plain = join(root, "plain");
    await mkdir(plain);
    assert.deepEqual(await view().status("p", plain), { state: "unavailable" });
    const notes: string[] = [];
    const without = createGitView({ approved: () => true, note: (_id, text) => { notes.push(text); }, run: createRunGit({ command: join(root, "no-git") }) });
    assert.deepEqual([await without.status("p", repo), await without.changes("p", repo)], [{ state: "unavailable" }, { state: "unavailable" }]);
    assert.equal(notes.length, 1, "one line in the diagnostics");
  });

  it("ends a git that takes too long", async function () {
    if (process.platform === "win32") this.skip();
    const slow = join(root, "slow");
    await writeFile(slow, "#!/bin/sh\nexec sleep 60\n");
    await chmod(slow, 0o755);
    assert.deepEqual(await createRunGit({ command: slow, timeoutMs: 50 })(repo, ["status"]), { kind: "limit" });
  });

  it("follows a repository that is made later", async () => {
    let now = 0;
    const one = createGitView({ approved: () => true, note: () => {}, now: () => now });
    await rename(join(repo, ".git"), join(root, "kept"));
    assert.equal((await one.status("p", repo)).state, "unavailable");
    await rename(join(root, "kept"), join(repo, ".git"));
    now += 5_000;
    assert.equal((await one.status("p", repo)).state, "ready");
  });
});

describe("when the server asks git", () => {
  function fixture(answer: () => GitResult) {
    const state = { now: 0, approved: true, asked: 0, notes: [] as string[] };
    const run: RunGit = async (_directory, args) => {
      if (args[0] === "rev-parse") return ok("\n");
      state.asked += 1;
      return answer();
    };
    return { state, view: createGitView({ approved: () => state.approved, note: (_id, text) => { state.notes.push(text); }, run, now: () => state.now }) };
  }

  it("runs only with an approved agent, and answers many clients with one status", async () => {
    const { state, view } = fixture(() => ok("? a\0"));
    state.approved = false;
    assert.equal((await view.status("p", "/p")).state, "unavailable");
    assert.equal((await view.changes("p", "/p")).state, "unavailable");
    assert.equal(state.asked, 0);
    state.approved = true;
    await Promise.all([view.status("p", "/p"), view.status("p", "/p")]);
    await view.status("p", "/p");
    assert.equal(state.asked, 1);
    state.now = 3_001;
    await view.status("p", "/p");
    assert.equal(state.asked, 2);
  });

  it("asks a git that fails less and less often, until the user asks", async () => {
    let result: GitResult = { kind: "limit" };
    const { state, view } = fixture(() => result);
    assert.deepEqual(await view.status("p", "/p"), { state: "failed" });
    state.now = 29_000;
    await view.status("p", "/p");
    assert.equal(state.asked, 1);
    state.now = 31_000;
    await view.status("p", "/p");
    state.now = 80_000;
    await view.status("p", "/p");
    assert.equal(state.asked, 2, "the second pause is longer");
    assert.equal(state.notes.length, 1);
    result = ok("");
    assert.deepEqual(await view.changes("p", "/p"), { state: "ready", changed: 0, files: [] });
    assert.equal((await view.status("p", "/p")).state, "ready");
  });

  it("names a repository of another user, and hides what an old git cannot do", async () => {
    const refused = fixture(() => ({ kind: "exit", stderr: "fatal: detected dubious ownership in repository at '/p'" }));
    assert.deepEqual(await refused.view.status("p", "/p"), { state: "refused" });
    const old = fixture(() => ({ kind: "exit", stderr: "error: unknown option `porcelain=v2'" }));
    assert.deepEqual(await old.view.status("p", "/p"), { state: "unavailable" });
    const broken = fixture(() => ({ kind: "exit", stderr: "fatal: index file corrupt" }));
    assert.deepEqual(await broken.view.status("p", "/p"), { state: "failed" });
  });

  it("reads a removed file that is still there once, and paths with spaces", () => {
    const id = "a".repeat(40);
    const output = `1 D. N... 100644 000000 000000 ${id} ${"0".repeat(40)} a b.txt\0? a b.txt\0? other/x\0`;
    assert.deepEqual(parseStatus(output, "").entries.map(entry => [entry.path, entry.kind]), [["a b.txt", "deleted"], ["other/x", "untracked"]]);
    assert.deepEqual(parseStatus(output, "other/").entries.map(entry => entry.path), ["x"]);
  });

  it("takes nothing unchecked from the wire", () => {
    assert.deepEqual(decodeGitStatus(null), { state: "unavailable" });
    assert.deepEqual(decodeGitStatus({ state: "ready", changed: -1 }), { state: "unavailable" });
    assert.deepEqual(decodeGitStatus({ state: "ready", changed: 1, ahead: 1, files: [{ path: 1 }, { path: "a", kind: "odd" }] }), { state: "ready", changed: 1, files: [] });
    assert.deepEqual(decodeGitChanges({ state: "ready", changed: 1, files: [{ path: "a", kind: "added", hunks: [1], note: "odd" }] }), { state: "ready", changed: 1, files: [{ path: "a", kind: "added", hunks: [] }] });
  });
});
