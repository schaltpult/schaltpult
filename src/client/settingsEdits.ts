// What the user changed in Settings and what became of it, apart from any view:
// one edit per setting, scope and project, and one request per setting until
// the server answers. No DOM.

import { SETTINGS_KEYS, type SettingsKey } from "../domain/settingsCatalog.js";
import type { LogLevel } from "../util/log.js";

export type SettingsValue = "ask" | "allowAll" | "queue" | "sendNow" | "save" | "off" | number | LogLevel;
export type SettingsScope = "global" | "project";
export const SETTINGS_SCOPES = ["global", "project"] as const;
export type SettingsLayerFacts = { value: SettingsValue; revision: string };
export type SettingsValueFacts = {
  value: SettingsValue;
  scope: "default" | SettingsScope;
  entryRevision: string | null;
  layers: { global?: SettingsLayerFacts; project?: SettingsLayerFacts };
};
export type SettingsFacts = { revision: string; settings: Record<SettingsKey, SettingsValueFacts> };

/** What a scope stored before a save: Undo restores it or removes it. */
export type StoredLayer = { present: false } | { present: true; value: SettingsValue };

/** A setting in one scope as the view shows it. `value` and `revision` are what
 * the scope stores itself, "" and null when it stores nothing, until the user
 * changes the value; a broadcast never advances the revision of a changed one. */
export type SettingsEdit = {
  readonly key: SettingsKey;
  readonly scope: SettingsScope;
  value: string;
  revision: string | null;
  /** `clean`: as stored. `typed`: not sent yet. `kept`: was sent or refused, and is not stored. */
  state: "clean" | "typed" | "kept";
  /** Counts the user's changes; an answer compares it to find a newer one. */
  seq: number;
  /** Committed while a request was under way; sent after the answer. */
  commitAfterSave: boolean;
};

export type SettingsRequest = {
  readonly operation: "save" | "remove";
  readonly scope: SettingsScope;
  readonly previous: StoredLayer;
  readonly origin: "user" | "undo" | "conflict";
};
type OpenRequest = SettingsRequest & { readonly edit: SettingsEdit; readonly seq: number };

export type SettingsEdits = {
  edit(key: SettingsKey, scope: SettingsScope): SettingsEdit | undefined;
  /** Take what the server stores; a changed value stays. */
  sync(facts: SettingsFacts): void;
  /** The user changed the value in the view. */
  change(key: SettingsKey, scope: SettingsScope, value: string): void;
  /** The change could not even be sent: the view shows the old value again. */
  takeBack(edit: SettingsEdit, value: string): void;
  /** Give the changes of these settings up, in the open project and globally. */
  discard(keys: readonly SettingsKey[]): void;
  hasUnsaved(key?: SettingsKey): boolean;
  busy(key: SettingsKey): boolean;
  /** Before the command is posted: its answer can arrive while it is. */
  begin(edit: SettingsEdit, request: SettingsRequest): void;
  /** The server stored or removed the value. Answers the request it ends and the
   * edits that were committed meanwhile. Without a key every request ends. */
  confirmed(key: SettingsKey | undefined, revision: string | null): { request?: SettingsRequest; next: SettingsEdit[] };
  /** The server refused; the edits stay as they are. */
  refused(key: SettingsKey | undefined): void;
  /** The command never left. A save stays unsaved; nothing is under way. */
  unsent(operation: "save" | "remove", key: SettingsKey | undefined, scope: unknown): void;
  /** The connection is gone and the answers with it: what the server stores counts. */
  reset(): void;
  /** Whether these facts are the echo of an own save under a newer change. Asked once. */
  takeOwnEcho(key: SettingsKey, facts: SettingsFacts): boolean;
};

/** `projectId`: the open project, whose edits "project" means. */
export function createSettingsEdits(projectId: () => string | undefined): SettingsEdits {
  const edits = new Map<string, SettingsEdit>();
  const requests = new Map<SettingsKey, OpenRequest>();
  /** The revision of an own save that a newer change has overtaken. */
  const echoes = new Map<SettingsKey, { scope: SettingsScope; revision: string | null }>();

  const idOf = (key: SettingsKey, scope: SettingsScope): string => JSON.stringify([key, scope === "project" ? projectId() ?? null : 0]);
  const editsOf = (key: SettingsKey): SettingsEdit[] =>
    SETTINGS_SCOPES.map(scope => edits.get(idOf(key, scope))).filter(edit => edit !== undefined);

  function clean(edit: SettingsEdit): void {
    edit.state = "clean";
  }

  /** End the request of a setting, or all of them. */
  function end(key: SettingsKey | undefined): OpenRequest | undefined {
    if (key === undefined) {
      requests.clear();
      return undefined;
    }
    const request = requests.get(key);
    requests.delete(key);
    return request;
  }

  return {
    edit: (key, scope) => edits.get(idOf(key, scope)),
    sync(facts) {
      for (const key of SETTINGS_KEYS) {
        const projection = facts.settings[key];
        if (projection === undefined) continue;
        for (const scope of SETTINGS_SCOPES) {
          const id = idOf(key, scope);
          const current = edits.get(id);
          if (current !== undefined && current.state !== "clean") continue;
          const layer = projection.layers[scope];
          const stored = { value: layer === undefined ? "" : String(layer.value), revision: layer?.revision ?? null };
          // In place: a request under way holds its edit.
          if (current !== undefined) Object.assign(current, stored);
          else edits.set(id, { key, scope, ...stored, state: "clean", seq: 0, commitAfterSave: false });
        }
      }
    },
    change(key, scope, value) {
      const edit = edits.get(idOf(key, scope));
      if (edit === undefined) return;
      edit.value = value;
      edit.seq += 1;
      edit.commitAfterSave = false;
      // Emptied again where nothing is stored: that is no change.
      edit.state = value === "" && edit.revision === null ? "clean" : "typed";
    },
    takeBack(edit, value) {
      edit.value = value;
      clean(edit);
    },
    discard(keys) {
      for (const key of keys) editsOf(key).forEach(clean);
    },
    hasUnsaved: key => (key === undefined ? [...edits.values()] : editsOf(key)).some(edit => edit.state !== "clean"),
    busy: key => requests.has(key),
    begin(edit, request) {
      if (request.operation === "save") {
        if (edit.state === "typed") edit.state = "kept";
        edit.commitAfterSave = false;
      }
      requests.set(edit.key, { ...request, edit, seq: edit.seq });
    },
    confirmed(key, revision) {
      const request = end(key);
      if (key === undefined) {
        edits.forEach(clean);
        echoes.clear();
        return { next: [] };
      }
      const { edit } = request ?? {};
      if (edit !== undefined && request?.operation === "save" && edit.seq !== request.seq) {
        edit.revision = revision;
        echoes.set(key, { scope: edit.scope, revision });
      } else {
        if (edit !== undefined) clean(edit);
        if (request?.operation === "remove") echoes.delete(key);
      }
      return { ...(request === undefined ? {} : { request }), next: editsOf(key).filter(other => other.commitAfterSave) };
    },
    refused(key) {
      end(key);
    },
    unsent(operation, key, scope) {
      end(key);
      if (key === undefined) echoes.clear();
      else echoes.delete(key);
      for (const edit of edits.values()) {
        if (key !== undefined && (edit.key !== key || edit.scope !== scope)) continue;
        if (operation === "save" || edit.state === "typed") edit.state = "kept";
      }
    },
    reset() {
      requests.clear();
      echoes.clear();
      edits.forEach(clean);
    },
    takeOwnEcho(key, facts) {
      const own = echoes.get(key);
      if (own === undefined) return false;
      echoes.delete(key);
      return own.revision !== null && facts.settings[key]?.layers[own.scope]?.revision === own.revision;
    },
  };
}
