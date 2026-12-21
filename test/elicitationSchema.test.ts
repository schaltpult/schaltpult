// 43-01 Task 2 (REQ-02, D-06): the explicit schema classification contract —
// malformed / empty / no-renderable / unsupported-required states and the
// prototype-keyed property-name denial. Pure module, direct imports.

import assert from "node:assert";
import {
  parseElicitationSchema,
  validateFormAnswer,
  type ElicitationSchemaParse,
} from "../src/presentation/elicitationForm.js";
import { parseUrlView } from "../src/protocol/elicitationRequest.js";
import { projectPendingInteractions } from "../src/wire/interactionPresenter.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";

function names(parsed: ElicitationSchemaParse): string[] {
  return parsed.fields.map((f) => f.name);
}

describe("parseElicitationSchema classification (D-06)", () => {
  it("classifies malformed schemas as unconstructable with no fields", () => {
    const malformed: unknown[] = [
      "junk",
      42,
      null,
      [],
      { type: "string" },
      { properties: [] },
      { properties: "nope" },
      { required: "name" },
    ];
    for (const raw of malformed) {
      const parsed = parseElicitationSchema(raw);
      assert.deepEqual(names(parsed), [], `no fields for ${JSON.stringify(raw)}`);
      assert.deepEqual(parsed.required, []);
      assert.deepEqual(parsed.unsupportedRequired, []);
      assert.equal(parsed.constructable, false, `unconstructable for ${JSON.stringify(raw)}`);
      assert.equal(parsed.unconstructableReason, "malformed-schema");
    }
  });

  it("treats an empty object schema as constructable with no content", () => {
    for (const raw of [
      {},
      { type: "object" },
      { type: "object", properties: {} },
      { type: "object", properties: {}, required: [] },
      { properties: {} },
    ]) {
      const parsed = parseElicitationSchema(raw);
      assert.deepEqual(names(parsed), [], `no fields for ${JSON.stringify(raw)}`);
      assert.deepEqual(parsed.required, []);
      assert.deepEqual(parsed.unsupportedRequired, []);
      assert.equal(parsed.constructable, true, `constructable for ${JSON.stringify(raw)}`);
      assert.equal(parsed.unconstructableReason, undefined);
    }
  });

  it("reports no-renderable-fields when properties exist but none can become a control", () => {
    const parsed = parseElicitationSchema({
      properties: {
        nested: { type: "object" },
        unknown: { type: "quux" },
        untyped: { title: "no type" },
      },
    });
    assert.deepEqual(names(parsed), []);
    assert.deepEqual(parsed.unsupportedRequired, []);
    assert.equal(parsed.constructable, false);
    assert.equal(parsed.unconstructableReason, "no-renderable-fields");
  });

  it("names unsupported required properties exactly and keeps mapped required semantics", () => {
    const parsed = parseElicitationSchema({
      properties: {
        a: { type: "string" },
        b: { type: "object" },
      },
      required: ["a", "b"],
    });
    assert.deepEqual(names(parsed), ["a"]);
    assert.deepEqual(parsed.required, ["a"]);
    assert.deepEqual(parsed.unsupportedRequired, ["b"]);
    assert.equal(parsed.constructable, true, "supported fields still render read-only");
    assert.equal(parsed.fields[0]!.required, true);
  });

  it("omits unmapped optional properties without blocking accept", () => {
    const parsed = parseElicitationSchema({
      properties: {
        a: { type: "string" },
        b: { type: "object" },
      },
      required: [],
    });
    assert.deepEqual(names(parsed), ["a"]);
    assert.deepEqual(parsed.unsupportedRequired, []);
    assert.equal(parsed.constructable, true);
  });

  it("treats a required name absent from properties as a required gap", () => {
    const parsed = parseElicitationSchema({
      properties: { a: { type: "string" } },
      required: ["a", "ghost"],
    });
    assert.deepEqual(parsed.required, ["a"]);
    assert.deepEqual(parsed.unsupportedRequired, ["ghost"]);
    assert.equal(parsed.constructable, true);
  });

  it("keeps the 64-field cap and reports required names dropped by the cap", () => {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (let i = 0; i < 66; i++) {
      properties[`f${i}`] = { type: "string" };
      required.push(`f${i}`);
    }
    const parsed = parseElicitationSchema({ properties, required });
    assert.equal(parsed.fields.length, 64);
    assert.deepEqual(parsed.unsupportedRequired, ["f64", "f65"]);
    assert.equal(parsed.constructable, true);
  });

  it("denies prototype-keyed property names and never mutates a built answer's prototype", () => {
    // JSON.parse creates own `__proto__` data properties, unlike an object literal.
    const schema = JSON.parse(
      '{"properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"},' +
        '"prototype":{"type":"string"},"ok":{"type":"string"}},' +
        '"required":["__proto__","constructor","prototype","ok"]}',
    ) as unknown;
    const parsed = parseElicitationSchema(schema);
    assert.deepEqual(names(parsed), ["ok"], "denied names never become fields");
    assert.deepEqual(parsed.required, ["ok"]);
    assert.deepEqual(
      parsed.unsupportedRequired,
      ["__proto__", "constructor", "prototype"],
      "denied required names stay visible gaps",
    );

    const verdict = validateFormAnswer(parsed.fields, parsed.required, {
      ok: "fine",
      ["__proto__"]: { polluted: true },
      constructor: { polluted: true },
    });
    assert.equal(verdict.ok, true);
    if (verdict.ok) {
      assert.equal(
        Object.getPrototypeOf(verdict.values),
        Object.prototype,
        "built answer's prototype is untouched",
      );
      assert.deepEqual(Object.keys(verdict.values), ["ok"]);
    }
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted"), false);
  });
});

describe("parseUrlView warning codes (D-13)", () => {
  it("computes URL safety warnings after normalization without changing the gate", () => {
    assert.deepEqual(parseUrlView("http://a.test")?.urlWarnings, ["non-https"]);
    assert.deepEqual(parseUrlView("https://user@evil.test")?.urlWarnings, ["userinfo"]);
    assert.deepEqual(parseUrlView("https://user:secret@evil.test")?.urlWarnings, ["userinfo"]);
    assert.deepEqual(parseUrlView("https://xn--bd1a.test")?.urlWarnings, ["punycode"]);
    assert.deepEqual(parseUrlView("https://192.0.2.1/")?.urlWarnings, ["ip-literal"]);
    assert.deepEqual(parseUrlView("https://ok.test")?.urlWarnings, []);
    assert.deepEqual(parseUrlView("http://xn--bd1a.test")?.urlWarnings, ["non-https", "punycode"]);
  });

  it("keeps the over-cap and malformed fallbacks card-shaped with no warnings", () => {
    const overCap = parseUrlView(`https://x.example/${"a".repeat(2100)}`);
    assert.ok(overCap, "over-cap URLs still produce a card view");
    assert.equal(overCap.urlOpenable, false);
    assert.deepEqual(overCap.urlWarnings, []);

    const malformed = parseUrlView("not a url");
    assert.ok(malformed);
    assert.equal(malformed.urlOpenable, false);
    assert.deepEqual(malformed.urlWarnings, []);

    assert.equal(parseUrlView(""), undefined);
    assert.equal(parseUrlView(42), undefined);
  });
});

describe("pending card DTO projection (D-13/D-06)", () => {
  it("copies the classification facts and the typed request id onto the wire card", () => {
    const formCard: PendingInteraction = {
      kind: "elicitation",
      interactionId: "i-form",
      requestId: "7",
      wireRequestId: 7,
      mode: "form",
      message: "Fill this in",
      fields: [{ name: "a", label: "A", control: "text", required: true }],
      required: ["a"],
      unsupportedRequired: ["b"],
    };
    const urlCard: PendingInteraction = {
      kind: "elicitation",
      interactionId: "i-url",
      requestId: "8",
      wireRequestId: "8",
      mode: "url",
      message: "Open this",
      url: "http://a.test",
      urlHost: "a.test",
      urlOpenable: true,
      urlWarnings: ["non-https"],
    };
    const [form, url] = projectPendingInteractions([formCard, urlCard]);
    assert.equal(form!.kind === "elicitation" && form!.requestId, 7);
    assert.deepEqual(form!.kind === "elicitation" && form!.unsupportedRequired, ["b"]);
    assert.equal(form!.kind === "elicitation" && form!.unconstructable, undefined);
    assert.equal(form!.kind === "elicitation" && form!.fields?.[0]?.name, "a");
    assert.equal(url!.kind === "elicitation" && url!.requestId, "8");
    assert.deepEqual(url!.kind === "elicitation" && url!.urlWarnings, ["non-https"]);
    assert.notEqual(
      url!.kind === "elicitation" && url!.urlWarnings,
      urlCard.kind === "elicitation" ? urlCard.urlWarnings : undefined,
      "the warning array is copied, not aliased to host state",
    );
  });

  it("projects the unconstructable reason when one exists", () => {
    const card: PendingInteraction = {
      kind: "elicitation",
      interactionId: "i-bad",
      requestId: "9",
      mode: "form",
      message: "Cannot build this",
      unsupportedRequired: [],
      unconstructable: "no-renderable-fields",
    };
    const [projected] = projectPendingInteractions([card]);
    assert.equal(
      projected!.kind === "elicitation" && projected!.unconstructable,
      "no-renderable-fields",
    );
  });
});
