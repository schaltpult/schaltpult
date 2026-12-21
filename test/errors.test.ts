// OBS-03: table-driven classification of auth-required, auth-intent,
// user-cancellation, and session-gone error shapes.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  isAuthRequired,
  isAuthIntent,
  isUserCancellation,
  isSessionGone,
  classifyPromptFailure,
  markPostRequest,
} from "../src/util/errors.js";

const fixtures: {
  name: string;
  error: unknown;
  authRequired: boolean;
  authIntent: boolean;
  userCancellation: boolean;
  sessionGone: boolean;
  expectedSessionId?: string;
}[] = [
  {
    name: "auth-required code -32000",
    error: new RequestError(-32000, "Authentication required"),
    authRequired: true,
    authIntent: true,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "auth-intent message without the code",
    error: new RequestError(-32001, "Please log in to continue"),
    authRequired: false,
    authIntent: true,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "credentials phrase",
    error: new RequestError(1, "invalid credentials provided"),
    authRequired: false,
    authIntent: true,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "session-gone prose rejects future wording",
    error: new RequestError(-32001, "the session will be closed after idle"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "session-gone prose rejects negation",
    error: new RequestError(-32001, "session is not closed"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "auth-intent requires word boundaries: catalog in use",
    error: new RequestError(-32001, "catalog in use"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "auth-intent requires word boundaries: dialog in progress",
    error: new RequestError(-32001, "dialog in progress"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "auth-intent login phrase",
    error: new RequestError(-32001, "login required"),
    authRequired: false,
    authIntent: true,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "user cancellation -32800",
    error: new RequestError(-32800, "Cancelled"),
    authRequired: false,
    authIntent: false,
    userCancellation: true,
    sessionGone: false,
  },
  {
    name: "auth vocabulary never overrides the cancellation code -32800",
    error: new RequestError(-32800, "Authentication cancelled by the user"),
    authRequired: false,
    authIntent: false,
    userCancellation: true,
    sessionGone: false,
  },
  {
    name: "auth vocabulary never overrides session-gone -32002",
    error: new RequestError(-32002, "credential resource not found"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "auth-required code -32000 wins over any message",
    error: new RequestError(-32000, "whatever"),
    authRequired: true,
    authIntent: true,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "session gone: no such session",
    error: new RequestError(1, "no such session found"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: unknown session id",
    error: new RequestError(1, "unknown session id sess_abc"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: session no longer exists",
    error: new RequestError(1, "session no longer exists"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: -32002 with matching data.sessionId",
    error: new RequestError(-32002, "Resource not found", { sessionId: "sess-1" }),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: -32002 without data",
    error: new RequestError(-32002, "Resource not found"),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: -32002 with mismatched data.sessionId never falls through to prose",
    error: new RequestError(-32002, "Resource not found", { sessionId: "other" }),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "session gone: -32002 with matching data.sessionId and no expected id (A1)",
    error: new RequestError(-32002, "Resource not found", { sessionId: "sess-1" }),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: -32002 with mismatched data.sessionId and no expected id (A1)",
    error: new RequestError(-32002, "Resource not found", { sessionId: "other" }),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: true,
  },
  {
    name: "session gone: -32002 mismatched prose never reaches the regex",
    error: new RequestError(-32002, "no such session: sess-1", { sessionId: "other" }),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "parameter-shaped wording is not session gone",
    error: new RequestError(-32001, "unknown session option schema"),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "session gone: plain-Error prose is not a RequestError",
    error: new Error("no such session found"),
    expectedSessionId: "sess-1",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "unrelated error rejects all four",
    error: new RequestError(500, "internal agent failure"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "plain Error rejects all four",
    error: new Error("not a RequestError"),
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
  {
    name: "non-error value rejects all four",
    error: "authentication required",
    authRequired: false,
    authIntent: false,
    userCancellation: false,
    sessionGone: false,
  },
];

describe("OBS-03 error predicates", () => {
  for (const f of fixtures) {
    it(`classifies: ${f.name}`, () => {
      assert.strictEqual(isAuthRequired(f.error), f.authRequired, "isAuthRequired");
      assert.strictEqual(isAuthIntent(f.error), f.authIntent, "isAuthIntent");
      assert.strictEqual(isUserCancellation(f.error), f.userCancellation, "isUserCancellation");
      assert.strictEqual(isSessionGone(f.error, f.expectedSessionId), f.sessionGone, "isSessionGone");
    });
  }
});

// 49-06 (D-14, CON-6): the one pure prompt-failure classification. Every
// RESEARCH C10 row is pinned here — no silence, timeout or text inference.
describe("49-06 prompt failure classification", () => {
  it("an unmarked Error failed before the request (pre-delivery)", () => {
    assert.deepStrictEqual(classifyPromptFailure(new Error("boom")), {
      outcome: "failed",
      failureKind: "pre-delivery",
    });
  });

  it("an unmarked RequestError failed before the request (pre-delivery)", () => {
    assert.deepStrictEqual(classifyPromptFailure(new RequestError(1, "nope")), {
      outcome: "failed",
      failureKind: "pre-delivery",
    });
  });

  it("a marked user cancellation -32800 is a deliberate cancel", () => {
    const error = new RequestError(-32800, "Cancelled");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), { outcome: "cancelled" });
  });

  it("a marked auth-required RequestError is failed/auth-required", () => {
    const error = new RequestError(-32000, "Authentication required");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), {
      outcome: "failed",
      failureKind: "auth-required",
    });
  });

  it("a marked authoritative -32002 session-gone is failed/session-gone", () => {
    const error = new RequestError(-32002, "session not found");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), {
      outcome: "failed",
      failureKind: "session-gone",
    });
  });

  it("a marked -32603 whose prose mentions an expired session is uncertain", () => {
    // WR-11: only -32002 proves the request never executed; a prose match on
    // an internal error may follow tool side effects.
    const error = new RequestError(-32603, "upstream session expired after tool X");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), { outcome: "uncertain" });
  });

  it("a marked invalid-params RequestError is failed/agent-refused", () => {
    const error = new RequestError(-32602, "invalid params");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), {
      outcome: "failed",
      failureKind: "agent-refused",
    });
  });

  it("any other marked RequestError is uncertain, never a definite refusal", () => {
    const error = new RequestError(500, "internal agent failure");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), { outcome: "uncertain" });
  });

  it("a marked transport close after the request is uncertain", () => {
    const error = new Error("ACP connection closed");
    markPostRequest(error);
    assert.deepStrictEqual(classifyPromptFailure(error), { outcome: "uncertain" });
  });

  it("a non-object thrown value is conservatively uncertain", () => {
    assert.deepStrictEqual(classifyPromptFailure("connection lost"), {
      outcome: "uncertain",
    });
  });

  it("marking keeps the original error identity and predicate behaviour", () => {
    const error = new RequestError(-32000, "Authentication required");
    markPostRequest(error);
    assert.ok(error instanceof RequestError);
    assert.strictEqual(isAuthRequired(error), true);
    assert.strictEqual(isUserCancellation(error), false);
    assert.strictEqual(isSessionGone(error), false);
  });
});
