// Settings frame handlers. The state transitions live in the feature; this
// module maps frames to them through the small controller port.

import type { FrameHandlers } from "../../client/frameHandler.js";
import type { SettingsFrame } from "../../wire/standaloneFrames.js";
import type { ServerFrameOf } from "../../wire/standaloneFrames.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import type { SettingsFacts, SettingsRequest, SettingsScope, StoredLayer } from "../../client/settingsEdits.js";
import { SETTINGS_KEYS, type SettingsKey } from "../../domain/settingsCatalog.js";

export type SettingsConflict = {
  operation: "save" | "remove";
  key: SettingsKey;
  scope: SettingsScope;
  entryRevision: string | null;
  current: unknown;
  reason: string;
};

export type SettingsFramesPort = {
  selection(): ViewSessionState["selection"];
  postToHost(message: ClientCommand): void;
  permissionRules: { receive(answer: ServerFrameOf<"permission-rules">): void };
  rememberFacts(message: ServerFrameOf<"settings/management" | "settings/effective">): SettingsFacts;
  factsKeyOf(projectId: unknown): string;
  syncFacts(facts: SettingsFacts): void;
  renderSettings(): void;
  hasUnsaved(key: SettingsKey): boolean;
  takeOwnEcho(key: SettingsKey, facts: SettingsFacts): boolean;
  showChangedNotice(keys: SettingsKey[]): void;
  showStatus(text: string, result: string): void;
  keyLabel(key: SettingsKey): string;
  confirmed(key: SettingsKey, revision: string | null): {
    request?: SettingsRequest;
    next: readonly { readonly key: SettingsKey; readonly scope: SettingsScope }[];
  };
  refused(key: SettingsKey): void;
  showRowNotice(key: SettingsKey, scope: SettingsScope, previous: StoredLayer, revision: string | null): void;
  hideConflict(): void;
  showConflict(conflict: SettingsConflict): void;
  submit(key: SettingsKey, opts: { scope: SettingsScope }): void;
};

/** Frames by `t`; each frame type has exactly one handler. */
export function createSettingsFrames(port: SettingsFramesPort): FrameHandlers<SettingsFrame["t"] | "permission-rules"> {
  return {
    "settings/management": (message) => {
      const selection = port.selection();
      const facts = port.rememberFacts(message);
      const isCurrent = port.factsKeyOf(message.projectId) === port.factsKeyOf(selection.kind === "present" ? selection.projectId : undefined);
      if (isCurrent) {
        port.syncFacts(facts);
        port.renderSettings();
      }
    },
    "settings/effective": (message) => {
      const selection = port.selection();
      // A foreign project's snapshot never rewrites this view or draft.
      if (selection.kind === "present" && message.projectId !== selection.projectId) return;
      if (selection.kind !== "present") return;
      const facts = port.rememberFacts(message);
      port.syncFacts(facts);
      port.renderSettings();
      const overtaken = (message.changed.length === 0 ? SETTINGS_KEYS : message.changed)
        .filter(key => port.hasUnsaved(key) && !port.takeOwnEcho(key, facts));
      if (overtaken.length > 0) port.showChangedNotice(overtaken);
    },
    "permission-rules": (message) => port.permissionRules.receive(message),
    "settings/saved": (message) => {
      const { key, entryRevision: revision } = message;
      port.showStatus(`Saved ${port.keyLabel(key)}.`, "saved");
      const { request, next } = port.confirmed(key, revision);
      if (request?.origin === "user") port.showRowNotice(key, request.scope, request.previous, revision);
      port.hideConflict();
      port.postToHost({ command: "settings/read" });
      for (const edit of next) port.submit(edit.key, { scope: edit.scope });
    },
    "settings/removed": (message) => {
      const { key } = message;
      port.showStatus(`Removed the ${port.keyLabel(key)} value.`, "removed");
      port.confirmed(key, null);
      port.hideConflict();
      port.postToHost({ command: "settings/read" });
    },
    "settings/rejected": (message) => {
      const { key, operation, reason, scope } = message;
      port.refused(key);
      if (reason === "stale" || reason === "not-found") {
        port.showConflict({
          operation,
          key,
          scope,
          entryRevision: message.entryRevision,
          current: message.current,
          reason,
        });
        port.showStatus(operation === "remove" ? "Not removed — the setting changed in another tab." : "Not saved — the setting changed in another tab.", "stale");
      } else {
        const diagnostic = message.diagnostic === undefined ? "" : ` (${message.diagnostic})`;
        port.showStatus(`Refused: ${reason}${diagnostic}.`, "refused");
      }
    },
  } satisfies FrameHandlers<SettingsFrame["t"] | "permission-rules">;
}
