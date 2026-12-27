// The elicitation card builders out of createInteractionForms: field groups,
// labeled fields, error application and the form/url/unknown/unconstructable
// cards. State stays owned by createInteractionForms and is read through the
// port (url failures through a getter, never copied).

import type { PartialFormValue, PartialFormValues } from "../application/partialForms.js";
import type {
  ElicitationFieldView,
  PendingInteractionCard,
} from "../wire/protocol.js";
import type { UrlOpenFailure } from "../client/chatModel.js";
import { reviewLine, unsupportedFieldsText, urlWarningText } from "../presentation/elicitationCopy.js";
import { isTwoStepForm, pageAnswered, questionPages, type QuestionPage } from "../presentation/elicitationForm.js";
import { h } from "./dom.js";
import { appendUrlText, consumeEscape, mountCardMessage } from "./cardParts.js";

type PendingElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;

/** Own-property read: an absent optional field named like an inherited
 * Object.prototype member (toString, valueOf, …) must read as blank. */
export function ownValue(values: Record<string, unknown> | undefined, name: string): unknown {
  return values !== undefined && Object.hasOwn(values, name) ? values[name] : undefined;
}

export type InteractionFormCardsPort = {
  readonly opts: {
    onFormChange?(interactionId: string, values: PartialFormValues): void;
  };
  readonly intents: {
    elicitationAnswer(interactionId: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>): void;
    urlOpen(interactionId: string): void;
  };
  /** Shared mutable maps owned by createInteractionForms, passed by reference. */
  readonly formStates: Map<string, { values: Record<string, PartialFormValue>; review: boolean; page?: number }>;
  readonly answered: Set<string>;
  formStateFor(c: PendingElicitationCard): { values: Record<string, PartialFormValue>; review: boolean; page?: number };
  formValues(c: PendingElicitationCard): Record<string, unknown>;
  validateNow(c: PendingElicitationCard): Record<string, string>;
  finishAnswer(interactionId: string): boolean;
  /** `focus`: what takes the focus in the card drawn again. */
  updateActive(force?: boolean, focus?: string): void;
  getUrlOpenFailures(): Record<string, UrlOpenFailure>;
  fieldInputId(interactionId: string, name: string): string;
  fieldErrorId(interactionId: string, name: string): string;
  fieldGroupName(interactionId: string, name: string): string;
};

export function createInteractionFormCards(port: InteractionFormCardsPort) {
  const {
    opts, intents, formStates, answered, formStateFor, formValues, validateNow, finishAnswer,
    updateActive, getUrlOpenFailures, fieldInputId, fieldErrorId, fieldGroupName,
  } = port;

  type FieldElements = { err: HTMLElement; input: HTMLElement | undefined };

  /** The agent's own words about a field, tied to its control. */
  function appendHelp(parent: HTMLElement, c: PendingElicitationCard, f: ElicitationFieldView, control: HTMLElement): void {
    if (f.help === undefined) return;
    const help = h("div", "field-help");
    help.id = `${fieldErrorId(c.interactionId, f.name)}-help`;
    help.textContent = f.help;
    control.setAttribute("aria-describedby", [control.getAttribute("aria-describedby"), help.id].filter(Boolean).join(" "));
    parent.appendChild(help);
  }

  function appendGroupField(
    card: HTMLElement,
    c: PendingElicitationCard,
    f: ElicitationFieldView,
    multiple: boolean,
    elements: Map<string, FieldElements>,
  ): void {
    const fs = h("fieldset", "field-group");
    const legend = h("legend");
    legend.textContent = f.required ? `${f.label} *` : f.label;
    fs.appendChild(legend);
    appendHelp(fs, c, f, fs);
    const choices = h("div", "choices");
    if (f.options?.some(option => option.description !== undefined) === true) choices.dataset.described = "true";
    const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
    let firstInput: HTMLElement | undefined;
    for (const option of f.options ?? []) {
      const pick = h("label", "choice-row");
      const box = h("input") as HTMLInputElement;
      firstInput ??= box;
      box.setAttribute("type", multiple ? "checkbox" : "radio");
      box.setAttribute("name", fieldGroupName(c.interactionId, f.name));
      box.value = option.value;
      box.setAttribute("aria-label", `${f.label}: ${option.label}`);
      if (f.required) box.setAttribute("aria-required", "true");
      box.dataset.fieldName = f.name;
      if (multiple) box.checked = Array.isArray(v) && v.includes(option.value);
      else box.checked = v === option.value;
      box.addEventListener("change", () => {
        const st = formStateFor(c);
        if (multiple) {
          const list = Array.isArray(st.values[f.name]) ? [...(st.values[f.name] as string[])] : [];
          const at = list.indexOf(option.value);
          if (box.checked && at === -1) list.push(option.value);
          if (!box.checked && at !== -1) list.splice(at, 1);
          st.values[f.name] = list;
        } else if (box.checked) {
          st.values[f.name] = option.value;
        }
        opts.onFormChange?.(c.interactionId, st.values);
      });
      const text = h("span");
      text.textContent = option.label;
      pick.append(box, text);
      if (option.description !== undefined) {
        const about = h("span", "choice-about");
        about.id = `${fieldErrorId(c.interactionId, f.name)}-about-${choices.childElementCount}`;
        about.textContent = option.description;
        box.setAttribute("aria-describedby", about.id);
        pick.append(about);
      }
      choices.appendChild(pick);
    }
    fs.appendChild(choices);
    const shown = f.options?.length ?? 0;
    const total = f.optionsTotal ?? shown;
    if (total > shown) {
      const notice = h("div", "welcome-hint");
      notice.dataset.role = "options-notice";
      notice.setAttribute("role", "note");
      notice.textContent = `Showing the first ${shown} of ${total} options.`;
      fs.appendChild(notice);
    }
    const err = h("div", "field-error");
    err.id = fieldErrorId(c.interactionId, f.name);
    fs.appendChild(err);
    elements.set(f.name, { err, input: firstInput });
    card.appendChild(fs);
  }

  function appendLabeledField(
    card: HTMLElement,
    c: PendingElicitationCard,
    f: ElicitationFieldView,
    elements: Map<string, FieldElements>,
  ): void {
    if (f.control === "checkbox") {
      const row = h("label", "field-row");
      const box = h("input") as HTMLInputElement;
      box.setAttribute("type", "checkbox");
      box.id = fieldInputId(c.interactionId, f.name);
      box.dataset.fieldName = f.name;
      if (f.required) box.setAttribute("aria-required", "true");
      box.setAttribute("aria-describedby", fieldErrorId(c.interactionId, f.name));
      const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
      box.checked = v === true;
      box.addEventListener("change", () => { const st = formStateFor(c); st.values[f.name] = box.checked; opts.onFormChange?.(c.interactionId, st.values); });
      const text = h("span");
      text.textContent = f.required ? `${f.label} *` : f.label;
      row.append(text, box);
      card.appendChild(row);
      appendHelp(card, c, f, box);
      const err = h("div", "field-error");
      err.id = fieldErrorId(c.interactionId, f.name);
      card.appendChild(err);
      elements.set(f.name, { err, input: box });
      return;
    }
    const row = h("label", "field-row");
    row.setAttribute("for", fieldInputId(c.interactionId, f.name));
    const label = h("div", "field-label");
    label.textContent = f.required ? `${f.label} *` : f.label;
    row.appendChild(label);
    const input = h("input") as HTMLInputElement;
    input.setAttribute("type", f.control === "number" ? "number" : "text");
    input.id = fieldInputId(c.interactionId, f.name);
    input.dataset.fieldName = f.name;
    if (f.required) input.setAttribute("aria-required", "true");
    input.setAttribute("aria-describedby", fieldErrorId(c.interactionId, f.name));
    const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
    if (f.control === "number") {
      input.value = v === undefined ? "" : String(v);
      if (f.minimum !== undefined) input.setAttribute("min", String(f.minimum));
      if (f.maximum !== undefined) input.setAttribute("max", String(f.maximum));
      input.addEventListener("input", () => {
        const st = formStateFor(c);
        st.values[f.name] = input.value === "" ? "" : Number(input.value);
        opts.onFormChange?.(c.interactionId, st.values);
      });
    } else {
      input.value = typeof v === "string" ? v : "";
      if (f.minLength !== undefined) input.setAttribute("minlength", String(f.minLength));
      if (f.maxLength !== undefined) input.setAttribute("maxlength", String(f.maxLength));
      input.addEventListener("input", () => { const st = formStateFor(c); st.values[f.name] = input.value; opts.onFormChange?.(c.interactionId, st.values); });
    }
    appendHelp(row, c, f, input);
    row.appendChild(input);
    card.appendChild(row);
    const err = h("div", "field-error");
    err.id = fieldErrorId(c.interactionId, f.name);
    card.appendChild(err);
    elements.set(f.name, { err, input });
  }

  /** Update the stable error elements/aria-invalid in place — never rebuilds
   * the controls, so invalid edits and focus survive. */
  function applyErrors(
    elements: Map<string, FieldElements>,
    fields: ElicitationFieldView[],
    errors: Record<string, string>,
  ): void {
    for (const f of fields) {
      const field = elements.get(f.name);
      if (field === undefined) continue;
      field.err.textContent = errors[f.name] ?? "";
      const input = field.input;
      if (input !== undefined) {
        if (errors[f.name] !== undefined) input.setAttribute("aria-invalid", "true");
        else input.removeAttribute("aria-invalid");
      }
    }
  }

  /** One tab for each question; the card has one answer for all of them. */
  function appendPages(
    card: HTMLElement, c: PendingElicitationCard, pages: readonly QuestionPage[],
    appendField: (parent: HTMLElement, f: ElicitationFieldView) => void,
  ): { mark(errors?: Record<string, string>): void; show(at: number, focus?: boolean): void } {
    const idOf = (at: number, part: string): string => `${fieldErrorId(c.interactionId, pages[at]!.fields[0]!.name)}-${part}`;
    let wrong: Record<string, string> = {};
    const list = h("div", "question-tabs");
    list.setAttribute("role", "tablist");
    list.setAttribute("aria-label", "Questions");
    const tabs = pages.map((_, at) => {
      const tab = h("button", "question-tab");
      tab.setAttribute("type", "button");
      tab.setAttribute("role", "tab");
      tab.id = idOf(at, "tab");
      tab.setAttribute("aria-controls", idOf(at, "page"));
      tab.addEventListener("click", () => show(at));
      list.appendChild(tab);
      return tab;
    });
    list.addEventListener("keydown", event => {
      const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (by === 0) return;
      event.preventDefault();
      show(((formStateFor(c).page ?? 0) + by + pages.length) % pages.length, true);
    });
    card.appendChild(list);
    const panels = pages.map((page, at) => {
      const panel = h("div", "question-page");
      panel.id = idOf(at, "page");
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", idOf(at, "tab"));
      for (const f of page.fields) appendField(panel, f);
      card.appendChild(panel);
      return panel;
    });
    function mark(errors = wrong): void {
      wrong = errors;
      const { values, page: shown = 0 } = formStateFor(c);
      tabs.forEach((tab, at) => {
        const page = pages[at]!;
        const bad = page.fields.some(f => wrong[f.name] !== undefined);
        const done = pageAnswered(page, values);
        tab.textContent = `${page.label}${bad ? " !" : done ? " ✓" : page.fields[0]!.required ? " *" : ""}`;
        tab.setAttribute("aria-label", `${page.label}, ${bad ? "needs a correction" : done ? "answered" : page.fields[0]!.required ? "required, not answered" : "not answered"}`);
        tab.setAttribute("aria-selected", String(at === shown));
        tab.tabIndex = at === shown ? 0 : -1;
        tab.dataset.invalid = String(bad);
        panels[at]!.hidden = at !== shown;
      });
    }
    function show(at: number, focus = false): void {
      formStateFor(c).page = at;
      mark();
      if (focus) tabs[at]!.focus();
    }
    for (const kind of ["input", "change"]) card.addEventListener(kind, () => mark());
    mark();
    return { mark, show };
  }

  function buildFormCard(c: PendingElicitationCard): HTMLElement {
    const fields = c.fields ?? [];
    const fieldElements = new Map<string, FieldElements>();
    const st = formStateFor(c);
    const card = h("div", "elicitation-card");
    consumeEscape(card);
    card.dataset.interactionId = c.interactionId;
    const heading = h("div", "card-title");
    heading.textContent = "Agent asks";
    card.appendChild(heading);
    mountCardMessage(card, c.messageHtml, c.message);

    const actions = h("div", "opts");
    const finish = (): boolean => {
      if (answered.has(c.interactionId)) return false;
      answered.add(c.interactionId);
      actions.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      return true;
    };
    const acceptContent = (): Record<string, unknown> | undefined => {
      const content = formValues(c);
      return Object.keys(content).length > 0 ? content : undefined;
    };
    let paged: ReturnType<typeof appendPages> | undefined;
    const focusFirstInvalid = (errors: Record<string, string>): void => {
      const at = pages?.findIndex(page => page.fields.some(f => errors[f.name] !== undefined)) ?? -1;
      paged?.mark(errors);
      if (at !== -1) paged?.show(at);
      for (const f of fields) {
        if (errors[f.name] === undefined) continue;
        fieldElements.get(f.name)?.input?.focus();
        return;
      }
    };

    const unsupported = c.unsupportedRequired ?? [];
    const blocked = unsupported.length > 0;
    const twoStep = isTwoStepForm(fields);
    const pages = blocked ? undefined : questionPages(fields);
    if (st.review && twoStep && !blocked) {
      // Step 2: the values summary — Confirm sends, Back returns.
      const review = h("div");
      const title = h("div", "card-title");
      title.textContent = "You are sending:";
      review.appendChild(title);
      for (const f of fields) {
        const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
        if (v === undefined || v === "") continue;
        const line = h("div", "mono");
        line.textContent = reviewLine(f, v);
        review.appendChild(line);
      }
      card.appendChild(review);
      const confirm = h("button", "opt opt-allow");
      confirm.textContent = "Confirm";
      confirm.addEventListener("click", () => {
        if (!finish()) return;
        intents.elicitationAnswer(c.interactionId, "accept", acceptContent());
      });
      const back = h("button", "btn-secondary");
      back.textContent = "Back";
      back.addEventListener("click", () => {
        const fs2 = formStates.get(c.interactionId);
        if (fs2 !== undefined) fs2.review = false;
        updateActive(true, "input, textarea");
      });
      actions.append(confirm, back);
    } else {
      const appendField = (parent: HTMLElement, f: ElicitationFieldView): void => {
        if (f.control === "select") appendGroupField(parent, c, f, false, fieldElements);
        else if (f.control === "multi") appendGroupField(parent, c, f, true, fieldElements);
        else appendLabeledField(parent, c, f, fieldElements);
      };
      if (pages === undefined) for (const f of fields) appendField(card, f);
      else paged = appendPages(card, c, pages, appendField);
      if (blocked) {
        // Supported fields stay visible but inert — the agent asked for
        // properties this client cannot render, so no partial answer is sent.
        card.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.disabled = true; });
        const notice = h("div", "form-unsupported");
        notice.setAttribute("role", "note");
        notice.textContent = unsupportedFieldsText(unsupported);
        card.appendChild(notice);
      }
      const send = h("button", "opt opt-allow");
      send.textContent = "Send";
      if (blocked) {
        send.disabled = true;
        send.setAttribute("aria-disabled", "true");
        send.title = "Cannot answer: unsupported required fields";
      }
      send.addEventListener("click", () => {
        if (answered.has(c.interactionId)) return;
        const errors = validateNow(c);
        if (Object.keys(errors).length > 0) {
          applyErrors(fieldElements, fields, errors); // in place — edits retained
          focusFirstInvalid(errors);
          return;
        }
        if (twoStep) {
          const fs2 = formStates.get(c.interactionId);
          if (fs2 !== undefined) fs2.review = true;
          updateActive(true, ".opt-allow");
          return;
        }
        if (!finish()) return;
        intents.elicitationAnswer(c.interactionId, "accept", acceptContent());
      });
      const decline = h("button", "btn-secondary");
      decline.textContent = "Decline";
      decline.addEventListener("click", () => { if (finish()) intents.elicitationAnswer(c.interactionId, "decline"); });
      const cancel = h("button", "btn-secondary");
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => { if (finish()) intents.elicitationAnswer(c.interactionId, "cancel"); });
      actions.append(send, decline, cancel);
    }
    card.appendChild(actions);
    return card;
  }


  function buildUrlCard(c: PendingElicitationCard): HTMLElement {
    const card = h("div", "elicitation-card");
    consumeEscape(card);
    card.dataset.interactionId = c.interactionId;
    const heading = h("div", "card-title");
    heading.textContent = "Agent wants to open a website";
    card.appendChild(heading);
    mountCardMessage(card, c.messageHtml, c.message);
    appendUrlText(card, c.url ?? "", c.urlHost);

    const warnings = c.urlWarnings ?? [];
    if (warnings.length > 0) {
      // A warning is advisory display text; only urlOpenable gates Open.
      const block = h("div", "url-warning");
      block.setAttribute("role", "note");
      for (const code of warnings) {
        const line = h("div");
        line.textContent = urlWarningText(code);
        block.appendChild(line);
      }
      card.appendChild(block);
    }

    const actions = h("div", "opts");
    const finish = (): boolean => {
      if (answered.has(c.interactionId)) return false;
      answered.add(c.interactionId);
      return true;
    };
    const open = h("button", "opt opt-allow");
    open.textContent = "Open in browser";
    if (c.urlOpenable !== true) {
      open.disabled = true;
      open.setAttribute("aria-disabled", "true");
      open.title = "Only http/https links can be opened";
    } else {
      open.addEventListener("click", () => {
        if (answered.has(c.interactionId)) return;
        open.disabled = true; // one opener in flight; a failure result rebuilds and re-enables Open
        intents.urlOpen(c.interactionId);
      });
    }
    const decline = h("button", "btn-secondary");
    decline.textContent = "Decline";
    decline.addEventListener("click", () => { if (finish()) intents.elicitationAnswer(c.interactionId, "decline"); });
    const cancel = h("button", "btn-secondary");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => { if (finish()) intents.elicitationAnswer(c.interactionId, "cancel"); });
    actions.append(open, decline, cancel);
    card.appendChild(actions);
    const failureLine = h("div", "frozen-line url-failure");
    card.appendChild(failureLine);
    syncUrlFailure(card, c);
    return card;
  }

  function syncUrlFailure(card: HTMLElement, c: PendingElicitationCard): void {
    const line = card.querySelector(".url-failure");
    if (line === null) return;
    const failure = getUrlOpenFailures()[c.interactionId]?.reason;
    line.textContent = failure === undefined
      ? ""
      : `Couldn't open ${c.urlHost ?? "link"}: ${failure}`; // accept NOT sent
    (line as HTMLElement).style.display = failure === undefined ? "none" : "";
  }

  function buildUnknownModeCard(c: PendingElicitationCard): HTMLElement {
    const card = h("div", "elicitation-card");
    consumeEscape(card);
    card.dataset.interactionId = c.interactionId;
    const text = h("div");
    text.textContent = `This agent asked an unsupported question type (${c.mode}).`;
    card.appendChild(text);
    const actions = h("div", "opts");
    const cancel = h("button", "btn-secondary");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      if (cancel.disabled || answered.has(c.interactionId)) return;
      answered.add(c.interactionId);
      cancel.disabled = true;
      intents.elicitationAnswer(c.interactionId, "cancel");
    });
    actions.appendChild(cancel);
    card.appendChild(actions);
    return card;
  }

  /** Pitfall 6: a form with no acceptable construction path is never
   * auto-cancelled — it stays pending with an explicit reason and the two
   * refusal actions. */
  function buildUnconstructableCard(c: PendingElicitationCard): HTMLElement {
    const card = h("div", "elicitation-card");
    consumeEscape(card);
    card.dataset.interactionId = c.interactionId;
    const heading = h("div", "card-title");
    heading.textContent = "Agent asks";
    card.appendChild(heading);
    mountCardMessage(card, c.messageHtml, c.message);
    const reason = h("div", "meta form-unconstructable");
    reason.textContent = c.unconstructable === "malformed-schema"
      ? "This question's schema could not be read, so it cannot be answered."
      : "This question has no fields this client can display, so it cannot be answered.";
    card.appendChild(reason);
    const actions = h("div", "opts");
    const decline = h("button", "btn-secondary");
    decline.textContent = "Decline";
    decline.addEventListener("click", () => { if (finishAnswer(c.interactionId)) intents.elicitationAnswer(c.interactionId, "decline"); });
    const cancel = h("button", "btn-secondary");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => { if (finishAnswer(c.interactionId)) intents.elicitationAnswer(c.interactionId, "cancel"); });
    actions.append(decline, cancel);
    card.appendChild(actions);
    return card;
  }


  return {
    buildFormCard,
    buildUrlCard,
    buildUnknownModeCard,
    buildUnconstructableCard,
    syncUrlFailure,
  };
}
