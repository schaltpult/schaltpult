import { strict as assert } from "node:assert";
import {
  TRANSIENT_MS,
  counts,
  isCurrentEntry,
  mayTakeLine,
  scopeLabel,
  selectLine,
} from "../src/presentation/messagePlacement.js";
import type { ScopeNames } from "../src/presentation/messagePlacement.js";
import type { FieldRef, Lifetime, Severity, UserMessage } from "../src/messages/model.js";

type Scope = UserMessage["scope"];

const app: Scope = { kind: "app" };
const project = (projectId: string): Scope => ({ kind: "project", projectId });
const chat = (chatId: string, childId?: string): Scope => ({ kind: "chat", chatId, ...(childId === undefined ? {} : { childId }) });
const field = (ref: FieldRef): Scope => ({ kind: "field", field: ref });

function message(
  scope: Scope,
  severity: Severity,
  lifetime: Lifetime,
  createdAt = 0,
  extra: Partial<UserMessage> = {},
): UserMessage {
  return {
    key: "key",
    code: "internal.unexpected",
    scope,
    severity,
    lifetime,
    text: "text",
    dismissible: false,
    createdAt,
    ...extra,
  };
}

const names: ScopeNames = {
  project: (id) => `p:${id}`,
  chat: (id) => `c:${id}`,
  child: (chatId, childId) => `c:${chatId}/s:${childId}`,
  field: (value) => `f:${value}`,
};

describe("scope labels", () => {
  it("labels app messages", () => {
    assert.equal(scopeLabel(message(app, "info", "transient"), {}, names), "App");
  });

  it("labels project messages with the project name", () => {
    assert.equal(scopeLabel(message(project("alpha"), "warning", "sticky"), { projectId: "alpha" }, names), "Project p:alpha");
  });

  it("leaves the label empty for the chat in view", () => {
    assert.equal(scopeLabel(message(chat("c1"), "error", "record"), { chatId: "c1" }, names), undefined);
    assert.equal(scopeLabel(message(chat("c1"), "error", "record"), { chatId: "c1", childId: "s1" }, names), undefined);
  });

  it("leaves the label empty for the displayed child", () => {
    assert.equal(scopeLabel(message(chat("c1", "s1"), "error", "record"), { chatId: "c1", childId: "s1" }, names), undefined);
  });

  it("labels messages for another chat, including its children", () => {
    assert.equal(scopeLabel(message(chat("c2"), "info", "sticky"), { chatId: "c1" }, names), "Chat c:c2");
    assert.equal(scopeLabel(message(chat("c2", "s2"), "info", "sticky"), { chatId: "c1", childId: "s1" }, names), "Chat c:c2");
  });

  it("labels another child of the chat in view as a subagent", () => {
    assert.equal(scopeLabel(message(chat("c1", "s2"), "warning", "sticky"), { chatId: "c1" }, names), "Subagent c:c1/s:s2");
    assert.equal(scopeLabel(message(chat("c1", "s2"), "warning", "sticky"), { chatId: "c1", childId: "s1" }, names), "Subagent c:c1/s:s2");
  });

  it("labels chat messages when no chat is in view", () => {
    assert.equal(scopeLabel(message(chat("c1"), "info", "sticky"), {}, names), "Chat c:c1");
  });

  it("labels field messages by field", () => {
    assert.equal(scopeLabel(message(field("option:model"), "error", "sticky"), { chatId: "c1" }, names), "f:option:model");
    assert.equal(scopeLabel(message(field("composer"), "error", "sticky"), {}, names), "f:composer");
  });
});

describe("current entries", () => {
  it("treats sticky and record entries as current", () => {
    assert.equal(isCurrentEntry(message(app, "info", "sticky")), true);
    assert.equal(isCurrentEntry(message(app, "error", "record")), true);
  });

  it("does not treat a transient as current", () => {
    assert.equal(isCurrentEntry(message(app, "error", "transient")), false);
  });

  it("never treats success as current, whatever its lifetime", () => {
    assert.equal(isCurrentEntry(message(app, "success", "sticky")), false);
    assert.equal(isCurrentEntry(message(app, "success", "record")), false);
    assert.equal(isCurrentEntry(message(app, "success", "transient")), false);
  });
});

describe("line eligibility", () => {
  it("admits app, project, field and chat-in-view messages", () => {
    const view = { projectId: "alpha", chatId: "c1" };
    assert.equal(mayTakeLine(message(app, "info", "sticky"), view), true);
    assert.equal(mayTakeLine(message(project("alpha"), "info", "sticky"), view), true);
    assert.equal(mayTakeLine(message(field("composer"), "info", "sticky"), view), true);
    assert.equal(mayTakeLine(message(chat("c1"), "info", "sticky"), view), true);
  });

  it("rejects another project's and another chat's field messages unless they need action", () => {
    const view = { projectId: "alpha", chatId: "c1" };
    assert.equal(mayTakeLine(message(project("beta"), "error", "sticky"), view), false);
    assert.equal(mayTakeLine(message(project("beta"), "error", "sticky", 0, { needsAction: true }), view), true);
    const otherChatField: Scope = { kind: "field", chatId: "c2", field: "composer" };
    assert.equal(mayTakeLine(message(otherChatField, "error", "sticky"), view), false);
    const otherProjectField: Scope = { kind: "field", projectId: "beta", field: "setting:theme" };
    assert.equal(mayTakeLine(message(otherProjectField, "error", "sticky"), view), false);
    const ownField: Scope = { kind: "field", chatId: "c1", projectId: "alpha", field: "composer" };
    assert.equal(mayTakeLine(message(ownField, "error", "sticky"), view), true);
  });

  it("admits the displayed child of the chat in view", () => {
    assert.equal(mayTakeLine(message(chat("c1", "s1"), "info", "sticky"), { chatId: "c1", childId: "s1" }), true);
  });

  it("rejects another chat that does not need action", () => {
    assert.equal(mayTakeLine(message(chat("c2"), "error", "sticky"), { chatId: "c1" }), false);
  });

  it("admits another chat that needs action", () => {
    assert.equal(mayTakeLine(message(chat("c2"), "error", "sticky", 0, { needsAction: true }), { chatId: "c1" }), true);
  });

  it("rejects another child of the chat in view that does not need action", () => {
    assert.equal(mayTakeLine(message(chat("c1", "s2"), "warning", "sticky"), { chatId: "c1", childId: "s1" }), false);
    assert.equal(mayTakeLine(message(chat("c1", "s2"), "warning", "sticky"), { chatId: "c1" }), false);
  });

  it("rejects chat messages when no chat is in view, unless they need action", () => {
    assert.equal(mayTakeLine(message(chat("c1"), "error", "sticky"), {}), false);
    assert.equal(mayTakeLine(message(chat("c1"), "error", "sticky", 0, { needsAction: true }), {}), true);
  });
});

describe("collapsed line", () => {
  it("has an 8 second transient lifetime", () => {
    assert.equal(TRANSIENT_MS, 15000);
  });

  it("returns undefined without entries", () => {
    assert.equal(selectLine([], 10_000, {}), undefined);
  });

  it("takes the highest severity current entry", () => {
    const info = message(app, "info", "sticky", 300);
    const error = message(app, "error", "sticky", 100);
    const warning = message(app, "warning", "sticky", 200);
    assert.equal(selectLine([info, error, warning], 10_000, {}), error);
  });

  it("takes the newest current entry within one severity", () => {
    const older = message(app, "warning", "sticky", 100);
    const newer = message(app, "warning", "sticky", 300);
    assert.equal(selectLine([older, newer], 10_000, {}), newer);
  });

  it("ignores entries that may not take the line", () => {
    const otherChat = message(chat("c2"), "error", "sticky");
    const inView = message(chat("c1"), "warning", "sticky");
    assert.equal(selectLine([otherChat, inView], 10_000, { chatId: "c1" }), inView);
  });

  it("keeps the top current entry when a transient is less severe", () => {
    const current = message(app, "error", "sticky");
    const transient = message(app, "warning", "transient", 9_000);
    assert.equal(selectLine([current, transient], 10_000, {}), current);
  });

  it("gives the line to a transient of equal severity", () => {
    const current = message(app, "warning", "sticky");
    const transient = message(app, "warning", "transient", 9_000);
    assert.equal(selectLine([current, transient], 10_000, {}), transient);
  });

  it("gives the line to a transient of higher severity", () => {
    const current = message(app, "warning", "sticky", 9_900);
    const transient = message(app, "error", "transient", 9_000);
    assert.equal(selectLine([current, transient], 10_000, {}), transient);
  });

  it("falls back to the top current entry when the transient expired", () => {
    const current = message(app, "info", "sticky");
    const expired = message(app, "error", "transient", 2_000);
    assert.equal(selectLine([current, expired], 20_000, {}), current);
  });

  it("returns undefined when only expired transients exist", () => {
    assert.equal(selectLine([message(app, "error", "transient", 1_999)], 20_000, {}), undefined);
  });

  it("takes the newest live transient when nothing is current", () => {
    const older = message(app, "error", "transient", 9_000);
    const newer = message(app, "info", "transient", 9_500);
    assert.equal(selectLine([older, newer], 10_000, {}), newer);
  });

  it("ignores an expired transient in favour of a live one", () => {
    const expired = message(app, "error", "transient", 1_000);
    const live = message(app, "warning", "transient", 5_000);
    assert.equal(selectLine([expired, live], 10_000, {}), live);
  });

  it("admits a transient from another chat that needs action", () => {
    const inView = message(chat("c1"), "info", "sticky");
    const otherChat = message(chat("c2"), "error", "transient", 9_000, { needsAction: true });
    assert.equal(selectLine([inView, otherChat], 10_000, { chatId: "c1" }), otherChat);
  });

  it("rejects a transient from another chat that does not need action", () => {
    const inView = message(chat("c1"), "info", "sticky");
    const otherChat = message(chat("c2"), "error", "transient", 9_000);
    assert.equal(selectLine([inView, otherChat], 10_000, { chatId: "c1" }), inView);
  });

  it("never gives the line to a sticky success", () => {
    assert.equal(selectLine([message(app, "success", "sticky", 9_000)], 10_000, {}), undefined);
  });

  it("gives the line briefly to a live transient success", () => {
    const success = message(app, "success", "transient", 9_000);
    assert.equal(selectLine([success], 10_000, {}), success);
  });
});

describe("message counts", () => {
  it("counts current entries by severity", () => {
    const entries = [
      message(app, "error", "sticky"),
      message(app, "error", "record"),
      message(app, "warning", "sticky"),
      message(app, "info", "record"),
    ];
    assert.deepEqual(counts(entries), { error: 2, warning: 1, info: 1 });
  });

  it("does not count transient or success entries", () => {
    const entries = [
      message(app, "error", "transient"),
      message(app, "success", "sticky"),
      message(app, "success", "record"),
      message(app, "warning", "sticky"),
    ];
    assert.deepEqual(counts(entries), { error: 0, warning: 1, info: 0 });
  });

  it("counts current entries of every scope", () => {
    const entries = [
      message(chat("c2"), "error", "sticky"),
      message(project("alpha"), "warning", "sticky"),
      message(field("option:model"), "info", "sticky"),
    ];
    assert.deepEqual(counts(entries), { error: 1, warning: 1, info: 1 });
  });

  it("returns zeros without entries", () => {
    assert.deepEqual(counts([]), { error: 0, warning: 0, info: 0 });
  });
});
