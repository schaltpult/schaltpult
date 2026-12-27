// 05-03 Task 2/3: elicitation cards (PERM-02) — the pure schema→control/
// validation module (host-side, vscode-free), the above-composer form card
// queue (renderer-level via fakeDom), and host re-validation (T-5-10).

import assert from "node:assert";
import type { CreateElicitationResponse, PromptResponse } from "@agentclientprotocol/sdk/unstable";
import {
  isTwoStepForm,
  parseElicitationSchema,
  validateFormAnswer,
} from "../src/presentation/elicitationForm.js";
import { fitsPattern, isSafePattern, longestCheckedText } from "../src/presentation/patternSafety.js";
import { renderer, textOf, type Element } from "./support/fakeDom.js";
import { flushTwice, loadHostPanel, startChat } from "./support/panelHostHarness.js";
import type { MockAgent } from "./mocks/agent.js";
import { waitFor } from "./support/waitFor.js";

// --- fixtures ---

type Field = ReturnType<typeof parseElicitationSchema>["fields"][number];

function fieldCard(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): Element | undefined {
  const slot = r.root.find((el) => el.dataset.role === "timeline");
  return slot?.find(el => el.classList.contains("elicitation-card"));
}

function pushElicitations(
  r: ReturnType<typeof renderer>,
  interactions: Record<string, unknown>[],
): void {
  r.receive({ t: "interactions", chatId: "c", interactions, settled: [] });
}

const FORM_FIELDS = [
  { name: "confirm", label: "Confirm", control: "checkbox", required: true, defaultValue: false },
  { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }, { value: "high", label: "high" }], defaultValue: "low" },
  { name: "count", label: "Count", control: "number", required: false, defaultValue: 3, minimum: 1, maximum: 10 },
  { name: "note", label: "Note", control: "text", required: false },
] as unknown as Field[];

describe("elicitation form", () => {
  // --- pure module ---

  it("titled enum options (oneOf/anyOf EnumOption) keep const as value and title as label", () => {
    const { fields } = parseElicitationSchema({
      properties: {
        choice: {
          type: "string",
          oneOf: [
            { const: "0", title: "Ship it", description: "merge immediately" },
            { const: "1", title: "Review first" },
            { const: "2" }, // untitled → const is the label
          ],
        },
        tags: {
          type: "array",
          items: { type: "string", anyOf: [{ const: "x", title: "Extra" }] },
        },
      },
    });
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
    assert.deepEqual(byName.choice!.options, [
      { value: "0", label: "Ship it", description: "merge immediately" },
      { value: "1", label: "Review first" },
      { value: "2", label: "2" },
    ]);
    assert.deepEqual(byName.tags!.options, [{ value: "x", label: "Extra" }]);
    // the wire value stays the const — the agent must receive what it declared
    const verdict = validateFormAnswer(fields, [], { choice: "1" });
    assert.deepEqual(verdict.ok && verdict.values, { choice: "1" });
    assert.equal(validateFormAnswer(fields, [], { choice: "Review first" }).ok, false);
  });

  it("WR-03: isSafePattern rejects nested-quantifier / quantified-alternation patterns, accepts ordinary ones", () => {
    assert.equal(isSafePattern("^\\w+$"), true);
    assert.equal(isSafePattern("^[a-z0-9-]+(/[a-z0-9-]+)*$"), false, "(x+)* nested quantifier");
    assert.equal(isSafePattern("^(a+)+b$"), false, "(a+)+ nested quantifier");
    assert.equal(isSafePattern("^(a|a)*b$"), false, "quantified overlapping alternation");
    assert.equal(isSafePattern("(?:ab){2,4}"), true, "quantified group, tame body");
    assert.equal(isSafePattern("a{2,4}b?"), true, "braces and ? are quantifiers but not nested");
    assert.equal(isSafePattern("^(?:foo|bar)$"), true, "top-level alternation, no quantifier");
    assert.equal(isSafePattern("[*(+|]*"), true, "quantifier chars inside a class are literal");
    assert.equal(isSafePattern("(unclosed"), false, "unbalanced → invalid, refused");
    assert.equal(isSafePattern("((a+))*"), false, "CR-01: (a+) nested unquantified in quantified outer group");
    assert.equal(isSafePattern("((a|b))+"), false, "CR-01: quantified overlapping alternation, one extra paren");
    assert.equal(isSafePattern("(((a+)))*"), false, "CR-01: double-wrapped (a+)+");
    assert.equal(isSafePattern("^((a+)b)*c$"), false, "CR-01: nested quantifier with trailing literal");
    assert.equal(isSafePattern("^\\d+$"), true, "digits still safe");
    assert.equal(isSafePattern("[a-z]{2,10}"), true, "bounded class quantifier still safe");
  });

  it("B9: adjacent quantified atoms are rejected and a 20k answer validates within 50ms; ordinary patterns still validate", () => {
    assert.equal(isSafePattern("^a*a*a*a*a*a*a*b$"), false, "adjacent quantified atoms rejected");
    assert.equal(isSafePattern("^[a-z]+$"), true, "ordinary class quantifier safe");
    assert.equal(isSafePattern("^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$"), true, "email-like pattern safe");
    assert.equal(isSafePattern("^\\d{3}-\\d{4}$"), true, "zip-like pattern safe");
    assert.equal(isSafePattern("^[A-Z]{2}[0-9]{4}$"), true, "adjacent exact counts cannot backtrack");
    assert.equal(isSafePattern("^\\d{2,}\\d+$"), false, "adjacent open-ended counts still rejected");
    const parsed = parseElicitationSchema({
      properties: {
        evil: { type: "string", pattern: "^a*a*a*a*a*a*a*b$" },
        lower: { type: "string", pattern: "^[a-z]+$" },
        zip: { type: "string", pattern: "^\\d{3}-\\d{4}$" },
      },
    });
    const byName = Object.fromEntries(parsed.fields.map((f) => [f.name, f]));
    assert.equal(byName.evil!.pattern, undefined, "risky adjacent-quantifier pattern dropped → unconstrained");
    const started = Date.now();
    const verdict = validateFormAnswer(parsed.fields, [], {
      evil: "a".repeat(20_000),
      lower: "abc",
      zip: "123-4567",
    });
    const elapsed = Date.now() - started;
    assert.equal(verdict.ok, true, "ordinary patterns validate and the unsafe pattern is unconstrained");
    assert.ok(elapsed < 50, `host validation returned in ${elapsed}ms`);
    assert.equal(validateFormAnswer(parsed.fields, [], { lower: "ABC" }).ok, false, "ordinary pattern still rejects");
    assert.equal(validateFormAnswer(parsed.fields, [], { zip: "12-34" }).ok, false, "ordinary pattern still rejects");
  });

  it("reads Unicode classes and code points as JSON Schema does", () => {
    const name = "^\\p{Lu}\\p{L}*$";
    assert.equal(isSafePattern(name), true);
    assert.equal(fitsPattern(name, "Österreich"), true);
    assert.equal(fitsPattern(name, "österreich"), false);
    assert.equal(fitsPattern("^.$", "\u{1f600}"), true, "one character, not two halves");
    assert.equal(fitsPattern("^\\u{1f600}+$", "\u{1f600}\u{1f600}"), true);
    assert.equal(fitsPattern("^[\\w-]+\\-x$", "a-x"), true, "valid only without Unicode mode");
    for (const pattern of ["^\\p{L}*\\p{Lu}*x$", "^\\p{L}*[a-z]*x$", "^(\\p{L}+)+$", "\\u{1f600}*\\u{1f600}*x", "\u{1f600}*\u{1f600}*x"]) {
      assert.equal(isSafePattern(pattern), false, pattern);
    }
  });

  it("compares repeated parts across the borders of groups", () => {
    for (const pattern of ["(a*)(a*)(a*)b", "^(?:a+)(a+)$", "(?<x>a*)a*b", "a*(b|a*)a*c", "((a*))((a*))b", "a*(b*)a*c", "a*b?a*c", "a*(?=a)a*b", "a*(?=a*b)", "(\\w+)([a-z]+)!",
      "([\\u0400-\\u04ff]*)([\\u0410-\\u042f]*)x", "\\x61*\\x61*b", "(a*)()(a*)b"]) {
      assert.equal(isSafePattern(pattern), false, pattern);
    }
  });

  it("keeps ordinary patterns, and those stay fast on the longest text that is checked", () => {
    const ordinary: [pattern: string, matching: string][] = [
      ["^\\d{4}-\\d{2}-\\d{2}$", "2026-12-25"],
      ["^(\\d{4})-(\\d{2})-(\\d{2})$", "2026-12-25"],
      ["^(0[1-9]|[12]\\d|3[01])\\.(0[1-9]|1[0-2])\\.(\\d{4})$", "25.12.2026"],
      ["^([01]\\d|2[0-3]):[0-5]\\d$", "23:59"],
      ["^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$", "a.b+c@example.org"],
      ["^([\\w.+-]+)@([\\w-]+\\.[\\w.-]+)$", "a.b+c@example.org"],
      ["^[^@\\s]+@[^@\\s]+$", "a@example.org"],
      ["^\\d+\\.\\d+\\.\\d+$", "1.20.3"],
      ["^v?(\\d+)\\.(\\d+)\\.(\\d+)$", "v1.20.3"],
      ["^(v)?(\\d+)\\.(\\d+)$", "v1.20"],
      ["^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", "123e4567-e89b-12d3-a456-426614174000"],
      ["^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4})(-[0-9a-fA-F]{4})(-[0-9a-fA-F]{4})-[0-9a-fA-F]{12}$", "123e4567-e89b-12d3-a456-426614174000"],
      ["^[A-Za-z_][A-Za-z0-9_]*$", "_name1"],
      ["^([A-Z]+)-(\\d+)$", "ABC-123"],
      ["^([a-z]+)(\\d+)$", "node22"],
      ["^#?([0-9a-f]{6})$", "#a0b1c2"],
      ["^[+-]?(\\d+)$", "-12"],
      ["^https?://\\S+$", "https://example.org/x"],
      ["^\\s*(\\S+)\\s*$", " word "],
      ["^(\\w+)=(.*)$", "key=some value"],
      ["^(?=.*[A-Z])(?=.*\\d).{8,}$", "Password1"],
    ];
    const long = ["a", "1", "A", " ", ".", "-", "a.", "a@", "a-", "1.", "a1"].flatMap(part => ["", "a@", "a=", "https://"].map(head => (head + part.repeat(10_000)).slice(0, 9_999) + "\n"));
    for (const [pattern, matching] of ordinary) {
      assert.equal(isSafePattern(pattern), true, pattern);
      const expression = new RegExp(pattern);
      assert.ok(expression.test(matching), `${pattern} matches ${matching}`);
      for (const text of long) {
        const started = performance.now();
        expression.test(text);
        const elapsed = performance.now() - started;
        assert.ok(elapsed < 1_000, `${pattern} took ${Math.round(elapsed)} ms on ${JSON.stringify(text.slice(0, 12))}`);
      }
    }
  });

  it("runs a pattern only on texts short enough for its repeats that compete for the same characters", () => {
    // Without the limit each of these takes seconds or longer on such a text.
    const text = "a".repeat(2_000);
    for (const pattern of [".*a.*a.*a.*b", "(a*)a(a*)a(a*)b", "^.*a.*a.*a.*b", "^(?:.*|x)a(?:.*|x)a.*a.*b", "[ab]*?a[ab]*?a[ab]*?a[ab]*?c", "a{0,5000}aa{0,5000}aa{0,5000}aa{0,5000}b",
      "^(?=.*a.*a.*a.*b)", "^.*(?<=b.*a.*a.*a.*)", "\\141*a\\141*a\\141*a\\141*b"]) {
      const longest = longestCheckedText(pattern);
      assert.ok(longest < 300, `${pattern} is run on ${longest} characters`);
      assert.equal(fitsPattern(pattern, text), true, `${pattern}: a longer text counts as unconstrained`);
      const field = { name: "x", label: "X", control: "text" as const, required: false, pattern };
      assert.equal(validateFormAnswer([field], [], { x: text }).ok, true, pattern);
    }
    for (const pattern of [".*a".repeat(12) + "b", "^" + "a?a".repeat(40) + "b", "^" + "(?:a|a)".repeat(36) + "b"]) {
      assert.equal(isSafePattern(pattern), false, `${pattern}: slow on short texts too`);
    }
    assert.equal(fitsPattern(".*a.*a.*a.*b", "aaaa"), false, "a short text is still checked");
  });

  it("still checks harmless patterns at realistic lengths", () => {
    for (const [pattern, length] of [
      ["^(.+)@(.+)\\.(.+)$", 150],
      ["[^@\\s]+@[^@\\s]+\\.[^@\\s]+", 150],
      ["^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$", 1_000],
      ["^https?://[^/]+/.*$", 10_000],
      ["^\\d+\\.\\d+\\.\\d+$", 10_000],
      ["^[a-z]+/[a-z]+/[a-z]+/[a-z]+/[a-z]+$", 10_000],
      ["^(?=.*[A-Z])(?=.*[a-z])(?=.*\\d).{8,}$", 10_000],
    ] as const) {
      const longest = longestCheckedText(pattern);
      assert.ok(longest >= length, `${pattern} is checked up to ${longest} characters`);
    }
  });

  it("WR-03/IN-06: risky agent patterns are dropped at parse; safe patterns test the full input past 4k", () => {
    const parsed = parseElicitationSchema({
      properties: {
        evil: { type: "string", pattern: "^(a+)+$" },
        ok: { type: "string", pattern: "^x.*z$" },
      },
    });
    const byName = Object.fromEntries(parsed.fields.map((f) => [f.name, f]));
    assert.equal(byName.evil!.pattern, undefined, "catastrophic pattern dropped → unconstrained text");
    assert.equal(byName.ok!.pattern, "^x.*z$");
    // IN-06: a >4k valid answer must not be falsely rejected by a prefix probe
    const long = "x" + "y".repeat(5_000) + "z";
    const good = validateFormAnswer(parsed.fields, [], { evil: "whatever", ok: long });
    assert.equal(good.ok, true);
    const bad = validateFormAnswer(parsed.fields, [], { evil: "whatever", ok: long + "!" });
    assert.equal(bad.ok, false);
  });

  it("maps schema fields to controls: boolean→checkbox, number→input bounds, array→multi, enum→select, string→pattern/length; malformed fields dropped", () => {
    const parsed = parseElicitationSchema({
      type: "object",
      required: ["branch"],
      properties: {
        branch: { type: "string", title: "Branch", pattern: "^\\w+$", minLength: 1, maxLength: 40 },
        force: { type: "boolean", title: "Force", default: true },
        depth: { type: "integer", minimum: 0, maximum: 5, default: 2 },
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] }, default: ["a"] },
        mode: { type: "string", enum: ["fast", "slow"], default: "fast" },
        broken: { type: "websocket" },
        notAnObject: "nope",
      },
    });
    assert.deepEqual(
      parsed.fields.map((f) => f.name),
      ["branch", "force", "depth", "tags", "mode"],
      "malformed entries dropped, declared order kept",
    );
    const byName = Object.fromEntries(parsed.fields.map((f) => [f.name, f]));
    assert.equal(byName.branch!.control, "text");
    assert.equal(byName.branch!.pattern, "^\\w+$");
    assert.equal(byName.branch!.minLength, 1);
    assert.equal(byName.branch!.maxLength, 40);
    assert.equal(byName.branch!.required, true);
    assert.equal(byName.force!.control, "checkbox");
    assert.equal(byName.force!.defaultValue, true);
    assert.equal(byName.depth!.control, "number");
    assert.equal(byName.depth!.minimum, 0);
    assert.equal(byName.depth!.maximum, 5);
    assert.equal(byName.tags!.control, "multi");
    assert.deepEqual(byName.tags!.options, [{ value: "a", label: "a" }, { value: "b", label: "b" }]);
    assert.deepEqual(byName.tags!.defaultValue, ["a"]);
    assert.equal(byName.mode!.control, "select");
    assert.deepEqual(byName.mode!.options, [{ value: "fast", label: "fast" }, { value: "slow", label: "slow" }]);
  });

  it("validateFormAnswer blocks missing required fields, invalid pattern/length/range/enums, and rebuilds values from primitives", () => {
    const { fields, required } = parseElicitationSchema({
      properties: {
        branch: { type: "string", pattern: "^\\w+$", maxLength: 10 },
        depth: { type: "integer", minimum: 1, maximum: 5 },
        mode: { type: "string", enum: ["a", "b"] },
        force: { type: "boolean" },
      },
      required: ["branch"],
    });
    const bad = validateFormAnswer(fields, required, { branch: "two words", depth: 99, mode: "z" });
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.ok(bad.errors.branch, "pattern violation flagged");
      assert.ok(bad.errors.depth, "range violation flagged");
      assert.ok(bad.errors.mode, "enum violation flagged");
    }
    const missing = validateFormAnswer(fields, required, {});
    assert.equal(missing.ok, false, "required blocks Send");
    const good = validateFormAnswer(fields, required, { branch: "main", depth: 2, mode: "b", force: false, rogue: { evil: true } });
    assert.equal(good.ok, true);
    if (good.ok) {
      assert.deepEqual(good.values, { branch: "main", depth: 2, mode: "b", force: false },
        "values rebuilt from primitives; rogue keys and object values never echoed");
    }
    const forged = validateFormAnswer(fields, required, { branch: { toString: () => "main" } });
    assert.equal(forged.ok, false, "non-primitive client values rejected");
  });

  it("reads form values as own properties — an absent optional Object.prototype key is blank", () => {
    const { fields } = parseElicitationSchema({ properties: { toString: { type: "string" } } });
    assert.deepEqual(validateFormAnswer(fields, [], {}), { ok: true, values: {} },
      "toString resolves to the inherited function unless read as an own property");
    assert.deepEqual(validateFormAnswer(fields, [], { toString: "kept" }), { ok: true, values: { toString: "kept" } });
  });

  it("F26: an absent required checkbox validates as false, an optional untouched checkbox stays absent", () => {
    const { fields, required } = parseElicitationSchema({
      type: "object",
      properties: {
        accept: { type: "boolean", title: "Accept" },
        notify: { type: "boolean", title: "Notify" },
      },
      required: ["accept"],
    });
    assert.deepEqual(validateFormAnswer(fields, required, {}), { ok: true, values: { accept: false } });
    assert.deepEqual(validateFormAnswer(fields, [], {}), { ok: true, values: {} },
      "an optional untouched checkbox stays absent");
    assert.equal(validateFormAnswer(fields, required, { accept: null }).ok, false, "only undefined is absent");
    assert.equal(validateFormAnswer(fields, required, { accept: "" }).ok, false, "only undefined is absent");
  });

  it("question lists: keeps the 100-option cap and carries the declared total for the notice", () => {
    const values = Array.from({ length: 240 }, (_, i) => `v${i}`);
    const entries = Array.from({ length: 240 }, (_, i) => ({ const: `c${i}`, title: `Choice ${i}` }));
    const { fields } = parseElicitationSchema({
      type: "object",
      properties: {
        pick: { type: "string", enum: values },
        choose: { type: "string", oneOf: entries },
        any: { type: "string", anyOf: entries },
        tags: { type: "array", items: { type: "string", enum: values } },
        small: { type: "string", enum: ["a", "b"] },
      },
    });
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]));
    for (const name of ["pick", "choose", "any", "tags"]) {
      assert.equal(byName[name]!.options?.length, 100, `${name} keeps the 100 cap`);
      assert.equal(byName[name]!.optionsTotal, 240, `${name} carries the declared total`);
    }
    assert.equal(byName.small!.optionsTotal, 2, "an under-cap list carries its own total");
  });

  it("classifies one-step vs two-step per D-08: ≤3 fields OR all boolean/enum → one step", () => {
    const three = FORM_FIELDS.slice(0, 3);
    assert.equal(isTwoStepForm(three), false, "3 fields → one step");
    const allBool = [FORM_FIELDS[0]!, { ...FORM_FIELDS[1]! }, { ...FORM_FIELDS[1]!, name: "x" }, { ...FORM_FIELDS[1]!, name: "y" }];
    assert.equal(isTwoStepForm(allBool), false, "all boolean/enum → one step");
    assert.equal(isTwoStepForm(FORM_FIELDS), true, "4 mixed fields → two-step review");
    assert.equal(isTwoStepForm([]), false, "empty schema → one step");
  });

  // --- renderer: form card + queue ---

  it("renders the active form card with schema-mapped controls and pre-filled defaults, oldest first, one at a time with a depth label", () => {
    const r = renderer();
    pushElicitations(r, [
      { kind: "elicitation", interactionId: "i1", mode: "form", message: "First?", fields: FORM_FIELDS.slice(0, 3), required: [] },
      { kind: "elicitation", interactionId: "i2", mode: "form", message: "Second?", fields: [], required: [] },
      { kind: "elicitation", interactionId: "i3", mode: "form", message: "Third?", fields: [], required: [] },
    ]);
    const slot = r.root.find((el) => el.dataset.role === "timeline")!;
    // U08 (06.2-26): the interaction slot is not a broad live region.
    assert.equal(slot.getAttribute("aria-live"), null);
    const card = fieldCard(r)!;
    const text = textOf(card);
    assert.ok(text.includes("Agent asks"), "heading");
    assert.ok(text.includes("First?"), "message verbatim — only the OLDEST card renders");
    assert.ok(!text.includes("Second?"), "queue strictly one at a time");
    assert.ok(textOf(slot).includes("2 more questions…"), "depth label");
    // defaults pre-filled
    const box = card.querySelector('input[type="checkbox"]')!;
    assert.equal(box.checked, false);
    const num = card.querySelector('input[type="number"]')!; // select is a radio group now (06.2-25 U03)
    assert.equal(num.value, "3");
  });

  it("Decline and Cancel both settle without content; queue advances to the next card", () => {
    const r = renderer();
    pushElicitations(r, [
      { kind: "elicitation", interactionId: "i1", mode: "form", message: "A?", fields: [], required: [] },
      { kind: "elicitation", interactionId: "i2", mode: "form", message: "B?", fields: [], required: [] },
    ]);
    const card = fieldCard(r)!;
    const decline = card.querySelectorAll("button").find((b) => b.textContent === "Decline")!;
    decline.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "decline" }],
    );
    // host push settles i1 → next card renders
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i2", mode: "form", message: "B?", fields: [], required: [] }]);
    assert.ok(textOf(r.root.find((el) => el.dataset.role === "timeline")!).includes("B?"), "queue advanced");
    const card2 = fieldCard(r)!;
    card2.querySelectorAll("button").find((b) => b.textContent === "Cancel")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer").at(-1),
      { command: "chat/elicitation-answer", chatId: "c", interactionId: "i2", action: "cancel" },
    );
  });

  it("required-field validation blocks Send with an inline error; a valid short form sends accept with rebuilt content (one step)", () => {
    const r = renderer();
    const fields = [
      { name: "name", label: "Name", control: "text", required: true },
      { name: "ok", label: "OK", control: "checkbox", required: false },
    ] as unknown as Field[];
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "Who?", fields, required: ["name"] }]);
    const card = fieldCard(r)!;
    const send = card.querySelectorAll("button").find((b) => b.textContent === "Send")!;
    send.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0, "blocked while invalid");
    assert.ok(textOf(card).includes("Name is required."), "inline error copy");

    const nameInput = card.querySelectorAll("input")[0]!;
    nameInput.value = " Ada ";
    nameInput.dispatch("input");
    const box = card.querySelector('input[type="checkbox"]')!;
    box.checked = true;
    box.dispatch("change");
    const cardAgain = fieldCard(r)!; // re-render after value events is renderer-internal; same card
    cardAgain.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "accept", content: { name: " Ada ", ok: true } }],
    );
  });

  it("F26: a required checkbox left unticked sends without a client-side is-required stop", () => {
    const r = renderer();
    const fields = [
      { name: "accept", label: "Accept", control: "checkbox", required: true },
      { name: "notify", label: "Notify", control: "checkbox", required: false },
    ] as unknown as Field[];
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Agree?",
      fields, required: ["accept"],
    }]);
    const card = fieldCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    const answers = r.sent.filter((m) => m.command === "chat/elicitation-answer");
    assert.equal(answers.length, 1, "the form reaches the answer intent");
    assert.deepEqual(answers[0], {
      command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "accept",
    });
    assert.ok(!textOf(fieldCard(r)!).includes("is required."), "no inline required error");
  });

  it("question lists: capped option lists show the first-100-of-total notice in the form", () => {
    const r = renderer();
    const values = Array.from({ length: 240 }, (_, i) => `v${i}`);
    const parsed = parseElicitationSchema({
      type: "object",
      properties: {
        pick: { type: "string", title: "Pick", enum: values },
        tags: { type: "array", title: "Tags", items: { type: "string", enum: values } },
        small: { type: "string", title: "Small", enum: ["a", "b"] },
      },
    });
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Many?",
      fields: parsed.fields, required: parsed.required,
    }]);
    const card = fieldCard(r)!;
    const fieldsets = card.querySelectorAll("fieldset");
    assert.equal(fieldsets.length, 3);
    for (const fs of fieldsets.slice(0, 2)) {
      assert.equal(fs.querySelectorAll("input").length, 100, "only the first 100 options render");
      const notice = fs.querySelector(".welcome-hint");
      assert.ok(notice, "capped list shows a hint-styled notice");
      assert.equal(textOf(notice!), "Showing the first 100 of 240 options.");
    }
    assert.equal(fieldsets[2]!.querySelector(".welcome-hint"), undefined, "under-cap list has no notice");
  });

  it("CR-02 mirror: the local validator enforces the host-only constraints (20k text cap, multi minItems)", () => {
    const r = renderer();
    const fields = [
      { name: "note", label: "Note", control: "text", required: true },
      { name: "tags", label: "Tags", control: "multi", required: false, options: [{ value: "a", label: "a" }, { value: "b", label: "b" }], minItems: 2 },
    ] as unknown as Field[];
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "Pick", fields, required: ["note"] }]);
    const card = fieldCard(r)!;
    const note = card.querySelectorAll("input")[0]!;
    note.value = "x".repeat(20_001);
    note.dispatch("input");
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    assert.ok(textOf(fieldCard(r)!).includes("Enter a valid value."), "over-cap text blocked client-side");
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0);
  });

  it("4+ mixed fields go two-step: Send shows the 'You are sending:' review with Confirm/Back (D-08)", () => {
    const r = renderer();
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Long?",
      fields: FORM_FIELDS, required: ["confirm"],
    }]);
    let card = fieldCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0, "not sent on first step");
    card = fieldCard(r)!;
    const text = textOf(card);
    assert.ok(text.includes("You are sending:"), "review heading");
    assert.ok(text.includes("Level: low"), "label: value summary");
    const back = card.querySelectorAll("button").find((b) => b.textContent === "Back")!;
    back.click();
    card = fieldCard(r)!;
    const backText = textOf(card);
    assert.ok(!backText.includes("You are sending:") && backText.includes("Level"), "Back returns to the form");
    assert.equal(card.querySelector('input[type="number"]')!.value, "3", "Back preserves entered values");
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    card = fieldCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Confirm")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer").at(-1),
      { command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "accept", content: { confirm: false, level: "low", count: 3 } },
    );
  });

  it("D-06: unsupported required fields render the supported fields read-only, name the gap, and disable accept", () => {
    const r = renderer();
    const fields = [
      { name: "note", label: "Note", control: "text", required: false },
    ] as unknown as Field[];
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Need more?",
      fields, required: ["secret"], unsupportedRequired: ["secret", "other"],
    }]);
    const card = fieldCard(r)!;
    const text = textOf(card);
    assert.ok(text.includes("secret") && text.includes("other"), "notice names every unsupported property");
    const inputs = card.querySelectorAll("input");
    assert.ok(inputs.length > 0, "supported fields still render");
    assert.ok(inputs.every((input) => input.disabled), "supported fields are read-only");
    const buttons = card.querySelectorAll("button");
    const send = buttons.find((b) => b.textContent === "Send")!;
    const decline = buttons.find((b) => b.textContent === "Decline")!;
    const cancel = buttons.find((b) => b.textContent === "Cancel")!;
    assert.equal(send.disabled, true, "accept is disabled");
    assert.equal(send.getAttribute("aria-disabled"), "true", "accept is advertised as disabled");
    assert.equal(decline.disabled, false, "Decline stays live");
    assert.equal(cancel.disabled, false, "Cancel stays live");
    send.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0, "blocked accept never sends");
    decline.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "decline" }],
    );
  });

  it("Pitfall 6: an unconstructable form shows Decline/Cancel only with a precise reason and never auto-cancels", () => {
    const malformed = renderer();
    pushElicitations(malformed, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Broken?",
      fields: [], required: [], unconstructable: "malformed-schema",
    }]);
    let card = fieldCard(malformed)!;
    assert.ok(textOf(card).includes("schema could not be read"), "malformed-schema reason");
    assert.deepEqual(card.querySelectorAll("button").map((b) => b.textContent).sort(), ["Cancel", "Decline"], "no accept control");
    assert.equal(malformed.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0, "never auto-cancelled");
    card.querySelectorAll("button").find((b) => b.textContent === "Cancel")!.click();
    assert.deepEqual(
      malformed.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "cancel" }],
    );

    const empty = renderer();
    pushElicitations(empty, [{
      kind: "elicitation", interactionId: "i2", mode: "form", message: "Empty?",
      fields: [], required: [], unconstructable: "no-renderable-fields",
    }]);
    card = fieldCard(empty)!;
    assert.ok(textOf(card).includes("no fields this client can display"), "no-renderable-fields reason");
    assert.deepEqual(card.querySelectorAll("button").map((b) => b.textContent).sort(), ["Cancel", "Decline"], "no accept control");
  });

  it("edge: empty schema renders a one-step card with Send/Decline/Cancel", () => {
    const r = renderer();
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "Proceed?", fields: [], required: [] }]);
    const card = fieldCard(r)!;
    const labels = card.querySelectorAll("button").map((b) => b.textContent);
    assert.deepEqual(labels.sort(), ["Cancel", "Decline", "Send"]);
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "accept" }],
    );
  });

  // --- host re-validation (T-5-10) ---

  it("host re-validates form answers before responding — forged/bypassed client values never reach the agent", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = loadHostPanel((getMock) => ({
      prompt: () =>
        new Promise<PromptResponse>((resolve) => {
          getMock()
            .elicitationCreate({
              mode: "form",
              sessionId: "s1",
              message: "Branch?",
              requestedSchema: {
                type: "object",
                properties: { branch: { type: "string", pattern: "^\\w+$" } },
                required: ["branch"],
              },
            } as never)
            .then((answer) => { answers.push(answer); resolve({ stopReason: "end_turn" }); })
            .catch(() => resolve({ stopReason: "end_turn" }));
        }),
    }));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] }).interactions?.length === 1,
        "pending form card");
      const card = (h.posts.filter((p) => p.t === "interactions").at(-1) as {
        interactions: { interactionId: string }[];
      }).interactions[0]!;
      // forged: violates the pattern
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { branch: "two words" } });
      // CR-02: rejection settles the tracker with cancel and closes the card —
      // the agent request is never stranded, and the card never freezes.
      await waitFor(() => answers.length === 1, "rejection resolves as cancel");
      assert.deepEqual(answers[0], { action: "cancel" });
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] }).interactions?.length === 0,
        "card closed after rejection");
      // a later answer for the settled interaction is a no-op (exactly-once)
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: card.interactionId, action: "accept", content: { branch: "main" } });
      await flushTwice();
      assert.equal(answers.length, 1, "settled interaction never resolves twice");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("host never builds an accept for an unconstructable card — malformed-schema and no-renderable-fields settle cancelled", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = loadHostPanel((getMock) => ({
      prompt: () =>
        new Promise<PromptResponse>((resolve) => {
          const mock = getMock();
          Promise.all([
            mock.elicitationCreate({
              mode: "form",
              sessionId: "s1",
              message: "A",
              requestedSchema: { type: "object", properties: { weird: { type: "mystery" } } },
            } as never),
            mock.elicitationCreate({
              mode: "form",
              sessionId: "s1",
              message: "B",
              requestedSchema: { type: "object", properties: { weird: { type: "mystery" } } },
            } as never),
          ]).then((a) => { answers.push(...a); resolve({ stopReason: "end_turn" }); });
        }),
    }));
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => h.registry.get(chatId)?.chat.pendingInteractions().length === 2, "both cards pending");
      const live = h.registry.get(chatId)!.chat.pendingInteractions().filter(
        (c) => c.kind === "elicitation" && c.mode === "form",
      );
      assert.equal(live.length, 2);
      // The SDK normalizes a non-object schema before the wire, so simulate
      // the malformed-schema state on the live card object (the panel reads
      // the same reference).
      (live[0] as { unconstructable?: string }).unconstructable = "malformed-schema";

      // A forged accept must never become an accept answer.
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: live[0]!.interactionId, action: "accept", content: {} });
      await h.receive({ command: "chat/elicitation-answer", chatId, interactionId: live[1]!.interactionId, action: "accept", content: {} });
      await waitFor(() => answers.length === 2, "both settle");
      assert.deepEqual(answers, [{ action: "cancel" }, { action: "cancel" }], "cancelled exactly, never accepted");
      await flushTwice();
      assert.equal(answers.length, 2, "settled exactly once each");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });
});

// --- Task 3: URL consent card + elicitation/complete + unknown mode ---

function urlCard(r: ReturnType<typeof renderer>): Element | undefined {
  const slot = r.root.find((el) => el.dataset.role === "timeline");
  return slot?.find(el => el.classList.contains("elicitation-card"));
}

function pushUrl(r: ReturnType<typeof renderer>, card: Record<string, unknown>): void {
  r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [] });
}

const URL_CARD = {
  kind: "elicitation",
  interactionId: "i1",
  mode: "url",
  message: "Sign in here",
  url: "https://agent.example.com/auth?token=abc",
  urlHost: "agent.example.com",
  urlOpenable: true,
  elicitationId: "el-1",
};

describe("url card", () => {
  it("renders the full URL monospace break-all with the host emphasized, title = full URL", () => {
    const r = renderer();
    pushUrl(r, URL_CARD);
    const card = urlCard(r)!;
    const text = textOf(card);
    assert.ok(text.includes("Agent wants to open a website"), "heading");
    assert.ok(text.includes("https://agent.example.com/auth?token=abc"), "full URL");
    const urlEl = card.querySelector(".url")!;
    assert.equal(textOf(urlEl), "https://agent.example.com/auth?token=abc", "URL is one text run");
    assert.equal(urlEl.getAttribute("title"), "https://agent.example.com/auth?token=abc", "title carries the full URL");
    const host = urlEl.querySelector(".url-host")!;
    assert.equal(host.textContent, "agent.example.com", "host emphasized (600 + link color class)");
  });

  it("Open in browser posts chat/url-open; accept is NEVER sent from the renderer — the host resolves it", () => {
    const r = renderer();
    pushUrl(r, URL_CARD);
    const card = urlCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/url-open"),
      [{ command: "chat/url-open", chatId: "c", interactionId: "i1" }],
    );
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer" && (m as { action?: string }).action === "accept").length, 0,
      "the card is the consent — no renderer-side accept");
  });

  it("a non-http(s) URL disables Open with an explanation; accept/open never sent", () => {
    const r = renderer();
    pushUrl(r, { ...URL_CARD, url: "file:///etc/passwd", urlHost: undefined, urlOpenable: false });
    const card = urlCard(r)!;
    const open = card.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!;
    assert.ok(open.disabled, "Open disabled");
    assert.ok((open.title ?? "").length > 0, "explanation in title");
    open.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/url-open").length, 0);
  });

  it("D-13: urlWarnings render a visible warning block and never disable Open by themselves", () => {
    const r = renderer();
    pushUrl(r, { ...URL_CARD, urlWarnings: ["non-https", "userinfo"] });
    const card = urlCard(r)!;
    const warning = card.querySelector(".url-warning");
    assert.ok(warning, "warning block is mounted");
    const warningText = textOf(warning!);
    assert.ok(warningText.includes("not HTTPS"), "non-https wording");
    assert.ok(warningText.includes("before the site name"), "userinfo wording");
    const open = card.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!;
    assert.equal(open.disabled, false, "a warning never blocks opening");
    open.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/url-open").length, 1, "Open still posts the intent");
  });

  it("WR-03: an over-cap URL renders its truncated text with Open disabled — never an empty card", () => {
    const r = renderer();
    const long = `https://x.example/${"a".repeat(2048)}`;
    pushUrl(r, {
      ...URL_CARD,
      url: `${long.slice(0, 2048)}…`,
      urlHost: undefined,
      urlOpenable: false,
    });
    const card = urlCard(r)!;
    assert.ok(textOf(card).includes(long.slice(0, 64)), "truncated URL text is visible");
    const open = card.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!;
    assert.equal(open.disabled, true, "over-cap URL is not openable");
  });

  it("opener failure shows the inline 'Couldn't open {host}: {reason}' line; Decline and Cancel remain", () => {
    const r = renderer();
    pushUrl(r, URL_CARD);
    const card = urlCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!.click();
    r.receive({ t: "url-open-result", chatId: "c", interactionId: "i1", ok: false, reason: "no handler" });
    const again = urlCard(r)!;
    const text = textOf(again);
    assert.ok(text.includes("Couldn't open agent.example.com: no handler"), "failure line");
    const openAgain = again.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!;
    assert.equal(openAgain.disabled, false, "failure re-enables Open for a retry without a reload (B6)");
    const decline = again.querySelectorAll("button").find((b) => b.textContent === "Decline")!;
    const cancel = again.querySelectorAll("button").find((b) => b.textContent === "Cancel")!;
    assert.ok(decline && !decline.disabled && cancel && !cancel.disabled, "decline/cancel remain usable");
    openAgain.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/url-open").length, 2, "retry posts again");
    r.receive({ t: "url-open-result", chatId: "c", interactionId: "i1", ok: false, reason: "no handler" });
    assert.equal(urlCard(r)!.querySelectorAll("button").find((b) => b.textContent === "Open in browser")!.disabled, false, "the same failure again re-enables it too");
    urlCard(r)!.querySelectorAll("button").find((b) => b.textContent === "Decline")!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "decline" }],
    );
  });

  it("host e2e: openExternal is called with the parsed http(s) URI; accept resolves only on opener success (D-09)", async () => {
    const opened: string[] = [];
    const answers: CreateElicitationResponse[] = [];
    let openerOk: boolean | Promise<boolean | void> = true;
    const h = loadHostPanel(
      (getMock) => ({
        prompt: () =>
          new Promise<PromptResponse>((resolve) => {
            getMock()
              .elicitationCreate({ mode: "url", sessionId: "s1", message: "Sign in", elicitationId: "el-9", url: "https://agent.example.com/auth" } as never)
              .then((a) => { answers.push(a); resolve({ stopReason: "end_turn" }); })
              .catch(() => resolve({ stopReason: "end_turn" }));
          }),
      }),
      undefined,
      {
        openExternal: async (url: string) => {
          opened.push(url);
          return openerOk;
        },
      },
    );
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] }).interactions?.length === 1, "url card pending");
      const card = (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions: { interactionId: string; url?: string }[] }).interactions[0]!;
      assert.equal(card.url, "https://agent.example.com/auth", "host captured the URL");

      openerOk = false;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await flushTwice();
      assert.deepEqual(opened, ["https://agent.example.com/auth"], "opener ran");
      assert.equal(answers.length, 0, "accept NOT sent on opener failure");
      const fail = h.posts.find((p) => p.t === "url-open-result");
      assert.ok(fail && fail.ok === false, "failure posted back to the card");

      openerOk = true;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await waitFor(() => answers.length === 1, "accept resolves on opener success");
      assert.deepEqual(answers[0], { action: "accept" });
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("host e2e: a non-http(s) URL never reaches openExternal; the card gets the failure result instead", async () => {
    const opened: string[] = [];
    const h = loadHostPanel(
      (getMock) => ({
        prompt: () =>
          new Promise<PromptResponse>((resolve) => {
            getMock()
              .elicitationCreate({ mode: "url", sessionId: "s1", message: "Read this", elicitationId: "el-x", url: "file:///etc/passwd" } as never)
              .then(() => resolve({ stopReason: "end_turn" }))
              .catch(() => resolve({ stopReason: "end_turn" }));
          }),
      }),
      undefined,
      { openExternal: async (url: string) => { opened.push(url); return true; } },
    );
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] }).interactions?.length === 1, "card pending");
      const card = (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions: { interactionId: string; urlOpenable?: boolean }[] }).interactions[0]!;
      assert.equal(card.urlOpenable, false, "host flags the URL unopenable");
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await flushTwice();
      assert.deepEqual(opened, [], "openExternal never called for a non-http(s) URL");
      assert.ok(h.posts.some((p) => p.t === "url-open-result" && p.ok === false), "failure result posted");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });
});

describe("elicitation complete", () => {
  it("settles the 'Interaction finished' line on the frozen URL card; unknown and repeated ids are no-ops", async () => {
    const answers: CreateElicitationResponse[] = [];
    const h = loadHostPanel((getMock) => ({
      prompt: () =>
        new Promise<PromptResponse>((resolve) => {
          getMock()
            .elicitationCreate({ mode: "url", sessionId: "s1", message: "Sign in", elicitationId: "el-42", url: "https://ok.example.com" } as never)
            .then((a) => { answers.push(a); resolve({ stopReason: "end_turn" }); })
            .catch(() => resolve({ stopReason: "end_turn" }));
        }),
    }), undefined, { openExternal: async () => true });
    try {
      const chatId = await startChat(h);
      await h.receive({ command: "chat/send", chatId, text: "go" });
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] }).interactions?.length === 1, "card pending");
      const card = (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions: { interactionId: string }[] }).interactions[0]!;
      await h.receive({ command: "chat/url-open", chatId, interactionId: card.interactionId });
      await waitFor(() => answers.length === 1, "accepted");

      const settledOf = (p: Record<string, unknown>) => p.settledElicitations as { finished?: boolean }[] | undefined;
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { settledElicitations?: unknown[] }).settledElicitations?.length === 1, "frozen url record");
      let last = h.posts.filter((p) => p.t === "interactions").at(-1)!;
      assert.equal(settledOf(last)![0]!.finished, undefined, "not finished yet");

      const tools = h.toolsFor(chatId);
      tools.mock.completeElicitation("el-42");
      await flushTwice();
      await waitFor(() => (h.posts.filter((p) => p.t === "interactions").at(-1) as { settledElicitations?: { finished?: boolean }[] }).settledElicitations?.[0]?.finished === true, "finished flag");
      last = h.posts.filter((p) => p.t === "interactions").at(-1)!;

      // second + unknown ids: no-ops (no state change, nothing throws)
      const pushesBefore = h.posts.filter((p) => p.t === "interactions").length;
      tools.mock.completeElicitation("el-42");
      tools.mock.completeElicitation("el-unknown");
      await flushTwice();
      assert.equal(h.posts.filter((p) => p.t === "interactions").length, pushesBefore, "unknown/completed ids ignored");
    } finally {
      await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    }
  });

  it("D-14: a settled URL accept reads Opened + waiting, and flips to Interaction finished on completion", () => {
    const settled = (extra: Record<string, unknown>) => ({
      kind: "elicitation", interactionId: "s1", mode: "url", message: "Sign in",
      url: "https://agent.example.com/auth", urlHost: "agent.example.com", urlOpenable: true,
      outcome: "accept", afterItemId: null, ...extra,
    });
    const waiting = renderer();
    waiting.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations: [settled({ elicitationId: "el-1" })] });
    const waitingCard = waiting.root.find((el) => el.dataset.interactionId === "s1")!;
    const waitingText = textOf(waitingCard);
    assert.ok(waitingText.includes("Opened"), "opened state");
    assert.ok(waitingText.includes("Waiting for the website to finish"), "waiting line");
    assert.ok(!waitingText.includes("Interaction finished"), "not finished yet");

    const finished = renderer();
    finished.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations: [settled({ elicitationId: "el-1", finished: true })] });
    const finishedText = textOf(finished.root.find((el) => el.dataset.interactionId === "s1")!);
    assert.ok(finishedText.includes("Opened"), "opened stays");
    assert.ok(finishedText.includes("Interaction finished"), "completion flips the copy");
    assert.ok(!finishedText.includes("Waiting for the website to finish"), "waiting line is replaced");

    const noId = renderer();
    noId.receive({ t: "interactions", chatId: "c", interactions: [], settled: [], settledElicitations: [settled({})] });
    const noIdText = textOf(noId.root.find((el) => el.dataset.interactionId === "s1")!);
    assert.ok(noIdText.includes("Opened"), "opened state");
    assert.ok(!noIdText.includes("Waiting for the website to finish"), "no elicitationId means no waiting line");
  });
});

describe("unknown mode", () => {
  it("renders the fallback card with Cancel only and responds 'cancel'", () => {
    const r = renderer();
    r.receive({ t: "interactions", chatId: "c", interactions: [
      { kind: "elicitation", interactionId: "i1", mode: "_custom_flow", message: "Weird ask" },
    ], settled: [] });
    const card = fieldCard(r)!;
    const text = textOf(card);
    assert.ok(text.includes("This agent asked an unsupported question type (_custom_flow)."), "fallback copy");
    const buttons = card.querySelectorAll("button");
    assert.deepEqual(buttons.map((b) => b.textContent), ["Cancel"], "Cancel only");
    buttons[0]!.click();
    assert.deepEqual(
      r.sent.filter((m) => m.command === "chat/elicitation-answer"),
      [{ command: "chat/elicitation-answer", chatId: "c", interactionId: "i1", action: "cancel" }],
    );
  });
});

describe("question markdown body", () => {
  it("pending url and settled elicitation cards mount the host messageHtml as .card-message", () => {
    const urlHtml = "<p>Sign in <em>here</em></p>";
    const r = renderer();
    pushUrl(r, { ...URL_CARD, messageHtml: urlHtml });
    const pendingCard = urlCard(r)!;
    const pendingBodies = pendingCard.querySelectorAll(".card-message");
    assert.equal(pendingBodies.length, 1, "url card has exactly one body node");
    assert.equal(pendingBodies[0]!.innerHTML, urlHtml, "host markup verbatim");
    const children = pendingCard.children;
    assert.ok(
      children.indexOf(pendingBodies[0]!) < children.findIndex((el) => el.classList.contains("url")),
      "body precedes the url line",
    );

    const settledHtml = "<p>Settled <strong>body</strong></p>";
    const r2 = renderer();
    r2.receive({
      t: "interactions", chatId: "c", interactions: [], settled: [],
      settledElicitations: [{
        kind: "elicitation", interactionId: "s1", mode: "form", message: "Settled body",
        messageHtml: settledHtml, outcome: "accept", afterItemId: null,
      }],
    });
    const settledCard = r2.root.find((el) => el.dataset.interactionId === "s1")!;
    const settledBodies = settledCard.querySelectorAll(".card-message");
    assert.equal(settledBodies.length, 1, "settled card has exactly one body node");
    assert.equal(settledBodies[0]!.innerHTML, settledHtml, "host markup verbatim");
  });

  it("falls back to plain text in the same .card-message when messageHtml is absent", () => {
    const r = renderer();
    pushElicitations(r, [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "hi", fields: [], required: [] }]);
    const bodies = fieldCard(r)!.querySelectorAll(".card-message");
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0]!.textContent, "hi");
    assert.equal(bodies[0]!.innerHTML, "", "fallback never carries markup");
    assert.equal(bodies[0]!.children.length, 0, "fallback is a bare text node");
  });

  it("mounts no body node for an empty or whitespace-only question in any card kind", () => {
    const empty = { messageHtml: "", message: "   " };
    const form = renderer();
    pushElicitations(form, [{ kind: "elicitation", interactionId: "i1", mode: "form", ...empty, fields: [], required: [] }]);
    assert.equal(fieldCard(form)!.querySelectorAll(".card-message").length, 0, "form card");

    const url = renderer();
    pushUrl(url, { ...URL_CARD, ...empty });
    assert.equal(urlCard(url)!.querySelectorAll(".card-message").length, 0, "url card");

    const settled = renderer();
    settled.receive({
      t: "interactions", chatId: "c", interactions: [], settled: [],
      settledElicitations: [{
        kind: "elicitation", interactionId: "s1", mode: "form",
        ...empty, outcome: "accept", afterItemId: null,
      }],
    });
    const settledCard = settled.root.find((el) => el.dataset.interactionId === "s1")!;
    assert.equal(settledCard.querySelectorAll(".card-message").length, 0, "settled card");
  });

  it("permission cards stay plain text and never mount a body node", () => {
    const r = renderer();
    pushElicitations(r, [{
      kind: "permission", interactionId: "p1", title: "Use <b>tool</b>", toolKind: "bash",
      rawInput: "ls -la", options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
    }]);
    const card = r.root.find((el) => el.dataset.interactionId === "p1")!;
    assert.equal(card.querySelectorAll(".card-message").length, 0);
    assert.equal(card.querySelector(".card-title")!.textContent, "Agent needs permission");
    assert.equal(card.querySelector(".mono")!.textContent, "Use <b>tool</b>", "title stays literal text");
    assert.equal(card.querySelector(".raw")!.textContent, "ls -la", "raw input stays literal text");
  });
});
