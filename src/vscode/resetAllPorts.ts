// Real `vscode` bindings for the reset-all command (resetAll.ts stays
// vscode-free so tests drive it with fakes).

import * as vscode from "vscode";
import { isResetPhrase } from "../application/resetAll.js";
import type { InputPromptPort } from "./resetAll.js";
import {
  readContributedConfigKeys,
  type ConfigLayer,
  type ConfigPort,
  type ConfigScopeArg,
  type MementoPort,
} from "./resetConfiguration.js";

const SECTION = "schaltpult";

/** The typed-phrase input box. Starts empty (no value, no placeholder, no
 * remembered input); acceptance of a non-matching value keeps the prompt open. */
export function createInputBoxPrompt(): InputPromptPort {
  return ({ title, prompt, validate }) =>
    new Promise<string | undefined>((resolve) => {
      const box = vscode.window.createInputBox();
      box.title = title;
      box.prompt = prompt;
      box.value = "";
      box.ignoreFocusOut = true;
      let settled = false;
      const finish = (value: string | undefined): void => {
        if (settled) return;
        settled = true;
        resolve(value);
        box.dispose();
      };
      const show = (value: string): void => {
        const message = validate(value);
        box.validationMessage = message === undefined ? undefined : { message, severity: vscode.InputBoxValidationSeverity.Error };
      };
      box.onDidChangeValue(show);
      box.onDidAccept(() => {
        const value = box.value;
        if (isResetPhrase(value)) {
          finish(value);
          return;
        }
        // Invalid entry: stay open so the user can correct or cancel.
        box.validationMessage = {
          message: "Type the phrase exactly as shown.",
          severity: vscode.InputBoxValidationSeverity.Error,
        };
      });
      box.onDidHide(() => finish(undefined));
      box.show();
    });
}

function scopeOf(scope: ConfigScopeArg | undefined): vscode.ConfigurationScope | undefined {
  if (scope === undefined) return undefined;
  if (scope.languageId !== undefined) return { languageId: scope.languageId };
  return scope.resource as vscode.Uri | undefined;
}

// Resolved at call time: the extension module is loaded under partial `vscode` stubs in tests.
function targetOf(layer: ConfigLayer): vscode.ConfigurationTarget {
  switch (layer) {
    case "global": return vscode.ConfigurationTarget.Global;
    case "workspace": return vscode.ConfigurationTarget.Workspace;
    case "folder": return vscode.ConfigurationTarget.WorkspaceFolder;
  }
}

const shortKey = (key: string): string => (key.startsWith(`${SECTION}.`) ? key.slice(SECTION.length + 1) : key);

export function createVscodeConfigPort(packageJSON: unknown): ConfigPort {
  return {
    keys: () => readContributedConfigKeys(packageJSON),
    inspect: (key, scope) =>
      vscode.workspace.getConfiguration(SECTION, scopeOf(scope)).inspect(shortKey(key)),
    update: async (key, layer, scope) => {
      await vscode.workspace
        .getConfiguration(SECTION, scopeOf(scope))
        .update(shortKey(key), undefined, targetOf(layer), scope?.languageId !== undefined);
    },
    folders: () => (vscode.workspace.workspaceFolders ?? []).map((f) => ({ name: f.name, resource: f.uri })),
    isRemote: () => vscode.env.remoteName !== undefined,
    waitForChange: (key, timeoutMs) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(done, timeoutMs);
        const listener = vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration(key)) done();
        });
        function done(): void {
          clearTimeout(timer);
          listener.dispose();
          resolve();
        }
      }),
  };
}

export function createVscodeMementoPort(memento: vscode.Memento): MementoPort {
  return {
    keys: () => memento.keys(),
    update: (key, value) => memento.update(key, value),
  };
}
