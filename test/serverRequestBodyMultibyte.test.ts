// A multibyte request body split across chunk boundaries must decode once.
// Each case sends valid JSON whose string contains "é", split between the two
// UTF-8 bytes, to one of the bounded string-body routes.

import { strict as assert } from "node:assert";
import http from "node:http";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { disposeHttpServer, redeemCookie, startHttpServer } from "./support/httpServer.js";

type HttpResult = { status: number; body: string };

function postSplitBody(port: number, path: string, cookie: string, bodyText: string): Promise<HttpResult> {
  const body = Buffer.from(bodyText, "utf8");
  const charBytes = Buffer.from("é", "utf8");
  const at = body.indexOf(charBytes);
  assert.ok(at >= 0, "test body must carry the multibyte character");
  const chunks = [body.subarray(0, at + 1), body.subarray(at + 1)];
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        cookie,
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      },
    }, (res) => {
      const received: Buffer[] = [];
      res.on("data", chunk => received.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(received).toString("utf8") }));
    });
    req.on("error", reject);
    void (async () => {
      for (const chunk of chunks) {
        req.write(chunk);
        await new Promise(resolveWrite => setTimeout(resolveWrite, 10));
      }
      req.end();
    })();
  });
}

async function start(root: string) {
  await writeFile(join(root, "agents.json"), "{}");
  const handle = await startHttpServer({ root });
  const cookie = await redeemCookie(handle.port, handle.server.bootstrapToken);
  return { server: handle.server, port: handle.port, cookie, stateDir: join(root, "state") };
}

async function withRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "acp-multibyte-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("bounded body reader multibyte chunks", () => {
  it("POST /api/projects/select decodes a project path split inside é", async () => {
    await withRoot(async (root) => {
      const projectDir = await realpath(await mkdtemp(join(root, "proj-é-")));
      const { server, port, cookie } = await start(root);
      try {
        const response = await postSplitBody(port, "/api/projects/select", cookie, JSON.stringify({ directory: projectDir }));
        assert.equal(response.status, 200, response.body);
        const parsed = JSON.parse(response.body) as { canonicalDir?: string };
        assert.equal(parsed.canonicalDir, projectDir);
      } finally {
        await disposeHttpServer(server);
      }
    });
  });

  it("POST /api/projects/forget decodes a project id split inside é", async () => {
    await withRoot(async (root) => {
      const { server, port, cookie, stateDir } = await start(root);
      await writeFile(join(stateDir, "projects.json"), JSON.stringify({
        version: 1,
        projects: [{
          id: "gone-é",
          displayName: "gone",
          chosenPath: join(root, "missing-dir"),
          canonicalDir: join(root, "missing-dir"),
          createdAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        }],
      }));
      try {
        const response = await postSplitBody(port, "/api/projects/forget", cookie, JSON.stringify({ projectId: "gone-é" }));
        assert.equal(response.status, 200, response.body);
        const parsed = JSON.parse(response.body) as { ok?: boolean };
        assert.equal(parsed.ok, true);
      } finally {
        await disposeHttpServer(server);
      }
    });
  });
});

describe("bounded body reader limit", () => {
  it("answers a body over the limit and keeps the connection usable", async () => {
    await withRoot(async (root) => {
      const { server, port, cookie } = await start(root);
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const send = (method: string, path: string, body?: Buffer): Promise<{ status: number; localPort: number | undefined }> => new Promise((resolve, reject) => {
        const req = http.request({
          agent, host: "127.0.0.1", port, path, method,
          headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie },
        }, (res) => {
          const localPort = req.socket?.localPort;
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0, localPort }));
        });
        req.on("error", reject);
        req.end(body);
      });
      try {
        const refused = await send("POST", "/api/projects/select", Buffer.alloc(8_000_000, 0x20));
        assert.equal(refused.status, 400);
        assert.deepEqual(await send("GET", "/api/projects"), { status: 200, localPort: refused.localPort });
      } finally {
        agent.destroy();
        await disposeHttpServer(server);
      }
    });
  });
});
