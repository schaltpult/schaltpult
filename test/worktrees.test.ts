// Worktrees made and removed by the server in real repositories, what a client
// keeps of the answers, and the terminal's page.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProjectWorktrees } from "../src/client/projectWorktrees.js";
import { WORKTREES_COPY, worktreeInstructions, worktreesNote } from "../src/presentation/worktrees.js";
import { createGitView } from "../src/server/gitView.js";
import { createWorktreeManager, folderName } from "../src/server/worktreeManager.js";
import { createTheme } from "../src/tui/theme.js";
import { worktreesPage } from "../src/tui/worktreesPage.js";
import { decodeWorktreeRequest, decodeWorktrees, type WorktreesAnswer } from "../src/wire/worktrees.js";
import { viewFrame } from "./support/frames.js";
import { tempDirs } from "./support/tempDir.js";
import { settle } from "./support/ticks.js";
import { menuHostStub, tuiClientStub } from "./support/tuiStubs.js";

describe("worktrees of a real repository", function () {
  this.timeout(30_000);
  const temp = tempDirs();
  let repo: string;
  let approved: boolean;
  const gitIn = (at: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", at, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const git = (...args: string[]): string => gitIn(repo, ...args);
  const manager = () => createWorktreeManager({ approved: () => approved, note: () => {} });

  beforeEach(async () => {
    approved = true;
    repo = join(await temp.dir("worktrees-"), "repo");
    await mkdir(join(repo, "sub"), { recursive: true });
    git("init", "-q", "-b", "main");
    await writeFile(join(repo, "sub/a.txt"), "one\n");
    git("add", ".");
    git("commit", "-qm", "first");
  });
  afterEach(temp.afterEachCleanup);

  it("makes one inside the project without a trace in its status", async () => {
    const answer = await manager().create("p", repo, " fix/log in ");
    assert.deepEqual(answer, {
      worktrees: [{ name: "fix/log-in", path: ".worktrees/fix-log-in", found: { commits: 0, changed: 0 } }],
      created: { name: "fix/log-in", path: ".worktrees/fix-log-in" },
    });
    assert.deepEqual(decodeWorktrees(JSON.parse(JSON.stringify(answer))), answer, "the wire keeps it");
    assert.equal(await readFile(join(repo, ".worktrees/fix-log-in/sub/a.txt"), "utf8"), "one\n");
    assert.equal(git("status", "--porcelain"), "");
    // Another branch for the same folder name.
    assert.equal((await manager().create("p", repo, "fix-log-in")).created?.path, ".worktrees/fix-log-in-2");
    const status = await createGitView({ approved: () => true, note: () => {} }).status("p", repo);
    assert.deepEqual(status, { state: "ready", changed: 0, files: [] });
  });

  it("begins in the same folder of the project's part of a repository", async () => {
    const answer = await manager().create("p", join(repo, "sub"), "x");
    assert.equal(answer.created?.path, ".worktrees/x/sub");
    assert.ok(existsSync(join(repo, "sub/.worktrees/x/sub/a.txt")));
    assert.deepEqual((await manager().remove("p", join(repo, "sub"), ".worktrees/x/sub")).worktrees, []);
    assert.equal(existsSync(join(repo, "sub/.worktrees/x")), false);
  });

  it("removes only what holds nothing uncommitted, and keeps the branch", async () => {
    const one = manager();
    const tree = join(repo, ".worktrees/work");
    await one.create("p", repo, "work");
    await writeFile(join(tree, "new.txt"), "n\n");
    assert.equal((await one.remove("p", repo, ".worktrees/work")).problem, "not-clean");
    assert.ok(existsSync(join(tree, "new.txt")));
    gitIn(tree, "add", ".");
    gitIn(tree, "commit", "-qm", "work");
    const commit = gitIn(tree, "rev-parse", "HEAD");
    assert.deepEqual((await one.list("p", repo)).worktrees[0]?.found, { commits: 1, changed: 1 });
    assert.deepEqual(await one.remove("p", repo, ".worktrees/work"), { worktrees: [] });
    assert.equal(existsSync(tree), false);
    assert.equal(git("rev-parse", "work"), commit);
    assert.equal((await one.remove("p", repo, ".worktrees/work")).problem, "gone");
    for (const other of [".", "..", "sub", repo]) assert.equal((await one.remove("p", repo, other)).problem, "gone");
    assert.ok(existsSync(join(repo, "sub/a.txt")));
  });

  it("does not remove one without a branch, or one that is locked", async () => {
    git("worktree", "add", "-q", "--detach", join(repo, "loose"));
    assert.equal((await manager().remove("p", repo, "loose")).problem, "no-branch");
    git("worktree", "add", "-q", "-b", "kept", join(repo, "kept"));
    git("worktree", "lock", join(repo, "kept"));
    const locked = await manager().remove("p", repo, "kept");
    assert.equal(locked.problem, "failed");
    assert.match(locked.detail ?? "", /locked/);
    assert.ok(existsSync(join(repo, "loose/sub/a.txt")) && existsSync(join(repo, "kept/sub/a.txt")));
  });

  it("says why there is none", async () => {
    const one = manager();
    const problem = async (name: string, at = repo): Promise<string | undefined> => (await one.create("p", at, name)).problem;
    assert.equal(await problem("main"), "branch-exists");
    for (const bad of ["", "-f", "--force", "a..b", "a:b", "@{-1}", "x.lock"]) assert.equal(await problem(bad), "bad-name", bad);
    await one.create("p", repo, "tree");
    assert.equal(await problem("y", join(repo, ".worktrees/tree")), "linked");
    const empty = join(repo, "../empty");
    await mkdir(empty);
    assert.equal(await problem("y", empty), "unavailable");
    execFileSync("git", ["init", "-q", empty]);
    assert.equal(await problem("y", empty), "no-commit");
    approved = false;
    assert.equal(await problem("y"), "unavailable");
    assert.deepEqual(await one.list("p", repo), { worktrees: [], problem: "unavailable" });
    assert.equal(git("branch", "--list", "y"), "");
  });

  it("does not follow a link out of the project, and leaves no branch behind", async function () {
    if (process.platform === "win32") this.skip();
    const outside = join(repo, "../outside");
    await mkdir(outside);
    await symlink(outside, join(repo, ".worktrees"));
    assert.equal((await manager().create("p", repo, "x")).problem, "failed");
    await rm(join(repo, ".worktrees"));
    // Git makes the branch, and then cannot make the folder.
    const run = createWorktreeManager({
      approved: () => true, note: () => {},
      run: async (directory, args) => {
        const { createRunGit } = await import("../src/server/gitCommand.js");
        const at = args.indexOf("--");
        return createRunGit()(directory, args[0] === "worktree" && args[1] === "add" ? [...args.slice(0, at + 1), join(repo, "sub/a.txt/x"), "HEAD"] : args);
      },
    });
    assert.equal((await run.create("p", repo, "x")).problem, "failed");
    assert.equal(git("branch", "--list", "x"), "");
  });

  it("makes two that are asked for at the same time", async () => {
    const one = manager();
    const made = await Promise.all([one.create("p", repo, "a/b"), one.create("p", repo, "a-b")]);
    assert.deepEqual(made.map(answer => answer.created?.path), [".worktrees/a-b", ".worktrees/a-b-2"]);
  });
});

describe("worktrees in a client", () => {
  const tree = { name: "fix", path: ".worktrees/fix", found: { commits: 1, changed: 2 } };

  it("takes nothing unchecked", () => {
    assert.deepEqual([folderName("../x"), folderName("..."), folderName("ü/ß")], ["x", "worktree", "ü-ß"]);
    assert.deepEqual(decodeWorktreeRequest({ projectId: "p", create: "x" }), { projectId: "p", create: "x" });
    for (const bad of [null, {}, { projectId: "p" }, { projectId: "p", create: 1 }, { projectId: "p", remove: "" }, { projectId: "p", create: "x", remove: "y" }]) assert.equal(decodeWorktreeRequest(bad), undefined);
    assert.deepEqual(decodeWorktrees({ worktrees: [{ name: "a" }, { name: "a", path: "p", found: { commits: -1 } }], problem: "odd" }), { worktrees: [{ name: "a", path: "p" }] });
    assert.deepEqual(decodeWorktrees(null), { worktrees: [], problem: "failed" });
    assert.equal(worktreesNote({ worktrees: [], problem: "failed", detail: "fatal: x" }), "That did not work. (fatal: x)");
  });

  it("asks once at a time, keeps the list when nobody answers, and forgets another project's", async () => {
    let projectId = "a";
    let reply: WorktreesAnswer | "down" = { worktrees: [tree] };
    const asked: unknown[] = [];
    const client = createProjectWorktrees({
      projectId: () => projectId, changed: () => {},
      http: async (path, request) => {
        asked.push([path, request?.json]);
        if (reply === "down") throw new Error("offline");
        const body = reply;
        return { ok: true, status: 200, json: async () => body };
      },
    });
    const loading = client.load();
    assert.equal(client.busy(), true);
    assert.equal(await client.create("x"), undefined);
    await loading;
    assert.deepEqual([client.answer(), client.busy(), asked.length], [{ worktrees: [tree] }, false, 1]);
    reply = { worktrees: [tree], created: { name: "fix", path: ".worktrees/fix" } };
    assert.deepEqual(await client.create("fix"), reply.created);
    assert.deepEqual(asked.at(-1), ["/api/projects/worktrees", { projectId: "a", create: "fix" }]);
    reply = "down";
    await client.remove(tree.path);
    assert.deepEqual(client.answer(), { worktrees: [tree], problem: "failed" });
    projectId = "b";
    assert.equal(client.answer(), undefined);
  });

  it("puts the instructions into the terminal's message box and names an empty chat", async () => {
    const appended: string[] = [];
    const sent: unknown[] = [];
    const removed: string[] = [];
    const client = tuiClientStub({
      worktrees: { answer: () => ({ worktrees: [tree] }), busy: () => false, load: async () => {}, create: async () => tree, remove: async path => { removed.push(path); } },
      projectCommand: message => { sent.push(message); return true; },
    });
    client.feed.apply(viewFrame("c"));
    const page = worktreesPage(client, createTheme({ NO_COLOR: "1" }), menuHostStub({ append: part => { appended.push(part); return true; } }));
    const [create, listed] = page.entries();
    assert.deepEqual([listed!.label, listed!.detail], ["fix", ".worktrees/fix · 1 commit, 2 changed"]);
    const press = (rows: readonly { kind: string; label?: string; run?: () => void }[], label: string): void => rows.find(row => row.kind === "choice" && row.label === label)!.run!();
    const dialog = create!.ask!()();
    const input = dialog.rows.find(row => row.kind === "input")!;
    if (input.kind === "input") input.set("fix");
    press(dialog.rows, WORKTREES_COPY.create);
    await settle();
    assert.deepEqual(appended, [worktreeInstructions(tree)]);
    assert.deepEqual(sent, [{ command: "overview/rename", chatId: "c", title: "fix (worktree)" }]);
    const remove = listed!.open!().entries().find(entry => entry.id === "remove")!.ask!()();
    press(remove.rows, WORKTREES_COPY.cancel);
    assert.deepEqual(removed, []);
    press(remove.rows, WORKTREES_COPY.remove);
    await settle();
    assert.deepEqual(removed, [tree.path]);
  });
});
