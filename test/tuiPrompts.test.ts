// The terminal's question panel: form entry state, its review, and the answer
// it hands to the client. Driven through the client's command port without a
// server.

import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { createChatFeed } from "../src/client/chatFeed.js";
import { validateFormAnswer, type FormValidation } from "../src/presentation/elicitationForm.js";
import { createPrompts, stopQuestion } from "../src/tui/prompts.js";
import { createTheme } from "../src/tui/theme.js";
import { PromptPanel, type PromptModel, type PromptRow } from "../src/tui/views/promptPanel.js";
import type { ElicitationFieldView } from "../src/wire/protocol.js";
import type { InteractionsFrame } from "./support/frames.js";
import { interactionsFrame, viewFrame } from "./support/frames.js";
import { tuiClientStub } from "./support/tuiStubs.js";

type InputRow = Extract<PromptRow, { kind: "input" }>;
type ChoiceRow = Extract<PromptRow, { kind: "choice" }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function setup() {
  const feed = createChatFeed();
  const commands: Array<{ command: string; extra?: Record<string, unknown> }> = [];
  const client = tuiClientStub({
    feed,
    connection: () => "live",
    command: (command, ...fields) => {
      const extra = fields[0];
      commands.push({ command, ...(isRecord(extra) ? { extra } : {}) });
      return true;
    },
  });
  const prompts = createPrompts(client, createTheme({}));
  return { feed, client, commands, prompts };
}

const FIELDS: ElicitationFieldView[] = [
  { name: "note", label: "Note", control: "text", required: false, defaultValue: "smoke" },
  { name: "count", label: "Count", control: "number", required: false, defaultValue: 2 },
  { name: "flag", label: "Flag", control: "checkbox", required: false, defaultValue: false },
  { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }] },
];

function showForm(s: ReturnType<typeof setup>, partialForms?: InteractionsFrame["partialForms"], fields: readonly ElicitationFieldView[] = FIELDS, message = ""): void {
  s.feed.apply(viewFrame("c", { sessionOptions: { source: "none" } }));
  s.feed.apply(interactionsFrame("c", {
    settled: [], autoApprove: false,
    interactions: [{ kind: "elicitation", interactionId: "i1", mode: "form", message, fields: [...fields], required: fields.filter(field => field.required).map(field => field.name) }],
    ...(partialForms === undefined ? {} : { partialForms }),
  }));
}

const inputRow = (model: PromptModel, id: string): InputRow => {
  const row = model.rows.find((candidate): candidate is InputRow => candidate.kind === "input" && candidate.id === id);
  assert.ok(row, `input row ${id}`);
  return row;
};
const choice = (model: PromptModel, label: string): ChoiceRow => {
  const row = model.rows.find((candidate): candidate is ChoiceRow => candidate.kind === "choice" && candidate.label === label);
  assert.ok(row, `choice ${label}`);
  return row;
};

describe("terminal prompts: elicitation forms", () => {
  it("stores an emptied number as an empty string, keeps it out of the review, and shows it blank after a rebuild", () => {
    const s = setup();
    showForm(s);
    let model = s.prompts.current()!;
    assert.equal(inputRow(model, "count").value, "2");
    inputRow(model, "count").set("");
    const partial = s.commands.at(-1)!;
    assert.equal(partial.command, "chat/partial-form");
    assert.equal((partial.extra?.values as Record<string, unknown>).count, "");

    model = s.prompts.current()!;
    assert.equal(inputRow(model, "count").value, "", "the emptied field stays empty");
    choice(model, "Review").run();
    model = s.prompts.current()!;
    assert.equal(model.title, "You are sending:");
    const review = model.rows.flatMap(row => row.kind === "text" ? [row.text] : []);
    assert.equal(review.some(line => line.startsWith("Count")), false, "the blank number is not listed in the review");
    assert.ok(review.some(line => line.startsWith("Note")), "filled values are listed");
    choice(model, "Confirm").run();
    const answer = s.commands.at(-1)!;
    assert.equal(answer.command, "chat/elicitation-answer");
    const content = answer.extra?.content as Record<string, unknown>;
    assert.equal(content.count, "");
    const verdict: FormValidation = validateFormAnswer(FIELDS, [], content);
    assert.deepEqual(verdict.ok ? verdict.values : verdict, { note: "smoke", flag: false });

    const rebuilt = setup();
    showForm(rebuilt, { i1: { note: "smoke", count: "", flag: false } });
    assert.equal(inputRow(rebuilt.prompts.current()!, "count").value, "", "a rebuilt prompt shows the cleared number");
  });

  it("shows several questions one at a time and goes to the first wrong one", () => {
    const s = setup();
    const options = [{ value: "a", label: "A", description: "The first" }];
    showForm(s, undefined, [
      { name: "question_0", label: "Colour", help: "Which colour do you want?", control: "select", required: true, options },
      { name: "question_0_custom", label: "Other", control: "text", required: false },
      { name: "question_1", label: "Size", help: "Which size do you want?", control: "select", required: false, options },
    ]);
    const words = () => s.prompts.current()!.rows.map(row => row.kind === "text" ? row.text : row.kind === "input" ? row.id : row.label).join("\n");
    assert.match(s.prompts.current()!.title, /question 1 of 2/);
    assert.match(words(), /\[Colour \*\]/);
    assert.match(words(), /Which colour do you want\?/);
    assert.doesNotMatch(words(), /Which size/);
    choice(s.prompts.current()!, "Next question").run();
    assert.match(words(), /Which size do you want\?/);
    assert.doesNotMatch(words(), /Next question/);
    choice(s.prompts.current()!, "Review answers").run();
    assert.match(words(), /\[Colour !\]/, "back at the question without an answer");
    s.prompts.current()!.pages!.turn(-1);
    assert.match(words(), /Which colour/, "there is nothing before the first one");
  });
});

describe("terminal prompts: one question", () => {
  const options = ["This chat", "Last used tab", "Files"].map((label, at) => ({ value: `v${at}`, label, ...(at === 0 ? { description: "The open one" } : {}) }));
  const own: ElicitationFieldView = { name: "answer", label: "answer", control: "text", required: false };
  const one: ElicitationFieldView = { name: "choice", label: "choice", control: "select", required: false, options };
  const many: ElicitationFieldView = { ...one, control: "multi", minItems: 1, maxItems: 3 };
  const MESSAGE = "Which pane\n\nWhich tab should it show?";

  function ask(fields: readonly ElicitationFieldView[], { message = MESSAGE, height = 30 } = {}) {
    const s = setup();
    showForm(s, undefined, fields, message);
    let now = 1000;
    const panel = new PromptPanel({ theme: createTheme({ NO_COLOR: "1" }), model: s.prompts.current, now: () => now, maxHeight: () => height, framed: true });
    panel.focused = true;
    const lines = (width = 80): string[] => panel.render(width).map(stripVTControlCharacters);
    const settle = (): void => { lines(); now += 400; };
    const press = (...keys: string[]): void => { for (const key of keys) { panel.handleInput(key); lines(); } };
    const answer = () => s.commands.find(({ command }) => command === "chat/elicitation-answer")?.extra;
    settle();
    return { ...s, panel, lines, settle, press, answer };
  }
  const ENTER = "\r", DOWN = "\x1b[B";

  it("is a frame with its short name, the choices by number and the own answer last", () => {
    const { lines, panel } = ask([own, one]);
    const shown = lines();
    assert.match(shown[0]!, /^┌ Which pane ─+┐$/);
    const text = shown.join("\n");
    assert.match(text, /❯ 1 {2}This chat[^\n]*\n│ {6}The open one[^\n]*\n│ {3}2 {2}Last used tab[^\n]*\n│ {3}3 {2}Files[^\n]*\n│ {3}4 {2}Type an answer…/);
    assert.doesNotMatch(text, /choice|Send/);
    assert.match(shown.at(-1)!, /^└ 1-4 or Enter: answer {3}d: decline {3}c: cancel {3}Esc: back ─+┘$/);
    for (const width of [20, 43, 44, 60, 120]) assert.ok(panel.render(width).every(line => visibleWidth(line) <= width), String(width));
    assert.ok(lines(43).every(line => line.startsWith("▌ ")), "a bar where a frame is too wide");
    panel.focused = false;
    assert.match(lines().at(-1)!, /^└ Tab: answer {3}decline {3}cancel ─+┘$/, "letters go to the message box");
  });

  it("a number or Enter answers it, but not while it is new", () => {
    const quick = ask([own, one]);
    quick.press("2");
    assert.deepEqual(quick.answer()?.content, { answer: "", choice: "v1" });
    const enter = ask([one]);
    enter.press(DOWN, DOWN, ENTER);
    assert.deepEqual(enter.answer()?.content, { choice: "v2" });
    const s = setup();
    showForm(s, undefined, [one]);
    const panel = new PromptPanel({ theme: createTheme({}), model: s.prompts.current, now: () => 1000, maxHeight: () => 30, framed: true });
    panel.render(80);
    for (const key of ["1", "d", "c", ENTER]) panel.handleInput(key);
    assert.deepEqual(s.commands, []);
  });

  it("takes an own answer in place of a choice, with letters and digits as text", () => {
    const { press, answer, lines, commands } = ask([own, one]);
    press("4", ENTER);
    assert.deepEqual(commands, [], "an empty line is no answer");
    press(..."d 2c");
    assert.match(lines().join("\n"), /❯ 4 {2}\[d 2c/);
    assert.match(lines().at(-1)!, /Enter: answer {3}Up\/Down {3}decline {3}cancel/);
    press(ENTER);
    assert.deepEqual(answer()?.content, { answer: "d 2c", choice: "" });
  });

  it("ticks several choices, counts them and sends them with Enter", () => {
    const { press, answer, lines } = ask([own, many]);
    assert.match(lines().join("\n"), /Choose 1 to 3\./);
    assert.match(lines().join("\n"), /Send none/);
    press("1", "3");
    assert.match(lines().join("\n"), /1 \[x\] This chat[\s\S]*❯ 3 \[x\] Files[\s\S]*Send 2 selected/);
    press("4", ..."more", ENTER);
    assert.match(lines().join("\n"), /❯ 1 \[x\] This chat[\s\S]*4 \[x\] more[\s\S]*Send 3 selected/);
    press(" ");
    assert.equal(answer(), undefined);
    press(ENTER);
    assert.deepEqual(answer()?.content, { answer: "more", choice: ["v2"] });
  });

  it("declines and cancels by letter or click", () => {
    const letter = ask([one]);
    letter.press("d");
    assert.equal(letter.answer()?.action, "decline");
    const click = ask([one]);
    const last = click.lines();
    click.panel.handleMouse({ type: "click", button: "left", x: last.at(-1)!.indexOf("cancel"), y: last.length - 1 } as TuiMouseEvent);
    assert.equal(click.answer()?.action, "cancel");
  });

  it("goes on with each answer to several questions and shows them all before it sends", () => {
    const { press, answer, lines, settle } = ask([{ ...one, name: "a", label: "Pane" }, { ...many, name: "b", label: "Tabs" }, { ...one, name: "c", label: "Width" }], { message: "" });
    press("2");
    assert.match(lines().join("\n"), /Pane ✓ {2}\[Tabs\]/);
    press("1", ENTER);
    assert.match(lines().join("\n"), /\[Width\]/);
    press("\x1b[C", "3");
    assert.match(lines().join("\n"), /You are sending:[\s\S]*Pane: Last used tab[\s\S]*Tabs: This chat[\s\S]*Width: Files/);
    press(ENTER);
    assert.equal(answer(), undefined, "a quick Enter sends nothing");
    settle();
    press(ENTER);
    assert.deepEqual(answer()?.content, { a: "v1", b: ["v0"], c: "v2" });
  });

  it("keeps a Send for a text that is not an own answer, and for a choice the agent needs", () => {
    for (const fields of [[one, { ...own, name: "reason", label: "Why?" }], [{ ...one, required: true }, own]]) {
      const { lines, press, answer } = ask(fields);
      assert.match(lines().join("\n"), /Send/);
      press("1");
      assert.equal(answer(), undefined);
    }
  });

  it("keeps the choices in view under a long question, within its height", () => {
    const { lines } = ask([one, own], { message: Array.from({ length: 40 }, (_, at) => `Line ${at}`).join("\n"), height: 12 });
    assert.equal(lines().length, 12);
    assert.match(lines().join("\n"), /more lines \(PgDn\)[\s\S]*1 {2}This chat[\s\S]*Type an answer/);
  });
});

describe("terminal prompts: form validation", () => {
  it("an optional choice taken back is blank, a required one is missing", () => {
    const field = { name: "tags", label: "Tags", control: "multi" as const, required: false, minItems: 1, options: [{ value: "a", label: "a" }] };
    assert.deepEqual(validateFormAnswer([field], [], { tags: [] }), { ok: true, values: {} });
    assert.deepEqual(validateFormAnswer([field], ["tags"], { tags: [] }), { ok: false, errors: { tags: "Tags is required." } });
  });
});

describe("terminal prompts: stop and close questions", () => {
  it("names the chat once, uses this chat for the displayed one, and falls back to the close reason", () => {
    const s = setup();
    s.feed.apply(viewFrame("c"));
    const shown = stopQuestion(s.client, { chatId: "c", consequences: ["Unsent text is retained."] });
    assert.equal(shown.title, "Stop and close this chat?");
    assert.deepEqual(shown.rows.flatMap(row => row.kind === "choice" ? [row.label] : []), ["Keep open", "Stop and close"]);
    const otherClient = tuiClientStub({ feed: s.feed, cards: () => [{ chatId: "other", title: "Other chat" } as never] });
    const other = stopQuestion(otherClient, { chatId: "other", consequences: [] });
    assert.equal(other.title, "Stop and close Other chat?");

    s.feed.apply({ t: "close/confirm", chatId: "c" });
    const closing = s.prompts.current();
    assert.equal(closing?.title, "Stop and close this chat?");
    assert.equal(closing?.rows[0]?.kind === "text" ? closing.rows[0].text : undefined, "This chat has a running turn or an unsent draft.");
    assert.deepEqual(closing?.rows.flatMap(row => row.kind === "choice" ? [row.label] : []), ["Keep open", "Stop and close"]);
  });
});
