// Shared elicitation renderer fixtures: form card lookup and URL card builders.
import type { Element, renderer } from "./fakeDom.js";
import type { parseElicitationSchema } from "../../src/presentation/elicitationForm.js";

type Renderer = ReturnType<typeof renderer>;
export type Field = ReturnType<typeof parseElicitationSchema>["fields"][number];

export function fieldCard(r: Renderer, extra: Record<string, unknown> = {}): Element | undefined {
  void extra;
  const slot = r.root.find((el) => el.dataset.role === "timeline");
  return slot?.find(el => el.classList.contains("elicitation-card"));
}

export function pushElicitations(
  r: Renderer,
  interactions: Record<string, unknown>[],
): void {
  r.receive({ t: "interactions", chatId: "c", interactions, settled: [] });
}

export const FORM_FIELDS: Field[] = [
  { name: "confirm", label: "Confirm", control: "checkbox", required: true, defaultValue: false },
  { name: "level", label: "Level", control: "select", required: false, options: [{ value: "low", label: "low" }, { value: "high", label: "high" }], defaultValue: "low" },
  { name: "count", label: "Count", control: "number", required: false, defaultValue: 3, minimum: 1, maximum: 10 },
  { name: "note", label: "Note", control: "text", required: false },
];

export function urlCard(r: Renderer): Element | undefined {
  const slot = r.root.find((el) => el.dataset.role === "timeline");
  return slot?.find(el => el.classList.contains("elicitation-card"));
}

export function pushUrl(r: Renderer, card: Record<string, unknown>): void {
  r.receive({ t: "interactions", chatId: "c", interactions: [card], settled: [] });
}

export const URL_CARD = {
  kind: "elicitation",
  interactionId: "i1",
  mode: "url",
  message: "Sign in here",
  url: "https://agent.example.com/auth?token=abc",
  urlHost: "agent.example.com",
  urlOpenable: true,
  elicitationId: "el-1",
};
