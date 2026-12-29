// Reset-all: configuration and memento clearing over injected ports. No
// `vscode` import: src/vscode/resetAllPorts.ts binds the real API, tests bind
// fakes. Layer rules (spec sections 2 and 3):
//   - keys come from contributes.configuration at runtime;
//   - Global and Workspace layers are cleared wherever inspect() reports a value;
//   - the Workspace-folder layer only for keys whose scope allows folder values;
//   - in a remote window one Global removal can leave a second user-level value,
//     so the removal repeats (at most twice) with an inspect re-check and a
//     bounded wait for the change event;
//   - a policy-locked value is a skip, not a failure.

import type { ResetCollector, ResetSurface } from "../application/resetAll.js";
import { errorMessage } from "../util/errorMessage.js";

type ConfigKeyInfo = {
  /** Full key, e.g. "schaltpult.agents". */
  key: string;
  /** Contributed scope; "window" when absent. */
  scope: string;
};

export type ConfigInspection = {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
  globalLanguageValue?: unknown;
  workspaceLanguageValue?: unknown;
  workspaceFolderLanguageValue?: unknown;
  languageIds?: readonly string[];
};

export type ConfigLayer = "global" | "workspace" | "folder";

export type ConfigScopeArg = { resource?: unknown; languageId?: string };

export type ConfigPort = {
  /** Every contributed key with its scope (from packageJSON). */
  keys(): readonly ConfigKeyInfo[];
  inspect(key: string, scope?: ConfigScopeArg): ConfigInspection | undefined;
  /** Update `key` to undefined at `layer`; rejects on failure. */
  update(key: string, layer: ConfigLayer, scope?: ConfigScopeArg): Promise<void>;
  folders(): readonly { name: string; resource: unknown }[];
  /** True in a remote window (Remote-SSH, WSL, Dev Container, Codespaces). */
  isRemote(): boolean;
  /** Resolves on the next change event affecting `key`, or after `timeoutMs`. */
  waitForChange(key: string, timeoutMs: number): Promise<void>;
};

const CONFIG_WAIT_MS = 1000;
const MAX_REMOTE_GLOBAL_REMOVALS = 2;

const FOLDER_SCOPES: ReadonlySet<string> = new Set(["resource", "language-overridable", "machine-overridable"]);

/** Read the contributed keys from `packageJSON.contributes.configuration`
 * (an object or an array of objects, each with `properties`). */
export function readContributedConfigKeys(packageJSON: unknown): ConfigKeyInfo[] {
  const contributes = (packageJSON as { contributes?: { configuration?: unknown } } | undefined)?.contributes;
  const configuration = contributes?.configuration;
  const blocks = Array.isArray(configuration) ? configuration : configuration === undefined ? [] : [configuration];
  const out: ConfigKeyInfo[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const properties = (block as { properties?: Record<string, unknown> } | undefined)?.properties;
    if (properties === undefined || typeof properties !== "object") continue;
    for (const [key, schema] of Object.entries(properties)) {
      if (seen.has(key)) continue;
      seen.add(key);
      const scope = (schema as { scope?: unknown } | undefined)?.scope;
      out.push({ key, scope: typeof scope === "string" ? scope : "window" });
    }
  }
  return out;
}

function isPolicyError(error: unknown): boolean {
  return /polic/i.test(errorMessage(error));
}

function layerValue(inspection: ConfigInspection | undefined, layer: ConfigLayer, language: boolean): unknown {
  if (inspection === undefined) return undefined;
  if (layer === "global") return language ? inspection.globalLanguageValue : inspection.globalValue;
  if (layer === "workspace") return language ? inspection.workspaceLanguageValue : inspection.workspaceValue;
  return language ? inspection.workspaceFolderLanguageValue : inspection.workspaceFolderValue;
}

export function createConfigurationSurface(port: ConfigPort): ResetSurface {
  return {
    name: "configuration",
    async clear(collector: ResetCollector): Promise<void> {
      const remote = port.isRemote();
      for (const info of port.keys()) {
        // Keys are independent: one rejection never stops the others.
        await clearKey(port, info, remote, collector);
      }
    },
  };
}

async function clearKey(port: ConfigPort, info: ConfigKeyInfo, remote: boolean, collector: ResetCollector): Promise<void> {
  const { key, scope } = info;
  const label = (layer: string, extra = ""): string => `${key} (${layer}${extra})`;

  /** Remove at one layer until the layer's value is gone. */
  const clearLayer = async (
    layer: ConfigLayer,
    scopeArg: ConfigScopeArg | undefined,
    max: number,
    title: string,
  ): Promise<void> => {
    const language = scopeArg?.languageId !== undefined;
    let removals = 0;
    while (layerValue(port.inspect(key, scopeArg), layer, language) !== undefined && removals < max) {
      removals += 1;
      try {
        await port.update(key, layer, scopeArg);
      } catch (error) {
        if (isPolicyError(error)) {
          collector.skip("configuration", label(title), "value is set by policy");
        } else {
          collector.fail("configuration", label(title), error);
        }
        return;
      }
      // inspect() after an awaited update can lag behind the change event.
      if (layerValue(port.inspect(key, scopeArg), layer, language) !== undefined) {
        await port.waitForChange(key, CONFIG_WAIT_MS);
      }
    }
    if (layerValue(port.inspect(key, scopeArg), layer, language) !== undefined) {
      collector.fail("configuration", label(title), `value still defined after ${removals} removal(s)`);
    }
  };

  const globalMax = remote ? MAX_REMOTE_GLOBAL_REMOVALS : 1;
  await clearLayer("global", undefined, globalMax, "user");
  await clearLayer("workspace", undefined, 1, "workspace");

  if (FOLDER_SCOPES.has(scope)) {
    for (const folder of port.folders()) {
      await clearLayer("folder", { resource: folder.resource }, 1, `folder ${folder.name}`);
    }
  } else if (port.folders().length > 0) {
    collector.skip("configuration", label("folder"), `scope "${scope}" has no folder layer`);
  }

  if (scope === "language-overridable") {
    const languages = port.inspect(key)?.languageIds ?? [];
    for (const languageId of languages) {
      await clearLayer("global", { languageId }, 1, `user [${languageId}]`);
      await clearLayer("workspace", { languageId }, 1, `workspace [${languageId}]`);
    }
  }
}

// ------------------------------------------------------------------ mementos

export type MementoPort = {
  keys(): readonly string[];
  update(key: string, value: undefined): PromiseLike<void> | void;
};

/** Clear every key `keys()` reports; independent keys keep going on failure. */
export function createMementoSurface(name: string, memento: MementoPort): ResetSurface {
  return {
    name,
    async clear(collector: ResetCollector): Promise<void> {
      for (const key of [...memento.keys()]) {
        try {
          await memento.update(key, undefined);
        } catch (error) {
          collector.fail(name, key, error);
        }
      }
    },
  };
}
