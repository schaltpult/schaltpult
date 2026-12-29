// Shared project runtime/catalog/temp-project fixture for the project suites.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectCatalog, type ProjectCatalog } from "../../src/server/projectCatalog.js";
import { createProjectRuntimes, type ProjectRuntimes } from "../../src/server/projects.js";
import type { ProjectRuntime } from "../../src/server/projectTypes.js";
import { noopLog, type Log } from "../../src/util/log.js";

/** An untracked temp directory with `prefix`. */
export async function tempDir(prefix = "acp-project-"): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/** An untracked canonical temp project directory with `prefix`. */
export async function tempProjectDir(prefix = "acp-project-"): Promise<string> {
  return realpath(await tempDir(prefix));
}

export type ProjectRuntimeFixture = {
  catalog: ProjectCatalog;
  projects: ProjectRuntimes;
  stateDir: string;
  /** Project dirs created through `selectRuntime`; removed by `dispose`. */
  projectDirs: string[];
  selectRuntime(prefix?: string): Promise<ProjectRuntime>;
  /** Retire every selected runtime's chats without removing the fixture dirs. */
  shutdown(): Promise<void>;
  /** Shut down/dispose every runtime and remove the fixture's temp dirs. */
  dispose(): Promise<void>;
};

export type NewProjectRuntimesOptions = {
  maxDisconnected?: number;
  stateDir?: string;
  log?: Log;
};

/** A project runtime map over a temp state root (owned unless `stateDir` is given). */
export async function newProjectRuntimes(
  options: NewProjectRuntimesOptions = {},
): Promise<ProjectRuntimeFixture> {
  const log = options.log ?? noopLog;
  const ownsStateDir = options.stateDir === undefined;
  const stateDir = options.stateDir ?? await tempDir("acp-catalog-");
  const catalog = createProjectCatalog({ stateDir, log });
  const projects = createProjectRuntimes(
    catalog,
    options.maxDisconnected === undefined
      ? {}
      : { tabContextLimits: { maxDisconnected: options.maxDisconnected } },
  );
  const projectDirs: string[] = [];
  const select = async (prefix = "acp-project-"): Promise<ProjectRuntime> =>
    selectRuntime(projects, prefix, projectDirs);
  const shutdown = async (): Promise<void> => {
    for (const runtime of projects.all()) {
      try { await runtime.shutdown(); } catch { /* cleanup after a failing assertion */ }
    }
  };
  return {
    catalog,
    projects,
    stateDir,
    projectDirs,
    selectRuntime: select,
    shutdown,
    async dispose() {
      await shutdown();
      for (const runtime of projects.all()) {
        try { runtime.dispose(); } catch { /* cleanup after a failing assertion */ }
      }
      if (ownsStateDir) await rm(stateDir, { recursive: true, force: true });
      for (const dir of projectDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/** Select a fresh temp project directory into `projects`; `dirs` records it for cleanup. */
export async function selectRuntime(
  projects: ProjectRuntimes,
  prefix = "acp-project-",
  dirs?: string[],
): Promise<ProjectRuntime> {
  const dir = await tempProjectDir(prefix);
  dirs?.push(dir);
  const selected = await projects.select(dir);
  if (!selected.ok) throw new Error(`selection failed: ${selected.reason}`);
  return projects.get(selected.projectId)!;
}
