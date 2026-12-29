// Elicitation card rendering through the shared fakeDom harness.
import assert from "node:assert";
import { parseElicitationSchema } from "../src/presentation/elicitationForm.js";
import { renderer, textOf, type Element } from "./support/fakeDom.js";
import {
  FORM_FIELDS,
  URL_CARD,
  fieldCard,
  pushElicitations,
  pushUrl,
  urlCard,
  type Field,
} from "./support/elicitationFixtures.js";

describe("elicitation form", () => {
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
    const fields: Field[] = [
      { name: "name", label: "Name", control: "text", required: true },
      { name: "ok", label: "OK", control: "checkbox", required: false },
    ];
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
    const fields: Field[] = [
      { name: "accept", label: "Accept", control: "checkbox", required: true },
      { name: "notify", label: "Notify", control: "checkbox", required: false },
    ];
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
    const fields: Field[] = [
      { name: "note", label: "Note", control: "text", required: true },
      { name: "tags", label: "Tags", control: "multi", required: false, options: [{ value: "a", label: "a" }, { value: "b", label: "b" }], minItems: 2 },
    ];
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

  it("two-step paged form: Back focuses the first control of the shown page", () => {
    const r = renderer();
    const pagedFields: Field[] = [
      { name: "question_0", label: "First", control: "select", required: false, options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] },
      { name: "question_0_custom", label: "Other", control: "text", required: false },
      { name: "question_1", label: "Second", control: "select", required: false, options: [{ value: "c", label: "C" }, { value: "d", label: "D" }] },
      { name: "question_1_custom", label: "Other", control: "text", required: false },
    ];
    pushElicitations(r, [{
      kind: "elicitation", interactionId: "i1", mode: "form", message: "Two questions?",
      fields: pagedFields, required: [],
    }]);
    let card = fieldCard(r)!;
    const tabs = card.querySelectorAll(".question-tab");
    assert.equal(tabs.length, 2, "one tab per question page");
    tabs[1]!.click();
    const second = card.querySelectorAll("input").find((input) => input.dataset.fieldName === "question_1")!;
    second.checked = true;
    second.dispatch("change");
    card.querySelectorAll("button").find((b) => b.textContent === "Send")!.click();
    card = fieldCard(r)!;
    card.querySelectorAll("button").find((b) => b.textContent === "Back")!.click();
    card = fieldCard(r)!;
    const panels = card.querySelectorAll(".question-page");
    assert.deepEqual(panels.map((panel) => panel.hidden), [true, false], "the second page stays shown");
    const active = r.document.activeElement;
    assert.ok(active, "Back focuses a control");
    assert.equal(active!.dataset.fieldName, "question_1", "focus lands on the shown page's first control");
    assert.equal(panels[1]!.contains(active!), true, "the focused control belongs to the visible page");
  });

  it("D-06: unsupported required fields render the supported fields read-only, name the gap, and disable accept", () => {
    const r = renderer();
    const fields: Field[] = [
      { name: "note", label: "Note", control: "text", required: false },
    ];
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
});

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
});

describe("elicitation complete", () => {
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
