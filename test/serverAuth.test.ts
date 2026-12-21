import { strict as assert } from "node:assert";
import { startIsolatedStandalone } from "./support/isolatedServer.js";

describe("standalone HTTP authorization", () => {
  it("redeems once and revokes the shared session on logout", async () => {
    const runtime = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    try {
      const url = new URL(runtime.url); const origin = url.origin; const token = url.hash.slice(1);
      const shell = await fetch(origin); assert.equal(shell.status, 200); assert.ok(!(await shell.text()).includes(token));
      const redeem = () => fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token }) });
      const response = await redeem(); assert.equal(response.status, 200);
      const cookie = response.headers.get("set-cookie"); assert.ok(cookie); assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Path=\//); assert.doesNotMatch(cookie, /Domain=/i);
      assert.equal((await redeem()).status, 401);
      const headers = { cookie: cookie.split(";")[0] };
      assert.equal((await fetch(`${origin}/api/session`, { headers })).status, 200);
      assert.equal((await fetch(`${origin}/api/logout`, { method: "POST", headers: { ...headers, origin } })).status, 200);
      assert.equal((await fetch(`${origin}/api/session`, { headers })).status, 401);
    } finally { await runtime.dispose(); }
  });
  it("a logout survives the reset restart: the old bootstrap token stays unredeemable and the old session stays dead", async () => {
    const first = await startIsolatedStandalone({ port: 0, config: { kind: "default" } });
    let handoff;
    let cookie: string;
    const origin1 = new URL(first.url).origin;
    const token = new URL(first.url).hash.slice(1);
    try {
      const redeemed = await fetch(`${origin1}/api/session`, { method: "POST", headers: { origin: origin1, "content-type": "application/json" }, body: JSON.stringify({ token }) });
      assert.equal(redeemed.status, 200);
      cookie = redeemed.headers.get("set-cookie")!.split(";")[0]!;
      await fetch(`${origin1}/api/logout`, { method: "POST", headers: { cookie, origin: origin1 } });
      handoff = first.server.authHandoff();
    } finally { await first.dispose(); }
    const second = await startIsolatedStandalone({ port: 0, config: { kind: "default" }, authHandoff: handoff });
    try {
      const origin = new URL(second.url).origin;
      const retry = await fetch(`${origin}/api/session`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ token }) });
      assert.equal(retry.status, 401, "the revoked bootstrap token must not be redeemable after the restart");
      assert.equal((await fetch(`${origin}/api/session`, { headers: { cookie } })).status, 401);
    } finally { await second.dispose(); }
  });
});
