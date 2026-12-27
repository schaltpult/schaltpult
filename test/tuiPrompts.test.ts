// The terminal's question panel: form entry state, its review, and the answer
// it hands to the client. Driven through the client's command port without a
// server.

import assert from "node:assert/strict";
import { createChatFeed } from "../src/client/chatFeed.js";
import { validateFormAnswer, type FormValidation } from "../src/presentation/elicitationForm.js";
import { createPrompts } from "../src/tui/prompts.js";
import { createTheme } from "../src/tui/theme.js";
import type { TuiClient } from "../src/tui/client.js";
import type { PromptModel, PromptRow } from "../src/tui/views/promptPanel.js";

type InputRow = Extract<PromptRow, { kind: "input" }>;
type ChoiceRow = Extract<PromptRow, { kind: "choice" }>;

function setup() {
  const feed = createChatFeed();
  const commands: Array<{ command: string; extra?: Record<string, unknown> }> = [];
  const client = {
    feed,
    connection: () => "live",
    command: (command: string, extra?: Record<string, unknown>) => {
      commands.push({ command, ...(extra === undefined ? {} : { extra }) });
      return true;
    },
    stopDecision: () => undefined,
    failed: { first: () => undefined },
    unsent: () => [],
  } as unknown as TuiClient;
  const prompts = createPrompts(client, createTheme({}));
  return { feed, commands, prompts };
}

const FIELDS = [
  { name: "note", label: "Note", control: "text", required: false, defaultValue: "smoke" },
  { name: "count", label: "Count", control: "number", required: false, defaultValue: 2 },
  { name: "flag", label: "Flag", control: "checkbox", required: false, defaultValue: false },
  { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }] },
];

function showForm(s: ReturnType<typeof setup>, partialForms?: Record<string, Record<string, unknown>>, fields: readonly unknown[] = FIELDS): void {
  s.feed.apply({ t: "view", view: "show-chat", chatId: "c", cwd: "/", sessionOptions: { source: "none" } } as never);
  s.feed.apply({
    t: "interactions", chatId: "c", settled: [], autoApprove: false,
    interactions: [{ kind: "elicitation", interactionId: "i1", mode: "form", message: "", fields, required: (fields as { name: string; required: boolean }[]).filter(field => field.required).map(field => field.name) }],
    ...(partialForms === undefined ? {} : { partialForms }),
  } as never);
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
    const verdict: FormValidation = validateFormAnswer(FIELDS as never, [], content);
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
    choice(s.prompts.current()!, "Send").run();
    assert.match(words(), /\[Colour !\]/, "back at the question without an answer");
    s.prompts.current()!.pages!.turn(-1);
    assert.match(words(), /Which colour/, "there is nothing before the first one");
  });
});
