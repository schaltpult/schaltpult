// The schaltpult.resetAll command, VS Code side: typed-phrase prompt, then the
// shared step sequencer over VS Code surfaces (configuration, mementos,
// webview state) and a window reload. Pure over injected ports: the real
// `vscode` bindings live in resetAllPorts.ts, tests inject fakes.
// Spec: temp/reset-settings-state-functional-spec.md sections 2-8.

import {
  buildResetCopy,
  createResetGate,
  formatFailureMessage,
  isResetPhrase,
  runReset,
  type ResetCollector,
  type ResetCopy,
  type ResetOutcome,
  type ResetSurface,
} from "../application/resetAll.js";
import type { WebviewStateClearResult } from "../wire/resetState.js";
import { RESET_COPY_TITLE } from "../wire/resetPhrase.js";
import { createConfigurationSurface, createMementoSurface, type ConfigPort, type MementoPort } from "./resetConfiguration.js";
import type { Log } from "../util/log.js";

export const RESET_COMMAND_ID = "schaltpult.resetAll";
const WEBVIEW_ACK_TIMEOUT_MS = 1000;

/** The prompt port. Resolves with the accepted value, or undefined on cancel.
 * `validate` is the live validator (message = blocks acceptance). */
export type InputPromptPort = (spec: {
  title: string;
  prompt: string;
  validate(value: string): string | undefined;
}) => Promise<string | undefined>;

export type ResetAllDeps = {
  prompt: InputPromptPort;
  config: ConfigPort;
  workspaceState: MementoPort;
  globalState: MementoPort;
  /** Step 1: one-way latch on every live store (history, consent, caches, favorites,
   * dismissals, display modes). Must also cancel debounced timers. */
  latchStores(): void;
  /** Step 2: await each store's durable writer, ignoring failures. */
  drainStores(): Promise<void>;
  /** Step 3: set/clear the reset-in-progress flag the config handlers check. */
  setResetting(on: boolean): void;
  clearWebviewState(timeoutMs: number): Promise<WebviewStateClearResult>;
  log: Log;
  /** `showErrorMessage(text, { modal: true })`; resolves on any button or dismissal. */
  showModalError(text: string): Promise<unknown>;
  reloadWindow(): Promise<unknown>;
};

/** Copy for the quick-input widget (VS Code scope). */
function vscodeResetCopy(remote: boolean): ResetCopy {
  const userSettings = remote ? "user settings on this computer and on the remote" : "user settings of the current profile";
  return buildResetCopy({
    title: RESET_COPY_TITLE,
    removes: [
      `Removes Schaltpult ${userSettings} (every window of the profile) and this workspace's settings.`,
      "Removes Schaltpult's stored state for this workspace and the profile-wide display modes.",
    ],
    keeps: ["Other workspaces and other profiles are not affected."],
    endsWith: ["Open chats and running turns in this window end because the window reloads."],
  });
}

function webviewSurface(deps: ResetAllDeps): ResetSurface {
  return {
    name: "webview state",
    async clear(collector: ResetCollector): Promise<void> {
      let result: WebviewStateClearResult;
      try {
        result = await deps.clearWebviewState(WEBVIEW_ACK_TIMEOUT_MS);
      } catch (error) {
        result = "unavailable";
        collector.note(`webview state not cleared (${String(error)})`);
      }
      if (result !== "cleared") {
        collector.skip("webview state", "composer height", `webview state not cleared (${result})`);
        collector.note("webview state not cleared");
      }
    },
  };
}

/** Builds the command handler. Command arguments are ignored (no bypass). */
export function createResetAllCommand(deps: ResetAllDeps): () => Promise<void> {
  // In-progress latch, set when the prompt opens. Released only on cancel;
  // once a reset starts the window always reloads.
  const gate = createResetGate();
  const copy = vscodeResetCopy(deps.config.isRemote());

  return async function resetAll(): Promise<void> {
    if (!gate.tryEnter()) return;
    let entered: string | undefined;
    try {
      entered = await deps.prompt({
        title: copy.title,
        prompt: copy.prompt,
        // Empty input: no message (the prompt does not open in an error state).
        validate: (value) => (value === "" || isResetPhrase(value) ? undefined : "Type the phrase exactly as shown."),
      });
    } catch (error) {
      deps.log.error(`reset: prompt failed: ${String(error)}`);
      entered = undefined;
    }
    // The re-check after the prompt is the actual guard.
    if (!isResetPhrase(entered)) {
      gate.release();
      return;
    }
    // Committed: every path below ends in a window reload.
    await runReset({
      log: deps.log,
      latch: () => deps.latchStores(),
      drain: async () => {
        try {
          await deps.drainStores();
        } catch (error) {
          deps.log.warn(`reset: drain ignored failure: ${String(error)}`);
        }
      },
      quiesce: () => deps.setResetting(true),
      surfaces: [
        createConfigurationSurface(deps.config),
        createMementoSurface("workspaceState", deps.workspaceState),
        createMementoSurface("globalState", deps.globalState),
        webviewSurface(deps),
      ],
      report: async (outcome: ResetOutcome) => {
        const message = formatFailureMessage(outcome, "The window will reload now; run the command again to retry.");
        if (message === undefined) return;
        try {
          await deps.showModalError(message);
        } catch (error) {
          deps.log.error(`reset: error dialog failed: ${String(error)}`);
        }
      },
      restart: async () => {
        try {
          await deps.reloadWindow();
        } catch (error) {
          deps.log.error(`reset: window reload failed: ${String(error)}`);
          try {
            await deps.showModalError(
              `Schaltpult was reset, but the window could not be reloaded (${String(error)}). Reload the window manually (Developer: Reload Window).`,
            );
          } catch {
            // Nothing else to try; the log line above is the record.
          }
        }
      },
    });
  };
}
