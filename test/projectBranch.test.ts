// The git branch of a project: what the server reads and when a client asks.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectBranch } from "../src/client/projectBranch.js";
import { readGitHead } from "../src/server/gitBranch.js";

describe("the git branch of a directory", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "branch-")); });
  afterEach(() => rm(root, { recursive: true, force: true }));
  const put = async (path: string, text: string): Promise<void> => {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  };

  it("reads the branch, also from below the repository and in a linked worktree", async () => {
    await put("repo/.git/HEAD", "ref: refs/heads/fix/a b\n");
    await put("repo/src/deep/file", "");
    assert.deepEqual(await readGitHead(join(root, "repo")), { name: "fix/a b", detached: false });
    assert.deepEqual(await readGitHead(join(root, "repo/src/deep")), { name: "fix/a b", detached: false });
    await put("repo/.git/worktrees/w/HEAD", "ref: refs/heads/other\n");
    await put("tree/.git", "gitdir: ../repo/.git/worktrees/w\n");
    assert.deepEqual(await readGitHead(join(root, "tree")), { name: "other", detached: false });
  });

  it("names a commit without a branch, and nothing where there is no usable repository", async () => {
    await put("loose/.git/HEAD", `${"0123456789".repeat(4)}\n`);
    assert.deepEqual(await readGitHead(join(root, "loose")), { name: "0123456", detached: true });
    await put("odd/.git/HEAD", "secret words\n");
    assert.equal(await readGitHead(join(root, "odd")), undefined);
    // What a repository with the reftable format has in the file.
    await put("tables/.git/HEAD", "ref: refs/heads/.invalid\n");
    assert.equal(await readGitHead(join(root, "tables")), undefined);
    await mkdir(join(root, "broken/.git/HEAD"), { recursive: true });
    assert.equal(await readGitHead(join(root, "broken")), undefined);
  });
});

describe("the branch in a client", () => {
  it("asks again after a pause, tells only news, and never shows the branch of another project", async () => {
    let projectId: string | undefined = "a";
    let answer: { status: number; body: unknown } = { status: 200, body: { branch: "main", detached: false } };
    let changes = 0;
    const timers: (() => void)[] = [];
    const asked: string[] = [];
    const branch = createProjectBranch({
      http: async path => { asked.push(path); const { status, body } = answer; return { ok: status === 200, status, json: async () => body }; },
      timers: { now: () => 0, schedule: (_ms, run) => { timers.push(run); return run; }, cancel: run => { timers.splice(timers.indexOf(run as () => void) >>> 0, 1); } },
      projectId: () => projectId,
      changed: () => { changes += 1; },
    });
    const settled = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
    branch.refresh();
    await settled();
    assert.equal(branch.text(), "main");
    timers.shift()!();
    await settled();
    assert.deepEqual([changes, timers.length], [1, 1]);
    projectId = "b";
    assert.equal(branch.text(), undefined);
    answer = { status: 200, body: { branch: null } };
    branch.refresh();
    await settled();
    assert.equal(asked.at(-1), "/api/projects/b/branch");
    assert.deepEqual([branch.text(), changes, timers.length], [undefined, 2, 1]);
    answer = { status: 404, body: {} };
    timers.shift()!();
    await settled();
    assert.equal(timers.length, 0, "a server that does not tell is not asked again");
    answer = { status: 200, body: { branch: "x" } };
    branch.refresh();
    branch.dispose();
    await settled();
    assert.deepEqual([changes, timers.length], [2, 0]);
  });
});
