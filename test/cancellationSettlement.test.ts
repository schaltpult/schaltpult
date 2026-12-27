import { cancelCapturedTurn } from "./support/capturedCancel.js";
import { deliverV1, createV1TimelineReducer } from "./support/v1Updates.js";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, methods, RequestError, type PromptResponse } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import { createRequestTracker } from "../src/chat/requestTracker.js";
import { chatMarkdown } from "../src/presentation/chatMarkdown.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import { TOOL_TEXT_CAP } from "../src/timeline/toolContent.js";
import { renderMarkdown } from "../src/timeline/markdown.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { deferred } from "./support/deferred.js";
import { tick } from "./support/ticks.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

function fixture() {
  const response = deferred<PromptResponse>();
  const entered = deferred<void>();
  const permissionEntered = deferred<void>();
  const ops: OutEnvelope[] = [];
  const logs: string[] = [];
  let hooks!: ChatHooks;
  const mock = createMockAgent({ prompt: () => { entered.resolve(); return response.promise; } });
  const chat = createChatAggregate({ chatId: "c", agentDefinition: { command: "mock" }, cwd: "/ws", deps: {
    spawnAgent: () => ({ child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise(() => {}), onStderrLine() {}, onCrash() {}, async kill() {}, forceKill() {} }),
    createConnection: (_child, h) => {
      hooks = h;
      const conn = client({ name: "settlement" })
        .onNotification(methods.client.session.update, ctx => deliverV1(h, ctx.params))
        .onRequest(methods.client.session.requestPermission, ctx => new Promise(resolve => {
          h.openRequest(ctx.requestId!, { responder: { respond: resolve, respondWithError: () => resolve({ outcome: { outcome: "cancelled" } }) },
            signal: ctx.signal, cancelledResult: { outcome: { outcome: "cancelled" } } });
          permissionEntered.resolve();
        })).connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(), isAuthIntent: () => false,
      isAuthRequired: () => false,
    log: collectLog(line => logs.push(line)), emit: op => ops.push(structuredClone(op)), onStateChange() {},
  } });
  return { chat, mock, response, entered, permissionEntered, ops, logs, hooks: () => hooks };
}
const notices = (ops: OutEnvelope[]) => ops.filter(e => e.op.kind === "append" && e.op.item.type === "notice" && e.op.item.text === "turn cancelled");

describe("cancellation settlement", () => {
  it("normal answer wins before Stop; duplicate registration and pre-abort settle pending counts once", async () => {
    const f = fixture(); await f.chat.start();
    await cancelCapturedTurn(f.chat); assert.equal(f.mock.received.cancel.length, 0);
    const prompt = f.chat.prompt("hello"); await f.entered.promise;
    const answers: string[] = [];
    const preAborted = new AbortController(); preAborted.abort();
    f.hooks().openRequest("pre", { responder: { respond() {}, respondWithError() {} }, signal: preAborted.signal, cancelledResult: "cancelled" });
    assert.equal(f.chat.state().turn.phase, "running");
    const ac = new AbortController();
    const options = { responder: { respond: (r: string) => answers.push(r), respondWithError() {} },
      signal: ac.signal, cancelledResult: "cancelled" };
    const first = f.hooks().openRequest("same", options);
    const duplicate = f.hooks().openRequest("same", options);
    assert.deepEqual(f.chat.state().turn, { phase: "waiting", pending: 1 });
    assert.equal(first.resolveOnce({ kind: "result", result: "written" }), true);
    assert.equal(duplicate.resolveOnce({ kind: "cancelled" }), false);
    ac.abort(); await cancelCapturedTurn(f.chat);
    assert.deepEqual(answers, ["written"]);
    assert.deepEqual(f.chat.state().turn, { phase: "cancelRequested", pending: 0 });
    f.response.resolve({ stopReason: "end_turn" }); await prompt;
    await f.chat.dispose(); await cancelCapturedTurn(f.chat);
    assert.equal(f.mock.received.cancel.length, 1);
  });

  it("a compaction without an end is over after a Stop, may go on after a normal end, and takes a late end", async () => {
    for (const [stopReason, expected] of [["cancelled", "cancelled"], ["end_turn", "in_progress"]] as const) {
      const f = fixture(); await f.chat.start();
      const prompt = f.chat.prompt("hello"); await f.entered.promise;
      const update = (status: string) => deliverV1(f.hooks(), { sessionId: "s1", update: { sessionUpdate: "compaction_update", compactionId: "k", status } });
      const row = () => f.chat.snapshot().items.flatMap(i => i.type === "compaction" ? [i.status] : []);
      update("in_progress");
      if (stopReason === "cancelled") await cancelCapturedTurn(f.chat);
      assert.deepEqual(row(), ["in_progress"]);
      f.response.resolve({ stopReason }); await prompt;
      assert.deepEqual(row(), [expected]);
      update("completed");
      assert.deepEqual(row(), ["completed"]);
      await f.chat.dispose();
    }
  });

  it("a tool call the agent reports as cancelled is finished, not waiting for the agent", () => {
    const reducer = createV1TimelineReducer("c");
    const status = () => reducer.snapshot().map(i => i.type === "tool" && i.status);
    const [call] = normalizeV2Update({ sessionUpdate: "tool_call_update", toolCallId: "t", title: "T", status: "in_progress" });
    reducer.apply(call);
    reducer.markToolsCancelRequested();
    assert.deepEqual(status(), ["cancel-requested"]);
    const [end] = normalizeV2Update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "cancelled" });
    reducer.apply(end);
    assert.deepEqual(status(), ["cancelled"]);
    assert.equal(reducer.markToolsCancelRequested().length, 0);
    assert.deepEqual(reducer.setBackgroundTools(["t"]), []);
    assert.match(chatMarkdown(reducer.snapshot(), { title: "T", agent: "A" }), /`T` \(cancelled\)/);
  });

  it("reducer cancellation snapshots persist without changing terminal tools", () => {
    const reducer = createV1TimelineReducer("c");
    for (const [toolCallId, status] of [["r", "pending"], ["d", "completed"], ["f", "failed"]]) {
      reducer.apply({ sessionUpdate: "tool_call", toolCallId, status, title: "T", kind: "execute",
        content: [{ type: "content", content: { type: "text", text: "**safe**" } }] });
    }
    const patches = reducer.markToolsCancelRequested();
    assert.equal(patches.length, 1); assert.equal(reducer.markToolsCancelRequested().length, 0);
    assert.deepEqual(reducer.snapshot().map(i => i.type === "tool" && i.status), ["cancel-requested", "done", "failed"]);
    assert.ok(patches[0].op.kind === "patch" && patches[0].op.patch.type === "tool");
    assert.equal(patches[0].op.patch.html, renderMarkdown("**safe**"));
  });

  for (const outcome of ["end_turn", "cancelled", "cancel-error", "other-error"] as const) {
    it(`settles ${outcome} honestly after repeat Stop`, async () => {
      const f = fixture();
      await f.chat.start();
      const prompt = f.chat.prompt("hello");
      const result = prompt.catch(error => error);
      await f.entered.promise;
      await cancelCapturedTurn(f.chat); await cancelCapturedTurn(f.chat);
      assert.equal(f.chat.state().turn.phase, "cancelRequested");
      if (outcome === "cancel-error") f.response.reject(new RequestError(-32800, "Cancelled"));
      else if (outcome === "other-error") f.response.reject(new RequestError(-32603, "real failure"));
      else f.response.resolve({ stopReason: outcome });
      const error = await result;
      await tick();
      assert.equal(f.chat.state().turn.phase, "idle");
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.equal(f.mock.received.cancel.length, 1);
      assert.equal(notices(f.ops).length, outcome === "cancelled" || outcome === "cancel-error" ? 1 : 0);
      if (outcome === "other-error") { assert.ok(error instanceof RequestError); assert.ok(f.logs.some(l => l.includes("real failure"))); }
      else assert.equal(error, undefined);
      await f.chat.dispose();
    });
  }

  it("Stop resolves SDK permission and injected elicitation once, including new and pre-aborted requests", async () => {
    const f = fixture(); await f.chat.start();
    const prompt = f.chat.prompt("hello"); await f.entered.promise;
    const permission = f.mock.requestPermission({ sessionId: "s1", toolCall: { toolCallId: "t" }, options: [] });
    await f.permissionEntered.promise;
    const answers: string[] = [];
    const track = (id: string, signal?: AbortSignal) => f.hooks().openRequest(id, {
      responder: { respond: (r: string) => answers.push(r), respondWithError() {} }, cancelledResult: "cancelled", signal,
    });
    const elicitation = track("elicitation");
    assert.deepEqual(f.chat.state().turn, { phase: "waiting", pending: 2 });
    await cancelCapturedTurn(f.chat);
    assert.deepEqual(await permission, { outcome: { outcome: "cancelled" } });
    assert.equal(elicitation.resolveOnce({ kind: "result", result: "late" }), false);
    assert.deepEqual(answers, ["cancelled"]);
    const late = track("late"); assert.equal(late.settled, true);
    const aborted = new AbortController(); aborted.abort();
    assert.equal(track("pre-aborted", aborted.signal).settled, true);
    assert.deepEqual(f.chat.state().turn, { phase: "cancelRequested", pending: 0 });
    f.response.resolve({ stopReason: "cancelled" }); await prompt;
    assert.equal(notices(f.ops).length, 1); await f.chat.dispose();
  });

  it("completed responders release abort listeners; side-effect results win and unknown ids do nothing", () => {
    const tracker = createRequestTracker<string>(); const ac = new AbortController();
    let removed = 0; const remove = ac.signal.removeEventListener.bind(ac.signal);
    ac.signal.removeEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => { removed++; remove(type, listener, options); };
    const answers: string[] = []; const dismissed: unknown[] = [];
    const request = tracker.track("r", { responder: { respond: r => answers.push(r), respondWithError() {} },
      signal: ac.signal, onAbort: "none", cancelledResult: "cancelled", onDismiss: id => dismissed.push(id) });
    ac.abort(); assert.deepEqual(answers, []);
    assert.equal(request.resolveOnce({ kind: "result", result: "written" }), true);
    tracker.teardown();
    assert.equal(removed, 1); assert.deepEqual(answers, ["written"]); assert.deepEqual(dismissed, ["r"]);
    assert.equal(tracker.resolve("unknown", { kind: "cancelled" }), false);
    assert.equal(request.resolveOnce({ kind: "cancelled" }), false);
  });

  it("Stop holds a completed side effect for its accurate result", async () => {
    const f = fixture(); await f.chat.start(); const prompt = f.chat.prompt("hello"); await f.entered.promise;
    const answers: string[] = [];
    const ac = new AbortController();
    const request = f.hooks().openRequest("effect", { responder: { respond: (r: string) => answers.push(r), respondWithError() {} },
      signal: ac.signal, onAbort: "none", cancelledResult: "cancelled" });
    await cancelCapturedTurn(f.chat); ac.abort();
    assert.deepEqual(answers, []);
    assert.deepEqual(f.chat.state().turn, { phase: "cancelRequested", pending: 1 });
    request.resolveOnce({ kind: "result", result: "written" });
    assert.deepEqual(answers, ["written"]);
    assert.deepEqual(f.chat.state().turn, { phase: "cancelRequested", pending: 0 });
    f.response.resolve({ stopReason: "end_turn" }); await prompt; await f.chat.dispose();
    assert.deepEqual(answers, ["written"]);
  });

  it("tool cancellation patches preserve capped Markdown and terminal rows, accepting late replacements", async () => {
    const f = fixture(); await f.chat.start(); const prompt = f.chat.prompt("hello"); await f.entered.promise;
    const update = (update: unknown) => deliverV1(f.hooks(), { sessionId: "s1", update });
    const text = "**safe** " + "x".repeat(TOOL_TEXT_CAP);
    for (const [id, status] of [["run", "in_progress"], ["done", "completed"], ["fail", "failed"]]) update({
      sessionUpdate: "tool_call", toolCallId: id, title: "T", kind: "execute", status,
      content: [{ type: "content", content: { type: "text", text } }],
    });
    await cancelCapturedTurn(f.chat);
    const patches = f.ops.filter(e => e.op.kind === "patch"); assert.equal(patches.length, 1);
    const patch = patches[0].op; assert.ok(patch.kind === "patch" && patch.patch.type === "tool");
    assert.equal(patch.patch.status, "cancel-requested");
    assert.equal(patch.patch.content, text.slice(0, TOOL_TEXT_CAP));
    assert.equal(patch.patch.html, renderMarkdown(text.slice(0, TOOL_TEXT_CAP)));
    update({ sessionUpdate: "tool_call_update", toolCallId: "run", content: [{ type: "content", content: { type: "text", text: "late" } }] });
    const late = f.ops.at(-1)!.op; assert.ok(late.kind === "patch" && late.patch.type === "tool");
    assert.equal(late.patch.status, "cancel-requested"); assert.equal(late.patch.content, "late");
    update({ sessionUpdate: "tool_call_update", toolCallId: "run", status: "completed", content: [] });
    const done = f.ops.at(-1)!.op; assert.ok(done.kind === "patch" && done.patch.type === "tool"); assert.equal(done.patch.status, "done"); assert.equal(done.patch.html, "");
    assert.deepEqual(f.ops.map(e => e.rev), f.ops.map((_, i) => i + 1));
    f.response.resolve({ stopReason: "end_turn" }); await prompt; await f.chat.dispose();
  });

  it("WR-02: a duplicate agent requestId never registers a second card; an unresolvable card freezes as cancelled, never vanishes", async () => {
    const f = fixture(); await f.chat.start(); const prompt = f.chat.prompt("hello"); await f.entered.promise;
    const hooks = f.hooks();
    const card = { kind: "permission" as const, requestId: "dup-1", title: "Run tool", toolKind: "execute", rawInput: "", locations: [],
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }] };
    const options = { responder: { respond() {}, respondWithError() {} }, cancelledResult: { outcome: { outcome: "cancelled" } } };
    const open = (requestId: string) => hooks.openRequest<unknown>(requestId, { ...options, card: { ...card, requestId } });
    open("dup-1");
    open("dup-1");
    assert.equal(f.chat.pendingInteractions().length, 1, "duplicate card dropped");
    assert.ok(f.logs.some((l) => l.includes("duplicate agent requestId dup-1")), "drop is logged");

    // The request ends before the card is answered: the card must stay as a
    // cancelled audit record, not disappear.
    const request = open("ghost-1");
    const ghost = f.chat.pendingInteractions().find((c) => c.requestId === "ghost-1")!;
    assert.ok(ghost, "ghost card registered");
    request.resolveOnce({ kind: "cancelled" });
    assert.equal(f.chat.resolveInteraction(ghost.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false,
      "the request already ended — resolve is a no-op");
    assert.equal(f.chat.pendingInteractions().length, 1, "ghost card removed from pending");
    const audit = f.chat.answeredPermissions().at(-1)!;
    assert.equal(audit.interactionId, ghost.interactionId);
    assert.equal(audit.outcome, "cancelled", "frozen as a visible cancelled record");

    f.response.resolve({ stopReason: "end_turn" }); await prompt; await f.chat.dispose();
  });
});
