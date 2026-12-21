// 40-WR-01: the browser catalog projection never carries agent definition env values —
// agents.json env is the documented credential slot (AM-02/AM-10 exclude it
// from consent identity and diagnostics; the HTTP surface must match).

import { strict as assert } from "node:assert";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";

const SECRET = "sk-live-should-never-reach-the-browser";

describe("standalone catalog HTTP projection", () => {
  it("omits env values while keeping the display fields", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "acp-catalog-http-"));
    const configPath = join(configDir, "agents.json");
    const project = await realpath(await mkdtemp(join(tmpdir(), "acp-catalog-project-")));
    await writeFile(configPath, JSON.stringify({
      leaked: {
        command: "leaked-agent",
        args: ["--flag"],
        env: { API_KEY: SECRET },
        displayName: "Leaked Agent",
      },
    }));
    // 41-01: selection persists into an application state root; keep it in a
    // temp directory, never the developer's home.
    const stateDir = await mkdtemp(join(tmpdir(), "acp-catalog-state-"));
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
    try {
      const url = new URL(runtime.url);
      const origin = url.origin;
      const redeem = await fetch(`${origin}/api/session`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ token: url.hash.slice(1) }),
      });
      assert.equal(redeem.status, 200);
      const cookie = redeem.headers.get("set-cookie")!.split(";")[0];
      const select = await fetch(`${origin}/api/projects/select`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory: project }),
      });
      assert.equal(select.status, 200);
      const { projectId } = await select.json() as { projectId: string };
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
