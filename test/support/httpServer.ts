// The one HTTP probe/start/dispose layer for the HTTP-only standalone suites:
// raw request collection, session-cookie redeem and a bare
// `createStandaloneServer` listener on loopback.
import assert from "node:assert/strict";
import http, { type IncomingHttpHeaders, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createStandaloneServer, type ConfigSource, type StandaloneServer } from "../../src/server/server.js";
import type { AuthCredential } from "../../src/server/authFile.js";

export type HttpResult = { status: number; headers: IncomingHttpHeaders; body: string };

export type HttpRequestOptions = {
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
};

/** One loopback HTTP request; resolves with status, headers and the full body. */
export function request(port: number, options: HttpRequestOptions): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: options.path,
      method: options.method ?? "GET",
      headers: options.headers ?? {},
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    req.on("error", reject);
    req.end(options.body);
  });
}

/** POST /api/session with a bootstrap token and resolve the `name=value` cookie. */
export async function redeemCookie(port: number, token: string): Promise<string> {
  const origin = `http://127.0.0.1:${port}`;
  const response = await request(port, {
    method: "POST",
    path: "/api/session",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (response.status !== 200) throw new Error(`redeem failed ${response.status}: ${response.body}`);
  const setCookie = response.headers["set-cookie"]?.[0];
  if (setCookie === undefined) throw new Error("expected a session Set-Cookie header");
  return setCookie.split(";")[0]!;
}

export type HttpServerOptions = {
  root: string;
  config?: ConfigSource;
  credential?: AuthCredential;
  webappMainPath?: string;
  buildId?: string;
};

export type HttpServerHandle = {
  server: StandaloneServer;
  port: number;
  origin: string;
  dispose(): Promise<void>;
};

/** Listen on a loopback ephemeral port with the server's state root under `root`. */
export async function startHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
  await mkdir(join(options.root, "state"), { recursive: true });
  const server = createStandaloneServer({
    host: "127.0.0.1",
    config: options.config ?? { kind: "path", path: join(options.root, "agents.json") },
    stateDir: join(options.root, "state"),
    ...(options.webappMainPath === undefined ? {} : { webappMainPath: options.webappMainPath }),
    ...(options.buildId === undefined ? {} : { buildId: options.buildId }),
    ...(options.credential === undefined ? {} : { credential: options.credential }),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  return {
    server,
    port,
    origin: `http://127.0.0.1:${port}`,
    dispose: () => disposeHttpServer(server),
  };
}

export async function disposeHttpServer(server: Server & { disposeChannels(): void; closeAllConnections(): void }): Promise<void> {
  server.disposeChannels();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
