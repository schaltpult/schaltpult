// The mounted interaction-forms
// component. Owns the keyed card lifecycle; pending
// permission cards, the active elicitation (form/url/unknown) and the queue
// depth — with native accessible semantics: fieldset/legend radio and
// checkbox groups, label[for] native fields, stable linked error ids
// (aria-describedby/aria-invalid) and first-invalid focus on rejection.
// Cards are patched in place keyed by interactionId so unrelated host pushes
// never replace focused controls; disposal removes the owned elements.
// Validation is the shared pure module (elicitationForm.ts) — the HOST
// re-validates every answer; outbound answers carry primitives only.

import type { PendingInteractionCard } from "../wire/protocol.js";
import { initialFormValues, validateFormAnswer } from "../presentation/elicitationForm.js";
import { activeElement, h } from "./dom.js";
import type { PartialFormValues } from "../application/partialForms.js";
import { consumeEscape, applyCardMessage, tagScrollableRegions } from "./cardParts.js";
import { createInteractionFormCards, ownValue } from "./interactionFormCards.js";
import { appendRuleOffer } from "./permissionRuleOffer.js";
import { appendPermissionBody } from "./permissionCardParts.js";

type PendingPermissionCard = Extract<PendingInteractionCard, { kind: "permission" }>;
type PendingElicitationCard = Extract<PendingInteractionCard, { kind: "elicitation" }>;



export interface InteractionFormsState {
  permissionPending: PendingPermissionCard[];
  pendingElicitations: PendingElicitationCard[];
  urlOpenFailures: Record<string, string>;
  autoApprove: boolean;
  partialForms?: Record<string, PartialFormValues>;
}

export interface InteractionFormsIntents {
  /** `remember` also saves the rule the card offers. */
  permissionAnswer(interactionId: string, optionId: string, remember?: true): void;
  autoApproveToggle(enabled: boolean): void;
  elicitationAnswer(interactionId: string, action: "accept" | "decline" | "cancel", content?: Record<string, unknown>): void;
  urlOpen(interactionId: string): void;
  openLocation(interactionId: string, index: number): void;
  /** Local focus fallback when a focused control is genuinely removed. */
  focusFallback(): void;
}

/** Host-advertised interaction affordances. Omitted = supported (native). */
export interface InteractionCapabilities {
  autoApprove?: boolean;
  openLocation?: boolean;
  /** Session options (option pickers, favorites, the options panel). */
  sessionOptions?: boolean;
  /** The browser shell reports its per-tab viewport on a
   * trailing scroll idle. Omitted for the native VSIX mount — the native
   * panel keeps reporting only on switch-away. */
  viewportReports?: boolean;
  /** The host-owned shared FIFO and acceptance
   * boundary. Omitted for the native VSIX mount, whose composer, send boundary
   * and queue copy stay byte-identical to the shipped output. */
  sharedQueue?: boolean;
  /** Clipboard bridge for host-composed text. Unlike the flags above, an
   * omitted bridge means this shell cannot copy at all — it is never a
   * native default, and the renderer has no fallback clipboard access. */
  copyText?: (text: string) => Promise<"copied" | "copy-failed">;
  /** Browser rows wait for host copy outcomes; the
   * native VSIX mount omits it and keeps immediate feedback. */
  hostConfirmedCopy?: boolean;
  /** The browser-only inline captured diff viewer. */
  enableDiffViewer?: boolean;
  /** The browser shell names the child card's host-supplied
   * owner designation. Omitted for the native VSIX mount, which keeps its
   * shipped owner literal. */
  childOwnerDesignation?: boolean;
  /** The host opens a native diff editor for `tool/review-diff`, so the
   * refreshed tool row offers a Review diff button. VS Code sets it; the
   * browser (whose inline viewer is the review surface) omits it. */
  hostDiffReview?: boolean;
  /** UI refresh: browser-only presentation additions (icons, tool groups,
   * line diff, code-block chrome). Omitted for the native VSIX mount, whose
   * DOM stays byte-identical. */
  presentation?: "refreshed";
  /** The browser shell owns the sliders View menu toggle and re-parents the
   * shared visibility groups into it; the native mount renders the menu
   * button in the banner. */
  externalViewMenu?: boolean;
  /** Offer a text as a file to save. Omitted in VS Code, where the host writes
   * the file (`chat/save-markdown`). */
  saveText?: (name: string, text: string) => void;
  /** Alt+R searches the earlier messages. VS Code omits it: there Alt with a
   * letter opens a menu of the window. */
  promptSearchKey?: boolean;
  /** Start a new chat, beside `chatId`. VS Code omits it: its host does (`chat/new-chat`). */
  newChat?: (chatId: string) => void;
  /** The host can open the message in an editor tab (VS Code). */
  messageEditor?: boolean;
}

export interface InteractionForms {
  readonly chatId: string;
  /** Take ownership of the #interaction-slot container. */
  mount(slot: HTMLElement): void;
  /** Patch the owned cards to the pushed state (keyed by interactionId). */
  update(state: InteractionFormsState): void;
  dispose(): void;
}

/** Keyed in-place body refresh: the rebuild signature excludes the
 * body, so a same-id push patches the node instead of rebuilding the card —
 * root/input identity, focus and answered state survive. The body is
 * created once at mount; the host body is immutable per interactionId
 * (chatAggregate drops duplicate registrations and never patches a pending
 * card), so the only reachable refresh is the idempotent same-markup write. */
function syncCardMessage(card: HTMLElement, c: PendingElicitationCard): void {
  const existing = card.querySelector(".card-message");
  if (existing === null) return;
  applyCardMessage(existing as HTMLElement, c.messageHtml, c.message);
}

let formsInstanceCounter = 0;

export function createInteractionForms(opts: {
  chatId: string;
  /** When set, the forms serve the restricted child view —
   * answers are child-targeted at the frozen owner and the auto-approve
   * toggle (root-owned policy) is physically omitted. */
  childId?: string;
  /** Host-supplied child designation shown as the card owner
   * when the browser shell advertises it; absent means the native literal. */
  childOwnerLabel?: string;
  intents: InteractionFormsIntents;
  /** Standalone authority accepts a bounded command slice; the
   * renderer must not offer controls whose intents it would refuse. */
  capabilities?: InteractionCapabilities;
  onFormChange?(interactionId: string, values: Record<string, unknown>): void;
  placeQuestion(card: HTMLElement, interactionId: string, afterItemId?: string | null, order?: number): void;
  /** False for a refresh restore — never move focus. */
  focusOnActivation?: boolean;
}): InteractionForms {
  const { chatId, intents } = opts;
  const instanceId = ++formsInstanceCounter;
  const fieldInputId = (interactionId: string, name: string): string => `f-${instanceId}-${interactionId}-${name}`;
  const fieldErrorId = (interactionId: string, name: string): string => `err-${instanceId}-${interactionId}-${name}`;
  const fieldGroupName = (interactionId: string, name: string): string => `${instanceId}:${interactionId}:${name}`;
  const childId = opts.childId;
  const capabilities: InteractionCapabilities = opts.capabilities ?? {};
  // A child card carries its frozen owner label (host-computed via
  // the DTO childId) so the user sees whose request it is.
  let slot: HTMLElement | null = null;
  let state: InteractionFormsState = { permissionPending: [], pendingElicitations: [], urlOpenFailures: {}, autoApprove: false };
  /** Keyed pending permission cards (interactionId → card element + content
   * signature — identical content patches in place, changed content rebuilds). */
  const permissionEls = new Map<string, HTMLElement>();
  const permissionSigs = new Map<string, string>();
  let permissionContainer: HTMLElement | null = null;
  /** Active elicitation card: keyed identity + rebuild signature. */
  let activeEl: HTMLElement | null = null;
  let activeSignature = "";
  /** Form entry state (user input only) keyed by interactionId. */
  const formStates = new Map<string, { values: Record<string, unknown>; review: boolean }>();
  let queueDepthEl: HTMLElement | null = null;
  /** Answered-once local guards keyed by interactionId (freeze is host-owned). */
  const answered = new Set<string>();
  /** The one focus move per child activation. Each child view
   * mount creates a fresh component; live patches never move focus again. */
  let firstChildFocusDone = false;

  const cards = createInteractionFormCards({
    opts,
    intents,
    formStates,
    answered,
    formStateFor,
    formValues,
    validateNow,
    finishAnswer,
    updateActive,
    getUrlOpenFailures: () => state.urlOpenFailures,
    fieldInputId,
    fieldErrorId,
    fieldGroupName,
  });

  function appendOwned(el: HTMLElement): void {
    if (!slot) return;
    const authCard = slot.querySelector(`[data-role="auth-card"]`) as HTMLElement | null | undefined;
    if (authCard != null && authCard.parentElement === slot) slot.insertBefore(el, authCard);
    else slot.appendChild(el);
  }

  function focusInside(el: HTMLElement): boolean {
    const active = activeElement();
    return active !== null && active !== undefined && el.contains(active);
  }

  function removeWithFallback(el: HTMLElement): void {
    const hadFocus = focusInside(el);
    el.remove();
    if (hadFocus) intents.focusFallback(); // only when focus was genuinely inside
  }

  // --- Permission cards -------------------------------------------------------

  function buildPermissionCard(c: PendingPermissionCard): HTMLElement {
    const card = h("div", "permission-card");
    consumeEscape(card);
    card.dataset.interactionId = c.interactionId;
    const refreshed = capabilities.presentation === "refreshed";
    if (refreshed) card.dataset.presentation = "refreshed";
    appendPermissionBody(card, c, {
      head: refreshed ? "refreshed" : "normal",
      openLocation: capabilities.openLocation,
      onOpenLocation: (index) => intents.openLocation(c.interactionId, index),
      choices: {
        kind: "pending",
        interactionId: c.interactionId,
        answered,
        onAnswer: (optionId) => intents.permissionAnswer(c.interactionId, optionId),
      },
      autoApproval: "none",
    });
    const { rule } = c;
    if (rule !== undefined) {
      appendRuleOffer(card, rule, () => {
        if (finishAnswer(c.interactionId)) intents.permissionAnswer(c.interactionId, rule.optionId, true);
      });
    }
    if (childId === undefined) {
      // The card-adjacent toggle reflects the one host-owned chat boolean.
      if (capabilities.autoApprove !== false) {
        const toggleLabel = h("label", "auto-approve");
        const box = h("input") as HTMLInputElement;
        box.setAttribute("type", "checkbox");
        box.checked = state.autoApprove;
        const text = h("span");
        text.textContent = "Auto-approve further requests in this chat";
        toggleLabel.title = "Applies from the next request onward; never persists";
        toggleLabel.append(box, text);
        box.addEventListener("change", () => intents.autoApproveToggle(box.checked));
        card.appendChild(toggleLabel);
        (card as HTMLElement & { __syncAutoApprove?: (v: boolean) => void }).__syncAutoApprove = (v: boolean) => { box.checked = v; };
      }
    } else {
      // The child view's card identifies its frozen owner — read-only
      // label, never a policy control (root-owned).
      const owner = h("div", "meta");
      owner.textContent = opts.childOwnerLabel ?? "Requested by this subagent";
      card.appendChild(owner);
    }
    return card;
  }

  function syncPermissionCards(): void {
    const pending = state.permissionPending;
    if (pending.length > 0 && permissionContainer === null) {
      permissionContainer = h("div");
      permissionContainer.dataset.role = "permission-cards";
      appendOwned(permissionContainer);
    }
    if (permissionContainer !== null && pending.length === 0) {
      removeWithFallback(permissionContainer);
      permissionContainer = null;
    }
    if (permissionContainer === null && pending.length > 0) return;
    for (const c of pending) {
      const sig = JSON.stringify(c);
      let el = permissionEls.get(c.interactionId);
      if (el !== undefined && permissionSigs.get(c.interactionId) !== sig) {
        el.remove(); // changed content for a known id — rebuild (stateless card data)
        el = undefined;
      }
      if (el === undefined) {
        el = buildPermissionCard(c);
        permissionEls.set(c.interactionId, el);
        permissionSigs.set(c.interactionId, sig);
      } else {
        (el as HTMLElement & { __syncAutoApprove?: (v: boolean) => void }).__syncAutoApprove?.(state.autoApprove);
      }
      if (c.afterItemId !== undefined) opts.placeQuestion(el, c.interactionId, c.afterItemId, c.interactionOrder);
      else permissionContainer?.appendChild(el);
    }
    for (const [id, el] of [...permissionEls.entries()]) {
      if (!pending.some((c) => c.interactionId === id)) {
        removeWithFallback(el);
        permissionEls.delete(id);
        permissionSigs.delete(id);
        answered.delete(id);
      }
    }
  }

  // --- Elicitation cards ------------------------------------------------------

  function formStateFor(c: PendingElicitationCard): { values: Record<string, unknown>; review: boolean } {
    let st = formStates.get(c.interactionId);
    if (st === undefined) {
      const values = initialFormValues(c.fields ?? [], state.partialForms?.[c.interactionId]);
      st = { values, review: false };
      formStates.set(c.interactionId, st);
    }
    return st;
  }

  /** The exact values the card sends: the state already holds the defaults. */
  function formValues(c: PendingElicitationCard): Record<string, unknown> {
    const values = formStates.get(c.interactionId)?.values;
    const content: Record<string, unknown> = {};
    for (const f of c.fields ?? []) {
      const v = ownValue(values, f.name);
      if (v !== undefined) content[f.name] = v;
    }
    return content;
  }

  /** Shared pure validation (elicitationForm.ts) over the values that would be
   * sent — display honesty only; the host re-validates. */
  function validateNow(c: PendingElicitationCard): Record<string, string> {
    const result = validateFormAnswer(c.fields ?? [], c.required ?? [], formValues(c));
    return result.ok ? {} : result.errors;
  }

  function finishAnswer(interactionId: string): boolean {
    if (answered.has(interactionId)) return false;
    answered.add(interactionId);
    return true;
  }

  function activeSignatureOf(c: PendingElicitationCard): string {
    const review = c.mode === "form" || c.fields !== undefined
      ? (formStates.get(c.interactionId)?.review ?? false)
      : false;
    const urlFailure = state.urlOpenFailures[c.interactionId] ?? "";
    return `${c.interactionId}|${c.mode}|${c.unconstructable ?? ""}|${review ? "review" : "edit"}|${urlFailure}`;
  }

  function updateActive(force = false): void {
    const active = state.pendingElicitations[0];
    const signature = active === undefined ? "" : activeSignatureOf(active);
    if (activeEl !== null && (active === undefined || signature !== activeSignature || force)) {
      removeWithFallback(activeEl);
      activeEl = null;
      activeSignature = "";
      queueDepthEl?.remove();
      queueDepthEl = null;
    }
    if (active === undefined) {
      if (queueDepthEl !== null) { queueDepthEl.remove(); queueDepthEl = null; }
      return;
    }
    let created = false;
    if (activeEl === null) {
      activeEl = active.unconstructable !== undefined
        ? cards.buildUnconstructableCard(active)
        : active.mode === "url"
        ? cards.buildUrlCard(active)
        : active.mode === "form" || active.fields !== undefined
          ? cards.buildFormCard(active)
          : cards.buildUnknownModeCard(active);
      activeSignature = signature;
      created = true;
    } else if (active.mode === "url") {
      cards.syncUrlFailure(activeEl, active); // in place — opener failure only
    }
    if (!created && activeEl !== null && (active.mode === "url" || active.mode === "form" || active.fields !== undefined)) {
      syncCardMessage(activeEl, active); // body stays live without a card rebuild
    }
    opts.placeQuestion(activeEl, active.interactionId, active.afterItemId, active.interactionOrder);
    tagScrollableRegions(activeEl); // After placement, so layout can be measured
    const more = state.pendingElicitations.length - 1;
    if (more > 0) {
      if (queueDepthEl === null) {
        queueDepthEl = h("div", "queue-depth");
        activeEl?.appendChild(queueDepthEl);
      }
      queueDepthEl.textContent = `${more} more question${more === 1 ? "" : "s"}…`;
    } else if (queueDepthEl !== null) {
      queueDepthEl.remove();
      queueDepthEl = null;
    }
  }

  function forgetGoneElicitations(): void {
    const live = new Set(state.pendingElicitations.map((c) => c.interactionId));
    for (const id of [...formStates.keys()]) {
      if (!live.has(id)) formStates.delete(id);
    }
    for (const id of [...answered.keys()]) {
      if (!live.has(id) && !state.permissionPending.some((c) => c.interactionId === id)) answered.delete(id);
    }
  }

  /** Focus the first form input once, on the activation that
   * first displays a live child form. A modal/launcher/drawer keeps focus, and
   * a user already inside the card keeps their place — but the decision is
   * still spent, so no later patch can move focus. */
  function focusFirstChildFormInput(): void {
    if (childId === undefined || firstChildFocusDone || activeEl === null) return;
    if (opts.focusOnActivation === false) {
      firstChildFocusDone = true;
      return;
    }
    const input = activeEl.querySelector<HTMLElement>(
      "input[data-field-name], select[data-field-name], textarea[data-field-name]",
    );
    if (input == null || (input as HTMLInputElement).disabled) return;
    firstChildFocusDone = true;
    const active = document.activeElement;
    if (active instanceof HTMLElement) {
      if (activeEl.contains(active)) return;
      if (active.closest("#shell-drawer, [data-role='launcher'], [role='dialog']") !== null) return;
    }
    input.focus();
  }

  return {
    chatId,
    mount(target: HTMLElement): void {
      slot = target;
      // Owned nodes are re-created from the last pushed state; a fresh mount
      // keeps entry values (formStates) so a same-chat re-shell never wipes
      // in-progress edits.
      permissionContainer = null;
      permissionEls.clear();
      permissionSigs.clear();
      activeEl = null;
      activeSignature = "";
      queueDepthEl = null;
      this.update(state);
    },
    update(next: InteractionFormsState): void {
      state = next;
      if (slot === null) return;
      syncPermissionCards();
      updateActive();
      forgetGoneElicitations();
      focusFirstChildFormInput();
    },
    dispose(): void {
      permissionEls.clear();
      permissionSigs.clear();
      formStates.clear();
      answered.clear();
      permissionContainer = null;
      activeEl = null;
      activeSignature = "";
      queueDepthEl = null;
      firstChildFocusDone = false;
      slot = null;
    },
  };
}
