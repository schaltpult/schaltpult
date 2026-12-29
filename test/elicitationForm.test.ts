// Pure elicitation schema mapping and form-answer validation.
import assert from "node:assert";
import {
  isTwoStepForm,
  parseElicitationSchema,
  validateFormAnswer,
} from "../src/presentation/elicitationForm.js";
import { FORM_FIELDS } from "./support/elicitationFixtures.js";

describe("elicitation form", () => {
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
});
