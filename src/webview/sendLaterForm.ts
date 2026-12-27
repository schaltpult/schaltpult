// The time fields of "Send later": for a new message under the message box,
// and for a scheduled row in the queue area.

import { MESSAGE_CAP, tooLongText } from "../client/composerSubmission.js";
import { atDate, atTime, dayOf, inAmount, needsDate, SEND_LATER_COPY as COPY, timeOf, type Moment, type WhenKind } from "../presentation/sendLater.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";

export type WhenFields = { readonly el: HTMLElement; readonly first: HTMLElement; value(): Moment };

function select<T extends string>(label: string, role: string, options: readonly (readonly [T, string])[]): HTMLSelectElement {
  const el = h("select", "send-later-field") as HTMLSelectElement;
  el.setAttribute("aria-label", label);
  el.dataset.role = role;
  for (const [value, text] of options) {
    const option = h("option") as HTMLOptionElement;
    option.value = value;
    option.textContent = text;
    el.append(option);
  }
  return el;
}

/** `at`: the present time of a row that is changed. */
function whenFields(at?: number): WhenFields {
  const el = h("div", "send-later-when");
  const now = Date.now();
  const chooseDate = at !== undefined && needsDate(at, now);
  const kind = select<WhenKind>(COPY.when, "send-later-kind", [
    ["in", COPY.in], ["today", COPY.today], ["tomorrow", COPY.tomorrow],
    ...(chooseDate ? [["on", COPY.on] as const] : []),
  ]);
  const amount = h("input", "send-later-field send-later-amount") as HTMLInputElement;
  amount.type = "number";
  amount.min = "1";
  amount.max = "999";
  amount.value = "30";
  amount.setAttribute("aria-label", COPY.amount);
  amount.dataset.role = "send-later-amount";
  const unit = select<"minutes" | "hours">(COPY.unit, "send-later-unit", [["minutes", COPY.minutes], ["hours", COPY.hours]]);
  const date = h("input", "send-later-field") as HTMLInputElement;
  date.type = "date";
  date.setAttribute("aria-label", COPY.date);
  date.dataset.role = "send-later-date";
  if (at !== undefined) date.value = dayOf(at);
  const time = h("input", "send-later-field") as HTMLInputElement;
  time.type = "time";
  time.setAttribute("aria-label", COPY.time);
  time.dataset.role = "send-later-time";
  time.value = timeOf(at ?? now + 3_600_000);
  kind.value = at === undefined || at <= now ? "in"
    : new Date(at).toDateString() === new Date(now).toDateString() ? "today"
    : chooseDate ? "on" : "tomorrow";
  unit.value = "minutes";
  const sync = (): void => {
    const relative = kind.value === "in";
    const on = kind.value === "on";
    for (const [field, shown] of [[amount, relative], [unit, relative], [date, on], [time, !relative]] as const) {
      if (shown) field.removeAttribute("hidden");
      else field.setAttribute("hidden", "");
    }
  };
  kind.addEventListener("change", sync);
  sync();
  el.append(kind, amount, unit, date, time);
  return {
    el,
    first: kind,
    value: () => {
      if (kind.value === "in") return inAmount(Date.now(), amount.value, unit.value === "hours" ? "hours" : "minutes");
      if (kind.value === "on") return atDate(Date.now(), date.value, time.value);
      return atTime(Date.now(), kind.value === "today" ? "today" : "tomorrow", time.value);
    },
  };
}

export type SendLaterForm = {
  readonly el: HTMLElement;
  focus(): void;
  /** The host has not answered yet: no second submit. */
  setBusy(busy: boolean): void;
};

/** `text`: also edit the message. `submit` answers with a problem to show, or nothing. */
export function createSendLaterForm(options: {
  readonly confirm: string;
  readonly at?: number;
  readonly text?: string;
  submit(change: { at?: number; text?: string }): string | undefined;
  close(): void;
}): SendLaterForm {
  const el = h("form", "send-later-form") as HTMLFormElement;
  el.dataset.role = "send-later-form";
  el.setAttribute("aria-label", COPY.action);
  const when = whenFields(options.at);
  let text: HTMLTextAreaElement | undefined;
  let timeChanged = options.at === undefined;
  when.el.addEventListener("change", () => { timeChanged = true; });
  when.el.addEventListener("input", () => { timeChanged = true; });
  if (options.text !== undefined) {
    text = h("textarea", "send-later-text") as HTMLTextAreaElement;
    text.value = options.text;
    text.rows = 3;
    text.setAttribute("aria-label", COPY.text);
    text.dataset.role = "send-later-text";
    el.append(text);
  }
  const problem = h("p", "send-later-note");
  problem.dataset.role = "send-later-problem";
  problem.setAttribute("role", "alert");
  const note = h("p", "send-later-note");
  note.textContent = COPY.note;
  const button = (label: string, role: string, type: "submit" | "button"): HTMLButtonElement => {
    const made = h("button", "btn-secondary") as HTMLButtonElement;
    made.type = type;
    made.textContent = label;
    made.dataset.role = role;
    return made;
  };
  const confirm = button(options.confirm, "send-later-confirm", "submit");
  const cancel = button(COPY.cancel, "send-later-cancel", "button");
  cancel.addEventListener("click", () => options.close());
  const row = h("div", "send-later-row");
  row.append(when.el, confirm, cancel);
  el.append(row, problem, note);
  el.addEventListener("submit", (event: Event) => {
    event.preventDefault();
    if (confirm.hasAttribute("aria-busy")) return;
    // An untouched time stays: the user only wanted another text.
    const moment = timeChanged ? when.value() : undefined;
    if (moment !== undefined && "problem" in moment) { problem.textContent = moment.problem; return; }
    if (text !== undefined && text.value.trim() === "") { problem.textContent = COPY.empty; return; }
    if (text !== undefined && text.value.length > MESSAGE_CAP) { problem.textContent = tooLongText(text.value.length); return; }
    problem.textContent = options.submit({
      ...(moment !== undefined ? { at: moment.at } : {}),
      ...(text !== undefined && text.value !== options.text ? { text: text.value } : {}),
    }) ?? "";
  });
  el.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Escape" || isImeComposing(event)) return;
    event.preventDefault();
    event.stopPropagation(); // not also "stop the agent"
    options.close();
  });
  return {
    el,
    focus: () => (text ?? when.first).focus(),
    setBusy(busy) {
      // Not `disabled`: that would drop the focus.
      for (const name of ["aria-busy", "aria-disabled"]) {
        if (busy) confirm.setAttribute(name, "true");
        else confirm.removeAttribute(name);
      }
    },
  };
}
