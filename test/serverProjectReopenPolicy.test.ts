// Phase 41 Nyquist audit: behavioral gaps in the saved-project reopen policy.
// Each case drives the real HTTP surface over a temporary state root.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";

type ProjectRow = {
  id: string;
  displayName: string;
  canonicalDir: string;
  directory: "available" | "missing" | "unreachable";
  selected: boolean;
};

type Listing = { catalog: { state: string }; projects: ProjectRow[] };
type SelectBody = { projectId: string; canonicalDir: string; existed: boolean; error?: string };
type OpenBody = { projectId: string; canonicalDir: string; persisted: boolean; error?: string };
type ForgetBody = { ok?: boolean; error?: string };

async function boot(stateDir: string) {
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
    async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: T }> {
      const response = await fetch(`${origin}${path}`, {
        method: init.method ?? "GET",
        headers: { origin, cookie, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      return { status: response.status, body: JSON.parse(await response.text()) as T };
    },
  };
}

describe("phase 41 reopen policy gaps", () => {
  it("a moved directory leaves the old row missing and its new path becomes a new project", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-move-"));
    const oldPath = join(root, "project");
    const newPath = join(root, "moved-project");
    await mkdir(oldPath);
    const server = await boot(stateDir);
    let oldId = "";
    let newId = "";
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: oldPath } });
      assert.equal(selected.status, 200);
      oldId = selected.body.projectId;
      await rename(oldPath, newPath);

      const moved = await server.call<Listing>("/api/projects");
      const oldRow = moved.body.projects.find(row => row.id === oldId);
      assert.ok(oldRow, "the old row is retained");
      assert.equal(oldRow.directory, "missing");

      const reselected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: newPath } });
      assert.equal(reselected.status, 200);
      assert.equal(reselected.body.existed, false);
      assert.notEqual(reselected.body.projectId, oldId, "a move is a new project, never a silent re-point");
      newId = reselected.body.projectId;

      const listed = await server.call<Listing>("/api/projects");
      assert.equal(listed.body.projects.length, 2);
      assert.equal(listed.body.projects.filter(row => row.id === oldId)[0]?.directory, "missing");

      // This process still owns the old runtime, so the row is in use until restart.
      const inUse = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId: oldId } });
      assert.equal(inUse.status, 409);
      assert.equal(inUse.body.error, "project-in-use");
    } finally {
      await server.runtime.dispose();
    }

    // After restart the old runtime is gone; the retained missing row is forgettable.
    const restarted = await boot(stateDir);
    try {
      const forgotten = await restarted.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId: oldId } });
      assert.equal(forgotten.status, 200, "the retained missing row stays explicitly forgettable");
      const after = await restarted.call<Listing>("/api/projects");
      assert.deepEqual(after.body.projects.map(row => row.id), [newId]);
    } finally {
      await restarted.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a replacement directory at the saved canonical path reopens the same project identity", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-reopen-replace-")));
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: dir } });
      const projectId = selected.body.projectId;
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir);

      const opened = await server.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      assert.equal(opened.status, 200, "path identity, not inode identity, reopens the current directory");
      assert.equal(opened.body.projectId, projectId);
      assert.equal(opened.body.canonicalDir, dir);
      assert.equal(opened.body.persisted, true);
      const listed = await server.call<Listing>("/api/projects");
      assert.equal(listed.body.projects.find(row => row.id === projectId)?.selected, true);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("a retargeted alias is listed as missing and is forgettable after restart", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-alias-"));
    const savedPath = join(root, "project");
    const otherPath = join(root, "other");
    await mkdir(savedPath);
    const first = await boot(stateDir);
    let projectId = "";
    try {
      const selected = await first.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: savedPath } });
      assert.equal(selected.status, 200);
      projectId = selected.body.projectId;
    } finally {
      await first.runtime.dispose();
    }

    // Replace the saved canonical directory with an alias to a different one.
    await rm(savedPath, { recursive: true, force: true });
    await mkdir(otherPath);
    await symlink(otherPath, savedPath);

    const restarted = await boot(stateDir);
    try {
      const listed = await restarted.call<Listing>("/api/projects");
      assert.equal(listed.body.projects.find(row => row.id === projectId)?.directory, "missing");
      const opened = await restarted.call<OpenBody>("/api/projects/open", { method: "POST", body: { projectId } });
      assert.equal(opened.status, 409);
      assert.equal(opened.body.error, "project-missing");
      const forgotten = await restarted.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      assert.equal(forgotten.status, 200);
      assert.equal(forgotten.body.ok, true);
      const after = await restarted.call<Listing>("/api/projects");
      assert.deepEqual(after.body.projects, []);
    } finally {
      await restarted.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a live project stays in use after its canonical alias is retargeted", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const root = await mkdtemp(join(tmpdir(), "acp-reopen-alias-live-"));
    const savedPath = join(root, "project");
    const otherPath = join(root, "other");
    await mkdir(savedPath);
    const server = await boot(stateDir);
    try {
      const selected = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: savedPath } });
      const projectId = selected.body.projectId;
      await rm(savedPath, { recursive: true, force: true });
      await mkdir(otherPath);
      await symlink(otherPath, savedPath);

      const forgotten = await server.call<ForgetBody>("/api/projects/forget", { method: "POST", body: { projectId } });
      assert.equal(forgotten.status, 409);
      assert.equal(forgotten.body.error, "project-in-use");
      const listed = await server.call<Listing>("/api/projects");
      assert.equal(listed.body.projects.length, 1);
      assert.equal(listed.body.projects[0].id, projectId);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  });

  it("Unicode display names round-trip verbatim without normalization", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-reopen-unicode-")));
    const stored = "Cafe\u0301 项目 <b>&";
    await writeFile(join(stateDir, "projects.json"), JSON.stringify({
      version: 1,
      projects: [{
        id: "project-unicode",
        displayName: stored,
        chosenPath: dir,
        canonicalDir: dir,
        createdAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
      }],
    }));
    const server = await boot(stateDir);
    try {
      const listed = await server.call<Listing>("/api/projects");
      assert.equal(listed.status, 200);
      const row = listed.body.projects.find(candidate => candidate.id === "project-unicode");
      assert.ok(row);
      assert.equal(row.displayName, stored);
      assert.equal([...row.displayName].length, [...stored].length, "no normalization of code points");
      const written = JSON.parse(await readFile(join(stateDir, "projects.json"), "utf8")) as { projects: Array<{ displayName: string }> };
      assert.equal(written.projects[0].displayName, stored);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("listing saved projects never creates an entry inside a project repository", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-reopen-state-"));
    const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-reopen-write-")));
    await mkdir(join(dir, "src"));
    const before = await readdir(dir);
    const server = await boot(stateDir);
    try {
      await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: dir } });
      await server.call<Listing>("/api/projects");
      await server.call<Listing>("/api/projects");
      assert.deepEqual(await readdir(dir), before);
      assert.equal(before.includes("projects.json"), false);
    } finally {
      await server.runtime.dispose();
      await rm(stateDir, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });
});
