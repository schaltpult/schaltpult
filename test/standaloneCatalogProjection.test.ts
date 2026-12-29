// 40-WR-01: the browser catalog projection never carries agent definition env values —
// agents.json env is the documented credential slot (AM-02/AM-10 exclude it
// from consent identity and diagnostics; the HTTP surface must match).

import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { loginCookie, selectProject } from "./support/standaloneApi.js";

const SECRET = "sk-live-should-never-reach-the-browser";

describe("standalone catalog HTTP projection", () => {
  it("omits env values while keeping the display fields", async () => {
    let project = "";
    const runtime = await startIsolatedStandalone({
      port: 0,
      tmpPrefix: "acp-catalog-http-",
      prepare: async paths => {
        project = await paths.projectDir();
        await writeFile(join(paths.root, "agents.json"), JSON.stringify({
          leaked: {
            command: "leaked-agent",
            args: ["--flag"],
            env: { API_KEY: SECRET },
            displayName: "Leaked Agent",
          },
        }));
      },
    });
    try {
      const origin = new URL(runtime.url).origin;
      const cookie = await loginCookie(origin, runtime.url);
      const { projectId } = await selectProject(origin, cookie, project);
      const catalog = await fetch(`${origin}/api/projects/${projectId}/catalog`, { headers: { cookie } });
      assert.equal(catalog.status, 200);
      const body = await catalog.text();
      assert.doesNotMatch(body, new RegExp(SECRET));
      const parsed = JSON.parse(body) as { entries: Array<{ name: string; agentDefinition: Record<string, unknown> }> };
      const leaked = parsed.entries.find(entry => entry.name === "leaked");
      assert.deepEqual(leaked?.agentDefinition, { command: "leaked-agent", args: ["--flag"], displayName: "Leaked Agent" });
      assert.equal("env" in (leaked?.agentDefinition ?? {}), false);
    } finally {
      await runtime.dispose();
    }
  });
});
