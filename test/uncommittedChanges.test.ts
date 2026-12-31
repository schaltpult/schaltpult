// The git state in words, what a client keeps of it, and the terminal's page.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { createProjectGit } from "../src/client/projectGit.js";
import { fileTotals } from "../src/presentation/changeReview.js";
import { lineDiff } from "../src/presentation/lineDiff.js";
import { createReviewNotes } from "../src/presentation/reviewNotes.js";
import { gitCounts, gitCountsInWords, gitLine, UNCOMMITTED_COPY, uncommittedList, uncommittedNote, uncommittedReview } from "../src/presentation/uncommittedChanges.js";
import { shownFile, uncommittedPage } from "../src/tui/changesPage.js";
import { createTheme } from "../src/tui/theme.js";
import type { GitChanges, GitStatus } from "../src/wire/gitView.js";
import { settle } from "./support/ticks.js";
import { tuiClientStub } from "./support/tuiStubs.js";

const ready: GitStatus = { state: "ready", changed: 5, files: [], ahead: 2, behind: 1 };
const changes: GitChanges = {
  state: "ready", changed: 3,
  files: [
    { path: "a.txt", kind: "modified", hunks: [{ lines: [{ op: "-", text: "x", oldNo: 1 }, { op: "+", text: "\x1b[2Jy", newNo: 1 }] }] },
    { path: "b.bin", kind: "untracked", hunks: [], note: "binary" },
  ],
};

describe("uncommitted changes in words", () => {
  it("counts what is known and never shows a guess", () => {
    assert.equal(gitCounts(ready), "↑2 ↓1 · 5 changed");
    assert.equal(gitCountsInWords(ready), "2 commits ahead, 1 commit behind, 5 changed files");
    assert.equal(gitCounts({ state: "ready", changed: 0, files: [], ahead: 0, behind: 0 }), "");
    assert.deepEqual([gitLine("main", ready), gitLine("main", { state: "ready", changed: 1, files: [] }), gitLine("main", undefined)], ["main ↑2 ↓1 · 5 changed", "main · 1 changed", "main"]);
    for (const unknown of [undefined, { state: "failed" }, { state: "refused" }, { state: "unavailable" }] as const) assert.equal(gitCounts(unknown), "");
  });

  it("gives the review page its files, and says what is missing", () => {
    const review = uncommittedReview(changes);
    assert.deepEqual(review.files.map(file => [file.kind, fileTotals(file)]), [["Modified", { added: 1, removed: 1 }], ["New, not in git", { added: 0, removed: 0 }]]);
    assert.equal(uncommittedNote(changes), "1 changed file more is not listed.");
    assert.equal(uncommittedNote({ state: "failed" }), UNCOMMITTED_COPY.failed);
    assert.deepEqual(uncommittedReview({ state: "loading" }).files, []);
  });

  it("groups the files of a worktree and names those it cannot show", () => {
    const tree = { name: "fix", path: "trees/fix", state: "ready", commits: 1, changed: 2 } as const;
    const lost = { name: "lost", path: "trees/lost", state: "failed" } as const;
    const file = { path: "a.txt", kind: "modified" } as const;
    const all: GitChanges = { state: "ready", changed: 0, files: [], worktrees: [{ ...tree, files: [{ ...file, hunks: [] }] }, lost], skippedWorktrees: 2 };
    const [shown] = uncommittedReview(all).files;
    assert.deepEqual([shown?.shownPath, shown?.group], ["trees/fix/a.txt", { key: "trees/fix", title: "fix (worktree): 1 commit, 2 changed", path: "a.txt" }]);
    assert.match(uncommittedNote(all), /1 changed file more in fix is not listed\. Could not read the worktree lost\. 2 more worktrees were not read\.$/);
    assert.deepEqual(uncommittedList({ state: "ready", changed: 0, files: [], worktrees: [{ ...tree, files: [file] }, lost] }), {
      fact: "none · 2 worktrees", files: [], more: 0, worktrees: [
        { name: "fix", path: "trees/fix", fact: "1 commit, 2 changed", first: "trees/fix/a.txt" }, { name: "lost", path: "trees/lost", fact: "not available" },
      ],
    });
  });

  it("leaves the common ends out of a comparison without changing the numbers", () => {
    const before = "a\nb\nc\nd\ne\nf\ng\nh\n";
    const after = "a\nb\nc\nd\nX\nY\nf\ng\nh\n";
    assert.deepEqual(lineDiff(before, after, { trim: true }), lineDiff(before, after));
    assert.deepEqual(lineDiff(null, "a\n", { trim: true }), lineDiff(null, "a\n"));
    assert.deepEqual(lineDiff("a\na\n", "a\n", { trim: true }), { hunks: [{ lines: [{ op: " ", text: "a", oldNo: 1, newNo: 1 }, { op: "-", text: "a", oldNo: 2 }] }], added: 0, removed: 1 });
  });
});

describe("the git state in a client", () => {
  function fixture(answers: Record<string, { status: number; body: unknown } | "down">) {
    const state = { projectId: "a", changes: 0, timers: [] as (() => void)[], asked: [] as string[] };
    const git = createProjectGit({
      http: async path => {
        state.asked.push(path);
        const answer = answers[path.slice(path.lastIndexOf("/") + 1)]!;
        if (answer === "down") throw new Error("offline");
        return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
      },
      timers: { now: () => 0, schedule: (_ms, run) => { state.timers.push(run); return run; }, cancel: run => { state.timers.splice(state.timers.indexOf(run as () => void) >>> 0, 1); } },
      projectId: () => state.projectId, changed: () => { state.changes += 1; },
    });
    return { state, git };
  }

  it("offers the page only when git works, and an older server is not asked again", async () => {
    const answers = { git: { status: 200, body: { state: "ready", changed: 1, files: [] } as unknown }, changes: "down" as const };
    const { state, git } = fixture(answers);
    assert.equal(git.offered(), false);
    git.refresh();
    await settle();
    assert.equal(git.offered(), true);
    answers.git.body = { state: "unavailable" };
    state.timers.shift()!();
    await settle();
    assert.equal(git.offered(), false);
    const old = fixture({ git: { status: 404, body: {} }, changes: "down" });
    old.git.refresh();
    await settle();
    assert.deepEqual([old.git.offered(), old.state.timers.length], [false, 0]);
    git.dispose();
  });

  it("loads the changes when asked, says a failure, and never shows those of another project", async () => {
    const answers: Record<string, { status: number; body: unknown } | "down"> = { git: { status: 200, body: { state: "ready", changed: 3 } }, changes: { status: 200, body: changes } };
    const { state, git } = fixture(answers);
    const loading = git.load();
    assert.deepEqual([git.loading(), git.changes().state], [true, "loading"]);
    const second = git.load();
    await second;
    assert.equal(git.loading(), false, "a second call waits for the first");
    await loading;
    assert.equal(state.asked.filter(path => path.endsWith("/changes")).length, 1);
    assert.deepEqual([git.loading(), git.changes()], [false, changes]);
    state.projectId = "b";
    assert.equal(git.changes().state, "loading");
    answers.changes = "down";
    await git.load();
    assert.deepEqual(git.changes(), { state: "failed" });
    git.dispose();
  });
});

describe("uncommitted changes in the terminal", () => {
  const theme = createTheme({ NO_COLOR: "1" });
  const client = (now: GitChanges) => {
    let loads = 0;
    return { loads: () => loads, client: tuiClientStub({ git: { status: () => ready, offered: () => true, changes: () => now, loading: () => false, load: async () => { loads += 1; } } }) };
  };
  const host = { notes: createReviewNotes, view: () => {}, add: () => true, tell: () => {} };

  it("reads them on opening, lists the files and reads again on request", () => {
    const shown = client(changes);
    const page = uncommittedPage(shown.client, theme, host);
    assert.equal(shown.loads(), 1);
    const entries = page.entries();
    assert.deepEqual(entries.map(entry => stripVTControlCharacters(entry.label)), ["a.txt  (Modified)", "b.bin  (New, not in git)", UNCOMMITTED_COPY.refresh]);
    entries.at(-1)!.run!();
    assert.equal(shown.loads(), 2);
    assert.match(page.note!(), /^2 files \+1 -1 1 changed file more is not listed\./);
    const tree = uncommittedPage(client({ state: "ready", changed: 0, files: [], worktrees: [{ name: "fix\x1b[2J", path: "trees/fix", state: "ready", commits: 2, changed: 1, files: changes.files.slice(0, 1) }] }).client, theme, host).entries()[0]!;
    assert.deepEqual([tree.id, stripVTControlCharacters(tree.label)], ["trees/fix/a.txt", "a.txt  (Modified)"]);
    assert.match(tree.detail!, /^fix.*\(worktree\): 2 commits, 1 changed$/);
    assert.doesNotMatch(tree.detail!, /\x1b/);
    assert.ok(uncommittedPage(client({ state: "refused" }).client, theme, host).note!().startsWith(UNCOMMITTED_COPY.refused));
  });

  it("draws a file cleaned, without counting edits, and goes to its neighbour", () => {
    const { client: shown } = client(changes);
    const file = shownFile(shown, theme, "a.txt", createReviewNotes(), 0, "uncommitted")!;
    const text = file.draw(80).lines.join("\n");
    assert.doesNotMatch(text, /\x1b\[2J|Edit 1/);
    assert.match(stripVTControlCharacters(text), /- x[\s\S]*\+ .*y/);
    const next = shownFile(shown, theme, "a.txt", createReviewNotes(), 1, "uncommitted")!;
    assert.match(next.draw(80).lines.join("\n"), /binary file/);
  });
});
