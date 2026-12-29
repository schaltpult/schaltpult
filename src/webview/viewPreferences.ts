// Per-chat ephemeral view preferences — the
// renderer's ONLY disclosure-state store. View-only by design: nothing here
// is persisted (no vscode.setState, no host round-trip), so webview
// recreation resets every disclosure to its default.

import type { VisibilityMode } from "../wire/visibilityMode.js";

export type DisclosureKind = "tool" | "tool-run" | "raw-input" | "raw-output" | "stderr" | "thought" | "compaction";

export interface DisclosureKey {
  chatId: string;
  itemId: string;
  kind: DisclosureKind;
  /** Transcript scope ("root" or a childId) — item ids restart
   * per transcript, so the key must not collide across them. Required so a
   * new key site cannot silently drop the scope. */
  scope: string;
}

/** Build one disclosure key from a transcript's identity. */
export function disclosureKey(
  env: { chatId(): string; scope(): string },
  itemId: string,
  kind: DisclosureKind,
): DisclosureKey {
  return { chatId: env.chatId(), scope: env.scope(), itemId, kind };
}

/** The shared open policy: an explicit choice wins; the display mode's
 * `show`/`collapsed` overrides the row's default; `auto` keeps the default.
 * `hide` is the timeline's mount filter and never reaches a mounted row. */
export function resolveDisclosureOpen(
  prefs: ViewPreferences,
  key: DisclosureKey,
  mode: VisibilityMode,
  autoDefault: boolean,
): boolean {
  if (prefs.hasExplicitChoice(key)) return prefs.isOpen(key);
  if (mode === "show") return true;
  if (mode === "collapsed") return false;
  return autoDefault;
}

export class ViewPreferences {
  private open = new Map<string, boolean>();
  /** The user toggled this disclosure — host patches never override it. */
  private choice = new Set<string>();
  /** The failure auto-open policy already fired for this disclosure. */
  private autoOpened = new Set<string>();

  private key(k: DisclosureKey): string {
    return `${k.chatId}\u0000${k.scope}\u0000${k.itemId}\u0000${k.kind}`;
  }

  isOpen(k: DisclosureKey): boolean {
    return this.open.get(this.key(k)) === true;
  }

  /** Read-only — did the user toggle this disclosure? */
  hasExplicitChoice(k: DisclosureKey): boolean {
    return this.choice.has(this.key(k));
  }

  /** A state default (auto-collapse on done) that never
   * records a choice and never overrides one. */
  setDefault(k: DisclosureKey, open: boolean): void {
    const key = this.key(k);
    if (this.choice.has(key)) return;
    this.open.set(key, open);
  }

  /** An explicit user toggle: records both the state and the choice. */
  setExplicit(k: DisclosureKey, open: boolean): void {
    const key = this.key(k);
    this.open.set(key, open);
    this.choice.add(key);
    this.autoOpened.delete(key);
  }

  /** Run something that toggles; the answer takes back what it noted here, so
   * that the display mode decides about those disclosures as before. */
  remember(toggles: () => void): () => void {
    const open = new Map(this.open);
    const choice = new Set(this.choice);
    toggles();
    const touched = [...this.choice].filter(key => !choice.has(key) || open.get(key) !== this.open.get(key));
    return () => {
      for (const key of touched) {
        const was = open.get(key);
        if (was === undefined) this.open.delete(key); else this.open.set(key, was);
        if (!choice.has(key)) this.choice.delete(key);
      }
    };
  }

  /** Transition policy: the first failure auto-opens once — never a
   * repeated forced reset, and never over an explicit user choice. */
  autoOpenOnFailure(k: DisclosureKey): boolean {
    const key = this.key(k);
    if (this.choice.has(key) || this.autoOpened.has(key)) return false;
    this.autoOpened.add(key);
    this.open.set(key, true);
    return true;
  }
}
