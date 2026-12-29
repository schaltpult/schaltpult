// 05-04 Task 1 (D-01..D-04, UI-08): the session-options state machine —
// never-both capture, complete-state replacement, and the chat/option-select
// and favorite contract gates.

import assert from "node:assert/strict";
import type { NewSessionResponse } from "@agentclientprotocol/sdk/unstable";
import { captureSessionOptions, parseConfigOptions, type SessionOptionsView } from "../src/domain/acpProjection.js";
import { buildOptionsPanel, categoryOf, findCategoryOption, prefillSessionOptions } from "../src/presentation/sessionOptions.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { panelHostState } from "./support/panelHostState.js";
import { legacyModesPayload } from "./support/sessionUpdates.js";

const MODE_OPTION = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  options: [{ value: "a", name: "Ask" }, { value: "b", name: "Build" }],
};
const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
};
const BOOLEAN_OPTION = { id: "brave", name: "Brave", type: "boolean" as const, currentValue: true };

const withOptions = (extra: Partial<NewSessionResponse> = {}): NewSessionResponse =>
  ({ sessionId: "s1", configOptions: [MODE_OPTION, MODEL_OPTION, BOOLEAN_OPTION], ...legacyModesPayload(), ...extra }) as NewSessionResponse;

describe("session options", () => {
  describe("never-both gate (pure)", () => {
    it("an agent sending both configOptions and modes → configOptions exclusively, modes ignored", () => {
      const view = captureSessionOptions(withOptions());
      assert.equal(view.source, "configOptions");
      assert.ok(view.source === "configOptions");
      assert.deepEqual(view.options.map((o) => o.id), ["mode", "model", "brave"]);
    });

    it("an on/off option becomes a switch with the values On and Off", () => {
      const options = parseConfigOptions([BOOLEAN_OPTION, MODE_OPTION])!;
      const pickers = buildOptionsPanel({ source: "configOptions", options }).blocks.flatMap((block) => block.pickers);
      assert.deepEqual(pickers.map((p) => [p.id, p.toggle, p.currentLabel]), [["mode", undefined, "Ask"], ["brave", true, "On"]]);
    });

    it("an on/off option of the model is neither the model nor a favourite", () => {
      const [fast, model] = parseConfigOptions([{ ...BOOLEAN_OPTION, category: "model_config" }, MODEL_OPTION])!;
      assert.equal(findCategoryOption([fast!], "model"), undefined);
      assert.equal(findCategoryOption([fast!, model!], "model")?.id, "model");
      const state = panelHostState({ sessionOptions: { source: "configOptions", options: [fast!] } });
      const send = (command: string, more: object) => validatePanelIntent({ command, chatId: "c1", configId: "brave", ...more }, state).accepted;
      assert.equal(send("chat/option-favorite", { value: "true", favorite: true }), false);
      assert.equal(send("chat/option-select", { value: "false" }), true);
      assert.equal(send("chat/option-select", { value: "maybe" }), false);
    });

    it("category headers: mode/model/model_config/thought_level mapped, _-custom and unknown → Other", () => {
      assert.equal(categoryOf("mode"), "Mode");
      assert.equal(categoryOf("model"), "Model");
      assert.equal(categoryOf("model_config"), "Model");
      assert.equal(categoryOf("thought_level"), "Thought");
      assert.equal(categoryOf("_my_custom"), "Other");
      assert.equal(categoryOf(undefined), "Other");
    });

    it("view model groups pickers per category and omits empty categories", () => {
      const blocks = buildOptionsPanel({ source: "configOptions", options: [
        { id: "mode", name: "Mode", category: "mode", currentValue: "a", values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
        { id: "model", name: "Model", category: "model", currentValue: "x", values: [{ value: "x", label: "Small" }] },
        { id: "aux", name: "Aux", category: "_custom", currentValue: "1", values: [{ value: "1", label: "One" }] },
      ] }).blocks;
      assert.deepEqual(blocks.map((b) => b.category), ["Mode", "Model", "Other"]);
      assert.equal(blocks[0].pickers[0].id, "mode");
      assert.equal(blocks[0].pickers[0].currentLabel, "Ask");
    });

    it("legacy modes render as the single Mode picker; none/pending are distinct states", () => {
      const legacy = buildOptionsPanel({ source: "modes", currentId: "m1", available: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }] });
      assert.deepEqual(legacy.blocks.map((b) => b.category), ["Mode"]);
      assert.equal(legacy.blocks[0].pickers[0].id, "mode");
      assert.equal(legacy.blocks[0].pickers[0].currentLabel, "Plan");
      assert.equal(buildOptionsPanel(null).pending, true, "nothing captured yet → provisional");
      assert.deepEqual(buildOptionsPanel({ source: "none" }), { blocks: [], pending: false });
    });
  });

  describe("palette picker selection (findCategoryOption)", () => {
    const option = (id: string, category: string | undefined) => ({
      id, name: id, ...(category !== undefined ? { category } : {}), currentValue: "1", values: [{ value: "1", label: "One" }],
    });

    it("model_config listed before model → the model selector wins", () => {
      const options = [option("speed", "model_config"), option("model", "model")];
      assert.equal(findCategoryOption(options, "model")?.id, "model");
    });

    it("only model_config present → it is returned (fallback preserved)", () => {
      const options = [option("mode", "mode"), option("speed", "model_config")];
      assert.equal(findCategoryOption(options, "model")?.id, "speed");
    });

    it("mode: an exact mode option wins over later Mode-mapped options; first exact match wins in array order", () => {
      const options = [option("other", "mode"), option("mode", "mode"), option("speed", "model_config")];
      assert.equal(findCategoryOption(options, "mode")?.id, "other");
      assert.equal(findCategoryOption(options, "model")?.id, "speed", "Mode options never leak into the model picker");
    });

    it("no option in the category → undefined", () => {
      assert.equal(findCategoryOption([option("x", "thought_level")], "model"), undefined);
      assert.equal(findCategoryOption([], "mode"), undefined);
      assert.equal(findCategoryOption([option("x", undefined)], "mode"), undefined);
    });
  });

  describe("options cache pre-fill (HIST-07, 06-04)", () => {
    const cached: SessionOptionsView = {
      source: "configOptions",
      options: [{
        id: "mode", name: "Mode", category: "mode", currentValue: "a",
        values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
      }],
    };

    it("pending (provisional) + cached renders EXACTLY as when the values arrive live", () => {
      assert.deepEqual(buildOptionsPanel(null, cached), buildOptionsPanel(cached));
      assert.equal(buildOptionsPanel(null, cached).pending, false);
    });

    it("a captured view always wins over the cache; source none is never pre-filled", () => {
      assert.equal(prefillSessionOptions(cached, cached), cached);
      const none = prefillSessionOptions({ source: "none" }, cached);
      assert.deepEqual(none, { source: "none" }, "cleared-when-empty state stays visible, never the cache");
    });

    it("prefillSessionOptions: pending + cached → cached; pending + miss → null (UI-08 unaffected)", () => {
      assert.equal(prefillSessionOptions(undefined, cached), cached);
      assert.equal(prefillSessionOptions(null, cached), cached);
      assert.equal(prefillSessionOptions(undefined, undefined), null);
      assert.equal(prefillSessionOptions(null, null), null);
    });
  });

  describe("contract gate (chat/option-select, T-5-11)", () => {
    const base: PanelHostState = panelHostState({ sessionOptions: { source: "configOptions", options: [
      { ...MODE_OPTION, type: undefined, values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    ] } });
    const pick = (raw: unknown, state = base) => validatePanelIntent(raw, state);

    it("accepts a known configId with an advertised value", () => {
      const verdict = pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "b" });
      assert.ok(verdict.accepted, verdict.accepted ? "" : verdict.reason);
    });

    it("rejects an unknown configId", () => {
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "nope", value: "b" }).accepted);
    });

    it("rejects a value that is not an advertised option value", () => {
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "zzz" }).accepted);
    });

    it("rejects a foreign chatId", () => {
      assert.ok(!pick({ command: "chat/option-select", chatId: "other", configId: "mode", value: "b" }).accepted);
    });

    it("accepts an empty value only when the agent offers it", () => {
      const intent = { command: "chat/option-select", chatId: "c1", configId: "mode", value: "" };
      assert.ok(!pick(intent).accepted);
      const offered: PanelHostState = { ...base, sessionOptions: { source: "configOptions", options: [
        { id: "mode", name: "Mode", currentValue: "a", values: [{ value: "", label: "Default" }, { value: "a", label: "Ask" }] },
      ] } };
      const verdict = pick(intent, offered);
      assert.ok(verdict.accepted, verdict.accepted ? "" : verdict.reason);
    });

    it("rejects when the agent has no options or none captured yet", () => {
      const none: PanelHostState = { ...base, sessionOptions: { source: "none" } };
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "b" }, none).accepted);
      const pendingState: PanelHostState = { ...base, sessionOptions: null };
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "b" }, pendingState).accepted);
    });

    it("legacy modes: only the mode picker id is accepted, modeId validated against available", () => {
      const modes: PanelHostState = { ...base, sessionOptions: { source: "modes", currentId: "m1", available: [{ id: "m1", name: "Plan" }] } };
      assert.ok(pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "m1" }, modes).accepted);
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "model", value: "m1" }, modes).accepted);
      assert.ok(!pick({ command: "chat/option-select", chatId: "c1", configId: "mode", value: "mX" }, modes).accepted);
    });
  });

  describe("favorite contract gate (chat/option-favorite, 39-02)", () => {
    const base: PanelHostState = panelHostState({ sessionOptions: { source: "configOptions", options: [
      { ...MODE_OPTION, type: undefined, values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
      { ...MODEL_OPTION, type: undefined, values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
    ] } });
    const pick = (raw: unknown, state = base) => validatePanelIntent(raw, state);
    const favorite = (extra: Record<string, unknown> = {}) => ({
      command: "chat/option-favorite", chatId: "c1", configId: "model", value: "x", favorite: true, ...extra,
    });

    it("accepts an advertised Model config/value pair with a boolean favorite", () => {
      const verdict = pick(favorite());
      assert.ok(verdict.accepted, verdict.accepted ? "" : verdict.reason);
    });

    it("rejects an unknown configId", () => {
      assert.ok(!pick(favorite({ configId: "nope" })).accepted);
    });

    it("rejects a value that is not an advertised option value", () => {
      assert.ok(!pick(favorite({ value: "zzz" })).accepted);
    });

    it("rejects a non-Model config id even with an advertised value (IN-03)", () => {
      assert.ok(!pick(favorite({ configId: "mode", value: "b" })).accepted,
        "a Mode/Thought config id can never persist a favorite");
    });

    it("rejects a foreign chatId", () => {
      assert.ok(!pick(favorite({ chatId: "other" })).accepted);
    });

    it("rejects outside the show-chat view", () => {
      const welcome: PanelHostState = { ...base, view: "welcome", chatId: "" };
      assert.ok(!pick(favorite({ chatId: "" }), welcome).accepted);
    });

    it("rejects when the agent has no options or none captured yet", () => {
      const none: PanelHostState = { ...base, sessionOptions: { source: "none" } };
      assert.ok(!pick(favorite(), none).accepted);
      const pendingState: PanelHostState = { ...base, sessionOptions: null };
      assert.ok(!pick(favorite(), pendingState).accepted);
    });

    it("rejects a non-boolean favorite", () => {
      assert.ok(!pick(favorite({ favorite: "true" })).accepted);
      assert.ok(!pick(favorite({ favorite: undefined })).accepted);
    });

    it("rejects an out-of-range configId or value", () => {
      assert.ok(!pick(favorite({ configId: "c".repeat(257) })).accepted);
      assert.ok(!pick(favorite({ value: "v".repeat(1_001) })).accepted);
    });

    it("legacy modes reject outright — there is no favorite-able model picker", () => {
      const modes: PanelHostState = { ...base, sessionOptions: { source: "modes", currentId: "m1", available: [{ id: "m1", name: "Plan" }] } };
      assert.ok(!pick({ command: "chat/option-favorite", chatId: "c1", configId: "mode", value: "m1", favorite: true }, modes).accepted);
      assert.ok(!pick({ command: "chat/option-favorite", chatId: "c1", configId: "model", value: "m1", favorite: true }, modes).accepted);
      assert.ok(!pick({ command: "chat/option-favorite", chatId: "c1", configId: "mode", value: "mX", favorite: true }, modes).accepted);
    });
  });
  it("chat/popup-state is validated as a view-only signal (05-06 CROSS-03 seam)", () => {
    const state: PanelHostState = panelHostState();
    assert.ok(validatePanelIntent({ command: "chat/popup-state", chatId: "c1", open: true }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/popup-state", chatId: "c1", open: "yes" }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/popup-state", chatId: "other", open: true }, state).accepted);
  });
});

describe("sessionOptions B08 (own-key category projection)", () => {
  it("categoryOf never inherits: prototype-named categories fall back to Other", () => {
    assert.equal(categoryOf("constructor"), "Other");
    assert.equal(categoryOf("toString"), "Other");
    assert.equal(categoryOf("valueOf"), "Other");
  });
});
