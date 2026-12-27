// 05-04 Task 1 (D-01..D-04, UI-08): the session-options state machine —
// never-both capture, serialized optimistic-apply RPC queue, complete-state
// replacement, rollback on error, and the chat/option-select contract gate.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { NewSessionResponse } from "@agentclientprotocol/sdk/unstable";
import { captureSessionOptions, parseConfigOptions, type SessionOptionsView } from "../src/domain/acpProjection.js";
import { buildOptionsPanel, categoryOf, findCategoryOption, prefillSessionOptions } from "../src/presentation/sessionOptions.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { flushTwice, loadHostPanel, startChat, startChatted, type HostHarness } from "./support/panelHostHarness.js";

async function waitFor(predicate: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await flushTwice();
  }
}

const MODE_OPTION = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  options: [{ value: "a", name: "Ask" }, { value: "b", name: "Build" }],
};
const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
};
const BOOLEAN_OPTION = { id: "brave", name: "Brave", type: "boolean" as const, currentValue: true };
const LEGACY_MODES = {
  modes: { currentModeId: "m1", availableModes: [
    { id: "m1", name: "Plan" }, { id: "m2", name: "Code" },
  ] },
};

const withOptions = (extra: Partial<NewSessionResponse> = {}): NewSessionResponse =>
  ({ sessionId: "s1", configOptions: [MODE_OPTION, MODEL_OPTION, BOOLEAN_OPTION], ...LEGACY_MODES, ...extra }) as NewSessionResponse;

function showChatOptions(posts: Record<string, unknown>[]) {
  return ([...posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as
    { sessionOptions?: { source?: string; options?: { id: string; currentValue: string }[] } } | undefined)?.sessionOptions;
}

function lastSessionMeta(posts: Record<string, unknown>[]) {
  return [...posts].reverse().find((p) => p.t === "session-meta") as
    { sessionOptions?: { source?: string; options?: { id: string; currentValue: string }[]; currentId?: string | null } } | undefined;
}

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
      const state = {
        view: "show-chat", chatId: "c1", live: true, crashed: false, openChatIds: ["c1"], pendingCloseChatId: undefined, pendingForm: undefined,
        pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [], sessionOptions: { source: "configOptions", options: [fast!] },
      } as PanelHostState;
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

    it("host trace: session/new capture flows to onSessionOptions (cache refresh seam)", async () => {
      const captured: SessionOptionsView[] = [];
      const h = loadHostPanel(
        () => ({ newSession: () => withOptions() }),
        undefined,
        { onSessionOptions: (v) => void captured.push(v) },
      );
      const chatId = await startChat(h);
      assert.equal(captured.length, 0, "nothing captured before the first session");
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      assert.equal(captured.length, 1, "one capture per session/new");
      const first = captured[0];
      assert.ok(first);
      assert.equal(first.source, "configOptions");
    });
  });

  describe("contract gate (chat/option-select, T-5-11)", () => {
    const base: PanelHostState = {
      view: "show-chat", chatId: "c1", live: true, crashed: false,
      openChatIds: ["c1"], pendingCloseChatId: undefined, pendingForm: undefined,
      pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [],
      sessionOptions: { source: "configOptions", options: [
        { ...MODE_OPTION, type: undefined, values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
      ] },
    };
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
    const base: PanelHostState = {
      view: "show-chat", chatId: "c1", live: true, crashed: false,
      openChatIds: ["c1"], pendingCloseChatId: undefined, pendingForm: undefined,
      pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [],
      sessionOptions: { source: "configOptions", options: [
        { ...MODE_OPTION, type: undefined, values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
        { ...MODEL_OPTION, type: undefined, values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
      ] },
    };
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

  describe("serialized optimistic apply (host trace)", () => {
    it("set_config_option response replaces the WHOLE local state (cascade visible)", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async (p) => ({ configOptions: [
          { ...MODE_OPTION, currentValue: (p as { value: string }).value },
          { ...MODEL_OPTION, currentValue: "y" }, // cascade: another option changed too
          BOOLEAN_OPTION,
        ] }),
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      const meta = lastSessionMeta(h.posts);
      assert.equal(meta?.sessionOptions?.source, "configOptions");
      assert.deepEqual(
        meta!.sessionOptions!.options!.map((o) => [o.id, o.currentValue]),
        [["mode", "b"], ["model", "y"], ["brave", "true"]],
        "complete-state replacement",
      );
    });

    it("an on/off option goes to the agent as a boolean", async () => {
      const sent: unknown[] = [];
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async (p) => {
          sent.push(p);
          return { configOptions: [MODE_OPTION, { ...BOOLEAN_OPTION, currentValue: false }] };
        },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "brave", value: "false" });
      assert.deepEqual(sent, [{ sessionId: "s1", configId: "brave", type: "boolean", value: false }]);
      assert.deepEqual(lastSessionMeta(h.posts)!.sessionOptions!.options!.map((o) => [o.id, o.currentValue]), [["mode", "a"], ["brave", "false"]]);
    });

    it("RPC error → rollback to the last authoritative replay + inline error notice, no timeline modal", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => { throw new RequestError(-32000, "agent refused"); },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "webview/ready" }); // fresh tail: options captured at session/new
      const baseline = showChatOptions(h.posts);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      const err = [...h.posts].reverse().find((p) => p.t === "option-error") as
        { optionName?: string; reason?: string } | undefined;
      assert.ok(err, "option-error posted to the panel");
      assert.equal(err!.optionName, "Mode");
      assert.ok(String(err!.reason).includes("agent refused"));
      const raised = [...h.posts].reverse().find((p) => p.t === "message/set" && (p.message as { code?: string }).code === "option.rejected") as
        { message: { text: string; scope: unknown; key: string } } | undefined;
      assert.ok(raised, "the field-scoped message is raised through the panel's center");
      assert.equal(raised!.message.text, "Couldn't set Mode: agent refused. Reverted.");
      assert.deepEqual(raised!.message.scope, { kind: "field", chatId, field: "option:mode" });
      assert.equal(raised!.message.key, `option-rejected:${chatId}`);
      assert.ok(lastSessionMeta(h.posts) !== undefined, "state replay pushed (rollback affordance)");
      await h.receive({ command: "webview/ready" });
      assert.deepEqual(
        showChatOptions(h.posts)!.options!.map((o) => [o.id, o.currentValue]),
        baseline!.options!.map((o) => [o.id, o.currentValue]),
        "local state unchanged — the agent-authoritative state stands",
      );
      assert.ok(!h.posts.some((p) => p.t === "close/confirm"), "never a modal");
    });

    it("a new pick and the closed panel clear the held option failure (4B)", async () => {
      let refuse = true;
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => {
          if (refuse) throw new RequestError(-32000, "agent refused");
          return { configOptions: [{ ...MODE_OPTION, currentValue: "b" }, MODEL_OPTION, BOOLEAN_OPTION] };
        },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitFor(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"), "failure message");

      refuse = false;
      const pickFrom = h.posts.length;
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitFor(() => h.posts.slice(pickFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`), "the new pick clears the failure");

      refuse = true;
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitFor(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"
        && h.posts.indexOf(p) > pickFrom), "a second failure is raised");

      const closeFrom = h.posts.length;
      await h.receive({ command: "chat/popup-state", chatId, open: false });
      assert.ok(h.posts.slice(closeFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`), "closing the options panel clears it");

      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitFor(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"
        && h.posts.indexOf(p) > closeFrom), "a failure after the panel closed");
      const switchFrom = h.posts.length;
      const otherChatId = await startChat(h);
      assert.notEqual(otherChatId, chatId);
      assert.ok(h.posts.slice(switchFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`),
      `switching chats clears the previous chat's failure: ${JSON.stringify(h.posts.slice(switchFrom).map((p) => [p.t, p.key, p.chatId]))}`);
    });

    it("WR-01: success without an echoed state still reconciles — the pick is applied locally", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => ({ configOptions: [] }), // ok, but no state echo
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitFor(
        () => (lastSessionMeta(h.posts)?.sessionOptions?.options ?? []).some((o) => o.id === "mode" && o.currentValue === "b"),
        "meta push carrying the applied pick",
      );
      const meta = lastSessionMeta(h.posts)!.sessionOptions!;
      assert.deepEqual(
        meta.options!.map((o) => [o.id, o.currentValue]),
        [["mode", "b"], ["model", "x"], ["brave", "true"]],
        "only the picked option changed; siblings keep their values",
      );
    });
  });

  it("chat/popup-state is validated as a view-only signal (05-06 CROSS-03 seam)", () => {
    const state: PanelHostState = {
      view: "show-chat", chatId: "c1", live: true, crashed: false,
      openChatIds: ["c1"], pendingCloseChatId: undefined, pendingForm: undefined,
      pendingRemoveAgent: undefined, authFlow: undefined, pendingInteractions: [],
    };
    assert.ok(validatePanelIntent({ command: "chat/popup-state", chatId: "c1", open: true }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/popup-state", chatId: "c1", open: "yes" }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/popup-state", chatId: "other", open: true }, state).accepted);
  });
});

// --- 05-04/06.1: status-bar selects (D-01/D-02) + options panel (D-01) renderer ---

import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const VIEW_OPTIONS = {
  source: "configOptions",
  options: [
    { id: "mode", name: "Mode", category: "mode", currentValue: "a",
      values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] },
    { id: "model", name: "Model", category: "model", currentValue: "x",
      values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }] },
  ],
};

function primeChat(r: ReturnType<typeof renderer>, sessionOptions: unknown = VIEW_OPTIONS, autoApprove = false): void {
  r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent", sessionOptions, autoApprove });
}

function findId(r: ReturnType<typeof renderer>, id: string): FakeElement {
  const el = r.root.find((e) => (e.id === id || e.dataset.role === id));
  assert.ok(el, `missing #${id}`);
  return el!;
}

function pickerOf(scope: FakeElement, configId: string): FakeElement {
  const root = scope.find((e) => e.classList.contains("model-picker") && e.dataset.configId === configId);
  assert.ok(root, `missing picker for ${configId}`);
  return root!;
}

function pickerInputOf(scope: FakeElement, configId: string): FakeElement {
  const input = pickerOf(scope, configId).querySelector(".model-picker-input");
  assert.ok(input, `missing picker input for ${configId}`);
  return input!;
}

describe("options panel", () => {
  it("opens as a dismissible dialog (aria-modal=false) with category headers and grouped values; Escape closes and restores focus", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    const panel = findId(r, "options-panel");
    assert.equal(panel.getAttribute("role"), "dialog");
    assert.equal(panel.getAttribute("aria-modal"), "false");
    assert.equal(panel.getAttribute("aria-label"), "Session options");
    assert.deepEqual(panel.querySelectorAll(".panel-cat").map((c) => c.textContent), ["Mode", "Model"]);
    assert.equal(panel.querySelectorAll("select").length, 0, "no native select remains");
    const modeInput = pickerInputOf(panel, "mode");
    assert.equal(modeInput.getAttribute("aria-label"), "Mode");
    assert.equal(modeInput.getAttribute("role"), "combobox");
    assert.deepEqual(
      pickerOf(panel, "mode").querySelectorAll(".model-picker-option-label").map((l) => l.textContent),
      ["Ask", "Build"],
    );
    const modelInput = pickerInputOf(panel, "model");
    assert.equal(modelInput.getAttribute("aria-label"), "Model", "Model row mounts the combobox");
    const close = panel.querySelector("[aria-label=\"Close session options\"]")!;
    assert.ok(close, "Close button");
    // Escape closes and restores focus to the opener control.
    panel.focus();
    panel.dispatch("keydown", { key: "Escape" });
    assert.equal(r.root.find((e) => e.dataset.role === "options-panel"), undefined, "panel closed");
    assert.equal(r.document.activeElement!.dataset.role, "options-opener", "focus restored to the opener");
    void close;
  });

  it("panel open/close posts the chat/popup-state signal (05-06 CROSS-03 seam)", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === true && m.chatId === "c"));
    findId(r, "options-panel").querySelector("[aria-label=\"Close session options\"]")!.click();
    assert.ok(r.sent.some((m) => m.command === "chat/popup-state" && m.open === false && m.chatId === "c"));
  });

  it("panel replaces the timeline surface; host pushes keep landing underneath", () => {
    const r = renderer(false);
    primeChat(r);
    findId(r, "options-opener").click();
    const timeline = findId(r, "timeline");
    assert.equal(timeline.style.display, "none", "timeline surface replaced while the panel is open");
    r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { type: "user", id: "u1", text: "hi" } } });
    assert.ok(timeline.querySelector('[data-id="u1"]'), "the timeline still receives pushes underneath");
  });

  it("panel sets what happens after a usage limit", () => {
    const r = renderer(false);
    primeChat(r, VIEW_OPTIONS, true);
    findId(r, "options-opener").click();
    const boxes = () => findId(r, "options-panel").querySelector(".auto-continue")!.querySelectorAll("input") as (FakeElement & { checked: boolean })[];
    const chosen = () => boxes().filter((box) => box.checked).map((box) => box.value);
    assert.deepEqual(chosen(), ["off"]);
    r.receive({ t: "queued-prompts", chatId: "c", count: 0, items: [], autoContinue: "short" });
    assert.deepEqual(chosen(), ["short"]);
    boxes()[2]!.dispatch("change");
    assert.ok(r.sent.some((m) => m.command === "chat/limit-auto" && m.mode === "any"));
  });

  it("panel auto-approve toggle reflects and drives the host boolean (D-06)", () => {
    const r = renderer(false);
    primeChat(r, VIEW_OPTIONS, true);
    findId(r, "options-opener").click();
    const box = findId(r, "options-panel").querySelector("input[type=\"checkbox\"]")! as FakeElement & { checked: boolean };
    assert.equal(box.checked, true, "reflects the host boolean from the show-chat tail");
    box.checked = false;
    box.dispatch("change");
    assert.ok(r.sent.some((m) => m.command === "chat/auto-approve-toggle" && m.enabled === false));
  });
});

describe("sessionOptions B08 (own-key category projection)", () => {
  it("categoryOf never inherits: prototype-named categories fall back to Other", () => {
    assert.equal(categoryOf("constructor"), "Other");
    assert.equal(categoryOf("toString"), "Other");
    assert.equal(categoryOf("valueOf"), "Other");
  });
});
