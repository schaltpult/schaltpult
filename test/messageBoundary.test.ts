// Messages refactor 3B: the command-dispatcher boundary shared by both hosts
// (src/messages/boundary.ts) and the server's channel boundary
// (src/server/dispatchBoundary.ts). A returned Failure is raised through the
// MessageCenter under the right scope; a throw or rejection is internal.unexpected
// plus a diagnostics entry whose sequence is the message's diagnosticRef; a handler
// that returns nothing is unchanged.
import assert from "node:assert/strict";
import { errorSummary, failureOf, failureText, raiseFailure, raiseUnexpected, runBoundary } from "../src/messages/boundary.js";
import type { BoundarySink } from "../src/messages/boundary.js";
import type { Failure } from "../src/messages/failure.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame, PublishTarget } from "../src/messages/messageCenter.js";
import { createDiagnostics } from "../src/server/diagnostics.js";
import { createDispatchBoundary, scopeOfTarget } from "../src/server/dispatchBoundary.js";
import type { CommandTarget } from "../src/server/authority/types.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

type Result<T> = { ok: true; value: T } | { ok: false; failure: Failure };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T = never>(code: Failure["code"], params?: object, cause?: unknown): Result<T> => {
  const failure: Failure = { code };
  if (params !== undefined) failure.params = params;
  if (cause !== undefined) failure.cause = cause;
  return { ok: false, failure };
};


function recordingSink(): { sink: BoundarySink; failures: Failure[]; unexpected: unknown[] } {
  const failures: Failure[] = [];
  const unexpected: unknown[] = [];
  return { sink: { failure: (f) => failures.push(f), unexpected: (e) => unexpected.push(e) }, failures, unexpected };
}

describe("failureOf (3B)", () => {
  it("reads a failed Result and a bare Failure, nothing else", () => {
    assert.deepEqual(failureOf(fail("agent.auth-required", { agent: "x" })), { code: "agent.auth-required", params: { agent: "x" } });
    assert.deepEqual(failureOf({ code: "internal.unexpected" }), { code: "internal.unexpected" });
    assert.equal(failureOf(ok(1)), undefined);
    assert.equal(failureOf(undefined), undefined);
    assert.equal(failureOf(null), undefined);
    assert.equal(failureOf("failed"), undefined);
    assert.equal(failureOf({ ok: false, failure: { code: "not-a-code" } }), undefined, "an unknown code is not a failure");
    assert.equal(failureOf({ code: "not-a-code" }), undefined);
    assert.equal(failureOf({ ok: true, code: "internal.unexpected" }), undefined, "a successful Result is never read as a failure");
  });
});

describe("runBoundary (3B)", () => {
  it("leaves a void return, and a successful Result, alone", async () => {
    const r = recordingSink();
    assert.equal(runBoundary(() => undefined, r.sink), undefined);
    assert.equal(runBoundary(() => ok("done"), r.sink), undefined);
    await runBoundary(async () => undefined, r.sink);
    await runBoundary(async () => ok(1), r.sink);
    assert.deepEqual([r.failures, r.unexpected], [[], []]);
  });

  it("hands a returned Failure (sync or async) to the sink", async () => {
    const r = recordingSink();
    runBoundary(() => fail("session.open-failed", undefined, new Error("cause")), r.sink);
    await runBoundary(async () => ({ code: "internal.unexpected" }), r.sink);
    assert.deepEqual(r.failures.map((f) => f.code), ["session.open-failed", "internal.unexpected"]);
    assert.equal((r.failures[0]!.cause as Error).message, "cause");
  });

  it("turns a throw and a rejected promise into unexpected, and never rethrows", async () => {
    const r = recordingSink();
    const boom = new Error("boom");
    assert.doesNotThrow(() => runBoundary(() => { throw boom; }, r.sink));
    const rejected = runBoundary(() => Promise.reject(new Error("later")), r.sink);
    assert.ok(rejected instanceof Promise);
    await rejected;
    await runBoundary(async () => { throw new Error("async"); }, r.sink);
    assert.deepEqual(r.unexpected.map((e) => (e as Error).message), ["boom", "later", "async"]);
    assert.deepEqual(r.failures, []);
  });

  it("a sink that throws does not escape the boundary", async () => {
    const calls: string[] = [];
    const sink: BoundarySink = {
      failure: () => { calls.push("failure"); throw new Error("sink failure"); },
      unexpected: () => { calls.push("unexpected"); throw new Error("sink unexpected"); },
    };
    assert.doesNotThrow(() => runBoundary(() => fail("session.open-failed"), sink));
    assert.doesNotThrow(() => runBoundary(() => { throw new Error("x"); }, sink));
    await runBoundary(() => Promise.reject(new Error("y")), sink);
    // A throwing failure sink is reported as unexpected (which throws too, and is swallowed).
    assert.deepEqual(calls, ["failure", "unexpected", "unexpected", "unexpected"]);
  });
});

describe("raiseFailure / raiseUnexpected on a real MessageCenter (3B)", () => {
  function center() {
    const frames: Array<{ frame: MessageFrame; target?: PublishTarget }> = [];
    const c = createMessageCenter({
      now: () => 1000,
      dismissals: { has: () => false, add: () => undefined },
      publish: (frame, target) => frames.push({ frame, ...(target === undefined ? {} : { target }) }),
    });
    return { c, frames };
  }

  it("raises the catalog sentence under the given scope with params, detail and ref", () => {
    const { c, frames } = center();
    const message = raiseFailure(c, { code: "recovery.open-failed", params: { agent: "A", cwd: "/w" }, detail: "agent said no" }, { kind: "chat", chatId: "c1" }, { diagnosticRef: 7 });
    assert.ok(message);
    assert.equal(message.code, "recovery.open-failed");
    assert.deepEqual(message.scope, { kind: "chat", chatId: "c1" });
    assert.equal(message.detail, "agent said no");
    assert.equal(message.diagnosticRef, 7);
    assert.equal(message.owner, "host");
    assert.equal(frames.length, 1);
  });

  it("a failure may name its own field scope and key (4B option failures)", () => {
    const { c } = center();
    const message = raiseFailure(c, {
      code: "option.rejected",
      params: { optionName: "Mode", reason: "no" },
      scope: { kind: "field", chatId: "c1", field: "option:mode" },
      key: "option-rejected:c1",
    }, { kind: "chat", chatId: "c1" });
    assert.deepEqual(message?.scope, { kind: "field", chatId: "c1", field: "option:mode" });
    assert.equal(message?.key, "option-rejected:c1");
  });

  it("internal.unexpected carries the ref and no error text", () => {
    const { c } = center();
    const message = raiseUnexpected(c, { kind: "app" }, { diagnosticRef: 3 });
    assert.equal(message?.text, "Something went wrong.");
    assert.equal(message?.diagnosticRef, 3);
    assert.equal(message?.severity, "error");
    assert.equal(message?.detail, undefined);
  });

  it("failureText reads the catalog without a center", () => {
    assert.equal(failureText({ code: "internal.unexpected" }), "Something went wrong.");
    assert.equal(errorSummary(new Error("m")), "m");
    assert.equal(errorSummary("plain"), "plain");
  });
});

describe("scopeOfTarget (3B server)", () => {
  it("names the chat when the command does, else the project", () => {
    const chat: CommandTarget = { kind: "chat", projectId: "p", chatId: "c" };
    const answer: CommandTarget = { kind: "answer", projectId: "p", chatId: "c", requestId: 1, generation: 1, childId: "kid" };
    const project: CommandTarget = { kind: "project", projectId: "p" };
    const connection: CommandTarget = { kind: "connection", projectId: null };
    assert.deepEqual(scopeOfTarget(chat, undefined), { kind: "chat", chatId: "c" });
    assert.deepEqual(scopeOfTarget(answer, undefined), { kind: "chat", chatId: "c", childId: "kid" });
    assert.deepEqual(scopeOfTarget(project, undefined), { kind: "project", projectId: "p" });
    assert.deepEqual(scopeOfTarget(connection, "bound"), { kind: "project", projectId: "bound" });
    assert.equal(scopeOfTarget(connection, undefined), undefined);
  });
});

describe("createDispatchBoundary (3B server)", () => {
  function fixture(options: { withCenter?: boolean; bound?: string } = {}) {
    const frames: Array<{ frame: MessageFrame; target?: PublishTarget }> = [];
    const centers = new Map<string, ReturnType<typeof createMessageCenter>>();
    const diagnostics = createDiagnostics();
    const posted: unknown[] = [];
    const logs: string[] = [];
    const messages = options.withCenter === false ? undefined : {
      forProject(projectId: string) {
        let c = centers.get(projectId);
        if (c === undefined) {
          c = createMessageCenter({
            now: () => 5,
            dismissals: { has: () => false, add: () => undefined },
            publish: (frame, target) => frames.push({ frame, ...(target === undefined ? {} : { target }) }),
          });
          centers.set(projectId, c);
        }
        return c;
      },
      existing: (projectId: string) => centers.get(projectId),
    };
    const boundary = createDispatchBoundary({
      ...(messages === undefined ? {} : { messages }),
      diagnostics,
      tabId: "tab-1",
      boundProjectId: () => options.bound,
      post: (frame) => posted.push(frame),
      log: collectLog((line) => logs.push(line)),
    });
    return { boundary, frames, diagnostics, posted, logs };
  }
  const chatTarget: CommandTarget = { kind: "chat", projectId: "p", chatId: "c1" };

  it("a void handler produces no message, no diagnostics, no log", () => {
    const f = fixture();
    f.boundary.run(chatTarget, () => undefined);
    assert.equal(f.frames.length, 0);
    assert.equal(f.diagnostics.read("p"), undefined);
    assert.deepEqual(f.logs, []);
  });

  it("a returned Failure is raised in chat scope for the acting tab; with a cause it also writes one diagnostics entry", () => {
    const f = fixture();
    f.boundary.run(chatTarget, () => fail("session.open-failed", { reason: "disk" }, new Error("disk gone")));
    assert.equal(f.frames.length, 1);
    const { frame, target } = f.frames[0]!;
    assert.equal(frame.t, "message/set");
    if (frame.t !== "message/set") return;
    assert.deepEqual(frame.message.scope, { kind: "chat", chatId: "c1" });
    assert.equal(frame.message.code, "session.open-failed");
    assert.deepEqual(target, { targetTabId: "tab-1" });
    const entries = f.diagnostics.read("p", "c1")!.entries;
    assert.equal(entries.length, 1);
    assert.equal(frame.message.diagnosticRef, entries[0]!.seq);
    assert.equal(entries[0]!.kind, "error");
  });

  it("a failure with nothing technical writes no diagnostics entry and carries no ref", () => {
    const f = fixture();
    f.boundary.run({ kind: "project", projectId: "p" }, () => fail("duplicate.failed", { reason: "r" }));
    const frame = f.frames[0]!.frame;
    assert.equal(frame.t === "message/set" && frame.message.diagnosticRef, undefined);
    assert.equal(f.diagnostics.read("p"), undefined);
    assert.deepEqual(frame.t === "message/set" && frame.message.scope, { kind: "project", projectId: "p" });
  });

  it("a sync throw and a rejection become internal.unexpected with the diagnostics seq as diagnosticRef", async () => {
    const f = fixture();
    f.boundary.run(chatTarget, () => { throw new Error("handler blew up"); });
    f.boundary.run({ kind: "project", projectId: "p" }, () => Promise.reject(new Error("async blew up")));
    await new Promise((resolve) => setImmediate(resolve));
    const sets = f.frames.map((x) => x.frame).filter((x) => x.t === "message/set");
    assert.equal(sets.length, 2);
    const [chatMsg, projectMsg] = sets.map((x) => (x.t === "message/set" ? x.message : undefined));
    assert.equal(chatMsg?.code, "internal.unexpected");
    assert.deepEqual(chatMsg?.scope, { kind: "chat", chatId: "c1" });
    assert.deepEqual(projectMsg?.scope, { kind: "project", projectId: "p" });
    const all = f.diagnostics.read("p")!.entries;
    assert.deepEqual(all.map((e) => e.seq), [chatMsg?.diagnosticRef, projectMsg?.diagnosticRef], "each ref names its own entry");
    const first = all[0]!;
    assert.equal(first.kind === "error" && first.detail, "handler blew up");
    assert.equal(first.chatId, "c1");
    assert.equal(all[1]!.chatId, undefined);
    assert.ok(f.logs.some((line) => line.includes("handler blew up")));
  });

  it("a failure the catalog cannot render (missing params) is reported as unexpected, never thrown", () => {
    const f = fixture();
    f.boundary.run(chatTarget, () => fail("session.open-failed"));
    const sets = f.frames.map((x) => x.frame).filter((x) => x.t === "message/set");
    assert.equal(sets.length, 1);
    assert.equal(sets[0]!.t === "message/set" && sets[0]!.message.code, "internal.unexpected");
  });

  it("without a center it still tells the user: one unscoped notice, and the diagnostics entry", () => {
    const f = fixture({ withCenter: false });
    f.boundary.run(chatTarget, () => { throw new Error("x"); });
    assert.deepEqual(f.posted, [{ t: "notice", code: "boundary.failure", tone: "error", text: "Something went wrong." }]);
    assert.equal(f.diagnostics.read("p")!.entries.length, 1);
  });

  it("a connection-level command with no bound project has nowhere to record, and still notifies", () => {
    const f = fixture({ withCenter: false });
    f.boundary.run({ kind: "connection", projectId: null }, () => { throw new Error("x"); });
    assert.equal(f.posted.length, 1);
    assert.equal(f.diagnostics.projects(), 0);
  });
});
