// The overlay control that returns a detached reader to the
// latest message. Self-contained: it renders the viewport state it is given,
// never reads scroll geometry and never scrolls except through env.onJump.
// The cue latch and the accessible-name refresh live here too.

import type { ViewportState } from "./timelineTypes.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";

/** Locked copy (37-UI-SPEC §Copywriting Contract) — constants only, no data. */
const JUMP_TO_LATEST_LABEL = "Jump to latest";
const JUMP_TO_LATEST_NAME = "Jump to latest message";
const NEW_ACTIVITY_CUE = "New activity below";
const JUMP_TO_LATEST_NAME_WITH_CUE = "New activity below — jump to latest message";

interface JumpToLatestEnv {
  onJump(): void;
  focusNewest(): boolean;
}

export interface JumpToLatest {
  readonly root: HTMLElement;
  update(state: ViewportState): void;
  setSuppressed(suppressed: boolean): void;
  dispose(): void;
}

export function createJumpToLatest(env: JumpToLatestEnv): JumpToLatest {
  const root = h("button", "jump-to-latest");
  root.setAttribute("type", "button");
  root.setAttribute("aria-label", JUMP_TO_LATEST_NAME);
  root.title = JUMP_TO_LATEST_LABEL;
  // The root is display:inline-flex, which defeats [hidden] without the
  // explicit re-assertion in styles.ts — same precedent as the pending chip.
  root.setAttribute("hidden", "");

  const cue = h("span", "jump-to-latest-cue");
  cue.textContent = NEW_ACTIVITY_CUE;
  cue.setAttribute("hidden", "");

  const label = h("span", "jump-to-latest-label");
  const iconWrap = h("span", "jump-to-latest-icon");
  iconWrap.setAttribute("aria-hidden", "true");
  iconWrap.append(icon("arrow-down", 16));
  const text = h("span", "jump-to-latest-text");
  text.textContent = JUMP_TO_LATEST_LABEL;
  label.append(iconWrap, text);
  root.append(cue, label);

  let detached = false;
  // The cue latch: owned here, set by below-viewport growth, cleared only by
  // a return within the pin edge while not suppressed (37-UI-SPEC §4).
  let cueLatched = false;
  let suppressed = false;
  let rendered: { visible: boolean; cue: boolean } | null = null;

  const render = (): void => {
    const visible = detached && !suppressed;
    const cueVisible = visible && cueLatched;
    if (rendered !== null && rendered.visible === visible && rendered.cue === cueVisible) return;
    rendered = { visible, cue: cueVisible };
    if (visible) root.removeAttribute("hidden");
    else root.setAttribute("hidden", "");
    if (cueVisible) cue.removeAttribute("hidden");
    else cue.setAttribute("hidden", "");
    root.setAttribute("aria-label", cueVisible ? JUMP_TO_LATEST_NAME_WITH_CUE : JUMP_TO_LATEST_NAME);
  };

  // Provenance flag, not `event.detail`: the shared fake DOM dispatches
  // events without `detail`, and a bare click() must read as keyboard.
  let fromPointer = false;
  const onPointerDown = (event: Event): void => {
    event.preventDefault(); // the button never takes focus on a pointer activation
    fromPointer = true;
  };
  const onKeyDown = (event: Event): void => {
    const key = (event as KeyboardEvent).key;
    if (key === "Enter" || key === " " || key === "Space") fromPointer = false;
  };
  const onClick = (): void => {
    const pointer = fromPointer;
    fromPointer = false;
    // Capture before the emission hides the pill (hiding blurs it in Chromium).
    const focusOnControl = document.activeElement === root;
    env.onJump(); // scroll first: its emission hides the pill
    if (!pointer) {
      env.focusNewest();
      return;
    }
    // Mixed modality: the pill was already keyboard-focused, then clicked.
    // It is about to hide, so never leave focus on it (37-UI-SPEC §5).
    if (focusOnControl) env.focusNewest();
  };

  root.addEventListener("pointerdown", onPointerDown as EventListener);
  root.addEventListener("keydown", onKeyDown as EventListener);
  root.addEventListener("click", onClick);

  render();

  return {
    root,
    update(state: ViewportState): void {
      if (suppressed) return; // a burst under display:none moves nothing
      detached = state.detached;
      if (!state.detached) cueLatched = false;
      else if (state.grewBelow) cueLatched = true;
      render();
    },
    setSuppressed(next: boolean): void {
      suppressed = next;
      render(); // renders the stored state; the caller follows with refreshViewport()
    },
    dispose(): void {
      root.removeEventListener("pointerdown", onPointerDown as EventListener);
      root.removeEventListener("keydown", onKeyDown as EventListener);
      root.removeEventListener("click", onClick);
      root.remove();
    },
  };
}

interface BackToLastSeenEnv {
  /** Go to the remembered place; `focus` moves the reading focus with it. */
  onBack(focus: boolean): void;
}

export interface BackToLastSeenControl {
  readonly root: HTMLElement;
  update(visible: boolean): void;
  setSuppressed(suppressed: boolean): void;
  dispose(): void;
}

/** The quiet text control beside Jump to latest: visible without hover, no live region. */
export function createBackToLastSeenControl(env: BackToLastSeenEnv): BackToLastSeenControl {
  const copy = COMMAND_COPY["transcript.backToLastSeen"];
  const root = h("button", "back-to-last-seen");
  root.setAttribute("type", "button");
  root.setAttribute("aria-label", copy.accessibleName);
  root.title = copy.label;
  root.textContent = copy.label;
  root.setAttribute("hidden", "");

  let visible = false;
  let suppressed = false;
  let rendered = false;
  const render = (): void => {
    const next = visible && !suppressed;
    if (next === rendered) return;
    rendered = next;
    if (next) root.removeAttribute("hidden");
    else root.setAttribute("hidden", "");
  };

  let fromPointer = false;
  const onPointerDown = (event: Event): void => {
    event.preventDefault();
    // Using the link itself is not a read receipt for the chat.
    event.stopPropagation();
    fromPointer = true;
  };
  const onKeyDown = (event: Event): void => {
    const key = (event as KeyboardEvent).key;
    if (key !== "Enter" && key !== " " && key !== "Space") return;
    event.stopPropagation();
    fromPointer = false;
  };
  const onClick = (): void => {
    const pointer = fromPointer;
    fromPointer = false;
    const focusOnControl = document.activeElement === root;
    env.onBack(!pointer || focusOnControl);
  };
  root.addEventListener("pointerdown", onPointerDown as EventListener);
  root.addEventListener("keydown", onKeyDown as EventListener);
  root.addEventListener("click", onClick);
  render();

  return {
    root,
    update(next: boolean): void {
      if (suppressed) return;
      visible = next;
      render();
    },
    setSuppressed(next: boolean): void {
      suppressed = next;
      render();
    },
    dispose(): void {
      root.removeEventListener("pointerdown", onPointerDown as EventListener);
      root.removeEventListener("keydown", onKeyDown as EventListener);
      root.removeEventListener("click", onClick);
      root.remove();
    },
  };
}

export interface TranscriptControls {
  readonly root: HTMLElement;
  update(state: ViewportState): void;
  setSuppressed(suppressed: boolean): void;
  dispose(): void;
}

export interface TranscriptControlsEnv {
  onJump(): void;
  focusNewest(): boolean;
  /** Present on a root transcript: the link sits beside Jump to latest. */
  onBack?(focus: boolean): void;
}

export function createTranscriptControls(env: TranscriptControlsEnv): TranscriptControls {
  const jump = createJumpToLatest({ onJump: env.onJump, focusNewest: env.focusNewest });
  if (env.onBack === undefined) {
    return {
      root: jump.root,
      update(state): void { jump.update(state); },
      setSuppressed(suppressed): void { jump.setSuppressed(suppressed); },
      dispose(): void { jump.dispose(); },
    };
  }
  const back = createBackToLastSeenControl({ onBack: env.onBack });
  const root = h("div", "transcript-controls");
  root.setAttribute("hidden", "");
  root.append(back.root, jump.root);
  let suppressed = false;
  const renderWrapper = (): void => {
    const any = !back.root.hasAttribute("hidden") || !jump.root.hasAttribute("hidden");
    if (any) root.removeAttribute("hidden");
    else root.setAttribute("hidden", "");
  };
  return {
    root,
    update(state): void {
      if (suppressed) return;
      jump.update(state);
      back.update(state.backToLastSeen === true);
      renderWrapper();
    },
    setSuppressed(next): void {
      suppressed = next;
      back.setSuppressed(next);
      jump.setSuppressed(next);
      renderWrapper();
    },
    dispose(): void {
      back.dispose();
      jump.dispose();
      root.remove();
    },
  };
}
