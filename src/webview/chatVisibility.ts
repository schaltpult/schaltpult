// Per-{chatId, scope} view-only visibility state —
// the reasoning and tool-call display modes backing the banner toggles.
// View-only by design, same seam as ViewPreferences: the store itself
// persists nothing and posts nothing. A scope nobody cycled starts from the
// host-supplied defaults (the user's last cycle, else the display setting,
// else auto), so a webview recreation starts from them too.

import { isVisibilityMode, nextMode, type VisibilityMode } from "../wire/visibilityMode.js";

export interface VisibilityKey {
  chatId: string;
  /** Transcript scope — "root" or a childId; modes are per-chat AND
   * per-transcript, so root and child toggles never bleed across. */
  scope: string;
}

export interface VisibilityState {
  reasoningMode: VisibilityMode;
  toolMode: VisibilityMode;
}

/** The read side of the visibility store, shared by the timeline and tool rows. */
export interface VisibilityReader {
  reasoningMode(k: VisibilityKey): VisibilityMode;
  /** The tool-call display mode — the same seam, the same scope. */
  toolMode(k: VisibilityKey): VisibilityMode;
  subscribe?(k: VisibilityKey, listener: (state: VisibilityState) => void): () => void;
}

const DEFAULT_STATE: VisibilityState = { reasoningMode: "auto", toolMode: "auto" };

/** Untrusted host input; an absent or malformed field resolves to `auto`. */
interface VisibilityDefaults { reasoningMode?: unknown; toolMode?: unknown; }

function validatedMode(value: unknown): VisibilityMode {
  return isVisibilityMode(value) ? value : "auto";
}

export class ChatVisibility {
  private defaults: VisibilityState = { ...DEFAULT_STATE };
  private states = new Map<string, VisibilityState>();
  /** Scopes the user cycled: they keep their modes when the defaults move,
   * even if the cycle happened to land on the current defaults. */
  private touched = new Set<string>();
  /** Key → change listeners; the timeline subscribes to re-resolve rows. */
  private listeners = new Map<string, ((state: VisibilityState) => void)[]>();

  private key(k: VisibilityKey): string {
    return `${k.chatId}\u0000${k.scope}`;
  }

  private state(k: VisibilityKey): VisibilityState {
    const key = this.key(k);
    let s = this.states.get(key);
    if (s === undefined) {
      s = { ...this.defaults };
      this.states.set(key, s);
    }
    return s;
  }

  reasoningMode(k: VisibilityKey): VisibilityMode {
    return this.state(k).reasoningMode;
  }

  toolMode(k: VisibilityKey): VisibilityMode {
    return this.state(k).toolMode;
  }

  cycleReasoningMode(k: VisibilityKey): void {
    this.cycle(k, "reasoningMode");
  }

  cycleToolMode(k: VisibilityKey): void {
    this.cycle(k, "toolMode");
  }

  /** Direct radio selection. Returns whether the mode changed (no notify or
   * report for selecting the already-current mode). */
  setReasoningMode(k: VisibilityKey, mode: VisibilityMode): boolean {
    return this.set(k, "reasoningMode", mode);
  }

  setToolMode(k: VisibilityKey, mode: VisibilityMode): boolean {
    return this.set(k, "toolMode", mode);
  }

  private set(k: VisibilityKey, field: keyof VisibilityState, mode: VisibilityMode): boolean {
    const s = this.state(k);
    if (s[field] === mode) return false;
    s[field] = mode;
    this.touched.add(this.key(k));
    this.notify(k);
    return true;
  }

  private cycle(k: VisibilityKey, field: keyof VisibilityState): void {
    const s = this.state(k);
    s[field] = nextMode(s[field]);
    this.touched.add(this.key(k));
    this.notify(k);
  }

  /** Adopt the host-resolved defaults. A stored state follows while nobody cycled it;
   * a cycled scope keeps its own modes.
   * Fresh keys start from the new defaults. Returns whether any state moved. */
  setDefaults(defaults: VisibilityDefaults): boolean {
    const next = { reasoningMode: validatedMode(defaults?.reasoningMode), toolMode: validatedMode(defaults?.toolMode) };
    const previous = this.defaults;
    // Identical defaults are a no-op: no state moves, nobody is notified.
    if (next.reasoningMode === previous.reasoningMode && next.toolMode === previous.toolMode) return false;
    let moved = false;
    for (const [key, s] of this.states) {
      if (this.touched.has(key)) continue;
      s.reasoningMode = next.reasoningMode;
      s.toolMode = next.toolMode;
      moved = true;
      this.deliver(key, s);
    }
    this.defaults = next;
    return moved;
  }

  /** Change seam: the listener receives the new state registered at subscribe
   * time; returns the unsubscribe function. Never carries other keys' changes. */
  subscribe(k: VisibilityKey, listener: (state: VisibilityState) => void): () => void {
    const key = this.key(k);
    const list = this.listeners.get(key) ?? [];
    list.push(listener);
    this.listeners.set(key, list);
    return () => {
      const cur = this.listeners.get(key);
      if (cur === undefined) return;
      const i = cur.indexOf(listener);
      if (i >= 0) cur.splice(i, 1);
      if (cur.length === 0) this.listeners.delete(key);
    };
  }

  private notify(k: VisibilityKey): void {
    this.deliver(this.key(k), this.state(k));
  }

  /** Hand every listener of `key` its own copy of the new state. */
  private deliver(key: string, s: VisibilityState): void {
    const state = { ...s };
    for (const listener of [...this.listeners.get(key) ?? []]) listener(state);
  }
}
