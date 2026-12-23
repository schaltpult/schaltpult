// The elicitation card builders out of createInteractionForms: field groups,
// labeled fields, error application and the form/url/unknown/unconstructable
// cards. State stays owned by createInteractionForms and is read through the
// port (url failures through a getter, never copied).

import type {
  ElicitationFieldView,
  PendingInteractionCard,
  UrlWarning,
} from "../wire/protocol.js";
import { isTwoStepForm } from "../presentation/elicitationForm.js";
import { h } from "./dom.js";
import { appendUrlText, consumeEscape, mountCardMessage } from "./cardParts.js";

type PendingElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;

/** Renderer-owned wording for host-computed warning codes. */
const URL_WARNING_COPY: Record<UrlWarning, string> = {
  "non-https": "This address is not HTTPS.",
  punycode: "This address uses punycode and may disguise its destination.",
  userinfo: "This address contains text before the site name.",
  "ip-literal": "This address points to a numeric IP address.",
};

/** Own-property read: an absent optional field named like an inherited
 * Object.prototype member (toString, valueOf, …) must read as blank. */
export function ownValue(values: Record<string, unknown> | undefined, name: string): unknown {
  return values !== undefined && Object.hasOwn(values, name) ? values[name] : undefined;
}

export type InteractionFormCardsPort = {
  readonly opts: {
    onFormChange?(interactionId: string, values: Record<string, unknown>): void;
  };
  readonly intents: {
    elicitationAnswer(interactionId: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>): void;
    urlOpen(interactionId: string): void;
  };
  /** Shared mutable maps owned by createInteractionForms, passed by reference. */
  readonly formStates: Map<string, { values: Record<string, unknown>; review: boolean }>;
  readonly answered: Set<string>;
  formStateFor(c: PendingElicitationCard): { values: Record<string, unknown>; review: boolean };
  validateNow(fields: ElicitationFieldView[], required: string[]): Record<string, string>;
  finishAnswer(interactionId: string): boolean;
  updateActive(force?: boolean): void;
  getUrlOpenFailures(): Record<string, string>;
  fieldInputId(interactionId: string, name: string): string;
  fieldErrorId(interactionId: string, name: string): string;
  fieldGroupName(interactionId: string, name: string): string;
};

export function createInteractionFormCards(port: InteractionFormCardsPort) {
  const {
    opts, intents, formStates, answered, formStateFor, validateNow, finishAnswer,
    updateActive, getUrlOpenFailures, fieldInputId, fieldErrorId, fieldGroupName,
  } = port;

  type FieldElements = { err: HTMLElement; input: HTMLElement | undefined };

/** Review summary shows labels; the wire value alone can be an opaque index. */
function optionLabelOf(f: ElicitationFieldView, v: unknown): string {
  const hit = f.options?.find((o) => o.value === v);
  return hit !== undefined ? hit.label : String(v);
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
    legend.textContent = f.label;
    fs.appendChild(legend);
    const choices = h("div", "choices");
    const v = ownValue(formStates.get(c.interactionId)?.values, f.name) ?? f.defaultValue;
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
      if (option.description !== undefined) text.title = option.description;
      pick.append(box, text);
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
      const v = ownValue(formStates.get(c.interactionId)?.values, f.name) ?? f.defaultValue;
      box.checked = v === true;
      box.addEventListener("change", () => { const st = formStateFor(c); st.values[f.name] = box.checked; opts.onFormChange?.(c.interactionId, st.values); });
      const text = h("span");
      text.textContent = f.required ? `${f.label} *` : f.label;
      row.append(text, box);
      card.appendChild(row);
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
    const v = ownValue(formStates.get(c.interactionId)?.values, f.name) ?? f.defaultValue;
    if (f.control === "number") {
      input.value = v === undefined ? "" : String(v);
      if (f.minimum !== undefined) input.setAttribute("min", String(f.minimum));
      if (f.maximum !== undefined) input.setAttribute("max", String(f.maximum));
      input.addEventListener("input", () => {
        const st = formStateFor(c);
        if (input.value === "") delete st.values[f.name]; else st.values[f.name] = Number(input.value);
        opts.onFormChange?.(c.interactionId, st.values);
      });
    } else {
      input.value = typeof v === "string" ? v : "";
      if (f.minLength !== undefined) input.setAttribute("minlength", String(f.minLength));
      if (f.maxLength !== undefined) input.setAttribute("maxlength", String(f.maxLength));
      input.addEventListener("input", () => { const st = formStateFor(c); st.values[f.name] = input.value; opts.onFormChange?.(c.interactionId, st.values); });
    }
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

  function buildFormCard(c: PendingElicitationCard): HTMLElement {
    const fields = c.fields ?? [];
    const required = c.required ?? [];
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
      const content: Record<string, unknown> = {};
      for (const f of fields) {
        const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
        if (v !== undefined) content[f.name] = v;
      }
      return Object.keys(content).length > 0 ? content : undefined;
    };
    const focusFirstInvalid = (errors: Record<string, string>): void => {
      for (const f of fields) {
        if (errors[f.name] === undefined) continue;
        fieldElements.get(f.name)?.input?.focus();
        return;
      }
    };

    const unsupported = c.unsupportedRequired ?? [];
    const blocked = unsupported.length > 0;
    const twoStep = isTwoStepForm(fields);
    if (st.review && twoStep && !blocked) {
      // Step 2: the values summary — Confirm sends, Back returns.
      const review = h("div");
      const title = h("div", "card-title");
      title.textContent = "You are sending:";
      review.appendChild(title);
      for (const f of fields) {
        const v = ownValue(formStates.get(c.interactionId)?.values, f.name);
        if (v === undefined) continue;
        const line = h("div", "mono");
        line.textContent = `${f.label}: ${Array.isArray(v) ? v.map((item) => optionLabelOf(f, item)).join(", ") : optionLabelOf(f, v)}`;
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
        updateActive(true);
      });
      actions.append(confirm, back);
    } else {
      for (const f of fields) {
        if (f.control === "select") appendGroupField(card, c, f, false, fieldElements);
        else if (f.control === "multi") appendGroupField(card, c, f, true, fieldElements);
        else appendLabeledField(card, c, f, fieldElements);
      }
      if (blocked) {
        // Supported fields stay visible but inert — the agent asked for
        // properties this client cannot render, so no partial answer is sent.
        card.querySelectorAll<HTMLInputElement>("input").forEach((input) => { input.disabled = true; });
        const notice = h("div", "form-unsupported");
        notice.setAttribute("role", "note");
        notice.textContent =
          `This question needs fields this client cannot display: ${unsupported.join(", ")}. `
          + "Decline or cancel instead.";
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
        const errors = validateNow(fields, required);
        if (Object.keys(errors).length > 0) {
          applyErrors(fieldElements, fields, errors); // in place — edits retained
          focusFirstInvalid(errors);
          return;
        }
        if (twoStep) {
          const fs2 = formStates.get(c.interactionId);
          if (fs2 !== undefined) fs2.review = true;
          updateActive(true);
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
        line.textContent = URL_WARNING_COPY[code] ?? "This address has an unusual form.";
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
    const failure = getUrlOpenFailures()[c.interactionId];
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
