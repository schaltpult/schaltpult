// 47 (NAV-01): many roots per project. The project runtime holds one in-flight
// launch guard per agent — a same-agent double click never spawns twice, while a
// second root may start a different agent concurrently. The old one-live-chat
// contract (40-A1) is replaced deliberately; stop/shutdown are untouched.

import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProjectRuntimes, type ProjectRuntimes } from "../src/server/projects.js";
import { createProjectCatalog } from "../src/server/projectCatalog.js";
import { noopLog } from "../src/util/log.js";


async function selectRuntime(projects: ProjectRuntimes, prefix: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  const selected = await projects.select(dir);
  assert.equal(selected.ok, true);
  if (!selected.ok) throw new Error("selection failed");
  return projects.get(selected.projectId)!;
}

async function newProjects(): Promise<ProjectRuntimes> {
  const catalog = createProjectCatalog({ stateDir: await mkdtemp(join(tmpdir(), "acp-catalog-")), log: noopLog });
  return createProjectRuntimes(catalog);
}

describe("project launch guard", () => {
  it("refuses a second in-flight launch of the same agent and re-admits after it settles", async () => {
    const runtime = await selectRuntime(await newProjects(), "acp-project-launch-");

    assert.equal(runtime.beginLaunch("agent-a"), true, "the first view starts");
    assert.equal(runtime.beginLaunch("agent-a"), false, "a duplicate launch of the same agent cannot start");
    runtime.endLaunch("agent-a");
    assert.equal(runtime.beginLaunch("agent-a"), true, "a settled launch re-admits the same agent");
    runtime.endLaunch("agent-a");
  });

  it("admits two different agents concurrently in one project", async () => {
    const runtime = await selectRuntime(await newProjects(), "acp-project-launch-agents-");

    assert.equal(runtime.beginLaunch("agent-a"), true, "root A starts launching");
    assert.equal(runtime.beginLaunch("agent-b"), true, "root B may start while root A launches");
    // A second click on the still-in-flight root A is still refused.
    assert.equal(runtime.beginLaunch("agent-a"), false);
    runtime.endLaunch("agent-a");
    runtime.endLaunch("agent-b");
    assert.equal(runtime.beginLaunch("agent-a"), true, "both guards settled");
    assert.equal(runtime.beginLaunch("agent-b"), true);
    runtime.endLaunch("agent-a");
    runtime.endLaunch("agent-b");
  });

  it("keeps the guard per project", async () => {
    const projects = await newProjects();
    const first = await selectRuntime(projects, "acp-project-launch-a-");
    const second = await selectRuntime(projects, "acp-project-launch-b-");

    assert.equal(first.beginLaunch("agent-a"), true);
    assert.equal(second.beginLaunch("agent-a"), true, "another project is unaffected");
    first.endLaunch("agent-a");
    second.endLaunch("agent-a");
  });
});
