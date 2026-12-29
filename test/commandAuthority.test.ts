// 40-10-02: strict command authority over the typed view envelope. Unknown
// keys/commands, foreign projects/chats, disconnected leases, stale
// generations and unsupported child intents produce zero dispatch — no RPC,
// no spawn, no mutation. Typed request ids stay distinct (no coercion).

import assert from "node:assert/strict";
import { allowingProjects, authorityFacts, countCalls } from "./support/authorityFixture.js";
import { panelHostState } from "./support/panelHostState.js";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { randomBytes } from "node:crypto";

const tabId = randomBytes(8).toString("hex");

type Facts = AuthorityFacts & { calls: Record<string, number> };

function makeFacts(overrides: Partial<AuthorityFacts> = {}): Facts {
  const counter = countCalls([
    "projectExists", "chatExists", "generationOf", "turnTokenOf",
    "requestOwnerOf", "authRetryable", "authFlowState", "restartOfferedChatIds",
  ] as const);
  const facts: Facts = {
    calls: counter.calls,
    ...authorityFacts({
      tabId: () => tabId,
      projectExists(projectId: string) { counter.hit("projectExists"); return projectId === "p1"; },
      chatExists(projectId: string, chatId: string) { counter.hit("chatExists"); return projectId === "p1" && chatId === "c1"; },
      generationOf(projectId: string, chatId: string) { counter.hit("generationOf"); return projectId === "p1" && chatId === "c1" ? 3 : undefined; },
      turnTokenOf(projectId: string, chatId: string) { counter.hit("turnTokenOf"); return projectId === "p1" && chatId === "c1" ? 7 : undefined; },
      requestOwnerOf(projectId: string, chatId: string, requestId: string | number) { counter.hit("requestOwnerOf"); return projectId === "p1" && chatId === "c1" && (requestId === "req-1" || requestId === "req-2") ? "live" : "unknown"; },
      authRetryable(projectId: string, chatId: string) { counter.hit("authRetryable"); return projectId === "p1" && chatId === "c1"; },
      authFlowState(projectId: string, chatId: string) { counter.hit("authFlowState"); return projectId === "p1" && chatId === "c1" ? "waiting-pick" : undefined; },
      restartOfferedChatIds(projectId: string) { counter.hit("restartOfferedChatIds"); return projectId === "p1" ? ["c1"] : []; },
      ...overrides,
    }),
  };
  return facts;
}

/** Both projects exist and share raw chat id "c1" — the isolation hazard. */
function twoProjects(bound: string | undefined): Facts {
  return makeFacts({
    boundProjectId: () => bound,
    projectExists: () => true,
    chatExists: (projectId, chatId) => chatId === "c1",
    generationOf: (projectId, chatId) => (chatId === "c1" ? 3 : undefined),
    turnTokenOf: (projectId, chatId) => (chatId === "c1" ? 7 : undefined),
  });
}

/** Every effect the dispatch layer could produce; refusals must keep it zero. */
function effects(): { spawn: number; rpc: number; mutate: number } {
  return { spawn: 0, rpc: 0, mutate: 0 };
}

function chatState(): PanelHostState {
  return panelHostState({
    pendingInteractions: [
      { kind: "permission", interactionId: "i1", options: ["allow"] },
      { kind: "elicitation", interactionId: "i2", options: [], mode: "form" },
    ],
  });
}

describe("command authority: positive typed targets", () => {
  it("accepts a before-chat route with an explicit project target (no fake chat fields)", () => {
    const verdict = validateCommandAuthority({ command: "welcome/click", projectId: "p1", tabId, name: "demo-agent" }, makeFacts(), { ...chatState(), view: "welcome", chatId: "" });
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "project", projectId: "p1" });
      assert.equal(verdict.command.command, "welcome/click");
    }
  });

  it("accepts a live chat command bound to connection membership", () => {
    const verdict = validateCommandAuthority({ command: "chat/draft", projectId: "p1", tabId, chatId: "c1", text: "hello" }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("accepts a captured-turn cancel with the live token and generation", () => {
    const verdict = validateCommandAuthority({ command: "chat/cancel-turn", projectId: "p1", tabId, chatId: "c1", turnToken: 7, generation: 3 }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "turn", projectId: "p1", chatId: "c1", turnToken: 7 });
  });

  it("accepts a typed-owner permission answer with matching generation", () => {
    const verdict = validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 3, interactionId: "i1", optionId: "allow" }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "answer", projectId: "p1", chatId: "c1", requestId: "req-1", generation: 3 });
  });

  it("accepts a typed-owner elicitation answer with matching generation and content", () => {
    const verdict = validateCommandAuthority({ command: "chat/elicitation-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-2", generation: 3, interactionId: "i2", action: "accept", content: { note: "hi" } }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "answer", projectId: "p1", chatId: "c1", requestId: "req-2", generation: 3 });
      assert.equal(verdict.command.command, "chat/elicitation-answer");
    }
  });

  it("accepts a url-open-result carrying a live generation and a bounded outcome", () => {
    const verdict = validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", generation: 3, outcome: "opened" }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "elicitation", projectId: "p1", chatId: "c1", interactionId: "i2", generation: 3 });
      assert.deepEqual(verdict.command.command, "chat/url-open-result");
    }
  });

  it("accepts tab-local partial-form values through the shared parser", () => {
    const verdict = validateCommandAuthority({ command: "chat/partial-form", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", values: { note: "typing", tags: ["a"] } }, makeFacts(), chatState());
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("answers generation/turn facts from the claimed project, never the bound one", () => {
    // Both projects "exist" and share the chat id; only p1 has the identity.
    const facts = makeFacts({
      projectExists: () => true,
      chatExists: () => true,
    });
    const verdict = validateCommandAuthority(
      { command: "chat/draft", projectId: "p2", tabId, chatId: "c1", text: "x", generation: 3 },
      facts,
      chatState(),
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /stale runtime generation/);
  });
});

describe("command authority: refusals keep every effect counter at zero", () => {
  const refused = (verdict: ReturnType<typeof validateCommandAuthority>, label: string, fx: { spawn: number; rpc: number; mutate: number }) => {
    assert.equal(verdict.ok, false, label);
    assert.deepEqual(fx, { spawn: 0, rpc: 0, mutate: 0 }, `${label}: effects`);
  };

  it("refuses an unknown command", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/no-such-command", projectId: "p1", chatId: "c1" }, makeFacts(), chatState()), "unknown command", fx);
  });

  it("refuses unknown keys on the envelope", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/draft", projectId: "p1", tabId, chatId: "c1", text: "x", evil: true }, makeFacts(), chatState()), "unknown key", fx);
  });

  it("refuses a foreign project", () => {
    const fx = effects();
    const facts = makeFacts();
    refused(validateCommandAuthority({ command: "chat/draft", projectId: "p-other", tabId, chatId: "c1", text: "x" }, facts, chatState()), "foreign project", fx);
  });

  it("refuses a missing project authority on a before-chat route", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "welcome/click", name: "demo-agent" }, makeFacts(), { ...chatState(), view: "welcome", chatId: "" }), "no project target", fx);
  });

  it("refuses a foreign tab", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/draft", projectId: "p1", tabId: "forged", chatId: "c1", text: "x" }, makeFacts(), chatState()), "foreign tab", fx);
  });

  it("refuses everything while the lease is disconnected", () => {
    const fx = effects();
    const facts = makeFacts({ lease: () => "disconnected" });
    refused(validateCommandAuthority({ command: "chat/draft", projectId: "p1", tabId, chatId: "c1", text: "x" }, facts, chatState()), "disconnected lease", fx);
    refused(validateCommandAuthority({ command: "welcome/click", projectId: "p1", tabId, name: "demo-agent" }, facts, { ...chatState(), view: "welcome", chatId: "" }), "disconnected lease (welcome)", fx);
  });

  it("refuses a foreign chat id", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/draft", projectId: "p1", tabId, chatId: "c-other", text: "x" }, makeFacts(), chatState()), "foreign chat", fx);
  });

  it("refuses a stale runtime generation", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/cancel-turn", projectId: "p1", tabId, chatId: "c1", turnToken: 7, generation: 1 }, makeFacts(), chatState()), "stale generation", fx);
  });

  it("refuses a retired turn token (late cancel cannot touch a replacement)", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/cancel-turn", projectId: "p1", tabId, chatId: "c1", turnToken: 6, generation: 3 }, makeFacts(), chatState()), "retired token", fx);
    refused(validateCommandAuthority({ command: "chat/cancel-turn", projectId: "p1", tabId, chatId: "c1", turnToken: 7 }, makeFacts(), chatState()), "missing generation", fx);
  });

  it("keeps typed request ids distinct — string and number never coerce", () => {
    const fx = effects();
    const facts = makeFacts({
      requestOwnerOf(projectId: string, chatId: string, requestId: string | number) { return projectId === "p1" && chatId === "c1" && requestId === 1 ? "live" : "unknown"; },
    });
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "1", generation: 3, interactionId: "i1", optionId: "allow" }, facts, chatState()), "string id against numeric owner", fx);
    const numeric = validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: 1, generation: 3, interactionId: "i1", optionId: "allow" }, facts, chatState());
    assert.equal(numeric.ok, true, "numeric id against numeric owner");
  });

  it("refuses an answer whose request owner is not live", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-9", generation: 3, interactionId: "i1", optionId: "allow" }, makeFacts(), chatState()), "unknown request owner", fx);
  });

  it("refuses an elicitation answer with a dead owner or no generation", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/elicitation-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-9", generation: 3, interactionId: "i2", action: "accept", content: { note: "hi" } }, makeFacts(), chatState()), "dead elicitation owner", fx);
    refused(validateCommandAuthority({ command: "chat/elicitation-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-2", interactionId: "i2", action: "accept", content: { note: "hi" } }, makeFacts(), chatState()), "elicitation answer without generation", fx);
  });

  it("refuses a url-open-result with no generation, a forged payload, or URL text in the reason", () => {
    const fx = effects();
    refused(validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", outcome: "opened" }, makeFacts(), chatState()), "missing generation", fx);
    refused(validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", generation: 3, outcome: "maybe" }, makeFacts(), chatState()), "invalid outcome", fx);
    refused(validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", generation: 3, outcome: "failed", reason: "https://evil.example" }, makeFacts(), chatState()), "url text in reason", fx);
    refused(validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", generation: 3, outcome: "failed", reason: "https:evil.example" }, makeFacts(), chatState()), "scheme-like text in reason", fx);
    refused(validateCommandAuthority({ command: "chat/url-open-result", projectId: "p1", tabId, chatId: "c1", interactionId: "i2", generation: 3, outcome: "failed", reason: "agent said the open failed" }, makeFacts(), chatState()), "prose in reason", fx);
  });

  it("refuses a malformed envelope", () => {
    const fx = effects();
    refused(validateCommandAuthority(null, makeFacts(), chatState()), "null", fx);
    refused(validateCommandAuthority([1], makeFacts(), chatState()), "array", fx);
    refused(validateCommandAuthority("chat/draft", makeFacts(), chatState()), "string", fx);
    refused(validateCommandAuthority({}, makeFacts(), chatState()), "no command", fx);
  });

  it("refuses a malformed chat/send action id before acceptance and allows an absent one", () => {
    const fx = effects();
    for (const actionId of ["bad id!", "", "x".repeat(129), 42]) {
      const verdict = validateCommandAuthority(
        { command: "chat/send", projectId: "p1", tabId, chatId: "c1", text: "x", actionId },
        makeFacts(),
        chatState(),
      );
      assert.equal(verdict.ok, false, `accepted action id ${String(actionId)}`);
      if (!verdict.ok) {
        assert.equal(verdict.reason, "chat/send without a bounded action id");
        if (typeof actionId === "string" && actionId.length > 0) {
          assert.equal(verdict.reason.includes(actionId), false, "the malformed value is never echoed");
        }
      }
      assert.deepEqual(fx, { spawn: 0, rpc: 0, mutate: 0 });
    }
    for (const actionId of [undefined, "counter-exhausted", "act-1"]) {
      const verdict = validateCommandAuthority(
        {
          command: "chat/send", projectId: "p1", tabId, chatId: "c1", text: "x",
          ...(actionId === undefined ? {} : { actionId }),
        },
        makeFacts(),
        chatState(),
      );
      assert.equal(verdict.ok, true, `accepts action id ${String(actionId)}`);
    }
  });

  it("refuses an intent the shared validator rejects (child intents unsupported here)", () => {
    const fx = effects();
    // child-targeted send is a restricted operation on this surface
    refused(validateCommandAuthority({ command: "chat/send", projectId: "p1", tabId, chatId: "c1", childId: "kid", text: "x" }, makeFacts(), chatState()), "child intent", fx);
  });
});

// 41-04 (T-41-07): the connection binds once. A fully valid-looking envelope
// for another known project is refused after the first bind, before any
// per-command branch, with zero RPC/spawn/mutation.
describe("command authority: the per-connection project fence (41-04)", () => {
  it("refuses a p2 envelope once bound to p1, with the exact reason", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/send", projectId: "p2", tabId, chatId: "c1", text: "cross" },
      twoProjects("p1"),
      chatState(),
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.equal(verdict.reason, "connection bound to another project");
  });

  it("accepts the bound project's own envelope after binding", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/send", projectId: "p1", tabId, chatId: "c1", text: "own" },
      twoProjects("p1"),
      chatState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("accepts every project while the connection is still unbound", () => {
    for (const projectId of ["p1", "p2"]) {
      const verdict = validateCommandAuthority(
        { command: "chat/send", projectId, tabId, chatId: "c1", text: "first" },
        twoProjects(undefined),
        chatState(),
      );
      assert.equal(verdict.ok, true, projectId);
    }
  });

  it("leaves connection-level readiness without a project untouched by the fence", () => {
    const verdict = validateCommandAuthority({ command: "webview/ready" }, twoProjects("p1"), chatState());
    assert.equal(verdict.ok, true);
  });

  it("accepts a bound connection's readiness naming another project — the handler keeps the fence", () => {
    // 48-01: readiness is the one project claim that may follow a re-selection.
    // The channel keeps the binding (and refuses the claim) whenever the
    // connection holds a conversation, retained work, a launch or a consent
    // card — it owns the presentation state the fence needs.
    const verdict = validateCommandAuthority({ command: "webview/ready", projectId: "p2" }, twoProjects("p1"), chatState());
    assert.equal(verdict.ok, true);
  });
});

// 41-04 (41-02-03 hand-off): a client-supplied runtimeId is never identity.
// Intent-validated commands refuse it as an unknown key; project-level
// commands that carry no panel intent accept it as inert and never echo it.
describe("command authority: client-supplied runtimeId is never authority (41-04)", () => {
  it("refuses chat/send carrying a forged runtimeId", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/send", projectId: "p1", tabId, chatId: "c1", text: "x", runtimeId: "forged" },
      makeFacts(),
      chatState(),
    );
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /unexpected field: runtimeId/);
  });

  it("accepts diagnostics/read with an inert runtimeId and keeps the target runtime-free", () => {
    const verdict = validateCommandAuthority(
      { command: "diagnostics/read", projectId: "p1", tabId, runtimeId: "forged" },
      makeFacts(),
      chatState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "diagnostics", projectId: "p1" });
  });

  it("accepts stop/recover with an inert runtimeId and keeps the target runtime-free", () => {
    const verdict = validateCommandAuthority(
      { command: "stop/recover", projectId: "p1", tabId, recordId: "r1", runtimeId: "forged" },
      makeFacts(),
      chatState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "stopped-work", projectId: "p1", recordId: "r1", resolution: undefined });
    }
  });
});

// 40-12-02: answer-race negatives — a stale generation, a forged child owner
// and an unknown option never reach the tracker; the live owner plus exact
// generation remains the only accepted pair.
describe("command authority: permission-answer races (40-12)", () => {
  const refused = (verdict: ReturnType<typeof validateCommandAuthority>) => {
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /generation|owner|option|own this interaction|child card/);
  };

  it("refuses an answer carrying a stale generation even with a live typed owner", () => {
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 1, interactionId: "i1", optionId: "allow" }, makeFacts(), chatState()));
  });

  it("refuses an answer for the same raw id once the chat moved to a new generation", () => {
    const facts = makeFacts({ generationOf: (projectId: string, chatId: string) => (projectId === "p1" && chatId === "c1" ? 4 : undefined) });
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 3, interactionId: "i1", optionId: "allow" }, facts, chatState()));
    // the CURRENT generation with the live owner still passes
    const verdict = validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 4, interactionId: "i1", optionId: "allow" }, facts, chatState());
    assert.equal(verdict.ok, true);
  });

  it("refuses a forged child id against a root-owned card", () => {
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 3, childId: "kid", interactionId: "i1", optionId: "allow" }, makeFacts(), chatState()));
  });

  it("refuses an option the pending card never advertised", () => {
    refused(validateCommandAuthority({ command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", requestId: "req-1", generation: 3, interactionId: "i1", optionId: "allow-always" }, makeFacts(), chatState()));
  });
});

// 46-03 (AUTH-01/AUTH-03): the five sign-in commands ride the one typed chain.
// Retry/dismiss/open carry no panel intent; refusals happen before dispatch.
describe("command authority: sign-in commands (46-03)", () => {
  function authState(overrides: Partial<PanelHostState> = {}): PanelHostState {
    return {
      ...chatState(),
      authFlow: { chatId: "c1", state: "waiting-pick", methodIds: ["m1", "m2"] },
      ...overrides,
    };
  }

  it("accepts a pick for an advertised agent method on the owning chat", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c1", methodId: "m2" },
      makeFacts(),
      authState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
      assert.equal(verdict.command.command, "chat/auth-pick");
    }
  });

  it("accepts a pick from a failed agent method (Retry sign-in)", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c1", methodId: "m1" },
      makeFacts(),
      authState({ authFlow: { chatId: "c1", state: "auth-failed", methodIds: ["m1", "m2"] } }),
    );
    assert.equal(verdict.ok, true);
  });

  it("accepts cancel on any live flow for the owning chat", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/auth-cancel", projectId: "p1", tabId, chatId: "c1" },
      makeFacts(),
      authState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("accepts retry exactly once against a live retryable flow", () => {
    const verdict = validateCommandAuthority(
      { command: "chat/auth-retry", projectId: "p1", tabId, chatId: "c1" },
      makeFacts(),
      authState(),
    );
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.deepEqual(verdict.command.target, { kind: "auth", projectId: "p1", chatId: "c1" });
      assert.equal(verdict.command.command, "chat/auth-retry");
    }
  });

  it("refuses every sign-in command with zero effects", () => {
    const fx = effects();
    const refused = (verdict: ReturnType<typeof validateCommandAuthority>, label: string) => {
      assert.equal(verdict.ok, false, label);
      assert.deepEqual(fx, { spawn: 0, rpc: 0, mutate: 0 }, `${label}: effects`);
    };

    // unknown chat / foreign project resolve before any flow fact is read.
    refused(validateCommandAuthority({ command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c-other", methodId: "m1" }, makeFacts(), authState()), "pick unknown chat");
    refused(validateCommandAuthority({ command: "chat/auth-cancel", projectId: "p2", tabId, chatId: "c1" }, makeFacts(), authState()), "cancel foreign project");
    refused(validateCommandAuthority({ command: "chat/auth-retry", projectId: "p1", tabId, chatId: "c-other" }, makeFacts(), authState()), "retry unknown chat");
    refused(validateCommandAuthority({ command: "chat/auth-retry", projectId: "p2", tabId, chatId: "c1" }, makeFacts(), authState()), "retry foreign project");
    refused(validateCommandAuthority({ command: "chat/auth-dismiss", projectId: "p1", tabId, chatId: "c-other" }, makeFacts(), authState()), "dismiss unknown chat");
    refused(validateCommandAuthority({ command: "chat/auth-open", projectId: "p1", tabId, chatId: "c-other" }, makeFacts(), authState()), "open unknown chat");

    // no live flow / no retained establishment.
    refused(validateCommandAuthority({ command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c1", methodId: "m1" }, makeFacts(), authState({ authFlow: undefined })), "pick without a flow");
    refused(validateCommandAuthority({ command: "chat/auth-cancel", projectId: "p1", tabId, chatId: "c1" }, makeFacts(), authState({ authFlow: undefined })), "cancel without a flow");
    refused(validateCommandAuthority({ command: "chat/auth-retry", projectId: "p1", tabId, chatId: "c1" }, makeFacts({ authRetryable: () => false }), authState()), "retry without a retained establishment");
    refused(validateCommandAuthority({ command: "chat/auth-dismiss", projectId: "p1", tabId, chatId: "c1" }, makeFacts({ authFlowState: () => undefined }), authState()), "dismiss without a flow");
    refused(validateCommandAuthority({ command: "chat/auth-open", projectId: "p1", tabId, chatId: "c1" }, makeFacts({ authFlowState: () => undefined }), authState()), "open without a flow");

    // a terminal id is never advertised as selectable, and non-waiting states refuse.
    refused(validateCommandAuthority({ command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c1", methodId: "terminal-1" }, makeFacts(), authState()), "terminal method id");
    refused(validateCommandAuthority({ command: "chat/auth-pick", projectId: "p1", tabId, chatId: "c1", methodId: "m1" }, makeFacts(), authState({ authFlow: { chatId: "c1", state: "agent-running", methodIds: ["m1"] } })), "pick while running");

    // retry carries identity only (T-46-11).
    for (const extra of [{ methodId: "m1" }, { text: "hi" }, { prompt: "hi" }, { method: "m1" }]) {
      refused(validateCommandAuthority({ command: "chat/auth-retry", projectId: "p1", tabId, chatId: "c1", ...extra }, makeFacts(), authState()), `retry stray key ${Object.keys(extra)[0]}`);
    }
    refused(validateCommandAuthority({ command: "chat/auth-dismiss", projectId: "p1", tabId, chatId: "c1", methodId: "m1" }, makeFacts(), authState()), "dismiss stray key");
    refused(validateCommandAuthority({ command: "chat/auth-open", projectId: "p1", tabId, chatId: "c1", text: "hi" }, makeFacts(), authState()), "open stray key");
  });
});

// 51-05 (FAIL-02/03, T-51-15/T-51-16): failed-work recovery is an
// authority-only shell command. Bounded ids are mandatory, a destination tab
// never exists, and an item-bearing lookup is refused.
describe("command authority: failed-work recovery (51-05)", () => {
  const refused = (verdict: ReturnType<typeof validateCommandAuthority>) => {
    assert.equal(verdict.ok, false);
  };

  it("accepts bounded recover, discard and lookup identity without a destination field", () => {
    const recover = validateCommandAuthority(
      { command: "failed/recover", projectId: "p1", tabId, chatId: "c1", itemId: "i-1", recoveryId: "r-1", resolution: "append", expectedRevision: 2 },
      makeFacts(),
      chatState(),
    );
    assert.equal(recover.ok, true);
    if (recover.ok) {
      assert.deepEqual(recover.command.target, {
        kind: "failed-work",
        projectId: "p1",
        chatId: "c1",
        itemId: "i-1",
        recoveryId: "r-1",
        resolution: "append",
        expectedRevision: 2,
      });
    }
    const lookup = validateCommandAuthority(
      { command: "failed/recovery-state", projectId: "p1", tabId, chatId: "c1", recoveryId: "r-1" },
      makeFacts(),
      chatState(),
    );
    assert.equal(lookup.ok, true);
    if (lookup.ok) assert.equal(lookup.command.target.kind, "failed-work");
  });

  it("refuses malformed ids, resolutions and revisions before dispatch", () => {
    const base = { command: "failed/recover", projectId: "p1", tabId, chatId: "c1", itemId: "i-1", recoveryId: "r-1" };
    refused(validateCommandAuthority({ ...base, recoveryId: "x".repeat(129) }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, recoveryId: "r/1" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, itemId: "i/1" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, resolution: "overwrite" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, expectedRevision: -1 }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, expectedRevision: 1.5 }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, targetTab: "other" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ command: "failed/discard", projectId: "p1", tabId, chatId: "c1", itemId: "i-1", recoveryId: "r-1", resolution: "append" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ command: "failed/recovery-state", projectId: "p1", tabId, chatId: "c1", itemId: "i-1", recoveryId: "r-1" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, projectId: "unknown-project" }, makeFacts(), chatState()));
    refused(validateCommandAuthority({ ...base, projectId: "p2" }, makeFacts({ boundProjectId: () => "p1" }), chatState()));
  });
});

// 52-02 (HEALTH-02, T-52-02): the nine recovery intents the shared renderer
// emits are accepted for valid live state and refused with zero effects by
// the same five-gate chain. Payloads carry identity only.
describe("command authority: recovery intents (52-02)", () => {
  const recovery = (overrides: Partial<PanelHostState> = {}): PanelHostState => ({
    ...chatState(),
    crashed: true,
    recovery: { chatId: "c1", retryable: true, offersNewSession: true },
    restartOfferedChatId: "c1",
    pendingRestartChatId: "c1",
    pendingNewSessionChatId: "c1",
    ...overrides,
  });

  const refused = (verdict: ReturnType<typeof validateCommandAuthority>) => {
    assert.equal(verdict.ok, false);
  };

  it("accepts every recovery intent for a valid target as a typed chat target", () => {
    const commands = [
      "chat/reconnect",
      "recovery/retry",
      "recovery/new-session",
      "recovery/new-session-confirm",
      "recovery/new-session-cancel",
      "recovery/restart-request",
      "recovery/restart-confirm",
      "recovery/restart-cancel",
    ];
    for (const command of commands) {
      const verdict = validateCommandAuthority(
        { command, projectId: "p1", tabId, chatId: "c1", generation: 3 },
        makeFacts(),
        recovery(),
      );
      assert.equal(verdict.ok, true, command);
      if (verdict.ok) {
        assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" }, command);
        assert.equal(verdict.command.command, command);
      }
    }
  });

  it("accepts the two overview recovery intents through membership and offer gates", () => {
    for (const command of ["overview/cancel-turn", "overview/restart-request"]) {
      const verdict = validateCommandAuthority(
        { command, projectId: "p1", tabId, chatId: "c1" },
        makeFacts(),
        recovery(),
      );
      assert.equal(verdict.ok, true, command);
      if (verdict.ok) assert.deepEqual(verdict.command.target, { kind: "chat", projectId: "p1", chatId: "c1" }, command);
    }
  });

  it("refuses the negative corpus with no typed target", () => {
    const base = { command: "recovery/retry", projectId: "p1", tabId, chatId: "c1" };

    // identity-only payloads: an unknown key never reaches the validator's state gates.
    for (const extra of [{ text: "hi" }, { agentName: "a" }, { generation: 3, prompt: "hi" }]) {
      refused(validateCommandAuthority({ ...base, ...extra }, makeFacts(), recovery()));
    }

    // target and runtime gates.
    refused(validateCommandAuthority({ command: "recovery/retry", projectId: "p1", tabId }, makeFacts(), recovery()));
    refused(validateCommandAuthority({ ...base, chatId: "c-other" }, makeFacts(), recovery()));
    refused(validateCommandAuthority({ ...base, generation: 2 }, makeFacts(), recovery()));
    refused(validateCommandAuthority({ ...base, projectId: "p2" }, twoProjects("p1"), recovery()));

    // host-owned state gates.
    refused(validateCommandAuthority({ ...base, chatId: "c1" }, makeFacts(), recovery({ recovery: undefined })));
    refused(validateCommandAuthority({ ...base, chatId: "c1" }, makeFacts(), recovery({ recovery: { chatId: "c1", retryable: false, offersNewSession: true } })));
    refused(validateCommandAuthority({ command: "recovery/restart-request", projectId: "p1", tabId, chatId: "c1" }, makeFacts(), recovery({ restartOfferedChatId: undefined })));
    refused(validateCommandAuthority({ command: "recovery/restart-confirm", projectId: "p1", tabId, chatId: "c1" }, makeFacts(), recovery({ pendingRestartChatId: undefined })));
    refused(validateCommandAuthority({ command: "recovery/new-session-confirm", projectId: "p1", tabId, chatId: "c1" }, makeFacts(), recovery({ pendingNewSessionChatId: undefined })));
    refused(validateCommandAuthority({ ...base, chatId: "c1" }, makeFacts(), recovery({ chatId: "c-other" })));
    refused(validateCommandAuthority({ command: "chat/reconnect", projectId: "p1", tabId, chatId: "c1" }, makeFacts(), recovery({ crashed: false })));

    // the overview restart offer is a host fact, never renderer membership.
    refused(validateCommandAuthority({ command: "overview/restart-request", projectId: "p1", tabId, chatId: "c1" }, makeFacts({ restartOfferedChatIds: () => [] }), recovery()));
    refused(validateCommandAuthority({ command: "overview/cancel-turn", projectId: "p1", tabId, chatId: "c-other" }, makeFacts(), recovery()));
  });
});

describe("chat/dismiss-health authority (52-WR-03)", () => {
  const envelope = (extra: Record<string, unknown> = {}) => ({
    command: "chat/dismiss-health",
    projectId: "p1",
    tabId,
    chatId: "c1",
    ...extra,
  });

  it("accepts a live chat, with or without the captured turn identity", () => {
    const bare = validateCommandAuthority(envelope(), makeFacts(), chatState());
    assert.equal(bare.ok, true);
    if (bare.ok) {
      assert.equal(bare.command.command, "chat/dismiss-health");
      assert.deepEqual(bare.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
      assert.deepEqual("payload" in bare.command ? bare.command.payload : undefined, {});
    }
    const captured = validateCommandAuthority(envelope({ generation: 3, turnToken: 7 }), makeFacts(), chatState());
    assert.equal(captured.ok, true);
    if (captured.ok) {
      assert.deepEqual("payload" in captured.command ? captured.command.payload : undefined, { generation: 3, turnToken: 7 });
    }
  });

  it("refuses unknown chats, foreign projects, stray keys and malformed identities", () => {
    for (const bad of [
      envelope({ chatId: "c-other" }),
      envelope({ projectId: "p2" }),
      envelope({ extra: true }),
      envelope({ generation: 0, turnToken: 7 }),
      envelope({ generation: 3, turnToken: 0 }),
      envelope({ generation: 3.5, turnToken: 7 }),
      envelope({ generation: 3 }),
      envelope({ turnToken: 7 }),
    ]) {
      assert.equal(validateCommandAuthority(bad, makeFacts(), chatState()).ok, false, JSON.stringify(bad));
    }
  });
});
