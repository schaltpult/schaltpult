// "Server settings" in the terminal menu: one row per shared server setting
// with the effective value and its layer, a scope switch, and the page of one
// setting where it is changed or its stored value is removed.

import { AGENT_MANAGEMENT_COPY } from "../presentation/agentManagement.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";
import { SCOPE_LABELS } from "../presentation/scopeLabels.js";
import {
  formatSettingsValue,
  inheritedSettingsText,
  SETTINGS_MENU_COPY,
  SETTINGS_META,
  SETTINGS_ORDER,
  SETTINGS_WRITE_COPY,
  settingsConflictCurrentText,
  settingsEffectiveText,
} from "../presentation/settingsView.js";
import { settingAllowsScope, type SettingsKey } from "../domain/settingsCatalog.js";
import type { SettingsConflict, SettingsDraft, SettingsScope, SettingsValueFacts } from "../client/settingsEdits.js";
import type { Dialog, MenuEntry, MenuPage } from "./chatMenu.js";
import type { TuiClient } from "./client.js";
import { choice, words } from "./questions.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";

type ServerSettingsHost = { back(): void };

function conflictHeading(conflict: SettingsConflict): string {
  return conflict.operation === "remove"
    ? "This setting changed in another client. Nothing was removed."
    : "This setting changed in another client. Nothing was written.";
}

function conflictCurrent(key: SettingsKey, conflict: SettingsConflict): string {
  return `Current in ${SCOPE_LABELS[conflict.scope]}: ${cleanLine(settingsConflictCurrentText(key, conflict.current))}.`;
}

export function serverSettingsPage(client: TuiClient, theme: Theme, host: ServerSettingsHost): MenuPage {
  const settings = client.serverSettings;
  let scope: SettingsScope = "project";
  settings.read();

  const scopeFor = (key: SettingsKey): SettingsScope =>
    scope === "project" && settingAllowsScope(key, "project") ? "project" : "global";

  /** What the scope stores itself, as text; an unsaved draft stays visible. */
  function currentText(key: SettingsKey, targetScope: SettingsScope): string {
    const projection = settings.facts()?.settings[key] as SettingsValueFacts | undefined;
    const draft = settings.edit(key, targetScope);
    if (draft !== undefined && (draft.state !== "clean" || draft.revision !== null)) {
      const parsed = SETTINGS_META[key].parseDraft(draft.value);
      if (parsed.ok) return formatSettingsValue(key, parsed.value);
      return cleanLine(draft.value) || "(empty)";
    }
    if (projection === undefined) return "Not set";
    return inheritedSettingsText(key, targetScope, projection);
  }

  function stateNote(key: SettingsKey, targetScope: SettingsScope): string | undefined {
    if (settings.busy(key)) return SETTINGS_MENU_COPY.saving;
    const draft = settings.edit(key, targetScope);
    return draft !== undefined && draft.state !== "clean" ? SETTINGS_MENU_COPY.notSaved : undefined;
  }

  function chooseValue(key: SettingsKey, targetScope: SettingsScope, value: string): void {
    const before = settings.edit(key, targetScope);
    if (before !== undefined && before.state === "clean" && before.revision !== null && before.value === value) return;
    const previous = before?.value ?? "";
    settings.change(key, targetScope, value);
    const outcome = settings.save(key, targetScope);
    if (outcome.kind === "offline") settings.takeBack(key, targetScope, previous);
    client.refresh();
  }

  function valueDialog(key: SettingsKey, targetScope: SettingsScope): Dialog {
    const meta = SETTINGS_META[key];
    const opening = settings.edit(key, targetScope);
    const openedValue = cleanLine(opening?.value ?? "");
    const openedRevision = opening?.revision ?? null;
    const openedClean = opening === undefined || opening.state === "clean";
    let typed = openedValue;
    let error: string | undefined;

    function restoreDraft(previous: SettingsDraft | undefined): void {
      if (previous === undefined) return;
      if (previous.state === "clean") settings.takeBack(key, targetScope, previous.value);
      else settings.change(key, targetScope, previous.value);
    }

    return () => ({
      key: `setting-value:${key}:${targetScope}`,
      title: `${meta.label} (${SCOPE_LABELS[targetScope]})`,
      rows: [
        words(cleanLine(meta.description)),
        words(theme.bold(SETTINGS_MENU_COPY.value)),
        {
          kind: "input", id: "value", value: openedValue,
          set: next => {
            typed = next;
            error = undefined;
          },
        },
        ...(error === undefined ? [] : [words(theme.error(cleanLine(error)))]),
        choice("Save", () => {
          // The draft only enters the shared edit on Save, so closing the dialog
          // never leaves an edit or a changed notice behind.
          if (openedClean && typed === openedValue) {
            host.back();
            return;
          }
          const parsed = meta.parseDraft(typed);
          if (!parsed.ok) {
            error = parsed.message;
            client.refresh();
            return;
          }
          const previous = settings.edit(key, targetScope);
          settings.change(key, targetScope, typed);
          const outcome = settings.save(key, targetScope, { expectedRevision: openedRevision });
          if (outcome.kind === "invalid") {
            restoreDraft(previous);
            error = outcome.message;
            client.refresh();
            return;
          }
          if (outcome.kind === "offline" || outcome.kind === "no-project") {
            restoreDraft(previous);
            error = outcome.kind === "offline"
              ? SETTINGS_WRITE_COPY.offline("save")
              : SETTINGS_WRITE_COPY.noProject("save");
            client.refresh();
            return;
          }
          host.back();
        }),
        choice(SHARED_TERMS.cancel, () => { host.back(); }),
      ],
    });
  }

  function settingPage(key: SettingsKey): MenuPage {
    const meta = SETTINGS_META[key];
    return {
      title: meta.label,
      note: () => {
        const targetScope = scopeFor(key);
        const projection = settings.facts()?.settings[key] as SettingsValueFacts | undefined;
        const conflict = settings.conflict();
        const notice = meta.notice;
        const lead = notice === undefined ? [] : [cleanLine(notice)];
        if (conflict?.key === key) return [...lead, `${conflictHeading(conflict)} ${conflictCurrent(key, conflict)}`].join(" ");
        const parts = [...lead, cleanLine(meta.description)];
        parts.push(`${SCOPE_LABELS[targetScope]}: ${currentText(key, targetScope)}.`);
        if (projection !== undefined) parts.push(`${settingsEffectiveText(key, projection)}.`);
        if (targetScope !== scope) parts.push("This setting is global only.");
        return parts.join(" ");
      },
      entries: () => {
        if (settings.facts() === undefined) return [];
        const targetScope = scopeFor(key);
        const draft = settings.edit(key, targetScope);
        const conflict = settings.conflict();
        const entries: MenuEntry[] = [];
        if (conflict?.key === key) {
          entries.push(
            {
              id: "apply-mine",
              label: conflict.operation === "remove" ? AGENT_MANAGEMENT_COPY.retryRemoval : AGENT_MANAGEMENT_COPY.applyMine,
              stays: true,
              run: () => { settings.applyConflict(conflict); },
            },
            {
              id: "use-current",
              label: AGENT_MANAGEMENT_COPY.useCurrent,
              stays: true,
              run: () => { settings.useCurrent(conflict); },
            },
          );
        }
        const changed = settings.changedNotice();
        if (changed?.includes(key) && conflict?.key !== key) {
          entries.push({
            id: "changed-notice",
            label: AGENT_MANAGEMENT_COPY.useCurrent,
            detail: SETTINGS_MENU_COPY.changedMessage,
            stays: true,
            run: () => { settings.useChangedCurrent(); },
          });
        }
        if (meta.options !== undefined) {
          for (const [value, label] of meta.options) {
            const marked = draft !== undefined && draft.value === value;
            entries.push({
              id: `value:${value}`,
              label: `${marked ? theme.accent("●") : "○"} ${label}`,
              stays: true,
              run: () => { chooseValue(key, targetScope, value); },
            });
          }
        } else {
          entries.push({
            id: "change",
            label: withEllipsis(SETTINGS_MENU_COPY.changeValue),
            ask: () => valueDialog(key, targetScope),
          });
        }
        if (draft !== undefined && draft.state !== "clean" && conflict?.key !== key) {
          entries.push({
            id: "discard-draft",
            label: SETTINGS_MENU_COPY.discardDraft,
            stays: true,
            run: () => { settings.discardDraft(key, targetScope); },
          });
        }
        if (draft !== undefined && draft.revision !== null) {
          entries.push({
            id: "remove",
            label: SETTINGS_MENU_COPY.removeStored(SCOPE_LABELS[targetScope]),
            stays: true,
            run: () => { settings.remove(key, targetScope); },
          });
        }
        return entries;
      },
    };
  }

  function mainEntries(): MenuEntry[] {
    const facts = settings.facts();
    if (facts === undefined) return [];
    const conflict = settings.conflict();
    const changed = settings.changedNotice();
    const entries: MenuEntry[] = [{
      id: "scope",
      label: SETTINGS_MENU_COPY.scope,
      mark: SCOPE_LABELS[scope],
      keywords: "global project scope",
      detail: SETTINGS_MENU_COPY.scopeHint,
      stays: true,
      thenSelect: "scope",
      run: () => {
        scope = scope === "global" ? "project" : "global";
        client.refresh();
      },
    }];
    if (conflict !== undefined) {
      entries.push({
        id: "conflict",
        label: `Resolve the conflict for ${SETTINGS_META[conflict.key].label}`,
        detail: `${conflictHeading(conflict)} ${conflictCurrent(conflict.key, conflict)}`,
        open: () => settingPage(conflict.key),
      });
    }
    if (changed !== undefined) {
      entries.push({
        id: "changed-notice",
        label: AGENT_MANAGEMENT_COPY.useCurrent,
        detail: SETTINGS_MENU_COPY.changedMessage,
        stays: true,
        run: () => { settings.useChangedCurrent(); },
      });
    }
    for (const key of SETTINGS_ORDER) {
      const projection = facts.settings[key] as SettingsValueFacts | undefined;
      if (projection === undefined) continue;
      const targetScope = scopeFor(key);
      const notes = [
        settingsEffectiveText(key, projection),
        ...(targetScope !== scope ? [SETTINGS_MENU_COPY.globalOnly] : []),
        ...(stateNote(key, targetScope) === undefined ? [] : [stateNote(key, targetScope)!]),
      ];
      entries.push({
        id: `setting:${key}`,
        label: `${SETTINGS_META[key].label}: ${currentText(key, targetScope)}`,
        detail: notes.join(" · "),
        keywords: key,
        ...(conflict?.key === key ? { mark: theme.warning(SETTINGS_MENU_COPY.conflict) } : {}),
        open: () => settingPage(key),
      });
    }
    return entries;
  }

  return {
    title: COMMAND_COPY["panel.serverSettings"].title,
    empty: () => settings.facts() === undefined ? SETTINGS_MENU_COPY.loading : SETTINGS_MENU_COPY.empty,
    note: () => {
      if (settings.facts() === undefined) return "";
      const status = settings.status();
      return status !== undefined
        ? status.text
        : "Rows show the effective value and its layer. Changes and removals apply to the selected scope.";
    },
    entries: mainEntries,
  };
}
