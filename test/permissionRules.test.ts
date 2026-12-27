// "Always allow" rules: what is compared when a rule matches. A rule that
// matches too much is worse than one that matches too little, so most of these
// are the cases that have to ask.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPermissionRules, describeDraft, type PermissionRuleDraft, type PermissionRulesStorage } from "../src/chat/permissionRules.js";
import { permissionScope, scopeKey, scopeName } from "../src/chat/permissionScope.js";
import { factsOfV1Request, factsOfV2Request, observePermissionRequests, type PermissionFacts } from "../src/connection/rawPermissionRequests.js";
import { encodeConsentRecord } from "../src/storage/consentIdentity.js";
import { createRecordingLog } from "./support/recordingLog.js";

const AGENT = { command: "agent", args: ["--acp"], env: { A: "1" } };

describe("always-allow rules", () => {
  let root = "";
  let project = "";
  let outside = "";

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "permission-rules-")));
    project = join(root, "project");
    outside = join(root, "outside");
    mkdirSync(join(project, "src"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(project, "a.ts"), "");
    writeFileSync(join(project, "src", "b.ts"), "");
    writeFileSync(join(outside, "secret"), "");
    symlinkSync(join(outside, "secret"), join(project, "link"));
    symlinkSync(outside, join(project, "linked-dir"));
    symlinkSync(join(root, "later"), join(project, "dangling"));
    symlinkSync(join(project, "a.ts"), join(project, "inner-link"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const facts = (over: Partial<PermissionFacts>): PermissionFacts => ({ kind: undefined, tool: undefined, rawInput: undefined, locations: undefined, ...over });
  const scope = (over: Partial<PermissionFacts>, cwd = project) => permissionScope({ facts: facts(over), directory: project, cwd });
  const read = (paths: unknown[], rawInput?: unknown, kind = "read") => scope({ kind, rawInput, locations: paths.map(path => ({ path })) });
  const run = (rawInput: unknown, cwd = project, tool?: unknown) => scope({ kind: "execute", rawInput, tool }, cwd);

  function memory(initial?: unknown): PermissionRulesStorage & { document: unknown } {
    const storage = {
      document: initial,
      load: () => storage.document,
      save: async (document: unknown) => { storage.document = JSON.parse(JSON.stringify(document)); },
    };
    return storage;
  }
  async function ruleFor(over: Partial<PermissionFacts>, agent = AGENT) {
    const storage = memory();
    const rules = createPermissionRules(storage, createRecordingLog().log);
    const chat = rules.forChat("p", "claude");
    const draft = chat.draft(agent, { facts: facts(over), directory: project, cwd: project });
    assert.ok(draft, "the request can have a rule");
    assert.equal(chat.allows(draft), false, "nothing is allowed before the rule is saved");
    assert.equal((await rules.add("p", draft)).problem, undefined);
    const allows = (other: Partial<PermissionFacts>, at: { cwd?: string; directory?: string; agent?: typeof AGENT; name?: string; project?: string } = {}): boolean => {
      const asking = rules.forChat(at.project ?? "p", at.name ?? "claude");
      const next = asking.draft(at.agent ?? agent, { facts: facts(other), directory: at.directory ?? project, cwd: at.cwd ?? project });
      return next !== undefined && asking.allows(next);
    };
    return { rules, storage, draft, allows };
  }

  describe("this exact command", () => {
    it("matches the same command only", async () => {
      const { allows } = await ruleFor({ kind: "execute", rawInput: { command: "npm test" } });
      const command = (text: unknown): boolean => allows({ kind: "execute", rawInput: { command: text } });
      assert.equal(command("npm test"), true);
      for (const other of ["npm test && rm -rf x", "npm test;rm -rf x", "npm test\nrm -rf x", "npm  test", " npm test", "npm test ", "NPM test", "npm", "npm tes", "npm test -- --x", "", ["npm", "test"], ["npm test"], null, 1]) {
        assert.equal(command(other), false, JSON.stringify(other));
      }
      assert.equal(allows({ kind: "execute", rawInput: { cmd: "npm test" } }), false, "another field");
      assert.equal(allows({ kind: "execute", rawInput: "npm test" }), false);
      assert.equal(allows({ kind: "other", rawInput: { command: "npm test" } }), false);
      assert.equal(allows({ rawInput: { command: "npm test" } }), false, "no kind");
      assert.equal(allows({ kind: "execute", rawInput: { command: "npm test" }, tool: "Shell" }), false, "another tool");
    });

    it("compares an argument list element by element", async () => {
      const { allows } = await ruleFor({ kind: "execute", rawInput: { command: ["rm", "a b"] } });
      assert.equal(allows({ kind: "execute", rawInput: { command: ["rm", "a b"] } }), true);
      assert.equal(allows({ kind: "execute", rawInput: { command: ["rm", "a", "b"] } }), false);
      assert.equal(allows({ kind: "execute", rawInput: { command: ["a b", "rm"] } }), false);
    });

    it("compares every other field, known or not, and ignores only description and timeout", async () => {
      const { allows } = await ruleFor({ kind: "execute", rawInput: { command: "make", description: "Build", timeout: 5 } });
      const more = (fields: object): boolean => allows({ kind: "execute", rawInput: { command: "make", ...fields } });
      assert.equal(more({}), true);
      assert.equal(more({ description: "Something else", timeout: 9999 }), true);
      for (const fields of [{ env: { PATH: "/tmp" } }, { shell: "/tmp/sh" }, { sandbox: false }, { run_in_background: true }, { unknown: null }, { stdin: "x" }, { Timeout: 1 }]) {
        assert.equal(more(fields), false, JSON.stringify(fields));
      }
      const withEnv = await ruleFor({ kind: "execute", rawInput: { command: "make", env: { B: "2", A: "1" } } });
      assert.equal(withEnv.allows({ kind: "execute", rawInput: { env: { A: "1", B: "2" }, command: "make" } }), true, "the order of keys means nothing");
      assert.equal(withEnv.allows({ kind: "execute", rawInput: { command: "make" } }), false);
      assert.equal(withEnv.allows({ kind: "execute", rawInput: { command: "make", env: { A: "1", B: "3" } } }), false);
      assert.equal(withEnv.allows({ kind: "execute", rawInput: { command: "make", env: { A: "1", B: "2", timeout: 1 } } }), false, "ignored at the top level only");
      const proto = JSON.parse('{"command":"make","__proto__":{"x":1}}') as unknown;
      assert.equal(allows({ kind: "execute", rawInput: proto }), false);
    });

    it("matches in the same working directory only", async () => {
      const { allows } = await ruleFor({ kind: "execute", rawInput: { command: "make" } });
      assert.equal(allows({ kind: "execute", rawInput: { command: "make" } }, { cwd: join(project, "src") }), false);
      assert.equal(allows({ kind: "execute", rawInput: { command: "make" } }, { cwd: join(root, "gone") }), false);
      const named = await ruleFor({ kind: "execute", rawInput: { command: "make", cwd: "src" } });
      assert.equal(named.allows({ kind: "execute", rawInput: { command: "make", cwd: "src" } }), true);
      assert.equal(named.allows({ kind: "execute", rawInput: { command: "make", cwd: "src" } }, { cwd: outside }), false, "the same words from another place");
      assert.equal(named.allows({ kind: "execute", rawInput: { command: "make", cwd: outside } }), false);
    });

    it("offers no rule without one clear command and directory", () => {
      for (const input of [undefined, null, "npm test", ["npm"], {}, { command: "" }, { command: "  " }, { command: [] }, { command: ["a", 1] }, { command: "a", cmd: "b" },
        { command: "a", cwd: 1 }, { command: "a", cwd: "gone" }, { command: "a", cwd: "src", workdir: "src" }, { command: "x".repeat(5000) }, { command: "a", deep: JSON.parse("[".repeat(40) + "]".repeat(40)) as unknown }]) {
        assert.equal(run(input), undefined, JSON.stringify(input)?.slice(0, 80));
      }
      assert.equal(run({ command: "a" }, project, 7), undefined, "a tool name that is not text");
    });
  });

  describe("reads in this project", () => {
    it("covers reads and searches whose files are all inside", async () => {
      const { allows } = await ruleFor({ kind: "read", rawInput: { path: join(project, "a.ts") }, locations: [{ path: join(project, "a.ts") }] });
      const inside = (paths: string[], rawInput?: unknown, kind = "read"): boolean => allows({ kind, rawInput, locations: paths.map(path => ({ path })) });
      assert.equal(inside([join(project, "src/b.ts")], { path: "src/b.ts", limit: 20 }), true);
      assert.equal(inside([join(project, "a.ts"), join(project, "src")]), true);
      assert.equal(inside([project], { pattern: "foo", path: project }, "search"), true);
      assert.equal(inside([join(project, "inner-link")]), true, "a link that stays inside");
      assert.equal(inside([join(project, "a.ts"), join(outside, "secret")]), false, "one inside, one outside");
      assert.equal(inside([join(project, "a.ts")], undefined, "edit"), false);
      assert.equal(inside([join(project, "a.ts")], undefined, "delete"), false);
      assert.equal(inside([join(project, "a.ts")], undefined, "fetch"), false);
    });

    it("asks when a file is outside, missing or not certain", () => {
      assert.ok(read([join(project, "a.ts")]));
      for (const path of [join(outside, "secret"), `${project}/../outside/secret`, `${project}/src/../a.ts`, "a.ts", "", 7, null,
        join(project, "link"), join(project, "linked-dir"), join(project, "linked-dir/secret"), join(project, "dangling"), join(project, "gone.ts"), `${project}-other`, "/"]) {
        assert.equal(read([path]), undefined, String(path));
      }
      assert.equal(scope({ kind: "read" }), undefined, "no locations");
      assert.equal(scope({ kind: "read", locations: [] }), undefined);
      assert.equal(scope({ kind: "read", locations: {} }), undefined);
      assert.equal(scope({ kind: "read", locations: [join(project, "a.ts")] }), undefined);
      assert.equal(read([join(project, "a.ts"), undefined]), undefined, "one malformed among good ones");
    });

    it("asks when the raw input names a place outside, in any field", () => {
      const at = (rawInput: unknown) => read([join(project, "a.ts")], rawInput, "search");
      assert.ok(at({ pattern: "TODO", path: "src", glob: "*.ts" }));
      for (const input of [{ path: outside }, { path: "../outside" }, { path: "src/../../outside" }, { path: "link" }, { path: "linked-dir/secret" }, { path: "linked-dir/new" }, { path: "dangling" },
        { paths: ["a.ts", outside] }, { glob: "../**" }, { glob: "{a,/etc}/*" }, { glob: "{.,}./x" }, { path: "~/x" }, { path: "$HOME/x" }, { path: "file:///etc/passwd" }, { path: "%2e%2e/x" },
        { extra: { nested: [outside] } }, { extra: "../x" }, { command: "cat a.ts" }, { argv: ["cat"] }, { path: { deep: 1 } }, { path: true }, "src", ["src"], 1]) {
        assert.equal(at(input), undefined, JSON.stringify(input));
      }
    });

    it("compares the fields it does not know", async () => {
      const locations = [{ path: join(project, "a.ts") }];
      const { allows } = await ruleFor({ kind: "read", rawInput: { path: "a.ts" }, locations });
      assert.equal(allows({ kind: "read", rawInput: { path: "src", description: "x", timeout: 1 }, locations }), true);
      assert.equal(allows({ kind: "read", rawInput: { path: "a.ts", follow: true }, locations }), false);
      assert.equal(allows({ kind: "read", rawInput: { path: "a.ts", output: "copy.txt" }, locations }), false);
    });
  });

  it("binds a rule to the agent definition, the project and its directory", async () => {
    const request = { kind: "execute", rawInput: { command: "make" } };
    const { allows, rules, draft } = await ruleFor(request);
    assert.equal(allows(request), true);
    for (const agent of [{ ...AGENT, command: "other" }, { ...AGENT, args: [] }, { ...AGENT, env: { A: "2" } }]) assert.equal(allows(request, { agent }), false);
    assert.equal(allows(request, { name: "codex" }), false);
    assert.equal(allows(request, { project: "q" }), false);
    assert.equal(allows(request, { directory: join(project, "src") }), false);
    assert.deepEqual(rules.list("q").rules, []);
    assert.equal((await rules.remove("q", rules.list("p").rules[0]!.id)).problem, undefined);
    assert.ok(draft);
  });

  it("stops at the moment of removal, and a removed rule can be made again", async () => {
    const request = { kind: "execute", rawInput: { command: "make" } };
    const { allows, rules, draft, storage } = await ruleFor(request);
    assert.equal((await rules.add("p", draft)).rules.length, 1, "saved once");
    const { id } = rules.list("p").rules[0]!;
    const removing = rules.remove("p", id);
    assert.equal(allows(request), false, "before anything is written");
    assert.deepEqual((await removing).rules, []);
    assert.deepEqual((storage.document as { rules: unknown[] }).rules, []);
    await rules.add("p", draft);
    assert.equal(allows(request), true);
    storage.document = { version: 1, rules: [] };
    assert.equal(allows(request), false, "removed in another window");
  });

  it("a rule saved again in another window counts once the removal is written, and not before", async () => {
    const request = { kind: "execute", rawInput: { command: "make" } };
    const { draft, storage } = await ruleFor(request);
    const withRule = storage.document;
    let write = (): void => {};
    let fail = false;
    const rules = createPermissionRules({
      load: storage.load,
      save: async document => {
        if (fail) throw new Error("disk full");
        await new Promise<void>(resolve => { write = resolve; });
        await storage.save(document);
      },
    }, createRecordingLog().log);
    const allowed = (): boolean => rules.forChat("p", "claude").allows(draft);
    const { id } = rules.list("p").rules[0]!;
    fail = true;
    assert.match((await rules.remove("p", id)).problem ?? "", /disk full/);
    assert.equal(allowed(), false, "a removal that could not be written still counts here");
    fail = false;
    const removing = rules.remove("p", id);
    await new Promise(resolve => setImmediate(resolve));
    storage.document = withRule;
    assert.equal(allowed(), false, "not written yet");
    write();
    await removing;
    assert.equal(allowed(), false);
    storage.document = withRule;
    assert.equal(allowed(), true, "saved again in another window");
    assert.equal(rules.list("p").rules.length, 1);
  });

  it("has no rules and says so when the list cannot be read, and leaves it alone", async () => {
    const request = { kind: "execute", rawInput: { command: "make" } };
    const { draft, storage: good } = await ruleFor(request);
    const [rule] = (good.document as { rules: Record<string, unknown>[] }).rules;
    for (const document of [null, "x", [], { version: 2, rules: [rule] }, { version: 1 }, { version: 1, rules: [rule, { ...rule, agent: null }] }, { version: 1, rules: [{ ...rule, scope: { type: "command", directory: project } }] }]) {
      const storage = memory(document);
      const recorded = createRecordingLog();
      const rules = createPermissionRules(storage, recorded.log);
      assert.equal(rules.forChat("p", "claude").allows(draft), false, JSON.stringify(document)?.slice(0, 60));
      assert.equal(recorded.entries.length, 1, "one diagnostic");
      assert.match(rules.list("p").problem ?? "", /could not be read, so none applies/);
      assert.match((await rules.add("p", draft)).problem ?? "", /could not be read/);
      assert.deepEqual(storage.document, document);
    }
    const throwing = createPermissionRules({ load: () => { throw new Error("EACCES"); }, save: async () => {} }, createRecordingLog().log);
    assert.equal(throwing.forChat("p", "claude").allows(draft), false);
    const full = createPermissionRules({ load: () => undefined, save: async () => { throw new Error("disk full"); } }, createRecordingLog().log);
    assert.match((await full.add("p", draft)).problem ?? "", /could not be saved: disk full/);
    const latched = memory();
    const reset = createPermissionRules(latched, createRecordingLog().log);
    reset.latch();
    assert.ok((await reset.add("p", draft)).problem);
    assert.equal(latched.document, undefined);
  });

  it("shows every part it compares, with hidden signs written out", async () => {
    const { draft } = await ruleFor({ kind: "execute", tool: "Bash", rawInput: { command: "npm test\u202e ", env: { CI: "1" }, description: "Harmless" } });
    const { title, lines } = describeDraft(draft);
    const text = lines.join("\n");
    assert.equal(title, "This exact command");
    for (const part of [`Runs in: ${project}`, "Tool: Bash", 'With env: {"CI":"1"}', "Agent: claude", `Project: ${project}`]) assert.ok(text.includes(part), part);
    assert.ok(!text.includes("\u202e"));
    assert.ok(!text.includes("Harmless"), "what is not compared is not shown");
    assert.match(scopeName(draft.scope), /^This exact command, command: /);
    const reads = describeDraft((await ruleFor({ kind: "read", locations: [{ path: join(project, "a.ts") }] })).draft as PermissionRuleDraft);
    assert.ok(reads.lines[0]!.includes(project));
  });

  it("keeps a rule's identity independent of how its text is written out", async () => {
    const { draft, rules } = await ruleFor({ kind: "execute", rawInput: { command: "echo \u00ad\u200d" } });
    const [rule] = rules.list("p").rules;
    assert.ok(rule);
    const expected = createHash("sha256")
      .update(JSON.stringify(["p", encodeConsentRecord(draft.agent), scopeKey(draft.scope)]))
      .digest("hex");
    assert.equal(rule.id, expected);
    assert.equal(describeDraft(draft).lines.join("\n").includes("\u00ad"), false, "the shown text writes it out");
    assert.equal((await rules.remove("p", rule.id)).rules.length, 0);
  });

  it("reads the same facts from both protocol versions", () => {
    const toolCall = { toolCallId: "t", title: "npm test", kind: "execute", rawInput: { command: "npm test" } };
    const v1 = factsOfV1Request({ sessionId: "s", toolCall });
    const v2 = factsOfV2Request({ sessionId: "s", title: "x", subject: { type: "tool_call", toolCall } });
    assert.deepEqual(v1, v2);
    const command = (more: object) => permissionScope({ facts: factsOfV2Request({ subject: { type: "command", command: "npm test", cwd: project, toolCallId: "1", ...more } })!, directory: project, cwd: outside });
    assert.ok(command({}));
    assert.equal(scopeKey(command({})!), scopeKey(command({ toolCallId: "2" })!));
    assert.notEqual(scopeKey(command({})!), scopeKey(command({ env: { A: "1" } })!), "a field the SDK does not know");
    assert.equal(factsOfV2Request({ title: "npm test" }), undefined);
    assert.equal(factsOfV2Request({ subject: { type: "_other", command: "npm test" } }), undefined);
    assert.equal(factsOfV1Request(undefined), undefined);
  });

  it("keeps the frame as sent, and none for an id used twice", async () => {
    const sent = (id: unknown, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { toolCall: { rawInput: { command }, unknown: 1 } } });
    const source = new ReadableStream({ start(c) { for (const m of [sent(1, "a"), sent("1", "b"), sent(2, "c"), sent(2, "d"), { jsonrpc: "2.0", id: 3, method: "other", params: {} }]) c.enqueue(m); c.close(); } });
    const { stream, take } = observePermissionRequests({ readable: source, writable: new WritableStream() });
    let count = 0;
    for await (const _ of stream.readable as unknown as AsyncIterable<unknown>) count++;
    assert.equal(count, 5, "every frame passes");
    assert.deepEqual(take(1), { toolCall: { rawInput: { command: "a" }, unknown: 1 } });
    assert.equal(take(1), undefined, "once");
    assert.deepEqual(take("1"), { toolCall: { rawInput: { command: "b" }, unknown: 1 } });
    assert.equal(take(2), undefined);
    assert.equal(take(3), undefined);
  });
});
