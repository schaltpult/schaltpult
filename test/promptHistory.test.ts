// Saved prompt messages and their search.
import assert from "node:assert/strict";
import { createPromptHistory, MAX_PROMPT_LENGTH, MAX_PROMPTS } from "../src/chat/promptHistory.js";
import { noPromptsText, searchPrompts } from "../src/presentation/promptSearch.js";
import { memoryState } from "./support/memoryState.js";

const SESSION = { agentName: "echo", cwd: "/p", sessionId: "s1" };

describe("saved messages", () => {
  function store(on = true) {
    const state = memoryState({ clone: true });
    let enabled = on;
    let time = 0;
    const open = () => createPromptHistory(state, { enabled: () => enabled, now: () => ++time });
    return { open, setEnabled: (next: boolean) => { enabled = next; }, state };
  }

  it("keeps the newest first, each text once, across a restart", async () => {
    const { open } = store();
    const prompts = open();
    for (const text of ["one", "two", "one", "  "]) prompts.record({ ...SESSION, text });
    assert.deepEqual(prompts.list().map(prompt => prompt.text), ["one", "two"]);
    await prompts.flush();
    assert.deepEqual(open().list().map(prompt => prompt.text), ["one", "two"]);
  });

  it("limits number and length", () => {
    const prompts = store().open();
    for (let i = 0; i < MAX_PROMPTS + 5; i++) prompts.record({ ...SESSION, text: `text ${i}` });
    prompts.record({ ...SESSION, text: "x".repeat(MAX_PROMPT_LENGTH + 1) });
    assert.equal(prompts.list().length, MAX_PROMPTS);
    assert.equal(prompts.list()[0]!.text, `text ${MAX_PROMPTS + 4}`);
  });

  it("removes what is saved when the setting is off, and saves nothing", async () => {
    const { open, setEnabled, state } = store();
    const prompts = open();
    prompts.record({ ...SESSION, text: "secret" });
    setEnabled(false);
    prompts.settingChanged();
    prompts.record({ ...SESSION, text: "another" });
    await prompts.flush();
    assert.deepEqual(prompts.list(), []);
    assert.doesNotMatch(JSON.stringify(state.writes[state.writes.length - 1]!.value), /secret|another/);
  });

  it("forgets the texts of exactly one session, across a restart", async () => {
    const { open, state } = store();
    const prompts = open();
    prompts.record({ ...SESSION, text: "gone" });
    prompts.record({ ...SESSION, text: "gone too" });
    prompts.record({ ...SESSION, sessionId: "s2", text: "other session" });
    prompts.record({ ...SESSION, cwd: "/q", text: "other folder" });
    prompts.record({ ...SESSION, agentName: "demo", text: "other agent" });
    prompts.forget(SESSION.agentName, SESSION.cwd, SESSION.sessionId);
    await prompts.flush();
    const kept = ["other agent", "other folder", "other session"];
    assert.deepEqual(prompts.list().map(prompt => prompt.text), kept);
    const reopened = open();
    assert.deepEqual(reopened.list().map(prompt => prompt.text), kept);
    const writes = state.writes.length;
    reopened.forget(SESSION.agentName, SESSION.cwd, SESSION.sessionId);
    await reopened.flush();
    assert.equal(state.writes.length, writes, "nothing matched, nothing is written");
  });

  it("finds by words of the text and of the chat's title, in any order", () => {
    const prompts = [{ text: "Fix the login", at: 1, title: "Website" }, { text: "Write tests", at: 2 }];
    assert.deepEqual(searchPrompts(prompts, "LOGIN fix").map(prompt => prompt.text), ["Fix the login"]);
    assert.deepEqual(searchPrompts(prompts, "website").map(prompt => prompt.text), ["Fix the login"]);
    assert.equal(searchPrompts(prompts, " ").length, 2);
    assert.match(noPromptsText({ total: 0, saving: false }), /turned off/);
    assert.match(noPromptsText({ total: 0, saving: true }), /No messages are saved/);
    assert.match(noPromptsText({ total: 3, saving: true }), /matches/);
  });
});
