// "Continue with another agent": the shared text, selection, size limit and
// draft placement, without any host.

import assert from "node:assert/strict";
import {
  continueStartFailure,
  otherAgents,
  planContinueWith,
  raiseContinueProblem,
  type ContinueSource,
} from "../src/application/continueWith.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import {
  CONTINUE_RECENT_MESSAGES,
  CONTINUE_TEXT_LIMIT,
  formatContinueLimit,
  joinContinueDraft,
} from "../src/domain/continueWith.js";
import { messageText } from "../src/messages/catalog.js";
import { MAX_DRAFT_TEXT_LENGTH } from "../src/domain/wireLimits.js";
import { buildContinueText, CONTINUE_MARKERS, CONTINUE_WITH_COPY } from "../src/presentation/continueWith.js";
import { createFakeMessageCenter } from "./support/fakeMessageCenter.js";

const ABOUT = { title: "Planning", agent: "Agent One" };

function entry(name: string, displayName?: string): CatalogEntry {
  return { name, agentDefinition: { command: "mock", ...(displayName !== undefined ? { displayName } : {}) } };
}

const CATALOG = [entry("one", "Agent One"), entry("two", "Agent Two"), entry("three")];

function messages(count: number): object[] {
  return Array.from({ length: count }, (_, index) => ({
    type: index % 2 === 0 ? "user" : "agent",
    id: `m${index + 1}`,
    text: `message ${index + 1}`,
  }));
}

function source(items: readonly object[] = messages(2), agentName = "one"): ContinueSource {
  return {
    chatId: "c1",
    agentName,
    cwd: "/work/project",
    title: "Planning",
    agentDisplayName: "Agent One",
    items,
  };
}

describe("Continue with another agent: choosing and planning", () => {
  it("offers every other agent with its display name, never the source agent", () => {
    assert.deepEqual(otherAgents(CATALOG, "one"), [
      { name: "two", displayName: "Agent Two" },
      { name: "three", displayName: "three" },
    ]);
  });

  it("plans the whole chat in the source project", () => {
    const plan = planContinueWith({ catalog: CATALOG, source: source(), targetAgentName: "two", scope: "whole" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.entry.name, "two");
    assert.equal(plan.cwd, "/work/project");
    assert.equal(plan.cut, false);
    assert.match(plan.text, /^# Planning\n\n## You\n\nmessage 1\n\n## Agent One\n\nmessage 2\n$/);
  });

  it("refuses a missing agent, the same agent and an empty chat", () => {
    const missing = planContinueWith({ catalog: CATALOG, source: source(), targetAgentName: "ghost", scope: "whole" });
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.problem.code, "configuration.missing-agent-definition");
      assert.deepEqual(missing.problem.params, { agent: "ghost" });
    }
    const same = planContinueWith({ catalog: CATALOG, source: source(), targetAgentName: "one", scope: "whole" });
    assert.equal(same.ok, false);
    if (!same.ok) assert.equal(same.problem.code, "continue.same-agent");
    const empty = planContinueWith({ catalog: CATALOG, source: source([{ type: "tool", id: "t1", title: "Read" }]), targetAgentName: "two", scope: "whole" });
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.problem.code, "continue.no-messages");
  });
});

describe("Continue with another agent: the text", () => {
  it("uses the Save as Markdown formatting, leaves tool output out and keeps one line per tool", () => {
    const items = [
      { type: "user", id: "u1", text: "please edit", attachments: [{ name: "a.ts" }] },
      { type: "agent", id: "a1", text: "sure", reasoning: "hidden reasoning" },
      { type: "tool", id: "t1", title: "Edit", kind: "edit", status: "done", rawOutput: "SECRET TOOL OUTPUT", content: "SECRET TOOL INPUT", diffs: [{ path: "/work/a.ts" }] },
      { type: "tool", id: "t2", title: "Read", kind: "read", status: "done", rawOutput: "SECRET SECOND OUTPUT" },
      { type: "agent", id: "a2", text: "done" },
    ];
    const { text, cut } = buildContinueText(items, ABOUT, "whole");
    assert.equal(cut, false);
    assert.equal(text, [
      "# Planning",
      "",
      "## You",
      "",
      "please edit",
      "",
      "Attached: `a.ts`",
      "",
      "## Agent One",
      "",
      "sure",
      "",
      "- `Edit` changed `/work/a.ts`",
      "- `Read`",
      "",
      "done",
      "",
    ].join("\n"));
    assert.doesNotMatch(text, /SECRET|hidden reasoning/);
  });

  it("keeps the last 20 user/agent messages and says so in the text", () => {
    const all = messages(CONTINUE_RECENT_MESSAGES + 5);
    const { text, cut } = buildContinueText(all, ABOUT, "last");
    assert.equal(cut, false);
    assert.ok(text.includes(CONTINUE_MARKERS.lastPart({ count: CONTINUE_RECENT_MESSAGES })));
    assert.ok(text.includes("message 6"));
    assert.ok(text.includes(`message ${CONTINUE_RECENT_MESSAGES + 5}`));
    assert.ok(!text.includes("message 1\n"));
    assert.ok(!text.includes("message 5\n"));
  });

  it("keeps the whole chat without a marker when it is within 20 messages", () => {
    const { text } = buildContinueText(messages(CONTINUE_RECENT_MESSAGES), ABOUT, "last");
    assert.ok(!text.includes(CONTINUE_MARKERS.lastPart({ count: CONTINUE_RECENT_MESSAGES })));
    assert.ok(text.includes("message 1"));
  });

  it("cuts an over-long text from the beginning, says so in the text and reports cut", () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      type: "user",
      id: `u${index}`,
      text: `start-${index}-${"x".repeat(10_000)}-end-${index}`,
    }));
    const { text, cut } = buildContinueText(items, ABOUT, "whole");
    assert.equal(cut, true);
    assert.ok(text.length <= CONTINUE_TEXT_LIMIT, `text length ${text.length}`);
    assert.ok(text.startsWith("# Planning\n\n"));
    assert.ok(text.includes(CONTINUE_MARKERS.cut({ limit: CONTINUE_TEXT_LIMIT })));
    assert.ok(text.includes(`start-11-`));
    assert.ok(text.includes(`-end-11`));
    assert.ok(!text.includes("start-0-"));
  });

  it("never splits a surrogate pair when the beginning is left out", () => {
    const text = "😀".repeat(CONTINUE_TEXT_LIMIT);
    const result = buildContinueText([{ type: "user", id: "u1", text }], ABOUT, "whole");
    assert.equal(result.cut, true);
    assert.ok(result.text.length <= CONTINUE_TEXT_LIMIT);
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(result.text), false);
  });

  it("formats the limit the same in the text and the notice", () => {
    assert.equal(formatContinueLimit(100_000), "100,000");
    assert.equal(CONTINUE_TEXT_LIMIT, 90_000);
    assert.equal(MAX_DRAFT_TEXT_LENGTH - CONTINUE_TEXT_LIMIT, 10_000);
    assert.match(CONTINUE_WITH_COPY.limit({ limit: CONTINUE_TEXT_LIMIT }), /90,000 characters/);
    assert.match(messageText("continue.cut", { limit: CONTINUE_TEXT_LIMIT }), /90,000 characters/);
    assert.match(messageText("continue.draft-exists", { limit: MAX_DRAFT_TEXT_LENGTH }), /100,000 character limit/);
  });
});

describe("Continue with another agent: joining the conversation with the user's draft", () => {
  it("puts the conversation first, one empty line, then the draft and shifts a caret by the prefix", () => {
    const conversation = "# Planning\n\n## You\n\nhello\n";
    const joined = joinContinueDraft(conversation, "my note");
    assert.equal(joined.joined, true);
    if (!joined.joined) return;
    assert.equal(joined.text, "# Planning\n\n## You\n\nhello\n\nmy note");
    assert.equal(joined.prefix, "# Planning\n\n## You\n\nhello\n\n".length);
    assert.equal(joined.prefix + 3, "# Planning\n\n## You\n\nhello\n\n".length + 3);
  });

  it("uses the conversation alone when the user typed nothing, with the caret at the end", () => {
    const conversation = "# Planning\n\n## You\n\nhello\n";
    const joined = joinContinueDraft(conversation, "");
    assert.equal(joined.joined, true);
    if (!joined.joined) return;
    assert.equal(joined.text, conversation);
    assert.equal(joined.prefix, conversation.length);
  });

  it("gives exactly one empty line also when the conversation has no trailing newline", () => {
    const joined = joinContinueDraft("# Planning\n\nhello", "my note");
    assert.equal(joined.joined, true);
    if (joined.joined) assert.equal(joined.text, "# Planning\n\nhello\n\nmy note");
  });

  it("keeps the user's draft as it is when the two together exceed the draft cap", () => {
    const conversation = "c".repeat(CONTINUE_TEXT_LIMIT);
    const draft = "d".repeat(MAX_DRAFT_TEXT_LENGTH - CONTINUE_TEXT_LIMIT);
    const joined = joinContinueDraft(conversation, draft);
    assert.equal(joined.joined, false);
    if (joined.joined) return;
    assert.equal(joined.text, draft);
    assert.equal(joined.limit, MAX_DRAFT_TEXT_LENGTH);
  });

  it("joins exactly up to the draft cap", () => {
    const conversation = "# H\n\nbody\n";
    const prefix = `${conversation.replace(/\n+$/, "")}\n\n`;
    const draft = "d".repeat(MAX_DRAFT_TEXT_LENGTH - prefix.length);
    const joined = joinContinueDraft(conversation, draft);
    assert.equal(joined.joined, true);
    if (joined.joined) assert.equal(joined.text.length, MAX_DRAFT_TEXT_LENGTH);
  });
});

describe("Continue with another agent: failures", () => {
  it("keeps an over-long draft when it alone exceeds the cap", () => {
    const draft = "d".repeat(MAX_DRAFT_TEXT_LENGTH + 1);
    const joined = joinContinueDraft("# H\n\nbody\n", draft);
    assert.equal(joined.joined, false);
    if (!joined.joined) assert.equal(joined.text, draft);
  });

  it("raises a chat-scoped warning through the center, with the tab when given", () => {
    const center = createFakeMessageCenter();
    const problem = continueStartFailure("boom");
    assert.equal(problem.text, "Could not start the new chat: boom.");
    raiseContinueProblem(center, "c1", problem, { targetTabId: "tab-1" });
    assert.equal(center.raised.length, 1);
    assert.deepEqual(center.raised[0], {
      code: "continue.failed",
      scope: { kind: "chat", chatId: "c1" },
      params: { reason: "boom" },
      opts: { targetTabId: "tab-1" },
    });
    const logged: string[] = [];
    raiseContinueProblem(undefined, "c1", problem, { log: line => logged.push(line) });
    assert.deepEqual(logged, ["continue: Could not start the new chat: boom."]);
  });
});
