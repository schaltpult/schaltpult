// What the user changed in Settings and what became of it, apart from any view:
// one edit per setting, scope and project, and one request per setting until
// the server answers. The save/remove decisions, the facts of each project and
// the settings frames live here too, so the web app and the terminal client
// cannot drift. No DOM, Node or host imports.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { ServerFrameOf } from "../wire/standaloneFrames.js";
import { SETTINGS_KEYS, isSettingsKey, settingAllowsScope, type SettingsKey } from "../domain/settingsCatalog.js";
import type { LogLevel } from "../util/log.js";
import type { FrameHandlers } from "./frameHandler.js";
import { SETTINGS_META, SETTINGS_WRITE_COPY, settingsKeyLabel } from "../presentation/settingsView.js";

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

/** The fact key of the welcome surface, where no project is open. */
export const GLOBAL_FACTS_KEY = ":global";

/** What a scope stored before a save: Undo restores it or removes it. */
export type StoredLayer = { present: false } | { present: true; value: SettingsValue };

/** A setting in one scope as the view shows it. `value` and `revision` are what
 * the scope stores itself, "" and null when it stores nothing, until the user
 * changes the value; a broadcast never advances the revision of a changed one. */
type SettingsEdit = {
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

export type SettingsDraft = {
  readonly value: string;
  readonly revision: string | null;
  readonly state: SettingsEdit["state"];
};

export type SettingsRequest = {
  readonly operation: "save" | "remove";
  readonly scope: SettingsScope;
  readonly previous: StoredLayer;
  readonly origin: "user" | "undo" | "conflict";
};
type OpenRequest = SettingsRequest & { readonly edit: SettingsEdit; readonly seq: number };

type SettingsEdits = {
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

// --- One shared controller for both clients ---------------------------------

export type SettingsWriteOperation = "save" | "remove";

export type SettingsWriteOptions = {
  scope?: SettingsScope;
  expectedRevision?: string | null;
  origin?: SettingsRequest["origin"];
  /** The raw draft to save; absent: the edit's own value. */
  value?: string;
};

export type SettingsWriteResult =
  | { readonly kind: "sent"; readonly operation: SettingsWriteOperation; readonly scope: SettingsScope; readonly request: SettingsRequest }
  | { readonly kind: "busy" }
  | { readonly kind: "skipped" }
  | { readonly kind: "offline"; readonly operation: SettingsWriteOperation }
  | { readonly kind: "no-project"; readonly operation: SettingsWriteOperation }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "nothing-to-remove" };

export type SettingsSessionOptions = {
  /** The open project; undefined on the welcome surface. */
  projectId(): string | undefined;
  /** The scope a write goes to when no allowed scope is named. */
  defaultScope(key: SettingsKey): SettingsScope;
  /** Whether the connection can carry a write. */
  usable(): boolean;
  /** Send one command; false when no socket took it. */
  post(message: ClientCommand): boolean | void;
};

export type SettingsSession = {
  facts(): SettingsFacts | undefined;
  factsOf(projectId: string | null | undefined): SettingsFacts | undefined;
  remember(message: ServerFrameOf<"settings/management" | "settings/effective">): SettingsFacts;
  /** The frame names the same fact slot as the current project (or its absence). */
  isCurrentFacts(projectId: string | null): boolean;
  /** The frame names the current project; never true without one. */
  isCurrentProject(projectId: string): boolean;
  sync(): void;
  edit(key: SettingsKey, scope: SettingsScope): SettingsDraft | undefined;
  change(key: SettingsKey, scope: SettingsScope, value: string): void;
  takeBack(key: SettingsKey, scope: SettingsScope, value: string): void;
  /** Give up these keys' changes and show what is stored; other changes stay. */
  useStored(keys: readonly SettingsKey[]): void;
  /** Take over a rejected write's current value and revision. */
  useCurrent(key: SettingsKey, scope: SettingsScope, current: unknown, entryRevision: string | null): void;
  hasUnsaved(key?: SettingsKey): boolean;
  busy(key: SettingsKey): boolean;
  save(key: SettingsKey, options?: SettingsWriteOptions): SettingsWriteResult;
  remove(key: SettingsKey, options?: SettingsWriteOptions): SettingsWriteResult;
  confirmed(key: SettingsKey, revision: string | null): {
    request?: SettingsRequest;
    next: readonly { readonly key: SettingsKey; readonly scope: SettingsScope }[];
  };
  refused(key: SettingsKey): void;
  unsent(operation: SettingsWriteOperation, key: SettingsKey | undefined, scope: unknown): void;
  /** A `settings/save` or `settings/remove` that never reached an open socket. */
  refuseOffline(command: Record<string, unknown>): void;
  reset(): void;
  /** The unsaved keys a broadcast overtook without it being our own echo. */
  overtaken(facts: SettingsFacts, changed: readonly SettingsKey[]): SettingsKey[];
  read(): void;
};

export function createSettingsSession(options: SettingsSessionOptions): SettingsSession {
  const edits = createSettingsEdits(options.projectId);
  const factsMap = new Map<string, SettingsFacts>();
  const keyOf = (projectId: string | null | undefined): string =>
    typeof projectId === "string" ? projectId : GLOBAL_FACTS_KEY;
  const currentFacts = (): SettingsFacts | undefined => factsMap.get(keyOf(options.projectId()));
  const sync = (): void => {
    const facts = currentFacts();
    if (facts !== undefined) edits.sync(facts);
  };

  function save(key: SettingsKey, write: SettingsWriteOptions = {}): SettingsWriteResult {
    const scope: SettingsScope = write.scope !== undefined && settingAllowsScope(key, write.scope)
      ? write.scope
      : options.defaultScope(key);
    const edit = edits.edit(key, scope);
    if (edit === undefined) return { kind: "skipped" };
    if (edits.busy(key)) {
      if (write.origin === undefined && edit.state === "typed") edit.commitAfterSave = true;
      return { kind: "busy" };
    }
    if (!options.usable()) return { kind: "offline", operation: "save" };
    if (scope === "project" && options.projectId() === undefined) return { kind: "no-project", operation: "save" };
    const parsed = SETTINGS_META[key].parseDraft(write.value ?? edit.value);
    if (!parsed.ok) return { kind: "invalid", message: parsed.message };
    const expectedRevision = write.expectedRevision !== undefined ? write.expectedRevision : edit.revision;
    const projection = currentFacts()?.settings[key];
    const layer = scope === "project" ? projection?.layers.project : projection?.layers.global;
    const previous: StoredLayer = layer === undefined ? { present: false } : { present: true, value: layer.value };
    const request: SettingsRequest = { operation: "save", scope, previous, origin: write.origin ?? "user" };
    edits.begin(edit, request);
    const posted = options.post({ command: "settings/save", scope, key, value: parsed.value, expectedRevision });
    if (posted === false) edits.unsent("save", key, scope);
    if (!edits.busy(key)) return { kind: "offline", operation: "save" };
    return { kind: "sent", operation: "save", scope, request };
  }

  function remove(key: SettingsKey, write: SettingsWriteOptions = {}): SettingsWriteResult {
    if (edits.busy(key)) return { kind: "busy" };
    const scope: SettingsScope = write.scope !== undefined && settingAllowsScope(key, write.scope)
      ? write.scope
      : options.defaultScope(key);
    const edit = edits.edit(key, scope);
    if (edit === undefined) return { kind: "skipped" };
    if (!options.usable()) return { kind: "offline", operation: "remove" };
    if (scope === "project" && options.projectId() === undefined) return { kind: "no-project", operation: "remove" };
    const expectedRevision = write.expectedRevision !== undefined ? write.expectedRevision : edit.revision;
    if (expectedRevision === null) return { kind: "nothing-to-remove" };
    const request: SettingsRequest = { operation: "remove", scope, previous: { present: false }, origin: write.origin ?? "user" };
    edits.begin(edit, request);
    const posted = options.post({ command: "settings/remove", scope, key, expectedRevision });
    if (posted === false) edits.unsent("remove", key, scope);
    if (!edits.busy(key)) return { kind: "offline", operation: "remove" };
    return { kind: "sent", operation: "remove", scope, request };
  }

  return {
    facts: currentFacts,
    factsOf: projectId => factsMap.get(keyOf(projectId)),
    remember(message) {
      const facts: SettingsFacts = { revision: message.revision, settings: message.settings };
      factsMap.set(keyOf(message.projectId), facts);
      return facts;
    },
    isCurrentFacts: projectId => keyOf(projectId) === keyOf(options.projectId()),
    isCurrentProject: projectId => options.projectId() !== undefined && options.projectId() === projectId,
    sync,
    edit(key, scope) {
      const edit = edits.edit(key, scope);
      return edit === undefined ? undefined : { value: edit.value, revision: edit.revision, state: edit.state };
    },
    change: (key, scope, value) => edits.change(key, scope, value),
    takeBack(key, scope, value) {
      const edit = edits.edit(key, scope);
      if (edit !== undefined) edits.takeBack(edit, value);
    },
    useStored(keys) {
      edits.discard(keys);
      sync();
    },
    useCurrent(key, scope, current, entryRevision) {
      edits.discard([key]);
      sync();
      const edit = edits.edit(key, scope);
      if (edit !== undefined) {
        edit.value = current === null || current === undefined ? "" : String(current);
        edit.revision = entryRevision;
      }
    },
    hasUnsaved: key => edits.hasUnsaved(key),
    busy: key => edits.busy(key),
    save,
    remove,
    confirmed(key, revision) {
      const { request, next } = edits.confirmed(key, revision);
      return {
        ...(request === undefined ? {} : { request }),
        next: next.map(edit => ({ key: edit.key, scope: edit.scope })),
      };
    },
    refused: key => edits.refused(key),
    unsent: (operation, key, scope) => edits.unsent(operation, key, scope),
    refuseOffline(command) {
      const operation: SettingsWriteOperation = command.command === "settings/remove" ? "remove" : "save";
      const key = typeof command.key === "string" && isSettingsKey(command.key) ? command.key : undefined;
      edits.unsent(operation, key, command.scope);
    },
    reset: () => edits.reset(),
    overtaken(facts, changed) {
      const keys = changed.length === 0 ? SETTINGS_KEYS : changed;
      return keys.filter(key => edits.hasUnsaved(key) && !edits.takeOwnEcho(key, facts));
    },
    read() {
      options.post({ command: "settings/read" });
    },
  };
}

export type SettingsConflict = {
  readonly operation: "save" | "remove";
  readonly key: SettingsKey;
  readonly scope: SettingsScope;
  readonly entryRevision: string | null;
  readonly current: unknown;
  readonly reason: string;
};

export const SETTINGS_FRAME_TAGS = [
  "settings/management",
  "settings/effective",
  "settings/saved",
  "settings/removed",
  "settings/rejected",
] as const;
export type SettingsFrameTag = (typeof SETTINGS_FRAME_TAGS)[number];

export type SettingsFrameHooks = {
  render(): void;
  showChangedNotice(keys: SettingsKey[]): void;
  showStatus(text: string, result: string): void;
  showRowNotice(key: SettingsKey, scope: SettingsScope, previous: StoredLayer, entryRevision: string | null): void;
  hideConflict(): void;
  showConflict(conflict: SettingsConflict): void;
  /** Send a commit made while a save was under way. */
  submit(key: SettingsKey, scope: SettingsScope): void;
  /** How this client calls the others: "another tab" (default) or "another client". */
  readonly otherClient?: string;
};

/** The settings frames every client handles the same way. */
export function createSettingsFrames(session: SettingsSession, hooks: SettingsFrameHooks): FrameHandlers<SettingsFrameTag> {
  const otherClient = hooks.otherClient ?? "another tab";
  return {
    "settings/management": (message) => {
      session.remember(message);
      if (!session.isCurrentFacts(message.projectId)) return;
      session.sync();
      hooks.render();
    },
    "settings/effective": (message) => {
      if (!session.isCurrentProject(message.projectId)) return;
      const facts = session.remember(message);
      session.sync();
      hooks.render();
      const overtaken = session.overtaken(facts, message.changed);
      if (overtaken.length > 0) hooks.showChangedNotice(overtaken);
    },
    "settings/saved": (message) => {
      const { key, entryRevision: revision } = message;
      hooks.showStatus(SETTINGS_WRITE_COPY.saved(settingsKeyLabel(key)), "saved");
      const { request, next } = session.confirmed(key, revision);
      if (request?.origin === "user") hooks.showRowNotice(key, request.scope, request.previous, revision);
      hooks.hideConflict();
      session.read();
      for (const edit of next) hooks.submit(edit.key, edit.scope);
    },
    "settings/removed": (message) => {
      const { key } = message;
      hooks.showStatus(SETTINGS_WRITE_COPY.removed(settingsKeyLabel(key)), "removed");
      session.confirmed(key, null);
      hooks.hideConflict();
      session.read();
    },
    "settings/rejected": (message) => {
      const { key, operation, reason, scope } = message;
      session.refused(key);
      if (reason === "stale" || reason === "not-found") {
        hooks.showConflict({
          operation,
          key,
          scope,
          entryRevision: message.entryRevision,
          current: message.current,
          reason,
        });
        hooks.showStatus(SETTINGS_WRITE_COPY.changedElsewhere(operation, otherClient), "stale");
      } else {
        hooks.showStatus(SETTINGS_WRITE_COPY.refused(reason, message.diagnostic), "refused");
      }
    },
  };
}
