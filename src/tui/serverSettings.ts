// The shared server settings in the terminal client: the settings frames, the
// edits and the notices the settings menu reads. The logic is the web app's,
// shared through src/client/settingsEdits.ts.

import {
  createSettingsFrames,
  createSettingsSession,
  type SettingsConflict,
  type SettingsDraft,
  type SettingsFacts,
  type SettingsScope,
  type SettingsWriteOptions,
  type SettingsWriteResult,
} from "../client/settingsEdits.js";
import { frameTable, type ShellFrames } from "../client/frameHandler.js";
import type { SettingsKey } from "../domain/settingsCatalog.js";
import { SETTINGS_MENU_COPY, SETTINGS_WRITE_COPY } from "../presentation/settingsView.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import { cleanLine } from "./sanitize.js";

export type ServerSettingsStatus = { readonly text: string; readonly result: string };

/** What the settings menu reads and does. */
export type ServerSettingsView = {
  facts(): SettingsFacts | undefined;
  edit(key: SettingsKey, scope: SettingsScope): SettingsDraft | undefined;
  busy(key: SettingsKey): boolean;
  change(key: SettingsKey, scope: SettingsScope, value: string): void;
  takeBack(key: SettingsKey, scope: SettingsScope, value: string): void;
  discardDraft(key: SettingsKey, scope: SettingsScope): void;
  save(key: SettingsKey, scope: SettingsScope, options?: Omit<SettingsWriteOptions, "scope">): SettingsWriteResult;
  remove(key: SettingsKey, scope: SettingsScope, options?: Omit<SettingsWriteOptions, "scope" | "value">): SettingsWriteResult;
  read(): void;
  conflict(): SettingsConflict | undefined;
  changedNotice(): readonly SettingsKey[] | undefined;
  useChangedCurrent(): void;
  applyConflict(conflict: SettingsConflict): SettingsWriteResult;
  useCurrent(conflict: SettingsConflict): void;
  status(): ServerSettingsStatus | undefined;
};

export type ServerSettings = ServerSettingsView & {
  readonly frames: ShellFrames;
  overviewSeen(): void;
  disconnected(): void;
  keepsUnsent(): boolean;
};

export function createServerSettings(deps: {
  post(message: ClientCommand): boolean | void;
  live(): boolean;
  projectId(): string;
  tell(text: string): void;
  changed(): void;
}): ServerSettings {
  let conflictState: SettingsConflict | undefined;
  let changedKeys: SettingsKey[] | undefined;
  let statusState: ServerSettingsStatus | undefined;
  let asked = false;

  const session = createSettingsSession({
    projectId: () => deps.projectId(),
    defaultScope: () => "global",
    usable: () => deps.live(),
    post: message => deps.post(message),
  });

  function report(text: string, result: string): void {
    statusState = { text: cleanLine(text), result };
    deps.tell(statusState.text);
  }

  function noteOutcome(outcome: SettingsWriteResult): SettingsWriteResult {
    switch (outcome.kind) {
      case "sent":
        report(outcome.operation === "remove" ? SETTINGS_WRITE_COPY.removing : SETTINGS_WRITE_COPY.saving, "pending");
        break;
      case "offline":
        report(SETTINGS_WRITE_COPY.offline(outcome.operation), "refused");
        break;
      case "no-project":
        report(SETTINGS_WRITE_COPY.noProject(outcome.operation), "refused");
        break;
      case "invalid":
        statusState = { text: SETTINGS_WRITE_COPY.fixValue, result: "refused" };
        break;
      case "nothing-to-remove":
        report(SETTINGS_WRITE_COPY.nothingToRemove, "refused");
        break;
      case "busy":
      case "skipped":
        break;
    }
    return outcome;
  }

  const frames = frameTable("late", createSettingsFrames(session, {
    render: () => { deps.changed(); },
    showChangedNotice: keys => {
      changedKeys = [...keys];
      deps.tell(SETTINGS_MENU_COPY.changedMessage);
      deps.changed();
    },
    showStatus: (text, result) => {
      report(text, result);
      deps.changed();
    },
    showRowNotice: () => {},
    hideConflict: () => {
      conflictState = undefined;
      if (changedKeys !== undefined) {
        const remaining = changedKeys.filter(key => session.hasUnsaved(key));
        changedKeys = remaining.length === 0 ? undefined : remaining;
      }
      deps.changed();
    },
    showConflict: conflict => {
      conflictState = conflict;
      deps.changed();
    },
    submit: (key, scope) => {
      noteOutcome(session.save(key, { scope }));
      deps.changed();
    },
    otherClient: "another client",
  }));

  return {
    frames,
    facts: () => session.facts(),
    edit: (key, scope) => session.edit(key, scope),
    busy: key => session.busy(key),
    change: (key, scope, value) => { session.change(key, scope, value); },
    takeBack: (key, scope, value) => { session.takeBack(key, scope, value); },
    discardDraft(key, scope) {
      session.takeBack(key, scope, "");
      session.sync();
      if (changedKeys !== undefined) {
        const remaining = changedKeys.filter(candidate => candidate !== key);
        changedKeys = remaining.length === 0 ? undefined : remaining;
      }
      deps.changed();
    },
    save(key, scope, options = {}) {
      const outcome = noteOutcome(session.save(key, { ...options, scope }));
      deps.changed();
      return outcome;
    },
    remove(key, scope, options = {}) {
      const outcome = noteOutcome(session.remove(key, { ...options, scope }));
      deps.changed();
      return outcome;
    },
    read: () => session.read(),
    conflict: () => conflictState,
    changedNotice: () => changedKeys,
    useChangedCurrent() {
      if (changedKeys === undefined) return;
      session.useStored(changedKeys);
      changedKeys = undefined;
      report(SETTINGS_WRITE_COPY.usingCurrent, "current");
      deps.changed();
    },
    applyConflict(conflict) {
      const outcome = conflict.operation === "remove"
        ? session.remove(conflict.key, { scope: conflict.scope, expectedRevision: conflict.entryRevision, origin: "conflict" })
        : session.save(conflict.key, { scope: conflict.scope, expectedRevision: conflict.entryRevision, origin: "conflict" });
      if (outcome.kind !== "offline") conflictState = undefined;
      noteOutcome(outcome);
      deps.changed();
      return outcome;
    },
    useCurrent(conflict) {
      session.useCurrent(conflict.key, conflict.scope, conflict.current, conflict.entryRevision);
      conflictState = undefined;
      if (changedKeys !== undefined) {
        const remaining = changedKeys.filter(key => key !== conflict.key);
        changedKeys = remaining.length === 0 ? undefined : remaining;
      }
      report(SETTINGS_WRITE_COPY.usingCurrent, "current");
      deps.changed();
    },
    status: () => statusState,
    overviewSeen() {
      if (asked) return;
      asked = true;
      session.read();
    },
    keepsUnsent: () => session.facts()?.settings.keepUnsent?.value === "save",
    disconnected() {
      asked = false;
      session.reset();
      conflictState = undefined;
      changedKeys = undefined;
      statusState = undefined;
    },
  };
}
