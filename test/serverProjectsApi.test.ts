// 41-01: the durable project catalog over the real HTTP surface. A selection
// is only reported after the write succeeded, and a second server process over
// the same state root lists the identical opaque identity.

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { resolveStateDir } from "../src/server/projectCatalog.js";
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

type SelectBody = { projectId: string; canonicalDir: string; existed: boolean; error?: string };

type OpenBody = {
  projectId: string;
  displayName: string;
  chosenPath: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  persisted: boolean;
  diagnostic?: string;
  error?: string;
};

type ForgetBody = { ok?: boolean; error?: string };

describe("project catalog HTTP surface", () => {
  it("persists a selection and a second server process lists the same identity", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const canonical = await realpath(chosen);
    const first = await boot(stateDir);
    let projectId: string;
    try {
      const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: `${chosen}/.` } });
      assert.equal(selected.status, 200);
      assert.equal(selected.body.existed, false);
      assert.equal(selected.body.canonicalDir, canonical);
      projectId = selected.body.projectId;
      assert.match(projectId, /^[A-Za-z0-9_-]{22}$/);

      const stored = JSON.parse(await readFile(join(stateDir, "projects.json"), "utf8")) as { version: unknown; projects: Array<{ id: string; canonicalDir: string }> };
      assert.equal(stored.version, 1);
      assert.deepEqual(stored.projects.map(record => record.id), [projectId]);

      const listing = await first.call<Listing>("/api/projects");
      assert.equal(listing.status, 200);
      assert.equal(listing.body.catalog.state, "ready");
      assert.equal(listing.body.catalog.version, 1);
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].id, projectId);
      assert.equal(listing.body.projects[0].canonicalDir, canonical);
      assert.equal(listing.body.projects[0].directory, "available");
      assert.equal(listing.body.projects[0].selected, true);
      assert.equal(listing.body.projects[0].active, false);
      assert.equal(listing.body.projects[0].liveChats, 0);
    } finally {
      await first.runtime.dispose();
    }

    // A fresh process over the same state root: the record survives, the
    // runtime does not (listing must never construct one).
    const second = await boot(stateDir);
    try {
      const listing = await second.call<Listing>("/api/projects");
      assert.equal(listing.status, 200);
      assert.equal(listing.body.catalog.state, "ready");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].id, projectId!);
      assert.equal(listing.body.projects[0].directory, "available");
      assert.equal(listing.body.projects[0].selected, false);
      assert.equal(listing.body.projects[0].liveChats, 0);

      // Listing twice still creates nothing.
      await second.call<Listing>("/api/projects");
      const again = await second.call<Listing>("/api/projects");
      assert.equal(again.body.projects[0].selected, false);
    } finally {
      await second.runtime.dispose();
    }
  });

  it("selecting one canonical directory twice reports existed false then true", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const dir = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(stateDir);
    try {
      const once = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: dir } });
      const alias = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: `${dir}/.` } });
      assert.equal(once.status, 200);
      assert.equal(alias.status, 200);
      assert.equal(once.body.existed, false);
      assert.equal(alias.body.existed, true);
      assert.equal(alias.body.projectId, once.body.projectId);
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("refuses a selection the catalog cannot persist and reports no project", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const server = await boot(stateDir);
    try {
      const missing = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: join(stateDir, "no-such-directory") } });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.error, "not-found");
      const listing = await server.call<Listing>("/api/projects");
      assert.deepEqual(listing.body.projects, []);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("GET /api/projects without a session cookie is 401", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const server = await boot(stateDir);
    try {
      const response = await fetch(`${server.origin}/api/projects`, { headers: { origin: server.origin } });
      assert.equal(response.status, 401);
    } finally {
      await server.runtime.dispose();
    }
  });
  it("treats a query-string project value as a display-only hint", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    // A fresh process holds no runtime for the saved row.
    const server = await boot(stateDir);
    try {
      const before = await server.call<Listing>("/api/projects");
      assert.equal(before.body.projects.length, 1);
      assert.equal(before.body.projects[0].selected, false);

      const queryOnly = await server.call<OpenBody>(`/api/projects/open?projectId=${projectId}`, { method: "POST" });
      assert.equal(queryOnly.status, 400);

      for (const hint of ["%2e%2e%2fetc", "a&project=b", "unknown-id"]) {
        const shell = await fetch(`${server.origin}/?project=${hint}`, { headers: { origin: server.origin, cookie: server.cookie } });
        assert.equal(shell.status, 200);
        assert.match(await shell.text(), /id="app"/);
      }

      const after = await server.call<Listing>(`/api/projects?project=${projectId}`);
      assert.deepEqual(after.body, before.body);
      assert.equal(after.body.projects[0].selected, false);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });
  it("a relative state-root override refuses selection with 500 and creates nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(resolveStateDir({ SCHALTPULT_STATE_DIR: "relative-state-dir" }));
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: dir } });
      assert.equal(selected.status, 500);
      assert.equal(selected.body.error, "catalog-error");
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.catalog.state, "error");
      assert.deepEqual(listing.body.projects, []);
      await assert.rejects(stat(join(process.cwd(), "relative-state-dir")), (error: NodeJS.ErrnoException) => error.code === "ENOENT");
      assert.deepEqual(await readdir(dir), []);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("an unknown catalog version is reported as a catalog error and never rewritten", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const file = join(stateDir, "projects.json");
    const payload = `${JSON.stringify({ version: 2, projects: [] }, null, 2)}\n`;
    await writeFile(file, payload);
    const dir = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(stateDir);
    try {
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.catalog.state, "error");
      assert.ok((listing.body.catalog.error?.detail ?? "").length > 0);
      assert.deepEqual(listing.body.projects, []);
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: dir } });
      assert.equal(selected.status, 500);
      assert.equal(selected.body.error, "catalog-error");
      assert.equal(await readFile(file, "utf8"), payload);
    } finally {
      await server.runtime.dispose();
    }
  });

  it("opens a saved project by id and reports the durable timestamp refresh", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const canonical = await realpath(chosen);
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
      const projectId = selected.body.projectId;
      const opened = await server.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      assert.equal(opened.status, 200);
      assert.equal(opened.body.projectId, projectId);
      assert.equal(opened.body.canonicalDir, canonical);
      assert.equal(opened.body.persisted, true);
      assert.equal(opened.body.diagnostic, undefined);
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].id, projectId);
      assert.equal(listing.body.projects[0].selected, true);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("a failed lastOpenedAt refresh still opens with persisted false and a diagnostic", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
      const projectId = selected.body.projectId;
      let opened: { status: number; body: OpenBody };
      await chmod(stateDir, 0o500);
      try {
        opened = await server.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      } finally {
        await chmod(stateDir, 0o700);
      }
      assert.equal(opened.status, 200);
      assert.equal(opened.body.persisted, false);
      assert.ok((opened.body.diagnostic ?? "").length > 0);
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects[0].selected, true);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("refuses to reopen a saved project whose directory is gone and retains the row", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
      const projectId = selected.body.projectId;
      await rm(chosen, { recursive: true, force: true });
      const opened = await server.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      assert.equal(opened.status, 409);
      assert.equal(opened.body.error, "project-missing");
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].id, projectId);
      assert.equal(listing.body.projects[0].directory, "missing");
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("refuses to follow a retargeted alias and keeps the saved canonical path", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const root = await mkdtemp(join(tmpdir(), "acp-projects-api-alias-"));
    const project = join(root, "project");
    const other = join(root, "other");
    await mkdir(project);
    await mkdir(other);
    const canonical = await realpath(project);
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: project } });
      const projectId = selected.body.projectId;
      assert.equal(selected.body.canonicalDir, canonical);
      // Replace the saved path with a symlink to a different directory.
      await rm(project, { recursive: true, force: true });
      await symlink(other, project);
      assert.notEqual(await realpath(project), canonical);
      const opened = await server.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      assert.equal(opened.status, 409);
      assert.equal(opened.body.error, "project-missing");
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects[0].canonicalDir, canonical);
      assert.equal(listing.body.projects[0].selected, true);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects unknown ids and non-projectId bodies without creating a runtime", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    const second = await boot(stateDir);
    try {
      const unknown = await second.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId: "no-such-project" } });
      assert.equal(unknown.status, 404);
      assert.equal(unknown.body.error, "unknown-project");
      const extra = await second.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId, directory: chosen } });
      assert.equal(extra.status, 400);
      const listing = await second.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].selected, false);
    } finally {
      await second.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("coalesces concurrent opens and selects to one persisted project id", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    const second = await boot(stateDir);
    try {
      const results = await Promise.all([
        second.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } }),
        second.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } }),
        second.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } }),
        second.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } }),
      ]);
      assert.deepEqual(results.map(result => result.status), [200, 200, 200, 200]);
      assert.equal(new Set(results.map(result => result.body.projectId)).size, 1);
      const listing = await second.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].selected, true);
    } finally {
      await second.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("forgets a missing row durably", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    await rm(chosen, { recursive: true, force: true });
    // A fresh process holds no runtime for the row: only the dead row remains.
    const server = await boot(stateDir);
    try {
      const forgotten = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      assert.equal(forgotten.status, 200);
      assert.equal(forgotten.body.ok, true);
      const listing = await server.call<Listing>("/api/projects");
      assert.deepEqual(listing.body.projects, []);
      const stored = JSON.parse(await readFile(join(stateDir, "projects.json"), "utf8")) as { projects: unknown[] };
      assert.deepEqual(stored.projects, []);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("refuses to forget a project that has a runtime", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
      const projectId = selected.body.projectId;
      const forgotten = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      assert.equal(forgotten.status, 409);
      assert.equal(forgotten.body.error, "project-in-use");
      const listing = await server.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("refuses to forget an available directory even without a runtime", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    const second = await boot(stateDir);
    try {
      const forgotten = await second.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      assert.equal(forgotten.status, 409);
      assert.equal(forgotten.body.error, "project-in-use");
      const listing = await second.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
    } finally {
      await second.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(chosen, { recursive: true, force: true });
    }
  });

  it("rejects an unknown forget id and a body with extra keys", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const server = await boot(stateDir);
    try {
      const unknown = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId: "no-such-project" } });
      assert.equal(unknown.status, 404);
      assert.equal(unknown.body.error, "unknown-project");
      const extra = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId: "x", directory: "/tmp" } });
      assert.equal(extra.status, 400);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });

  it("a failed durable delete reports 500 and keeps the row listed", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-projects-api-state-"));
    const chosen = await mkdtemp(join(tmpdir(), "acp-projects-api-dir-"));
    const first = await boot(stateDir);
    const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: chosen } });
    const projectId = selected.body.projectId;
    await first.runtime.dispose();
    await rm(chosen, { recursive: true, force: true });
    const second = await boot(stateDir);
    try {
      let forgotten: { status: number; body: ForgetBody };
      await chmod(stateDir, 0o500);
      try {
        forgotten = await second.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      } finally {
        await chmod(stateDir, 0o700);
      }
      assert.equal(forgotten.status, 500);
      assert.equal(forgotten.body.error, "write-failed");
      const listing = await second.call<Listing>("/api/projects");
      assert.equal(listing.body.projects.length, 1);
      assert.equal(listing.body.projects[0].id, projectId);
    } finally {
      await second.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
});
