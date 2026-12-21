// Extracted from ./interactionForms.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-25 Task 1 (U03 + R03/A06 interaction portion): the extracted
// interactionForms component — native radio/checkbox group identity, labeled
// native fields, stable linked errors/aria-invalid, first-invalid focus on
// rejection, keyed in-place card lifecycle and retained invalid edits —
// through the shared fakeDom harness running the compiled production renderer.
// The host remains the validation authority (T-5-10); outbound answers carry
// primitives only.

import assert from "node:assert";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const FORM_FIELDS = [
  { name: "flavor", label: "Flavor", control: "select", required: false, options: [{ value: "mint", label: "mint" }, { value: "vanilla", label: "vanilla" }] },
  { name: "toppings", label: "Toppings", control: "multi", required: false, options: [{ value: "nuts", label: "nuts" }, { value: "berries", label: "berries" }] },
  { name: "note", label: "Note", control: "text", required: true, minLength: 3 },
] as const;

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs",
    sessionOptions: { source: "none" }, ...extra,
  });
}

function formCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "elicitation", interactionId: "i1", mode: "form", message: "Pick",
    fields: [...FORM_FIELDS], required: ["note"], ...overrides,
  };
}

function push(r: ReturnType<typeof renderer>, interactions: Record<string, unknown>[]): void {
  r.receive({ t: "interactions", chatId: "c", interactions, settled: [], autoApprove: false });
}

function inputByName(r: ReturnType<typeof renderer>, field: string): FakeElement {
  const el = r.root.find((e) => e.tag === "input" && e.dataset.fieldName === field);
  assert.ok(el, `input for field ${field} mounted`);
  return el!;
}

describe("U03: interactionForms native accessible semantics (06.2-25)", () => {

  it("keeps the mounted body node across a same-id push and leaves the card usable (body is create-once)", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard({ messageHtml: "<p>Pick</p>" })]);
    const card = r.root.find((e) => e.dataset.interactionId === "i1")!;
    const body = card.querySelector(".card-message");
    assert.ok(body);

    push(r, [formCard({ messageHtml: "", message: "  " })]);
    assert.equal(r.root.find((e) => e.dataset.interactionId === "i1"), card, "card not rebuilt");
    assert.equal(card.querySelector(".card-message"), body, "body node is created once and never removed");

    const input = inputByName(r, "note");
    input.value = "abc";
    input.dispatch("input");
    r.root.find((e) => e.tag === "button" && e.textContent === "Send")!.dispatch("click");
    const sent = r.sent.filter((m) => m.command === "chat/elicitation-answer").at(-1) as { content?: unknown };
    assert.deepEqual(sent.content, { note: "abc" }, "card still answers");
  });
});

// --- PAR-047: widened receipt-time provenance through the shared renderer --

const SETTLED_PERMISSION = {
  interactionId: "interaction-par-047",
  title: "Run tool",
  options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
  chosenOptionId: "allow",
  autoPicked: true,
  outcome: "answered",
} as const;

function settledSource(
  r: ReturnType<typeof renderer>,
  source: string | undefined,
): string | undefined {
  chat(r);
  r.receive({
    t: "interactions",
    chatId: "c",
    interactions: [],
    settled: [{ ...SETTLED_PERMISSION, ...(source !== undefined ? { autoApprovalSource: source } : {}) }],
    autoApprove: false,
  });
  return r.root.querySelector("[data-role=\"timeline\"]")?.querySelector(".auto-approval-source")?.textContent;
}

describe("PAR-047: settled-card provenance through the shared renderer", () => {
  it("maps every widened provenance member to a layer-named label", () => {
    assert.equal(settledSource(renderer(), "setting-global"), "Auto-approval enabled by Settings (global)");
    assert.equal(settledSource(renderer(), "setting-project"), "Auto-approval enabled by Settings (this project)");
    assert.equal(settledSource(renderer(), "chat"), "Auto-approval enabled for this conversation");
  });

  it("renders no source line for an unknown/legacy source value", () => {
    assert.equal(settledSource(renderer(), "setting"), undefined);
    assert.equal(settledSource(renderer(), undefined), undefined);
  });
});
