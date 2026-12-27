// 06.2-25 Task 1 (U03 + R03/A06 interaction portion): the extracted
// interactionForms component — native radio/checkbox group identity, labeled
// native fields, stable linked errors/aria-invalid, first-invalid focus on
// rejection, keyed in-place card lifecycle and retained invalid edits —
// through the shared fakeDom harness running the compiled production renderer.
// The host remains the validation authority (T-5-10); outbound answers carry
// primitives only.

import assert from "node:assert";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";

const FORM_FIELDS = [
  { name: "flavor", label: "Flavor", control: "select", required: false, options: [{ value: "mint", label: "mint" }, { value: "vanilla", label: "vanilla" }] },
  { name: "toppings", label: "Toppings", control: "multi", required: false, options: [{ value: "nuts", label: "nuts" }, { value: "berries", label: "berries" }] },
  { name: "note", label: "Note", control: "text", required: true, minLength: 3 },
] as const;

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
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

function fieldset(r: ReturnType<typeof renderer>, label: string): FakeElement {
  const el = r.root.find((e) => e.tag === "fieldset" && e.querySelector("legend")?.textContent === label)
    ?? r.root.find((e) => e.tag === "fieldset" && e.find((c) => c.textContent === label) !== undefined);
  assert.ok(el, `fieldset with legend ${label} mounted`);
  return el!;
}

function inputByName(r: ReturnType<typeof renderer>, field: string): FakeElement {
  const el = r.root.find((e) => e.tag === "input" && e.dataset.fieldName === field);
  assert.ok(el, `input for field ${field} mounted`);
  return el!;
}

describe("U03: interactionForms native accessible semantics (06.2-25)", () => {
  it("renders single-select fields as a native radio group with shared name and default checked state", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard({ fields: [{ name: "flavor", label: "Flavor", control: "select", required: false, options: [{ value: "mint", label: "mint" }, { value: "vanilla", label: "vanilla" }], defaultValue: "vanilla" }] })]);
    const fs = fieldset(r, "Flavor");
    const radios = fs.querySelectorAll("input").filter((e) => e.getAttribute("type") === "radio");
    assert.equal(radios.length, 2, "one radio per option");
    const names = new Set(radios.map((rad) => rad.getAttribute("name")));
    assert.equal(names.size, 1, "radios share one group name");
    assert.ok([...names].some((name) => name?.endsWith(":i1:flavor")), `group name identifies field (got ${[...names]})`);
    const checked = radios.filter((rad) => rad.checked);
    assert.equal(checked.length, 1);
    assert.equal(checked[0].value, "vanilla");
    // group legend names the group; options carry accessible labels
    for (const rad of radios) {
      assert.ok(rad.getAttribute("aria-label")?.startsWith("Flavor"), "radio names its field");
    }
  });

  it("shows option labels (not opaque const values) and answers with the wire value", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard({ fields: [{
      name: "choice",
      label: "Choice",
      control: "select",
      required: false,
      options: [
        { value: "0", label: "Ship it", description: "merge immediately" },
        { value: "1", label: "Review first" },
      ],
    }] })]);
    const fs = fieldset(r, "Choice");
    const rows = fs.querySelectorAll("label");
    assert.deepEqual(rows.map((row) => row.find((c) => c.tag === "span")?.textContent), ["Ship it", "Review first"]);
    assert.ok(textOf(rows[0]).includes("merge immediately"), "the description is visible");
    const radios = fs.querySelectorAll("input");
    assert.deepEqual(radios.map((rad) => rad.value), ["0", "1"], "wire values stay the consts");
    radios[1].checked = true;
    radios[1].dispatch("change");
    r.root.find((e) => e.tag === "button" && e.textContent === "Send")!.dispatch("click");
    const sent = r.sent.filter((m) => m.command === "chat/elicitation-answer").at(-1) as { content?: Record<string, unknown> };
    assert.equal(sent.content?.choice, "1");
  });

  it("labels native text fields via label[for] and marks required fields", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard()]);
    const input = inputByName(r, "note");
    const id = input.id;
    assert.ok(id, "input has a stable id");
    const label = r.root.find((e) => e.tag === "label" && e.getAttribute("for") === id);
    assert.ok(label, `label[for=${String(id)}] present`);
    assert.equal(textOf(label), "Note *");
    assert.equal(input.getAttribute("aria-required"), "true");
  });

  it("links stable error elements with aria-describedby/aria-invalid and focuses the first invalid field on rejection", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard()]);
    const send = r.root.find((e) => e.tag === "button" && e.textContent === "Send");
    assert.ok(send);
    send.dispatch("click");
    const input = inputByName(r, "note");
    const errId = input.getAttribute("aria-describedby")!;
    const err = r.root.find((e) => e.id === errId);
    assert.ok(err, `stable error element #${errId} present after rejection`);
    assert.equal(err.textContent, "Note is required.");
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.ok(input.getAttribute("aria-describedby")?.split(/\s+/).includes(errId),
      "aria-describedby carries the stable error id");
    assert.equal(r.document.activeElement, input, "rejection focuses the first invalid field");
    // nothing sent — the display error is not authority; host never sees an answer
    assert.ok(!r.sent.some((m) => m.command === "chat/elicitation-answer"));
  });

  it("B15: property names with '.', space, quotes or '#' still show errors and aria-invalid without throwing", () => {
    const r = renderer(false);
    chat(r);
    const fields = [
      { name: "user.email", label: "User email", control: "text", required: true, minLength: 5 },
      {
        name: 'a "b"#c',
        label: "Weird",
        control: "select",
        required: true,
        options: [{ value: "x", label: "x" }],
      },
    ];
    push(r, [formCard({ fields, required: ["user.email", 'a "b"#c'] })]);
    const email = inputByName(r, "user.email");
    const weird = inputByName(r, 'a "b"#c');
    email.value = "x";
    email.dispatch("input");
    const send = r.root.find((e) => e.tag === "button" && e.textContent === "Send");
    assert.ok(send);
    send!.dispatch("click");
    assert.equal(email.getAttribute("aria-invalid"), "true", "user.email marked invalid");
    const emailErr = r.root.find((e) => e.id === email.getAttribute("aria-describedby"));
    assert.ok(emailErr, "error element for user.email present");
    assert.equal(emailErr!.textContent, "Enter a valid value.");
    assert.ok(emailErr!.parent?.contains(email), "error stays next to its field");
    assert.equal(weird.getAttribute("aria-invalid"), "true", "weird select marked invalid");
    const weirdErr = r.root.find((e) => e.classList.contains("field-error") && e.textContent === "Weird is required.");
    assert.ok(weirdErr, "error element for weird select present");
    assert.ok(weirdErr!.parent?.contains(weird), "error stays next to its field");
    assert.equal(r.document.activeElement, email, "first invalid field receives focus");
    assert.ok(!r.sent.some((m) => m.command === "chat/elicitation-answer"), "invalid form is never sent");
  });

  it("retains invalid edits and the focused control's DOM identity through unrelated re-pushes", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard()]);
    const input = inputByName(r, "note");
    input.focus();
    input.value = "ab"; // below minLength 3
    input.dispatch("input");
    const send = r.root.find((e) => e.tag === "button" && e.textContent === "Send")!;
    send.dispatch("click");
    assert.equal(r.root.find((e) => e.id === input.getAttribute("aria-describedby"))?.textContent ?? "", "Enter a valid value.");
    // unrelated host push (same interaction set re-announced)
    push(r, [formCard()]);
    const after = r.root.find((e) => e.tag === "input" && e.dataset.fieldName === "note");
    assert.ok(after, "input still mounted after the re-push");
    assert.equal(after, input, "the same input element survives the re-push");
    assert.equal(after.value, "ab", "the invalid edit is retained");
    assert.equal(r.document.activeElement, input, "focus is not stolen");
  });

  it("sends primitive-only outbound answers from native controls", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard({ fields: [
      { name: "flavor", label: "Flavor", control: "select", required: false, options: [{ value: "mint", label: "mint" }, { value: "vanilla", label: "vanilla" }] },
      { name: "toppings", label: "Toppings", control: "multi", required: false, options: [{ value: "nuts", label: "nuts" }, { value: "berries", label: "berries" }] },
      { name: "note", label: "Note", control: "text", required: true },
    ], required: ["note"] })]);
    const radios = r.root.querySelectorAll("input").filter((e) => e.getAttribute("type") === "radio");
    radios.find((rad) => rad.value === "mint")!.checked = true;
    radios.find((rad) => rad.value === "mint")!.dispatch("change");
    const boxes = fieldset(r, "Toppings").querySelectorAll("input");
    boxes[0].checked = true; boxes[0].dispatch("change");
    boxes[1].checked = true; boxes[1].dispatch("change");
    const note = inputByName(r, "note");
    note.value = "hello world"; note.dispatch("input");
    const send = r.root.find((e) => e.tag === "button" && e.textContent === "Send")!;
    send.dispatch("click");
    const msg = r.sent.find((m) => m.command === "chat/elicitation-answer");
    assert.ok(msg, "answer emitted");
    assert.deepEqual((msg as { content: Record<string, unknown> }).content, {
      flavor: "mint",
      toppings: ["nuts", "berries"],
      note: "hello world",
    });
  });

  it("keeps permission cards keyed and emitting exactly-once answers", () => {
    const r = renderer(false);
    chat(r);
    const card = {
      kind: "permission", interactionId: "p1", title: "rm -rf", toolKind: "bash",
      options: [{ optionId: "a", name: "Allow", kind: "allow_once" }, { optionId: "b", name: "Reject", kind: "reject_once" }],
    };
    push(r, [card]);
    const allow = r.root.find((e) => e.tag === "button" && e.textContent === "Allow");
    assert.ok(allow);
    allow.dispatch("click");
    const answers = r.sent.filter((m) => m.command === "chat/permission-answer");
    assert.equal(answers.length, 1);
    assert.deepEqual(answers[0], { command: "chat/permission-answer", chatId: "c", interactionId: "p1", optionId: "a" });
    allow.dispatch("click"); // double click before settle stays exactly-once
    assert.equal(r.sent.filter((m) => m.command === "chat/permission-answer").length, 1);
    // same push again: the card element is patched in place (keyed identity)
    const cardEl = r.root.find((e) => e.dataset.interactionId === "p1");
    push(r, [card]);
    assert.equal(r.root.find((e) => e.dataset.interactionId === "p1"), cardEl, "keyed permission card keeps DOM identity");
  });

  // IN-01: the host body is immutable per interactionId, so a changed body is
  // not a production state; this white-box row drives the refresh write path
  // directly and proves the card/input/answered state survive it.
  it("refreshes a same-id card body in place, keeping card/input identity and the answered state", () => {
    const r = renderer(false);
    chat(r);
    const first = "<p>Pick <strong>one</strong></p>";
    const second = "<p>Pick <em>two</em></p>";
    push(r, [formCard({ messageHtml: first })]);
    const card = r.root.find((e) => e.dataset.interactionId === "i1")!;
    const input = inputByName(r, "note");
    const body = card.querySelector(".card-message")!;
    assert.equal(body.innerHTML, first);
    input.value = "abc";
    input.dispatch("input");
    const send = r.root.find((e) => e.tag === "button" && e.textContent === "Send")!;
    send.dispatch("click"); // valid short form → answered, actions disabled
    assert.equal(send.disabled, true);

    push(r, [formCard({ messageHtml: second })]);
    assert.equal(r.root.find((e) => e.dataset.interactionId === "i1"), card, "card root keeps identity");
    assert.equal(inputByName(r, "note"), input, "field input keeps identity");
    assert.equal(card.querySelector(".card-message"), body, "body node is patched, not replaced");
    assert.equal(body.innerHTML, second, "new host markup lands in place");
    assert.equal(send.disabled, true, "answered state survives the refresh");
  });

  it("disposes its cards when the view leaves the chat", () => {
    const r = renderer(false);
    chat(r);
    push(r, [formCard()]);
    assert.ok(r.root.find((e) => e.dataset.interactionId === "i1"));
    r.receive({ t: "view", view: "welcome", catalog: [] });
    assert.equal(r.root.find((e) => e.dataset.interactionId === "i1"), undefined, "cards removed on disposal");
    r.receive({
      t: "view", view: "show-chat", chatId: "c2", cwd: "/ws", bannerTitle: "demo-agent",
      sessionOptions: { source: "none" },
    });
    // stale card from the previous chat never leaks into the new chat's slot
    assert.equal(r.root.find((e) => e.dataset.interactionId === "i1"), undefined);
  });

  it("removes exactly the dropped card on a state push, keeps sibling identity, and falls back to [data-role='timeline'] only when focus was inside the removed card", () => {
    const permCard = (id: string) => ({
      kind: "permission", interactionId: id, title: `T ${id}`, toolKind: "bash",
      options: [{ optionId: "a", name: "Allow", kind: "allow_once" }],
    });
    // (a) focus inside a SURVIVING card during the removal push — no fallback
    const r = renderer(false);
    chat(r);
    push(r, [permCard("p1"), permCard("p2")]);
    const p1El = r.root.find((e) => e.dataset.interactionId === "p1");
    const p2El = r.root.find((e) => e.dataset.interactionId === "p2");
    assert.ok(p1El && p2El);
    const timeline = r.root.querySelector("[data-role=\"timeline\"]");
    assert.ok(timeline, "[data-role='timeline'] mounted");
    const p2Button = p2El!.find((e) => e.tag === "button") ?? p2El!;
    p2Button.focus();
    assert.equal(r.document.activeElement, p2Button);
    push(r, [permCard("p2")]);
    assert.equal(r.root.find((e) => e.dataset.interactionId === "p1"), undefined, "p1 node removed");
    assert.equal(r.root.find((e) => e.dataset.interactionId === "p2"), p2El, "p2 keeps reference identity");
    assert.equal(r.document.activeElement, p2Button, "focus untouched when it was inside a surviving card");
    // p2 still answers exactly once
    const allow = p2El!.find((e) => e.tag === "button" && e.textContent === "Allow")!;
    allow.dispatch("click");
    assert.equal(r.sent.filter((m) => m.command === "chat/permission-answer" && m.interactionId === "p2").length, 1);

    // (b) focus inside the REMOVED card — the fallback hands focus to \[data-role='timeline'\]
    const r2 = renderer(false);
    chat(r2);
    push(r2, [permCard("p1"), permCard("p2")]);
    const p1El2 = r2.root.find((e) => e.dataset.interactionId === "p1")!;
    const p1Button = p1El2.find((e) => e.tag === "button") ?? p1El2;
    p1Button.focus();
    push(r2, [permCard("p2")]);
    assert.equal(r2.root.find((e) => e.dataset.interactionId === "p1"), undefined);
    assert.equal(r2.document.activeElement, r2.root.querySelector("[data-role=\"composer-input\"]"), "focus fell back to the composer");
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

  it("renders no source line for a prototype-key source value", () => {
    assert.equal(settledSource(renderer(), "constructor"), undefined);
    assert.equal(settledSource(renderer(), "toString"), undefined);
  });
});

describe("J1/J2: the values validated are the values sent, and blanks stay blank", () => {
  const numberField = { name: "count", label: "Count", control: "number", required: true, defaultValue: 5 };
  const optionalNumber = { ...numberField, required: false };
  const textField = { name: "note", label: "Note", control: "text", required: false };
  const cardOf = (fields: unknown[], required: string[], partialForms?: Record<string, Record<string, unknown>>) => ({
    t: "interactions", chatId: "c",
    interactions: [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "Pick", fields, required }],
    settled: [], autoApprove: false,
    ...(partialForms === undefined ? {} : { partialForms }),
  });
  const inputNamed = (r: ReturnType<typeof renderer>, name: string): FakeElement => {
    const el = r.root.find((e) => e.tag === "input" && e.dataset.fieldName === name);
    assert.ok(el, `input ${name} mounted`);
    return el!;
  };
  const sendButton = (r: ReturnType<typeof renderer>): FakeElement => {
    const el = r.root.find((e) => e.tag === "button" && (e.textContent === "Send" || e.textContent === "Confirm"));
    assert.ok(el, "send button mounted");
    return el!;
  };

  it("refuses a cleared required number locally instead of sending an empty value", () => {
    const r = renderer(false);
    chat(r);
    r.receive(cardOf([numberField, textField], ["count"]));
    const input = inputNamed(r, "count");
    assert.equal(input.value, "5", "the default is shown from the form state");
    input.value = "";
    input.dispatch("input");
    sendButton(r).dispatch("click");
    assert.equal(r.sent.filter((m) => m.command === "chat/elicitation-answer").length, 0);
    const err = r.root.find((e) => e.id === input.getAttribute("aria-describedby"));
    assert.equal(err?.textContent, "Count is required.");
  });

  it("still sends an untouched default", () => {
    const r = renderer(false);
    chat(r);
    r.receive(cardOf([numberField, textField], ["count"]));
    sendButton(r).dispatch("click");
    const answer = r.sent.find((m) => m.command === "chat/elicitation-answer") as { content?: Record<string, unknown> };
    assert.ok(answer);
    assert.equal(answer.content?.count, 5);
  });

  it("stores an emptied number as an empty string and keeps it empty when the card is drawn from partial form values", () => {
    const r = renderer(false);
    chat(r);
    r.receive(cardOf([optionalNumber, textField], []));
    const input = inputNamed(r, "count");
    input.value = "";
    input.dispatch("input");
    const values = (r.sent.find((m) => m.command === "chat/partial-form") as { values?: Record<string, unknown> })?.values;
    assert.equal(Object.hasOwn(values ?? {}, "count"), true, "the key is kept");
    assert.equal(values?.count, "");

    r.receive({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "demo-agent", sessionOptions: { source: "none" } });
    chat(r);
    r.receive(cardOf([optionalNumber, textField], [], { i1: { count: "" } }));
    assert.equal(inputNamed(r, "count").value, "", "a rebuilt card shows the emptied field empty, not the default");
  });

  it("omits a blank number from the two-step review and sends values from the same form state", () => {
    const r = renderer(false);
    chat(r);
    const fields = [
      optionalNumber,
      textField,
      { name: "flag", label: "Flag", control: "checkbox", required: false, defaultValue: false },
      { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }], defaultValue: "low" },
    ];
    r.receive(cardOf(fields, []));
    const input = inputNamed(r, "count");
    input.value = "";
    input.dispatch("input");
    sendButton(r).dispatch("click");
    const review = r.root.find((e) => e.classList.contains("elicitation-card"));
    assert.ok(review, "the two-step review card is shown");
    assert.ok(textOf(review!).includes("You are sending:"));
    assert.equal(textOf(review!).includes("Count"), false, "the blank number is not listed");
    assert.equal(textOf(review!).includes("Level: low"), true, "other values are listed");
    sendButton(r).dispatch("click");
    const answer = r.sent.find((m) => m.command === "chat/elicitation-answer") as { content?: Record<string, unknown> };
    assert.equal(answer.content?.count, "");
    assert.equal(answer.content?.level, "low");
  });
});

