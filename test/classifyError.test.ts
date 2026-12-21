// classifyError: classification by (channel, operation, JSON-RPC code), proposal 4a.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { CATALOG, messageText } from "../src/messages/catalog.js";
import { classifyError } from "../src/messages/errorClassification.js";
import { markPostRequest } from "../src/util/errors.js";
import type { ErrorContext } from "../src/messages/errorClassification.js";

const respond = (operation: ErrorContext["operation"], extra: Partial<ErrorContext> = {}): ErrorContext => ({
  channel: "response",
  operation,
  agentName: "Claude Code",
  ...extra,
});

describe("classifyError code rows", () => {
  it("-32000 is agent.auth-required", () => {
    const c = classifyError(new RequestError(-32000, "Authentication required"), respond("session-open"));
    assert.equal(c.code, "agent.auth-required");
    assert.equal(c.severity, CATALOG["agent.auth-required"].severity);
    assert.equal(c.rpcCode, -32000);
    assert.equal(c.params.agent, "Claude Code");
  });

  it("-32002 is agent.session-gone", () => {
    const c = classifyError(new RequestError(-32002, "Resource not found", { sessionId: "s1" }), respond("session-resume"));
    assert.equal(c.code, "agent.session-gone");
    assert.equal(c.rpcCode, -32002);
  });

  it("-32800 is agent.cancelled, info, never retryable", () => {
    const c = classifyError(new RequestError(-32800, "Request cancelled"), respond("session-open"));
    assert.equal(c.code, "agent.cancelled");
    assert.equal(c.severity, "info");
    assert.equal(c.retryable, false);
  });

  it("-32602 is agent.rejected-request", () => {
    const c = classifyError(new RequestError(-32602, "Invalid params"), respond("set-option"));
    assert.equal(c.code, "agent.rejected-request");
    assert.equal(c.severity, "error");
  });

  it("-32601 is agent.unsupported with the operation named", () => {
    const c = classifyError(new RequestError(-32601, "Method not found"), respond("list"));
    assert.equal(c.code, "agent.unsupported");
    assert.equal(c.retryable, false);
    assert.equal(c.params.operation, "listing sessions");
    assert.equal(
      messageText("agent.unsupported", { agent: "Claude Code", operation: c.params.operation as string }),
      "Claude Code does not support listing sessions.",
    );
  });

  it("-32022 is agent.protocol-mismatch with versions from well-formed data", () => {
    const c = classifyError(
      new RequestError(-32022, "Unsupported protocol version", { requested: 1, supported: [2] }),
      respond("other"),
    );
    assert.equal(c.code, "agent.protocol-mismatch");
    assert.equal(c.params.requested, 1);
    assert.deepEqual(c.params.supported, [2]);
    assert.equal(c.retryable, false);
  });

  it("-32022 with malformed data carries no versions", () => {
    for (const data of [undefined, null, "x", { requested: "1", supported: [2] }, { requested: 1, supported: "2" }, { requested: 1, supported: [2, "3"] }]) {
      const c = classifyError(new RequestError(-32022, "Unsupported protocol version", data), respond("other"));
      assert.equal(c.code, "agent.protocol-mismatch");
      assert.ok(!("requested" in c.params), JSON.stringify(data));
      assert.ok(!("supported" in c.params), JSON.stringify(data));
    }
  });

  it("-32603, custom codes and non-RequestError throws are agent.error", () => {
    assert.equal(classifyError(new RequestError(-32603, "rate limited"), respond("set-option")).code, "agent.error");
    assert.equal(classifyError(new RequestError(-31999, "custom"), respond("list")).code, "agent.error");
    assert.equal(classifyError(new RequestError(-32700, "Parse error"), respond("other")).code, "agent.error");
    assert.equal(classifyError(new Error("boom"), respond("other")).code, "agent.error");
    assert.equal(classifyError("boom", respond("other")).code, "agent.error");
    assert.equal(classifyError(undefined, respond("other")).code, "agent.error");
    assert.equal(classifyError(null, respond("other")).rpcCode, undefined);
  });

  it("agent.error severity comes from the catalog", () => {
    assert.equal(classifyError(new RequestError(-32603, "x"), respond("list")).severity, "error");
  });
});

describe("classifyError text fallbacks", () => {
  it("an auth-intent message on a non-standard code is agent.auth-required", () => {
    const c = classifyError(new RequestError(-32001, "Please log in to continue"), respond("session-open"));
    assert.equal(c.code, "agent.auth-required");
    assert.equal(c.rpcCode, -32001);
  });

  it("session-gone prose on -32603 is agent.session-gone", () => {
    const c = classifyError(new RequestError(-32603, "Session not found"), respond("session-resume"));
    assert.equal(c.code, "agent.session-gone");
  });

  it("explicit codes beat the text fallbacks", () => {
    assert.equal(classifyError(new RequestError(-32602, "invalid api key"), respond("set-option")).code, "agent.rejected-request");
    assert.equal(classifyError(new RequestError(-32601, "please log in"), respond("list")).code, "agent.unsupported");
    assert.equal(classifyError(new RequestError(-32800, "session expired"), respond("prompt")).code, "agent.cancelled");
  });

  it("-32002 honours expectedSessionId and never falls back to prose", () => {
    const gone = new RequestError(-32002, "Resource not found", { sessionId: "s1" });
    assert.equal(classifyError(gone, respond("prompt", { expectedSessionId: "s1" })).code, "agent.session-gone");
    assert.equal(classifyError(gone, respond("prompt", { expectedSessionId: "s2" })).code, "agent.error");
    const withProse = new RequestError(-32002, "session not found", { sessionId: "s1" });
    assert.equal(classifyError(withProse, respond("prompt", { expectedSessionId: "s2" })).code, "agent.error");
  });

  it("text fallbacks do not apply to non-RequestError throws", () => {
    assert.equal(classifyError(new Error("please log in"), respond("session-open")).code, "agent.error");
  });
});

describe("classifyError plain JSON-RPC objects", () => {
  it("classifies a plain error object like a RequestError", () => {
    const ctx: ErrorContext = { channel: "stop-reason", operation: "prompt", agentName: "Claude Code" };
    assert.equal(classifyError({ code: -32000, message: "Authentication required" }, ctx).code, "agent.auth-required");
    assert.equal(classifyError({ code: -32603, message: "rate limited" }, ctx).code, "agent.error");
    assert.equal(classifyError({ code: -32800, message: "Request cancelled" }, ctx).code, "agent.cancelled");
    assert.equal(
      classifyError({ code: -32002, message: "gone", data: { sessionId: "s1" } }, { ...ctx, expectedSessionId: "s1" }).code,
      "agent.session-gone",
    );
    const mismatch = classifyError({ code: -32022, message: "v", data: { requested: 1, supported: [2] } }, ctx);
    assert.equal(mismatch.code, "agent.protocol-mismatch");
    assert.deepEqual(mismatch.params.supported, [2]);
  });

  it("applies the text fallbacks to a plain object", () => {
    const ctx = respond("session-open");
    assert.equal(classifyError({ code: -32603, message: "unauthorized" }, ctx).code, "agent.auth-required");
  });

  it("an object without a numeric code and string message is generic", () => {
    const c = classifyError({ code: "x", message: "m" }, respond("other"));
    assert.equal(c.code, "agent.error");
    assert.equal(c.rpcCode, undefined);
  });
});

describe("classifyError detail", () => {
  it("is the trimmed agent message", () => {
    const c = classifyError(new RequestError(-32603, "  rate limited \n"), respond("list"));
    assert.equal(c.detail, "rate limited");
  });

  it("is undefined for an empty or blank message", () => {
    assert.equal(classifyError(new RequestError(-32603, ""), respond("list")).detail, undefined);
    assert.equal(classifyError(new RequestError(-32603, "  \n "), respond("list")).detail, undefined);
    assert.equal(classifyError({ code: -32603, message: "" }, respond("list")).detail, undefined);
    assert.ok(!("detail" in classifyError(new RequestError(-32603, ""), respond("list"))));
  });

  it("never contains data", () => {
    const secret = "SECRET-TOKEN-123";
    const cases: unknown[] = [
      new RequestError(-32603, "failed", { token: secret }),
      new RequestError(-32603, "", { token: secret }),
      new RequestError(-32002, "", { sessionId: secret }),
      new RequestError(-32022, "", { requested: 1, supported: [2], extra: secret }),
      { code: -32603, message: "", data: secret },
    ];
    for (const error of cases) {
      const c = classifyError(error, respond("list", { expectedSessionId: secret }));
      assert.ok(!(c.detail ?? "").includes(secret));
      assert.ok(!JSON.stringify(c.params).includes(secret));
    }
  });
});

describe("classifyError agent name", () => {
  it("uses 'The agent' when agentName is missing", () => {
    const c = classifyError(new RequestError(-32000, "auth"), { channel: "response", operation: "authenticate" });
    assert.equal(c.params.agent, "The agent");
    assert.equal(messageText("agent.auth-required", { agent: c.params.agent as string }), "The agent needs you to log in.");
  });
});

describe("classifyError retryable", () => {
  const retryOps: ErrorContext["operation"][] = ["set-option", "list", "session-open", "session-resume", "session-load", "authenticate"];

  it("operations that may be repeated are retryable for generic failures", () => {
    for (const op of retryOps) {
      assert.equal(classifyError(new RequestError(-32603, "x"), respond(op)).retryable, true, op);
    }
  });

  it("-32601, -32602 and -32022 are never retryable", () => {
    for (const op of retryOps) {
      for (const rpcCode of [-32601, -32602, -32022]) {
        assert.equal(classifyError(new RequestError(rpcCode, "x"), respond(op)).retryable, false, `${op} ${rpcCode}`);
      }
    }
  });

  it("auth-required and session-gone follow the operation", () => {
    assert.equal(classifyError(new RequestError(-32000, "x"), respond("session-open")).retryable, true);
    assert.equal(classifyError(new RequestError(-32002, "x"), respond("session-resume")).retryable, true);
  });

  it("cancel is never retryable", () => {
    assert.equal(classifyError(new RequestError(-32603, "x"), respond("cancel")).retryable, false);
  });

  it("other is not retryable", () => {
    assert.equal(classifyError(new RequestError(-32603, "x"), respond("other")).retryable, false);
  });

  it("a prompt failure after insertion (stop-reason) is not retryable", () => {
    const ctx: ErrorContext = { channel: "stop-reason", operation: "prompt" };
    assert.equal(classifyError({ code: -32603, message: "x" }, ctx).retryable, false);
    assert.equal(classifyError({ code: -32000, message: "x" }, ctx).retryable, false);
  });

  it("a prompt response error is retryable only when the request provably did not run", () => {
    const pre = new RequestError(-32603, "x");
    assert.equal(classifyError(pre, respond("prompt")).retryable, true, "unmarked = failed before the RPC");
    const uncertain = new RequestError(-32603, "x");
    markPostRequest(uncertain);
    assert.equal(classifyError(uncertain, respond("prompt")).retryable, false, "marked -32603 = uncertain");
    const refused = new RequestError(-32602, "x");
    markPostRequest(refused);
    assert.equal(classifyError(refused, respond("prompt")).retryable, false, "-32602 is never offered a retry");
  });

  it("process and local prompt errors are not retryable", () => {
    assert.equal(classifyError(new Error("x"), { channel: "process", operation: "prompt" }).retryable, false);
    assert.equal(classifyError(new Error("x"), { channel: "local", operation: "prompt" }).retryable, false);
  });
});

describe("agent error catalog headlines", () => {
  it("match the proposal wording", () => {
    const a = { agent: "Claude Code" };
    assert.equal(messageText("agent.auth-required", a), "Claude Code needs you to log in.");
    assert.equal(messageText("agent.session-gone", a), "Claude Code no longer has this session.");
    assert.equal(messageText("agent.cancelled"), "Cancelled.");
    assert.equal(messageText("agent.rejected-request", a), "Claude Code rejected the request.");
    assert.equal(messageText("agent.unsupported", { ...a, operation: "changing options" }), "Claude Code does not support changing options.");
    assert.equal(messageText("agent.protocol-mismatch", a), "Claude Code uses an unsupported protocol version.");
    assert.equal(messageText("agent.error", a), "Claude Code reported an error.");
  });
});

