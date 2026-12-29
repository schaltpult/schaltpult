// Pattern-safety predicates for elicitation form validation (ReDoS guards).
import assert from "node:assert";
import { parseElicitationSchema, validateFormAnswer } from "../src/presentation/elicitationForm.js";
import { fitsPattern, isSafePattern, longestCheckedText } from "../src/presentation/patternSafety.js";

describe("elicitation form", () => {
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
});
