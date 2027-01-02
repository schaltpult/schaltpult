// Worktrees made and removed by the server in real repositories, what a client
// keeps of the answers, and the terminal's page.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProjectWorktrees } from "../src/client/projectWorktrees.js";
import { WORKTREES_COPY, worktreeInstructions, worktreesNote, worktreeWarning } from "../src/presentation/worktrees.js";
import { createGitView } from "../src/server/gitView.js";
import { createRunGit, type RunGit } from "../src/server/gitCommand.js";
import { createWorktreeManager, folderName } from "../src/server/worktreeManager.js";
import { createTheme } from "../src/tui/theme.js";
import { worktreesPage } from "../src/tui/worktreesPage.js";
import { decodeWorktreeRequest, decodeWorktrees, type WorktreesAnswer } from "../src/wire/worktrees.js";
import { viewFrame } from "./support/frames.js";
import { tempDirs } from "./support/tempDir.js";
import { settle, until } from "./support/ticks.js";
import { deferred } from "./support/deferred.js";
import { menuHostStub, tuiClientStub } from "./support/tuiStubs.js";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import { byRole, requireByRole, type Element } from "./support/fakeDom.js";
import type { WorktreesAccess } from "../src/webview/capabilities.js";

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

  it("refuses a name that git expands to another branch, and keeps that branch", async () => {
    git("checkout", "-qb", "old");
    await writeFile(join(repo, "old.txt"), "old\n");
    git("add", ".");
    git("commit", "-qm", "old");
    git("checkout", "main");
    git("merge", "--no-ff", "-qm", "merge old", "old");
    const answer = await manager().create("p", repo, "@{-1}");
    assert.equal(answer.problem, "bad-name");
    assert.match(git("branch", "--list", "old"), /\bold\b/);
  });

  it("makes a branch whose name is also a tag", async () => {
    git("tag", "same");
    await writeFile(join(repo, "later.txt"), "later\n");
    git("add", "later.txt");
    git("commit", "-q", "-m", "later");
    const answer = await manager().create("p", repo, "same");
    assert.equal(answer.problem, undefined);
    assert.deepEqual(answer.created, { name: "same", path: ".worktrees/same" });
    assert.match(git("branch", "--list", "same"), /\bsame\b/);
    assert.match(git("tag", "--list", "same"), /\bsame\b/);
    // It begins at the last commit, not at the tag.
    assert.ok(existsSync(join(repo, ".worktrees/same/later.txt")));
    assert.equal(git("-C", ".worktrees/same", "status", "--porcelain"), "");
  });

  it("reads the worktree list without -z, as git before 2.36 requires", async () => {
    const real = createRunGit();
    const oldGit: RunGit = async (directory, args, options) => {
      if (args[0] === "worktree" && args[1] === "list" && args.includes("-z")) {
        return { kind: "exit", stderr: "error: unknown switch `z'\nusage: git worktree list [<options>]" };
      }
      return real(directory, args, options);
    };
    const one = createWorktreeManager({ approved: () => true, note: () => {}, run: oldGit });
    const created = await one.create("p", repo, "oldgit");
    assert.equal(created.problem, undefined);
    assert.equal(created.created?.path, ".worktrees/oldgit");
    assert.deepEqual((await one.list("p", repo)).worktrees.map(tree => tree.name), ["oldgit"]);
    const tree = join(repo, ".worktrees/oldgit");
    await writeFile(join(tree, "changed.txt"), "changed\n");
    gitIn(tree, "add", ".");
    gitIn(tree, "commit", "-qm", "changed");
    const status = await createGitView({ approved: () => true, note: () => {}, run: oldGit }).status("p", repo);
    assert.ok(status.state === "ready");
    assert.deepEqual(status.worktrees?.map(tree => tree.name), ["oldgit"]);
  });

  it("says when git cannot list worktrees, while the changes of the project stay", async () => {
    git("worktree", "add", "-q", "-b", "other", join(repo, "../other"));
    await writeFile(join(repo, "dirty.txt"), "d\n");
    const real = createRunGit();
    const failing: RunGit = async (directory, args, options) =>
      args[0] === "worktree" && args[1] === "list"
        ? { kind: "exit", stderr: "fatal: worktree list broke\n" }
        : real(directory, args, options);
    const one = createWorktreeManager({ approved: () => true, note: () => {}, run: failing });
    assert.deepEqual(await one.list("p", repo), { worktrees: [], problem: "failed", detail: "fatal: worktree list broke" });
    const view = createGitView({ approved: () => true, note: () => {}, run: failing });
    const status = await view.status("p", repo);
    assert.ok(status.state === "ready");
    assert.equal(status.changed, 1);
    assert.deepEqual(status.files.map(file => file.path), ["dirty.txt"]);
    assert.equal(status.worktrees, undefined);
    const changes = await view.changes("p", repo);
    assert.ok(changes.state === "ready");
    assert.equal(changes.changed, 1);
    assert.deepEqual(changes.files.map(file => file.path), ["dirty.txt"]);
  });

  it("reports the new worktree when git cannot list any after it", async () => {
    const real = createRunGit();
    const failing: RunGit = async (directory, args, options) =>
      args[0] === "worktree" && args[1] === "list" ? { kind: "exit", stderr: "fatal: worktree list broke\n" } : real(directory, args, options);
    const answer = await createWorktreeManager({ approved: () => true, note: () => {}, run: failing }).create("p", repo, "new");
    assert.deepEqual(answer, { worktrees: [], created: { name: "new", path: ".worktrees/new" } });
  });

  it("counts a worktree with a failed hook as created in a project opened through a link", async function () {
    if (process.platform === "win32") this.skip();
    const link = join(repo, "../link");
    await symlink(repo, link);
    await mkdir(join(repo, ".git/hooks"), { recursive: true });
    await writeFile(join(repo, ".git/hooks/post-checkout"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
    const answer = await manager().create("p", link, "hooked");
    assert.equal(answer.problem, undefined);
    assert.equal(answer.created?.path, answer.worktrees[0]?.path);
    assert.ok(answer.warning);
  });

  it("reports the new worktree even when the list is too long to show it", async () => {
    const outside = join(repo, "../linked");
    await mkdir(outside, { recursive: true });
    for (let i = 0; i < 21; i++) git("worktree", "add", "-q", "--no-checkout", "-b", `old${i}`, join(outside, `w${i}`), "HEAD");
    const answer = await manager().create("p", repo, "new");
    assert.deepEqual(answer.created, { name: "new", path: ".worktrees/new" });
    assert.equal(answer.worktrees.length, 20);
    assert.ok((answer.skipped ?? 0) >= 2);
  });

  it("removes a worktree beyond the displayed limit without reading every worktree", async () => {
    const outside = join(repo, "../linked");
    await mkdir(outside, { recursive: true });
    for (let i = 0; i < 21; i++) git("worktree", "add", "-q", "--no-checkout", "-b", `old${i}`, join(outside, `w${i}`), "HEAD");
    await manager().create("p", repo, "new");
    const target = join(repo, ".worktrees/new");
    let statusCalls = 0;
    const real = createRunGit();
    const counting: RunGit = async (directory, args, options) => {
      if (args[0] === "-c" && args[1] === "status.renames=false") statusCalls += 1;
      return real(directory, args, options);
    };
    const one = createWorktreeManager({ approved: () => true, note: () => {}, run: counting });
    const removed = await one.remove("p", repo, ".worktrees/new");
    assert.equal(removed.problem, undefined);
    assert.equal(existsSync(target), false);
    assert.ok(statusCalls <= 20, `read ${statusCalls} worktree statuses`);
  });

  it("counts a worktree whose post-checkout hook failed as created, with the hook's warning", async () => {
    const hooks = join(repo, ".git/hooks");
    await mkdir(hooks, { recursive: true });
    await writeFile(join(hooks, "post-checkout"), "#!/bin/sh\necho 'hook says no' >&2\nexit 2\n");
    const { chmod } = await import("node:fs/promises");
    await chmod(join(hooks, "post-checkout"), 0o755);
    const answer = await manager().create("p", repo, "hooked");
    assert.equal(answer.problem, undefined);
    assert.deepEqual(answer.created, { name: "hooked", path: ".worktrees/hooked" });
    assert.equal((answer as { warning?: string }).warning, "hook says no");
    assert.ok(existsSync(join(repo, ".worktrees/hooked/sub/a.txt")));
    assert.match(git("branch", "--list", "hooked"), /\bhooked\b/);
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

  it("keeps a warning from git on the wire, bounded in length", () => {
    const answer = decodeWorktrees({ worktrees: [], warning: "hook said no" });
    assert.equal(answer.warning, "hook said no");
    assert.deepEqual(decodeWorktrees(JSON.parse(JSON.stringify(answer))), answer);
    const long = decodeWorktrees({ worktrees: [], warning: "x".repeat(5000) });
    assert.ok(long.warning !== undefined && long.warning.length <= 300);
    assert.equal(decodeWorktrees({ worktrees: [], warning: 42 }).warning, undefined);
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
    const making = client.create("x");
    await loading;
    assert.equal(await making, undefined);
    assert.equal(asked.length, 2, "the change waited for the load and was then sent");
    assert.deepEqual(asked.at(-1), ["/api/projects/worktrees", { projectId: "a", create: "x" }]);
    assert.deepEqual([client.answer(), client.busy(), asked.length], [{ worktrees: [tree] }, false, 2]);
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

  it("inserts the instructions and tells the warning from git", async () => {
    const appended: string[] = [];
    const told: string[] = [];
    const made = { name: "hooked", path: ".worktrees/hooked", warning: "hook \x1b[2Jsays no" };
    const client = tuiClientStub({
      worktrees: { answer: () => ({ worktrees: [] }), busy: () => false, load: async () => {}, create: async () => made as never, remove: async () => {} },
      projectCommand: () => true,
    });
    client.feed.apply(viewFrame("c"));
    const page = worktreesPage(client, createTheme({ NO_COLOR: "1" }), menuHostStub({
      append: part => { appended.push(part); return true; },
      tell: text => { told.push(text); },
    }));
    const create = page.entries()[0]!;
    const dialog = create.ask!()();
    const input = dialog.rows.find(row => row.kind === "input")!;
    if (input.kind === "input") input.set("hooked");
    const press = (rows: readonly { kind: string; label?: string; run?: () => void }[], label: string): void => rows.find(row => row.kind === "choice" && row.label === label)!.run!();
    press(dialog.rows, WORKTREES_COPY.create);
    await settle();
    assert.deepEqual(appended, [worktreeInstructions(made)]);
    assert.ok(told.includes(worktreeWarning("hook says no")), JSON.stringify(told));
    assert.ok(told.every(text => !text.includes("\x1b")), JSON.stringify(told));
  });

  it("shows the warning from git in the web panel after inserting the instructions", async () => {
    const made = { name: "hooked", path: ".worktrees/hooked", warning: "hook says no" } as never;
    const worktrees = {
      answer: () => ({ worktrees: [] }),
      busy: () => false,
      load: async () => {},
      create: async () => made,
      remove: async () => {},
      offered: () => true,
      subscribe: () => () => {},
      rename: () => {},
    } as unknown as WorktreesAccess;
    const harness = mountChatViewHarness({
      capabilities: { worktrees },
      prime: { t: "view", view: "show-chat", chatId: "c1", cwd: "/ws" },
    });
    try {
      const menu = byRole(harness.root, "view-menu");
      assert.ok(menu, "the View menu is mounted");
      if (menu!.hidden) byRole(harness.root, "view-menu-toggle")!.click();
      byRole(harness.root, "worktrees")!.click();
      const panel = requireByRole(harness.root, "worktrees-panel", "the Worktrees panel opened");
      requireByRole(panel, "worktree-name").value = "hooked";
      const form = panel.find((el: Element) => el.tag === "form")!;
      form.dispatch("submit", { preventDefault() {} });
      await settle();
      const input = requireByRole(harness.root, "composer-input");
      assert.match(input.value, /Work only in the folder `\.worktrees\/hooked`/);
      const notice = byRole(harness.root, "row-notice");
      assert.ok(notice, "a notice row is shown");
      assert.equal(notice!.textContent, worktreeWarning("hook says no"));
    } finally {
      harness.dispose();
    }
    disposeChatMounts();
  });

  it("sends a create confirmed during a pending load after it, and inserts the instructions", async () => {
    const asked: Array<{ path: string; json?: unknown }> = [];
    const events: string[] = [];
    const gate = deferred<void>();
    const worktrees = createProjectWorktrees({
      projectId: () => "a",
      changed: () => {},
      http: async (path, request) => {
        asked.push({ path, ...(request?.json === undefined ? {} : { json: request.json }) });
        if (request?.method === "POST") {
          events.push("post");
          return { ok: true, status: 200, json: async () => ({ worktrees: [tree], created: { name: "fix", path: ".worktrees/fix" } }) };
        }
        events.push("load");
        await gate.promise;
        events.push("load-done");
        return { ok: true, status: 200, json: async () => ({ worktrees: [tree] }) };
      },
    });
    const appended: string[] = [];
    const told: string[] = [];
    const client = tuiClientStub({
      worktrees,
      projectCommand: () => true,
    });
    client.feed.apply(viewFrame("c"));
    const page = worktreesPage(client, createTheme({ NO_COLOR: "1" }), menuHostStub({
      append: part => { appended.push(part); return true; },
      tell: text => { told.push(text); },
    }));
    const dialog = page.entries()[0]!.ask!()();
    const input = dialog.rows.find(row => row.kind === "input")!;
    if (input.kind === "input") input.set("fix");
    const press = (rows: readonly { kind: string; label?: string; run?: () => void }[], label: string): void => rows.find(row => row.kind === "choice" && row.label === label)!.run!();
    press(dialog.rows, WORKTREES_COPY.create);
    await settle();
    assert.equal(asked.filter(entry => entry.json !== undefined).length, 0, "no POST before the load ended");
    assert.ok(told.includes(WORKTREES_COPY.working), JSON.stringify(told));
    gate.resolve();
    await until(() => appended.length === 1, "the instructions");
    assert.deepEqual(events, ["load", "load-done", "post"]);
    assert.deepEqual(asked.filter(entry => entry.json !== undefined), [{ path: "/api/projects/worktrees", json: { projectId: "a", create: "fix" } }]);
    assert.deepEqual(appended, [worktreeInstructions({ name: "fix", path: ".worktrees/fix" })]);
  });

  it("sends a remove confirmed during a pending load after it", async () => {
    const asked: Array<{ path: string; json?: unknown }> = [];
    const events: string[] = [];
    const gate = deferred<void>();
    let loads = 0;
    const worktrees = createProjectWorktrees({
      projectId: () => "a",
      changed: () => {},
      http: async (path, request) => {
        asked.push({ path, ...(request?.json === undefined ? {} : { json: request.json }) });
        if (request?.method === "POST") {
          events.push("post");
          return { ok: true, status: 200, json: async () => ({ worktrees: [] }) };
        }
        loads += 1;
        events.push(`load${loads}`);
        if (loads === 1) return { ok: true, status: 200, json: async () => ({ worktrees: [tree] }) };
        await gate.promise;
        events.push("load-done");
        return { ok: true, status: 200, json: async () => ({ worktrees: [tree] }) };
      },
    });
    await worktrees.load();
    const client = tuiClientStub({ worktrees, projectCommand: () => true });
    client.feed.apply(viewFrame("c"));
    const told: string[] = [];
    const page = worktreesPage(client, createTheme({ NO_COLOR: "1" }), menuHostStub({ tell: text => { told.push(text); } }));
    await settle();
    const listed = page.entries()[1]!;
    const dialog = listed.open!().entries().find(entry => entry.id === "remove")!.ask!()();
    const press = (rows: readonly { kind: string; label?: string; run?: () => void }[], label: string): void => rows.find(row => row.kind === "choice" && row.label === label)!.run!();
    press(dialog.rows, WORKTREES_COPY.remove);
    await settle();
    assert.equal(asked.filter(entry => entry.json !== undefined).length, 0, "no POST before the load ended");
    assert.ok(told.includes(WORKTREES_COPY.working), JSON.stringify(told));
    gate.resolve();
    await until(() => asked.some(entry => entry.json !== undefined), "the POST");
    assert.deepEqual(events, ["load1", "load2", "load-done", "post"]);
    assert.deepEqual(asked.filter(entry => entry.json !== undefined), [{ path: "/api/projects/worktrees", json: { projectId: "a", remove: tree.path } }]);
  });

  it("drops a change when the open project changes while it waits for the load", async () => {
    let projectId = "a";
    const asked: Array<{ path: string; json?: unknown }> = [];
    const gate = deferred<void>();
    const worktrees = createProjectWorktrees({
      projectId: () => projectId,
      changed: () => {},
      http: async (path, request) => {
        asked.push({ path, ...(request?.json === undefined ? {} : { json: request.json }) });
        if (request?.method === "POST") return { ok: true, status: 200, json: async () => ({ worktrees: [] }) };
        await gate.promise;
        return { ok: true, status: 200, json: async () => ({ worktrees: [] }) };
      },
    });
    const appended: string[] = [];
    const client = tuiClientStub({ worktrees, projectCommand: () => true });
    client.feed.apply(viewFrame("c"));
    const page = worktreesPage(client, createTheme({ NO_COLOR: "1" }), menuHostStub({ append: part => { appended.push(part); return true; } }));
    const dialog = page.entries()[0]!.ask!()();
    const input = dialog.rows.find(row => row.kind === "input")!;
    if (input.kind === "input") input.set("fix");
    const press = (rows: readonly { kind: string; label?: string; run?: () => void }[], label: string): void => rows.find(row => row.kind === "choice" && row.label === label)!.run!();
    press(dialog.rows, WORKTREES_COPY.create);
    await settle();
    projectId = "b";
    gate.resolve();
    await settle();
    await settle();
    assert.equal(asked.filter(entry => entry.json !== undefined).length, 0, "nothing was sent for the old project");
    assert.deepEqual(appended, []);
  });
});
