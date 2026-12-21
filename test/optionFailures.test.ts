// Messages refactor 4B: option and favorite write failures are field-scoped
// sticky messages built by both hosts from the same producer event. Pure:
// injected clock, in-memory ports, no DOM.

import assert from "node:assert/strict";
import { CATALOG, messageText } from "../src/messages/catalog.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame } from "../src/messages/messageCenter.js";
import {
  clearFavoriteFailure,
  clearFieldFailures,
  clearOptionFailure,
  favoriteFailure,
  favoriteFailureKey,
  optionFailure,
  optionFailureKey,
  optionField,
  raiseFieldFailure,
} from "../src/messages/optionFailures.js";

function fixture(start = 2_000_000) {
  let at = start;
  const frames: MessageFrame[] = [];
  const center = createMessageCenter({
    now: () => at,
    dismissals: { has: () => false, add: () => undefined },
    publish: (frame) => { frames.push(frame); },
  });
  return { center, frames, now: () => at, advance: (ms: number) => { at += ms; } };
}

describe("option and favorite failures (4B)", () => {
  it("option failure: the old sentence, field-scoped by config id, one live entry per chat", () => {
    const failure = optionFailure("c1", "mode", "Mode", "rejected by agent");
    assert.equal(failure.code, "option.rejected");
    assert.equal(messageText("option.rejected", { optionName: "Mode", reason: "rejected by agent" }),
      "Couldn't set Mode: rejected by agent. Reverted.");
    assert.deepEqual(failure.scope, { kind: "field", chatId: "c1", field: "option:mode" });
    assert.equal(failure.key, optionFailureKey("c1"));
    assert.equal(optionFailure("c1", "model", "Model", "x").key, failure.key, "a later failure replaces the earlier one");
    assert.equal(optionField("mode"), "option:mode");
    assert.equal(CATALOG["option.rejected"].severity, "error");
    assert.equal(CATALOG["option.rejected"].lifetime, "sticky");
    assert.equal(CATALOG["option.rejected"].dismissible, true);
  });

  it("favorite failure: the old bar sentence, field-scoped by config id, warned", () => {
    const failure = favoriteFailure("c1", "model", "disk full");
    assert.equal(failure.code, "favorite.not-saved");
    assert.equal(messageText("favorite.not-saved", { reason: "disk full" }), "Favorite not saved: disk full");
    assert.deepEqual(failure.scope, { kind: "field", chatId: "c1", field: "option:model" });
    assert.equal(failure.key, favoriteFailureKey("c1"));
    assert.equal(CATALOG["favorite.not-saved"].severity, "warning");
    assert.equal(CATALOG["favorite.not-saved"].lifetime, "sticky");
    assert.equal(CATALOG["favorite.not-saved"].dismissible, true);
  });

  it("raiseFieldFailure raises the failure's own scope and key through the center", () => {
    const f = fixture();
    const message = raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no"))!;
    assert.equal(message.text, "Couldn't set Mode: no. Reverted.");
    assert.deepEqual(message.scope, { kind: "field", chatId: "c1", field: "option:mode" });
    assert.equal(message.key, "option-rejected:c1");
    assert.equal(message.owner, "host");
    assert.equal(f.frames.length, 1);
    assert.deepEqual(f.frames[0], { t: "message/set", message });
    // A repeat with the same text merges by key instead of stacking entries.
    assert.equal(raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no"))!.count, 2);
    // A different option's failure replaces the entry (one slot per chat).
    const replaced = raiseFieldFailure(f.center, optionFailure("c1", "model", "Model", "x"))!;
    assert.equal(replaced.count, undefined);
    assert.equal(f.center.get("option-rejected:c1")?.text, "Couldn't set Model: x. Reverted.");
  });

  it("clears withdraw only their own failure", () => {
    const f = fixture();
    raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no"));
    raiseFieldFailure(f.center, favoriteFailure("c1", "model", "disk full"));
    assert.equal(clearOptionFailure(f.center, "c1"), true);
    assert.equal(f.center.get("option-rejected:c1"), undefined);
    assert.notEqual(f.center.get("favorite-not-saved:c1"), undefined, "the favorite failure stays");
    assert.equal(clearOptionFailure(f.center, "c1"), false, "clearing twice is a no-op");

    assert.equal(clearFavoriteFailure(f.center, "c1"), true);
    assert.equal(f.center.get("favorite-not-saved:c1"), undefined);
  });

  it("clearFieldFailures withdraws both together (panel close, chat switch)", () => {
    const f = fixture();
    raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no"));
    raiseFieldFailure(f.center, favoriteFailure("c1", "model", "disk full"));
    clearFieldFailures(f.center, "c1");
    assert.equal(f.center.get("option-rejected:c1"), undefined);
    assert.equal(f.center.get("favorite-not-saved:c1"), undefined);
    assert.deepEqual(f.frames.slice(-2).map((frame) => frame.t), ["message/clear", "message/clear"]);
  });

  it("a failure raised for one tab is neither replaced nor cleared by another tab on the chat", () => {
    const f = fixture();
    raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no", "tabA"));
    raiseFieldFailure(f.center, optionFailure("c1", "mode", "Mode", "no", "tabB"));
    clearFieldFailures(f.center, "c1", "tabB");
    assert.notEqual(f.center.get("option-rejected:c1:tab:tabA"), undefined);
    assert.equal(f.center.get("option-rejected:c1:tab:tabB"), undefined);
  });
});
