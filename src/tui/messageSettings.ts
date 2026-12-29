// The user's "save messages" settings and the server's answer to a change.

import { framesOf, type ShellFrames } from "../client/frameHandler.js";
import type { PromptHistoryMode } from "../domain/promptHistoryMode.js";
import type { ClientCommand } from "../wire/clientCommands.js";

export type MessageSetting = "promptHistory" | "keepUnsent";

export type MessageSettings = {
  readonly frames: ShellFrames;
  keepsUnsent(): boolean;
  /** The first overview of a connection: read the settings once. */
  overviewSeen(): void;
  saveMessages(setting: MessageSetting, on: boolean): void;
  disconnected(): void;
};

export function createMessageSettings(deps: {
  post(message: ClientCommand): void;
  tell(text: string): void;
  live(): boolean;
}): MessageSettings {
  /** The wanted value of the setting, until the server said which one it replaces. */
  let wanted: { key: MessageSetting; value: PromptHistoryMode } | undefined;
  let keepsUnsent = false;
  let asked = false;

  const frames = framesOf("late", frame => {
    if (frame.t === "settings/management" || frame.t === "settings/effective") {
      keepsUnsent = frame.settings.keepUnsent.value === "save";
      if (wanted === undefined || frame.t !== "settings/management") return;
      const { key, value } = wanted;
      wanted = undefined;
      const { layers } = frame.settings[key];
      // The project's own value counts before the general one.
      const scope = layers.project === undefined ? "global" : "project";
      deps.post({ command: "settings/save", scope, key, value, expectedRevision: layers[scope]?.revision ?? null });
    } else if (frame.key === "promptHistory" || frame.key === "keepUnsent") {
      if (frame.t === "settings/rejected") deps.tell(`The setting was not changed: ${frame.reason}.`);
      else deps.tell("The setting is changed.");
    }
  }, ["settings/management", "settings/effective", "settings/saved", "settings/rejected"]);

  return {
    frames,
    keepsUnsent: () => keepsUnsent,
    overviewSeen() {
      if (asked) return;
      asked = true;
      deps.post({ command: "settings/read" });
    },
    saveMessages(key, on) {
      if (!deps.live()) return deps.tell("Not connected to the server. The setting was not changed.");
      wanted = { key, value: on ? "save" : "off" };
      deps.post({ command: "settings/read" });
    },
    disconnected() {
      wanted = undefined;
      asked = false;
    },
  };
}
