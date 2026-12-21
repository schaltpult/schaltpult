// Extracted from ./serverProjectsApi.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 41-01: the durable project catalog over the real HTTP surface. A selection
// is only reported after the write succeeded, and a second server process over
// the same state root lists the identical opaque identity.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import type { StateDirInput } from "../src/server/agentDefinitionStoreSupport.js";

type ProjectRow = {
  id: string;
  displayName: string;
  chosenPath: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
  selected: boolean;
  active: boolean;
  liveChats: number;
};

type Listing = {
  catalog: { state: string; version?: number; diagnostics: string[]; error?: { kind: string; detail: string } };
  projects: ProjectRow[];
};

async function boot(stateDir: StateDirInput) {
  const runtime = await startStandalone({ port: 0, config: { kind: "default" }, stateDir });
  const url = new URL(runtime.url);
  const session = await fetch(`${url.origin}/api/session`, {
    method: "POST",
    headers: { origin: url.origin, "content-type": "application/json" },
    body: JSON.stringify({ token: url.hash.slice(1) }),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  const origin = url.origin;
  return {
    runtime,
    origin,
    cookie,
    async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
      const response = await fetch(`${origin}${path}`, {
        method: init.method ?? "GET",
        headers: { origin, cookie, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const text = await response.text();
      return { status: response.status, body: JSON.parse(text) as T };
    },
  };
}

describe("project catalog HTTP surface", () => {
  it("serves the shell for a project query and keeps the catalog non-authoritative", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const server = await boot(stateDir);
    try {
      const cached = await server.call<Listing>("/api/projects?cache=1");
      assert.equal(cached.status, 200);
      assert.equal(cached.body.catalog.state, "ready");
      assert.deepEqual(cached.body.projects, []);
      const shell = await fetch(`${server.origin}/?project=unknown-id`, { headers: { origin: server.origin, cookie: server.cookie } });
      assert.equal(shell.status, 200);
      assert.match(await shell.text(), /id="app"/);
      const listing = await server.call<Listing>("/api/projects");
      assert.deepEqual(listing.body.projects, []);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
