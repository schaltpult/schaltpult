import { strict as assert } from "node:assert";
import type { IncomingMessage } from "node:http";
import { authorize, type Access } from "../src/server/authorize.js";
import { createRuntimeAuthorization } from "../src/server/auth.js";

const PORT = 41921;

function request(
  headers: Record<string, string | string[]>,
  options: { method?: string; url?: string } = {},
): IncomingMessage {
  const rawHeaders: string[] = [];
  const host = headers.host;
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) for (const entry of value) rawHeaders.push(key, entry);
    else rawHeaders.push(key, value);
  }
  // A default Host is supplied only when the caller did not mention one at all.
  if (host === undefined && Object.keys(headers).every(key => key.toLowerCase() !== "host")) {
    rawHeaders.push("host", `127.0.0.1:${PORT}`);
  }
  return { rawHeaders, url: options.url ?? "/", method: options.method ?? "GET" } as unknown as IncomingMessage;
}

describe("authorize allowedHosts and rebinding policy", () => {
  const auth = createRuntimeAuthorization();
  const session = auth.mintSession();
  const cookie = `schaltpult_session=${session}`;
  const allowedHost = `10.8.0.2:${PORT}`;
  const allowedOrigin = `http://${allowedHost}`;

  it("a loopback bind ignores allowedHosts and accepts only exact loopback names", () => {
    const allowedHosts = [allowedHost];
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]) {
      assert.equal(authorize(request({ host }), PORT, "public", auth, false, allowedHosts), 200, host);
      assert.equal(authorize(request({ host }), PORT, "bootstrap", auth, false, allowedHosts), 200, host);
    }
    for (const host of [allowedHost, `evil.example:${PORT}`, `127.0.0.1:${PORT + 1}`]) {
      assert.equal(authorize(request({ host }), PORT, "public", auth, false, allowedHosts), 403, host);
      assert.equal(authorize(request({ host }), PORT, "bootstrap", auth, false, allowedHosts), 403, host);
    }
    // No allowedHosts behaves the same on loopback.
    assert.equal(authorize(request({ host: allowedHost }), PORT, "public", auth, false), 403);
    assert.equal(authorize(request({ host: `127.0.0.1:${PORT}` }), PORT, "public", auth, false), 200);
  });

  it("a network bind without allowedHosts keeps the port-only Host match (documented residual risk)", () => {
    const evilHost = `evil.example:${PORT}`;
    const evilOrigin = `http://${evilHost}`;
    assert.equal(authorize(request({ host: evilHost }), PORT, "public", auth, true), 200);
    assert.equal(authorize(request({ host: evilHost, origin: evilOrigin }, { method: "POST", url: "/api/session" }), PORT, "bootstrap", auth, true), 200);
    assert.equal(authorize(request({ host: evilHost, cookie }), PORT, "session", auth, true), 200);
    assert.equal(authorize(request({ host: `evil.example:${PORT + 1}` }), PORT, "public", auth, true), 403);
    assert.equal(authorize(request({ host: `127.0.0.1:${PORT}` }), PORT, "public", auth, true), 200);
  });

  it("a network bind with allowedHosts accepts only listed hosts plus loopback names on every access kind", () => {
    const allowedHosts = [allowedHost];
    const wsHeaders = { host: allowedHost, origin: allowedOrigin, cookie, "sec-fetch-site": "same-origin" };
    assert.equal(authorize(request({ host: allowedHost }), PORT, "public", auth, true, allowedHosts), 200);
    assert.equal(authorize(request({ host: allowedHost }), PORT, "bootstrap", auth, true, allowedHosts), 200);
    assert.equal(authorize(request({ host: allowedHost, origin: allowedOrigin }, { method: "POST", url: "/api/session" }), PORT, "bootstrap", auth, true, allowedHosts), 200);
    assert.equal(authorize(request({ host: allowedHost, cookie }), PORT, "session", auth, true, allowedHosts), 200);
    assert.equal(authorize(request(wsHeaders, { url: "/api/stream" }), PORT, "session", auth, true, allowedHosts), 200);

    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`]) {
      assert.equal(authorize(request({ host }), PORT, "public", auth, true, allowedHosts), 200, host);
      assert.equal(authorize(request({ host, cookie }), PORT, "session", auth, true, allowedHosts), 200, host);
    }

    const ipv6Host = `[2001:db8::1]:${PORT}`;
    assert.equal(authorize(request({ host: ipv6Host }), PORT, "public", auth, true, [ipv6Host]), 200);
  });

  it("canonicalizes configured and incoming Host names (case and compressed IPv6)", () => {
    const allowedHosts = [`MyBox.lan:${PORT}`, `[FE80:0::1]:${PORT}`];
    for (const host of [`mybox.lan:${PORT}`, `MYBOX.LAN:${PORT}`]) {
      assert.equal(authorize(request({ host }), PORT, "public", auth, true, allowedHosts), 200, host);
    }
    for (const host of [`[fe80::1]:${PORT}`, `[FE80:0::1]:${PORT}`]) {
      assert.equal(authorize(request({ host }), PORT, "public", auth, true, allowedHosts), 200, host);
    }
    assert.equal(
      authorize(
        request({ host: `MyBox.lan:${PORT}`, origin: `http://mybox.lan:${PORT}` }, { method: "POST", url: "/api/session" }),
        PORT,
        "bootstrap",
        auth,
        true,
        allowedHosts,
      ),
      200,
    );
    assert.equal(authorize(request({ host: `MYBOX.LAN:${PORT + 1}` }), PORT, "public", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: `[FE80::2]:${PORT}` }), PORT, "public", auth, true, allowedHosts), 403);
  });

  it("rejects a Host that URL parsing refuses with 403 instead of throwing", () => {
    for (const networkExposed of [false, true]) {
      assert.equal(authorize(request({ host: `9999999999:${PORT}` }), PORT, "public", auth, networkExposed, [allowedHost]), 403);
    }
  });

  it("rejects a rebound Host with matching Origin with 403 on every access kind", () => {
    const allowedHosts = [allowedHost];
    const evilHost = `evil.example:${PORT}`;
    const evilOrigin = `http://${evilHost}`;
    const cases: Array<{ access: Access; headers: Record<string, string | string[]>; method?: string; url?: string }> = [
      { access: "public", headers: { host: evilHost, origin: evilOrigin } },
      { access: "bootstrap", headers: { host: evilHost, origin: evilOrigin }, method: "POST", url: "/api/session" },
      { access: "bootstrap", headers: { host: evilHost }, url: "/api/session" },
      { access: "session", headers: { host: evilHost, origin: evilOrigin, cookie } },
      { access: "session", headers: { host: evilHost, origin: evilOrigin, cookie }, url: "/api/stream" },
      { access: "session", headers: { host: evilHost, origin: evilOrigin, cookie }, method: "POST", url: "/api/logout" },
    ];
    for (const entry of cases) {
      assert.equal(
        authorize(request(entry.headers, { method: entry.method, url: entry.url }), PORT, entry.access, auth, true, allowedHosts),
        403,
        `${entry.access} ${entry.method ?? "GET"} ${entry.url ?? "/"}`,
      );
    }
  });

  it("still rejects Origin mismatches and missing Origin on mutations with an allowed Host", () => {
    const allowedHosts = [allowedHost];
    assert.equal(authorize(request({ host: allowedHost, origin: `http://evil.example:${PORT}` }, { method: "POST", url: "/api/session" }), PORT, "bootstrap", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: allowedHost, origin: allowedOrigin }, { method: "POST", url: "/api/session" }), PORT, "bootstrap", auth, true, allowedHosts), 200);
    assert.equal(authorize(request({ host: allowedHost }, { method: "POST", url: "/api/session" }), PORT, "bootstrap", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: allowedHost, origin: `http://10.8.0.2:${PORT + 1}` }), PORT, "public", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: allowedHost, origin: allowedOrigin, cookie }, { url: "/api/stream" }), PORT, "session", auth, true, allowedHosts), 200);
    assert.equal(authorize(request({ host: allowedHost, origin: `http://evil.example:${PORT}`, cookie }, { url: "/api/stream" }), PORT, "session", auth, true, allowedHosts), 403);
  });

  it("still rejects duplicate security headers with an allowed Host", () => {
    const allowedHosts = [allowedHost];
    const allowedOrigin = `http://${allowedHost}`;
    assert.equal(authorize(request({ host: [allowedHost, allowedHost] }), PORT, "public", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: allowedHost, origin: [allowedOrigin, allowedOrigin] }, { method: "POST" }), PORT, "bootstrap", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: allowedHost, cookie: [cookie, cookie] }), PORT, "session", auth, true, allowedHosts), 403);
  });

  it("rejects a wrong Host before any cookie check", () => {
    const allowedHosts = [allowedHost];
    const evilHost = `evil.example:${PORT}`;
    assert.equal(authorize(request({ host: evilHost, cookie }), PORT, "session", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: evilHost, cookie: "schaltpult_session=short" }), PORT, "session", auth, true, allowedHosts), 403);
    assert.equal(authorize(request({ host: `10.8.0.2:${PORT + 1}`, cookie }), PORT, "session", auth, true, allowedHosts), 403);
    // With an allowed Host the cookie check runs and reports 401.
    assert.equal(authorize(request({ host: allowedHost, cookie: "schaltpult_session=short" }), PORT, "session", auth, true, allowedHosts), 401);
    assert.equal(authorize(request({ host: allowedHost }), PORT, "session", auth, true, allowedHosts), 401);
  });

  it("a server on port 80 accepts the port-less Host and Origin browsers send", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "localhost:80"]) {
      const headers = { host, origin: `http://${host}`, cookie };
      assert.equal(authorize(request({ host }), 80, "public", auth), 200, host);
      assert.equal(authorize(request(headers, { method: "POST" }), 80, "session", auth), 200, host);
    }
    assert.equal(authorize(request({ host: "localhost", origin: "http://evil.example", cookie }), 80, "session", auth), 403);
    assert.equal(authorize(request({ host: "evil.example" }), 80, "public", auth), 403);
    assert.equal(authorize(request({ host: "localhost" }), PORT, "public", auth), 403, "port-less means 80, not any port");
  });
});

describe("authorize with the public origin of a proxy", () => {
  const auth = createRuntimeAuthorization();
  const cookie = `schaltpult_session=${auth.mintSession()}`;
  const post = { method: "POST", url: "/api/session/password" };
  const verdict = (headers: Record<string, string>, publicOrigin: string, exposed: boolean): number =>
    authorize(request(headers, post), PORT, "bootstrap", auth, exposed, undefined, [publicOrigin]);

  it("accepts exactly its Host with its https Origin, on every bind", () => {
    const origin = "https://chat.example";
    for (const exposed of [false, true]) {
      assert.equal(verdict({ host: "chat.example", origin }, origin, exposed), 200);
      assert.equal(verdict({ host: "CHAT.example:443", origin }, origin, exposed), 200);
      assert.equal(verdict({ host: "chat.example:8443", origin: "https://chat.example:8443" }, "https://chat.example:8443", exposed), 200);
      assert.equal(verdict({ host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` }, origin, exposed), 200, "loopback stays");
      const refused: Record<string, string>[] = [
        { host: "chat.example", origin: "http://chat.example" },
        { host: "chat.example", origin: "https://evil.example" },
        { host: "chat.example" },
        { host: "chat.example:80", origin },
        { host: "chat.example:8443", origin },
        { host: "evil.example", origin: "https://evil.example" },
        { host: `127.0.0.1:${PORT}`, origin },
        { host: "chat.example", origin, "sec-fetch-site": "cross-site" },
      ];
      for (const headers of refused) assert.equal(verdict(headers, origin, exposed), 403, JSON.stringify(headers));
    }
  });

  it("accepts each of several public origins, but never the Host of one with the Origin of another", () => {
    const home = "https://box.local:8443";
    const vpn = "https://10.0.0.5:8443";
    const check = (headers: Record<string, string>): number => authorize(request(headers, post), PORT, "bootstrap", auth, true, undefined, [home, vpn]);
    assert.equal(check({ host: "box.local:8443", origin: home }), 200);
    assert.equal(check({ host: "10.0.0.5:8443", origin: vpn }), 200);
    assert.equal(check({ host: "box.local:8443", origin: vpn }), 403);
    assert.equal(check({ host: "10.0.0.5:8443", origin: home }), 403);
    assert.equal(check({ host: "evil.example:8443", origin: "https://evil.example:8443" }), 403);
  });

  it("closes the port-only Host match of a network bind and admits the stream", () => {
    const origin = "https://chat.example";
    assert.equal(verdict({ host: `10.8.0.2:${PORT}`, origin: `http://10.8.0.2:${PORT}` }, origin, true), 403);
    assert.equal(authorize(request({ host: "chat.example", origin, cookie }, { url: "/api/stream" }), PORT, "session", auth, false, undefined, [origin]), 200);
    assert.equal(authorize(request({ host: "chat.example", origin }, { url: "/api/stream" }), PORT, "session", auth, false, undefined, [origin]), 401);
  });
});
