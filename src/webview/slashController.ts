// The mounted slash-command child of the composer.
// Owns the popup/hint DOM, its listeners and view state (open/active/rows/
// hint); standard DOM parentage only. Chat-scoped typed intents keep a
// disposed controller inert.

import { isSlashPrefix, rankMatches, type SlashCommandLite } from "../presentation/slashCommands.js";
import { h } from "./dom.js";
import { isImeComposing } from "./ime.js";
import { createPopupState, stepIndex, type PopupState } from "./keyNav.js";

export interface SlashIntents {
  draft(text: string): void;
  send(text: string): void;
  /** The popup opened — sync the host schaltpult.popupOpen key. */
  popupOpened(): void;
  /** The popup closed — the host key stays on while the options panel is open. */
  popupClosed(): void;
}

export interface SlashController {
  /** True while the popup owns navigation keys. */
  readonly open: boolean;
  /** Current hint placeholder ("/name " completion), or null. */
  placeholderHint(): string | null;
  /** Keydown pre-handler; returns true when the event is consumed. */
  handleKeydown(e: KeyboardEvent): boolean;
  /** Re-evaluate popup/hint from the value the user just typed. */
  refreshFromInput(): void;
  /** The host pushed facts, the user typed nothing: a popup the user closed stays closed. */
  refreshFromPush(): void;
  /** Visible non-popup outcome for an affirmatively empty command list. */
  setEmptyHint(active: boolean): void;
  /** Drop the completion hint placeholder (programmatic clear). */
  clearHint(): void;
  /** Prompt-error draft recovery: close + re-evaluate hint, never a popup. */
  onPromptError(): void;
  close(): void;
  dispose(): void;
}

let nextSlashId = 0;

export function createSlashController(opts: {
  chatId: string;
  getInput(): HTMLTextAreaElement | undefined;
  /** Host-pushed command DTOs; null = not yet known (never claim "no commands"). */
  getCommands(): SlashCommandLite[] | null;
  /** Composer-adjacent container inside [data-role='bottom']; inserts before the resize handle. */
  getAnchor(): { parent: HTMLElement; ref: HTMLElement | null } | null;
  intents: SlashIntents;
  /** Direct-send completion is a send — checked before the
   * controller clears the textarea or the host draft. Absent = allowed. */
  canDirectSend?(): boolean;
  refreshPlaceholder(): void;
}): SlashController {
  const { chatId, getInput, getCommands, getAnchor, intents, refreshPlaceholder } = opts;
  let disposed = false;
  let open = false;
  let active = 0;
  let rows: SlashCommandLite[] = [];
  let hint: string | null = null;
  /** A command was typed before the host sent any; its list opens when they come. */
  let awaitingCommands = false;
  const instanceId = ++nextSlashId;
  let popup: HTMLElement | undefined;
  let emptyHint: HTMLElement | undefined;
  let popupInput: HTMLElement | undefined;
  let popupState: PopupState | undefined;

  function stateFor(el: HTMLElement): PopupState {
    if (popupState === undefined || popupInput !== el) {
      popupInput = el;
      popupState = createPopupState({ input: el, closed: "remove" });
    }
    return popupState;
  }

  const anchor = (): { parent: HTMLElement; ref: HTMLElement | null } | null => {
    const a = getAnchor();
    if (!a || !a.parent) return null;
    return a;
  };

  function renderEmptyHint(active2: boolean): void {
    emptyHint?.remove();
    emptyHint = undefined;
    if (!active2) return;
    const el = getInput();
    if (!el) return;
    const hintEl = h("div", "slash-empty");
    hintEl.dataset.role = "slash-empty-hint";
    emptyHint = hintEl;
    hintEl.setAttribute("aria-live", "polite");
    hintEl.textContent = "This agent has no slash commands — '/' is sent as a regular message";
    const a = anchor();
    if (a) a.parent.insertBefore(hintEl, a.ref);
    else el.after(hintEl);
  }

  function renderPopup(): void {
    popup?.remove();
    const inputEl = getInput();
    if (!inputEl) return;
    const list = h("div");
    list.dataset.role = "slash-popup";
    popup = list;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Slash commands");
    if (rows.length === 0) {
      const empty = h("div", "slash-empty");
      empty.textContent = "No matching commands";
      list.appendChild(empty);
    }
    for (const [i, cmd] of rows.entries()) {
      const row = h("div", i === active ? "slash-opt active" : "slash-opt");
      row.id = `slash-opt-${instanceId}-${i}`;
      row.setAttribute("role", "option");
      const name = h("span", "slash-name");
      name.textContent = `/${cmd.name}`; // agent data, textContent only
      const desc = h("span", "slash-desc");
      desc.textContent = cmd.description;
      desc.title = cmd.description; // full text survives truncation
      row.append(name, desc);
      row.addEventListener("mousedown", (event: Event) => event.preventDefault()); // the message keeps the focus
      row.addEventListener("click", () => { if (!disposed) complete(i); });
      list.appendChild(row);
    }
    const a = anchor();
    if (a) a.parent.insertBefore(list, a.ref);
    else inputEl.after(list);
  }

  function openOrRefresh(): void {
    const el = getInput();
    if (!el) return;
    if (!open) {
      open = true;
      intents.popupOpened();
    }
    const state = stateFor(el);
    state.setOpen(true);
    state.setActive(rows.length > 0 ? `slash-opt-${instanceId}-${active}` : undefined);
    renderPopup();
    if (rows.length > 0) popup?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }

  function close(): void {
    awaitingCommands = false;
    if (!open) return;
    open = false;
    rows = [];
    const el = getInput();
    if (el) stateFor(el).setOpen(false);
    popup?.remove();
    popup = undefined;
    intents.popupClosed();
  }

  /** Filter: input starts with "/" and carries no whitespace yet; case-insensitive substring on name. */
  function refreshFromInput(): void {
    refresh(undefined);
  }

  /** `marked` stays marked wherever it moved to; else the best match is. */
  function refresh(marked: string | undefined): void {
    if (disposed) return;
    const el = getInput() as (HTMLTextAreaElement & { value: string }) | undefined;
    if (!el) return;
    const commands = getCommands() ?? [];
    const slashPrefix = isSlashPrefix(el.value);
    if (!slashPrefix || commands.length === 0) {
      if (el.value.length === 0) hint = null; // hint consumed/cleared
      close();
      awaitingCommands = slashPrefix;
      // Only when the host affirmatively pushed an empty list — an absent list
      // (not yet known) must not claim "no slash commands".
      renderEmptyHint(slashPrefix && (getCommands()?.length ?? -1) === 0);
      refreshPlaceholder();
      return;
    }
    renderEmptyHint(false);
    const query = el.value.slice(1).toLowerCase();
    rows = rankMatches(commands, query);
    active = Math.max(0, rows.findIndex(row => row.name === marked));
    openOrRefresh();
  }

  function refreshFromPush(): void {
    const value = getInput()?.value;
    if (value === undefined) return;
    if (open || awaitingCommands || !isSlashPrefix(value) || (getCommands()?.length ?? 0) === 0) refresh(open ? rows[active]?.name : undefined);
  }

  function setEmptyHint(active2: boolean): void {
    if (disposed) return;
    renderEmptyHint(active2);
  }

  function complete(index: number): void {
    if (disposed) return;
    const cmd = rows[index];
    if (cmd === undefined) {
      close();
      return;
    }
    const el = getInput() as (HTMLTextAreaElement & { value: string }) | undefined;
    if (el) {
      if (cmd.inputHint !== undefined) {
        el.value = `/${cmd.name} `;
        hint = `Command arguments: ${cmd.inputHint}`;
        intents.draft(el.value);
      } else {
        // Input-less command: sent immediately as ordinary prompt text —
        // no new send path.
        if (!(opts.canDirectSend?.() ?? true)) return; // keep the popup and the typed command
        hint = null;
        intents.send(`/${cmd.name}`);
      }
    }
    close();
    refreshPlaceholder();
  }

  function handleKeydown(e: KeyboardEvent): boolean {
    if (disposed || !open) return false;
    if (isImeComposing(e)) return false;
    // The popup owns navigation keys while open; Escape is consumed so
    // schaltpult.cancelCurrentTurn never fires.
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = stepIndex(e.key, active, rows.length, { wrap: true });
      if (next !== undefined) {
        active = next;
        openOrRefresh();
      }
    } else if (e.key === "Enter" && e.shiftKey) {
      return false; // Shift+Enter is a newline; the input event closes the popup
    } else if (e.key === "Tab" || e.key === "Enter") {
      e.preventDefault();
      complete(active);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      refreshPlaceholder();
    }
    return true; // while open, the composer keydown ladder never runs
  }

  function onPromptError(): void {
    if (disposed) return;
    const el = getInput() as (HTMLTextAreaElement & { value: string }) | undefined;
    const slashPrefix = el !== undefined && isSlashPrefix(el.value);
    close();
    renderEmptyHint(slashPrefix && (getCommands()?.length ?? 0) === 0);
    refreshPlaceholder();
  }

  return {
    get open() { return open; },
    placeholderHint: () => hint,
    handleKeydown,
    refreshFromInput,
    refreshFromPush,
    setEmptyHint,
    clearHint: () => { hint = null; },
    onPromptError,
    close,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      close();
      popup?.remove();
      emptyHint?.remove();
      void chatId; // captured chat key — intents below stay chat-scoped until disposal
    },
  };
}
