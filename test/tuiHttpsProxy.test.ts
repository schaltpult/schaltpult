// The terminal client behind an HTTPS reverse proxy: a small local TLS proxy
// forwards to the real server. The test certificate is trusted by adding it to
// Node's CA store; certificate checks stay on.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { connect as connectNet, type AddressInfo, type Socket } from "node:net";
import { resolve } from "node:path";
import { createServer as createTlsServer, getCACertificates, setDefaultCACertificates, type Server as TlsServer } from "node:tls";
import { hashPassword } from "../src/server/authFile.js";
import { browserLink, checkSession, signInWithPassword } from "../src/tui/api.js";
import { createServerLink } from "../src/tui/nodePorts.js";
import { parseOptions } from "../src/tui/options.js";
import { startIsolatedStandalone, type IsolatedServer } from "./support/isolatedServer.js";
import { CONNECTED, disposeTui, startTui, type RunningTui } from "./support/tuiHarness.js";
import { KEYS } from "./support/virtualTerminal.js";

const PASSWORD = "CorrectHorseBatteryStaple";
const CERT = readFileSync(resolve("test/fixtures/tls/cert.pem"), "utf8");
const KEY = readFileSync(resolve("test/fixtures/tls/key.pem"), "utf8");

function listen(server: { listen(port: number, host: string, callback: () => void): unknown; once(event: string, listener: (error: Error) => void): unknown; address(): AddressInfo | string | null }, port: number, host: string): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolvePort((server.address() as AddressInfo).port));
  });
}

describe("terminal client behind an HTTPS proxy", function () {
  this.timeout(30_000);
  let server: IsolatedServer | undefined;
  let tui: RunningTui | undefined;
  let proxy: TlsServer | undefined;
  let targetPort = 0;

  before(() => {
    setDefaultCACertificates([...getCACertificates("default"), CERT]);
  });

  afterEach(async () => {
    await disposeTui(undefined, tui);
    tui = undefined;
    await server?.dispose().catch(() => {});
    server = undefined;
    if (proxy !== undefined) {
      await new Promise<void>(resolveClose => proxy!.close(() => resolveClose()));
      proxy = undefined;
    }
  });

  it("signs in, keeps the Secure session cookie, sends the Origin and opens the WebSocket", async () => {
    const sockets = new Set<Socket>();
    proxy = createTlsServer({ key: KEY, cert: CERT }, client => {
      sockets.add(client);
      client.on("error", () => {});
      const socket = connectNet(targetPort, "127.0.0.1");
      sockets.add(socket);
      socket.on("error", () => client.destroy());
      client.on("close", () => socket.destroy());
      socket.on("close", () => client.destroy());
      client.pipe(socket);
      socket.pipe(client);
    });
    proxy.on("tlsClientError", () => {});
    const tlsPort = await listen(proxy, 0, "127.0.0.1");
    const publicOrigin = `https://localhost:${tlsPort}`;
    const passwordHash = await hashPassword(PASSWORD);
    server = await startIsolatedStandalone({
      port: 0,
      config: { kind: "default" },
      credential: { username: "alice", passwordHash, publicOrigins: [publicOrigin] },
    });
    targetPort = Number(new URL(server.url).port);

    const login = await fetch(`${publicOrigin}/api/session/password`, {
      method: "POST",
      headers: { Origin: publicOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: PASSWORD }),
    });
    assert.equal(login.status, 200);
    const setCookie = login.headers.getSetCookie()[0];
    assert.ok(setCookie !== undefined, "expected a Set-Cookie header");
    assert.match(setCookie!, /^schaltpult_session_[0-9a-f]{12}=[A-Za-z0-9_-]{43}; /);
    assert.equal(setCookie!.split("; ").slice(1).join("; "), "HttpOnly; SameSite=Strict; Path=/; Secure");
    await login.body?.cancel();

    const link = createServerLink(publicOrigin);
    assert.deepEqual(await checkSession(link), { signedIn: false, password: true });
    assert.deepEqual(await signInWithPassword(link, "alice", PASSWORD), { ok: true });
    const urls = await browserLink(link, "project-1");
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /^https:\/\/localhost:\d+\/\?project=project-1#[A-Za-z0-9_-]{43}$/);

    const options = parseOptions(["--server", publicOrigin, "--project", server.root], {}, "/");
    assert.equal(options.kind, "run");
    assert.ok(options.kind === "run" && options.target.kind === "remote");
    tui = startTui(options.target, { project: options.project });
    await tui.terminal.waitForText("Login link or username");
    tui.terminal.type("alice");
    tui.terminal.press(KEYS.enter);
    await tui.terminal.waitForText("Password");
    tui.terminal.type(PASSWORD);
    tui.terminal.press(KEYS.enter);
    await tui.terminal.waitForText(CONNECTED);
    assert.doesNotMatch(tui.terminal.written(), /not encrypted/);
    for (const socket of sockets) socket.destroy();
  });
});
