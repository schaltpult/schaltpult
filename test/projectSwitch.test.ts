// Leaving a project for another one: what the next document is told, and that a
// switch that cannot happen changes nothing.

import assert from "node:assert/strict";
import { FILES_HINT_KEY, FILES_HINT_VERSION } from "../src/files/contract.js";
import { SWITCH_TARGET_KEY, takeSwitchTarget, writeSwitchTarget } from "../src/client/switchTarget.js";
import { createProjectSwitchFeature } from "../src/webapp/features/projectSwitchFeature.js";
import { MAX_FILES_HINTS, readFilesHint, writeFilesHint } from "../src/webapp/filesState.js";

function store() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

describe("switch target", () => {
  it("is read once, with the chat and its subagent", () => {
    const storage = store();
    const target = { projectId: "p2", chatId: "c1", childId: "s1" };
    assert.equal(writeSwitchTarget(storage, target), true);
    assert.deepEqual(takeSwitchTarget(storage), target);
    assert.equal(takeSwitchTarget(storage), undefined);
  });

  it("ignores what this version did not write, and a subagent without a chat", () => {
    const storage = store();
    for (const raw of ["{", "[]", '{"v":2,"projectId":"p"}', '{"v":1}', '{"v":1,"projectId":""}']) {
      storage.setItem(SWITCH_TARGET_KEY, raw);
      assert.equal(takeSwitchTarget(storage), undefined, raw);
      assert.equal(storage.data.size, 0);
    }
    storage.setItem(SWITCH_TARGET_KEY, '{"v":1,"projectId":"p","childId":"s"}');
    assert.deepEqual(takeSwitchTarget(storage), { projectId: "p" });
  });

  it("says when the store refuses", () => {
    assert.equal(writeSwitchTarget({ ...store(), setItem: () => { throw new Error("full"); } }, { projectId: "p" }), false);
  });
});

describe("project switch of the web app", () => {
  function setup(options: { live?: boolean; edits?: boolean; discard?: boolean; full?: boolean; releaseFails?: boolean; restartFails?: boolean; open?: () => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> } = {}) {
    const calls: string[] = [];
    const chat = { stored: true };
    const storage = store();
    if (options.full === true) storage.setItem = () => { throw new Error("full"); };
    const feature = createProjectSwitchFeature({
      http: async (url, init) => {
        calls.push(`${url} ${JSON.stringify((init as { json?: unknown }).json)}`);
        return options.open === undefined ? { ok: true, status: 200, json: async () => ({ projectId: "p2", canonicalDir: "/p2" }) } : options.open();
      },
      storage,
      session: { selection: { kind: "present", projectId: "p1", canonicalDir: "/p1" } },
      connectionIsUsable: () => options.live !== false,
      hasUnsavedEdits: () => options.edits === true,
      confirm: () => { calls.push("confirm"); return options.discard === true; },
      flushChatAnchor: () => { calls.push("anchor"); },
      holdInput: () => { calls.push("hold input"); return () => { calls.push("take input"); }; },
      release: async projectId => { calls.push(`release ${projectId}`); if (options.releaseFails === true) throw new Error("release"); },
      rememberProject: (projectId, dir) => { calls.push(`remember ${projectId} ${dir}`); },
      forgetStoredChat: () => { calls.push("forget chat"); chat.stored = false; return () => { chat.stored = true; }; },
      restart: () => { calls.push("restart"); if (options.restartFails === true) throw new Error("restart"); },
    });
    return { calls, chat, storage, feature };
  }
  const OPEN = '/api/projects/open {"projectId":"p2"}';

  it("opens the project, sends the reading position, frees its place and starts again, in this order", async () => {
    const t = setup();
    assert.deepEqual(await t.feature.switchProject({ projectId: "p2", chatId: "c" }), { kind: "leaving" });
    assert.deepEqual(t.calls, [OPEN, "forget chat", "remember p2 /p2", "anchor", "hold input", "release p1", "restart"]);
    assert.deepEqual(takeSwitchTarget(t.storage), { projectId: "p2", chatId: "c" });
  });

  it("ignores a second switch while one runs, and after it", async () => {
    const t = setup();
    const first = t.feature.switchProject({ projectId: "p2" });
    assert.deepEqual(await t.feature.switchProject({ projectId: "p3" }), { kind: "stayed" });
    await first;
    assert.deepEqual(await t.feature.switchProject({ projectId: "p3" }), { kind: "stayed" });
    assert.equal(t.calls.filter(call => call === "restart").length, 1);
    assert.deepEqual(takeSwitchTarget(t.storage), { projectId: "p2" });
  });

  const refusals: ReadonlyArray<[string, Parameters<typeof setup>[0], RegExp, readonly string[]]> = [
    ["without a connection", { live: false }, /not connected/, []],
    ["when the project is gone", { open: async () => ({ ok: false, status: 404, json: async () => ({ error: "Project directory is missing" }) }) }, /directory is missing/, [OPEN]],
    ["when the request fails", { open: async () => { throw new Error("network"); } }, /request failed/, [OPEN]],
    ["when nothing can be stored", { full: true }, /new tab/, [OPEN]],
  ];
  for (const [title, options, reason, calls] of refusals) {
    it(`stays where it is ${title}, and can try again`, async () => {
      const t = setup(options);
      for (let i = 1; i <= 2; i++) {
        const outcome = await t.feature.switchProject({ projectId: "p2" });
        assert.equal(outcome.kind, "refused");
        assert.match((outcome as { reason: string }).reason, reason);
        assert.deepEqual(t.calls, Array.from({ length: i }, () => calls).flat());
        assert.equal(t.storage.data.size, 0);
      }
    });
  }

  it("takes input again when the leaving fails", async () => {
    const t = setup({ releaseFails: true });
    assert.equal((await t.feature.switchProject({ projectId: "p2" })).kind, "refused");
    assert.deepEqual(t.calls.slice(-3), ["release p1", "take input", "remember p1 /p1"]);
  });

  it("puts the remembered chat back when the leaving or the restart fails", async () => {
    for (const options of [{ releaseFails: true }, { restartFails: true }]) {
      const t = setup(options);
      await t.feature.switchProject({ projectId: "p2" });
      assert.equal(t.chat.stored, true);
    }
    const left = setup();
    await left.feature.switchProject({ projectId: "p2" });
    assert.equal(left.chat.stored, false);
  });

  it("removes the stored target and remembers the old project when restart fails", async () => {
    const t = setup({ restartFails: true });
    assert.equal((await t.feature.switchProject({ projectId: "p2", chatId: "c" })).kind, "refused");
    assert.equal(t.storage.getItem(SWITCH_TARGET_KEY), null);
    assert.equal(t.calls.filter(call => call === "remember p1 /p1").length, 1);
  });

  it("asks before unsaved edits are lost", async () => {
    const keep = setup({ edits: true });
    assert.deepEqual(await keep.feature.switchProject({ projectId: "p2" }), { kind: "stayed" });
    assert.deepEqual(keep.calls, ["confirm"]);
    const discard = setup({ edits: true, discard: true });
    assert.deepEqual(await discard.feature.switchProject({ projectId: "p2" }), { kind: "leaving" });
  });
});

describe("files hints per project", () => {
  const hint = (projectId: string, selectedPath: string) => ({
    v: FILES_HINT_VERSION, projectId, selectedPath, expandedDirs: [], wrap: false, hidden: false,
    scroll: { treeTop: 0, contentTop: 0, contentLeft: 0 }, filesWidth: 420,
  });

  it("keeps one hint for each project", () => {
    const storage = store();
    writeFilesHint(storage, hint("a", "one.txt"));
    writeFilesHint(storage, hint("b", "two.txt"));
    writeFilesHint(storage, hint("a", "three.txt"));
    assert.equal(readFilesHint(storage, "a").selectedPath, "three.txt");
    assert.equal(readFilesHint(storage, "b").selectedPath, "two.txt");
    assert.equal((JSON.parse(storage.getItem(FILES_HINT_KEY)!) as unknown[]).length, 2);
  });

  it("forgets the project that was used longest ago, and survives a broken store", () => {
    const storage = store();
    for (let i = 0; i <= MAX_FILES_HINTS; i++) writeFilesHint(storage, hint(`p${i}`, "x.txt"));
    assert.equal(readFilesHint(storage, "p0").selectedPath, null);
    assert.equal(readFilesHint(storage, "p1").selectedPath, "x.txt");
    storage.setItem(FILES_HINT_KEY, "{broken");
    assert.equal(readFilesHint(storage, "p1").selectedPath, null);
  });
});
