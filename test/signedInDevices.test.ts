import { strict as assert } from "node:assert";
import { WebSocket } from "ws";
import { createRuntimeAuthorization, MAX_SESSIONS } from "../src/server/auth.js";
import { hashPassword } from "../src/server/authFile.js";
import { sessionCookieName } from "../src/server/sessionCookie.js";
import { askSignedInDevices } from "../src/client/signedInDevices.js";
import { deviceDetail, deviceName } from "../src/presentation/signedInDevicesView.js";
import { signedInDevicesPage } from "../src/tui/signedInDevicesPage.js";
import { parseSignedInDevices, type SignedInDevice } from "../src/wire/signedInDevices.js";
import { httpRequest, type HttpResult } from "./support/httpProbe.js";
import { withIsolatedStandalone } from "./support/isolatedServer.js";

const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const PHONE = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const device = (facts: Partial<SignedInDevice> = {}): SignedInDevice =>
  ({ id: "a", userAgent: FIREFOX, local: false, current: false, connected: false, signedInAt: 0, lastActiveAt: 0, ...facts });

describe("sign-ins of the server", () => {
  it("one browser that signs in again stays one device with a new secret", () => {
    const auth = createRuntimeAuthorization();
    const first = auth.mintSession({ userAgent: FIREFOX });
    const id = auth.sessionId(first);
    const second = auth.mintSession({ userAgent: FIREFOX, replaces: first });
    assert.equal(auth.valid(first), false);
    assert.equal(auth.sessionId(second), id);
    assert.equal(auth.devices(second).length, 1);
    auth.mintSession({ replaces: auth.localSession() });
    assert.equal(auth.devices(second).filter(entry => entry.local).length, 1, "the shared local sign-in is never replaced");
  });

  it("signing out ends one device and the links it made, and no other", () => {
    const auth = createRuntimeAuthorization();
    const ended: string[] = [];
    auth.onSessionEnd(id => ended.push(id));
    const lost = auth.mintSession();
    const kept = auth.mintSession();
    const lostLink = auth.mintLinkToken(lost);
    const keptLink = auth.mintLinkToken(kept);
    const id = auth.sessionId(lost)!;
    assert.equal(auth.signOut(id), true);
    assert.deepEqual(ended, [id]);
    assert.equal(auth.valid(lost), false);
    assert.equal(auth.valid(kept), true);
    assert.equal(auth.redeem(lostLink), undefined);
    assert.notEqual(auth.redeem(keptLink), undefined);
    assert.equal(auth.signOut(auth.sessionId(auth.localSession())!), false);
  });

  it("the sign-in pushed out by a newer one ends like a signed-out one", () => {
    const auth = createRuntimeAuthorization();
    const ended: string[] = [];
    auth.onSessionEnd(id => ended.push(id));
    const oldest = auth.sessionId(auth.mintSession())!;
    for (let i = 0; i < MAX_SESSIONS; i++) auth.mintSession();
    assert.deepEqual(ended, [oldest]);
  });

  it("a restarted server still knows the devices", () => {
    const auth = createRuntimeAuthorization();
    const secret = auth.mintSession({ userAgent: PHONE });
    const local = auth.localSession();
    const restored = createRuntimeAuthorization(JSON.parse(JSON.stringify(auth.handoff())));
    assert.deepEqual(restored.devices(secret), auth.devices(secret));
    assert.equal(restored.localSession(), local);
  });

  it("the cookie has another name for each server and the same after a restart", () => {
    assert.equal(sessionCookieName("/a", "box"), sessionCookieName("/a", "box"));
    assert.equal(new Set([sessionCookieName("/a", "box"), sessionCookieName("/b", "box"), sessionCookieName("/a", "other")]).size, 3);
  });
});

describe("signed-in devices", () => {
  it("names browsers and systems, and says so when it cannot", () => {
    const name = (userAgent: string): string => deviceName(device({ userAgent }));
    assert.equal(name(FIREFOX), "Firefox on Linux");
    assert.equal(name(PHONE), "Chrome on Android");
    assert.equal(name("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"), "Edge on Windows");
    assert.equal(name("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"), "Safari on iPhone");
    assert.equal(name("schaltpult-tui (Linux)"), "Terminal client on Linux");
    assert.equal(name(""), "Unknown program");
    assert.equal(deviceDetail(device({ connected: true }), 3_600_000), "Connected now · signed in 1h ago");
    assert.equal(deviceDetail(device({ lastActiveAt: 3_540_000 }), 3_600_000), "Last active 1m ago · signed in 1h ago");
  });

  it("reads only well-formed devices", () => {
    assert.equal(parseSignedInDevices({}), undefined);
    assert.deepEqual(parseSignedInDevices({ devices: [device(), { id: 3 }, null] }), [device()]);
  });

  it("tells an old server, a refusal and a lost server apart", async () => {
    const answer = (status: number) => async () => ({ ok: false, status, json: async () => ({}) });
    assert.match((await askSignedInDevices(answer(404)))!.problem!, /too old/);
    assert.match((await askSignedInDevices(answer(500)))!.problem!, /500/);
    assert.equal(await askSignedInDevices(async () => { throw new Error("gone"); }), undefined);
  });

  it("the terminal page asks before it signs out and never draws control characters", async () => {
    const asked: (string | undefined)[] = [];
    const told: string[] = [];
    const page = signedInDevicesPage({
      ask: async id => {
        asked.push(id);
        return { devices: id === undefined ? [device({ userAgent: "Firefox/1 \x1b[2J" }), device({ id: "l", local: true })] : [] };
      },
      tell: text => told.push(text), refresh: () => {}, close: () => {},
    });
    await new Promise(resolve => setImmediate(resolve));
    const [remote, local] = page.entries();
    const rowsOf = (entry: typeof remote) => entry!.ask!()().rows;
    assert.ok(!JSON.stringify(rowsOf(remote)).includes("\\u001b"));
    assert.equal(rowsOf(local).filter(row => row.kind === "choice").length, 1, "the local sign-in offers no Sign out");
    assert.deepEqual(asked, [undefined]);
    const confirm = rowsOf(remote).filter(row => row.kind === "choice").at(-1)!;
    assert.ok(confirm.kind === "choice");
    confirm.run();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(asked, [undefined, "a"]);
    assert.deepEqual(told, ["The device is signed out."]);
    assert.equal(page.entries().length, 0);
  });

  it("a signed-out device loses its connection and its access at once; the others stay", async function () {
    this.timeout(30_000);
    const password = "CorrectHorseBatteryStaple";
    const credential = { username: "alice", passwordHash: await hashPassword(password) };
    await withIsolatedStandalone({ port: 0, config: { kind: "default" }, credential }, async runtime => {
      const { origin, port: portText } = new URL(runtime.url);
      const port = Number(portText);
      const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<HttpResult> =>
        httpRequest(port, path, { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      const signIn = async (userAgent: string): Promise<string> => {
        const result = await post("/api/session/password", { username: "alice", password }, { "user-agent": userAgent });
        assert.equal(result.status, 200);
        return result.headers["set-cookie"]![0]!.split(";")[0]!;
      };
      const open = async (cookie: string): Promise<{ ws: WebSocket; closed: Promise<number> }> => {
        const ws = new WebSocket(`${origin.replace("http", "ws")}/api/stream`, { headers: { Origin: origin, Cookie: cookie } });
        const closed = new Promise<number>(resolve => ws.once("close", code => resolve(code)));
        await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
        return { ws, closed };
      };
      const list = async (cookie: string): Promise<SignedInDevice[]> =>
        parseSignedInDevices(JSON.parse((await httpRequest(port, "/api/devices", { headers: { cookie } })).body))!;

      const desk = await signIn(FIREFOX);
      const phone = await signIn(PHONE);
      const deskStream = await open(desk);
      const phoneStream = await open(phone);
      const before = await list(desk);
      assert.deepEqual(before.map(entry => [deviceName(entry), entry.current, entry.connected]), [["Firefox on Linux", true, true], ["Chrome on Android", false, true]]);
      assert.ok(!JSON.stringify(before).includes(phone.split("=")[1]!), "no secret leaves the server");

      assert.equal((await httpRequest(port, "/api/devices")).status, 401);
      assert.equal((await post("/api/devices/sign-out", {}, { cookie: desk })).status, 400);
      const phoneId = before[1]!.id;
      const signedOut = await post("/api/devices/sign-out", { id: phoneId }, { cookie: desk });
      assert.equal(signedOut.status, 200);
      assert.equal(parseSignedInDevices(JSON.parse(signedOut.body))!.length, 1);
      assert.equal(await phoneStream.closed, 1008);
      // A client that never answers the close is cut off all the same.
      const stubborn = await signIn(PHONE);
      const stubbornStream = await open(stubborn);
      (stubbornStream.ws as unknown as { _socket: { pause(): void } })._socket.pause();
      const connected = async (): Promise<boolean> => (await list(desk)).some(entry => !entry.current && entry.connected);
      assert.equal(await connected(), true);
      const stubbornId = (await list(desk)).find(entry => !entry.current)!.id;
      const count = (): Promise<number> => new Promise((resolve, reject) => runtime.server.getConnections((error, n) => error ? reject(error) : resolve(n)));
      const openBefore = await count();
      await post("/api/devices/sign-out", { id: stubbornId }, { cookie: desk });
      for (let i = 0; i < 40 && await count() >= openBefore; i++) await new Promise(resolve => setTimeout(resolve, 100));
      assert.ok(await count() < openBefore);
      stubbornStream.ws.terminate();
      assert.equal((await httpRequest(port, "/api/projects", { headers: { cookie: phone } })).status, 401);
      assert.equal(deskStream.ws.readyState, WebSocket.OPEN);
      assert.equal((await post("/api/devices/sign-out", { id: phoneId }, { cookie: desk })).status, 200, "already gone is no error");

      const self = await post("/api/devices/sign-out", { id: before[0]!.id }, { cookie: desk });
      assert.equal(self.status, 200);
      assert.match(self.headers["set-cookie"]![0]!, /=; .*Max-Age=0/);
      assert.equal(await deskStream.closed, 1008);
    });
  });
});
