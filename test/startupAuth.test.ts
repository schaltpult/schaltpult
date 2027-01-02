import { strict as assert } from "node:assert";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AuthCredential } from "../src/server/authFile.js";
import { networkExposureWarning, resolveStartupCredential, startupAuthNotices } from "../src/server/startupAuth.js";
import { withTempDir } from "./support/tempDir.js";

const CREDENTIAL: AuthCredential = { username: "alice", passwordHash: `scrypt$${"A".repeat(22)}$${"A".repeat(43)}` };
const TOKEN = "T".repeat(43);

describe("standalone startup auth resolution", () => {
  const withTempRoot = <T>(run: (root: string) => Promise<T>): Promise<T> =>
    withTempDir("acp-startup-auth-", run);

  it("a restart handoff carries the credential and never reads explicit or default auth files", async () => {
    let explicitCalls = 0;
    let defaultCalls = 0;
    const result = await resolveStartupCredential({
      explicitAuthPath: "/nonexistent/explicit/auth.json",
      defaultPath: "/nonexistent/default/auth.json",
      handoff: { auth: { token: TOKEN, credential: CREDENTIAL, sessions: [] }, port: 8123 },
      port: 0,
      portExplicit: false,
      readExplicit: async () => { explicitCalls += 1; throw new Error("explicit file must not be read"); },
      readOptionalDefault: async () => { defaultCalls += 1; throw new Error("default file must not be read"); },
    });
    assert.deepEqual(result, CREDENTIAL);
    assert.equal(explicitCalls, 0);
    assert.equal(defaultCalls, 0);
  });

  it("a handoff without a credential disables password auth without reading any file", async () => {
    let calls = 0;
    const result = await resolveStartupCredential({
      explicitAuthPath: "/nonexistent/explicit/auth.json",
      defaultPath: "/nonexistent/default/auth.json",
      handoff: { auth: { token: TOKEN, sessions: [] }, port: 8123 },
      port: 0,
      portExplicit: false,
      readExplicit: async () => { calls += 1; return CREDENTIAL; },
      readOptionalDefault: async () => { calls += 1; return CREDENTIAL; },
    });
    assert.equal(result, undefined);
    assert.equal(calls, 0);
  });

  it("reads an explicit --auth-file, throws when it is missing, and disables on an absent default", async () => {
    await withTempRoot(async root => {
      const missing = join(root, "missing.json");
      await assert.rejects(
        resolveStartupCredential({ explicitAuthPath: missing, port: 0, portExplicit: false }),
        /auth file not found/,
      );
      assert.equal(
        await resolveStartupCredential({ defaultPath: missing, port: 0, portExplicit: false }),
        undefined,
      );

      const validPath = join(root, "valid.json");
      await writeFile(validPath, JSON.stringify({ version: 1, username: "alice", passwordHash: CREDENTIAL.passwordHash }), { mode: 0o600 });
      await chmod(validPath, 0o600);
      assert.deepEqual(
        await resolveStartupCredential({ explicitAuthPath: validPath, port: 0, portExplicit: false }),
        CREDENTIAL,
      );
      assert.deepEqual(
        await resolveStartupCredential({ defaultPath: validPath, port: 0, portExplicit: false }),
        CREDENTIAL,
      );
      // An explicit path wins over a valid default file and still fails when missing.
      await assert.rejects(
        resolveStartupCredential({ explicitAuthPath: missing, defaultPath: validPath, port: 0, portExplicit: false }),
        /auth file not found/,
      );
    });
  });

  it("propagates malformed explicit and default auth files", async () => {
    await withTempRoot(async root => {
      const bad = join(root, "bad.json");
      await writeFile(bad, '{"version": 1, "username": ', { mode: 0o600 });
      await chmod(bad, 0o600);
      await assert.rejects(
        resolveStartupCredential({ explicitAuthPath: bad, port: 0, portExplicit: false }),
        /malformed JSON/,
      );
      await assert.rejects(
        resolveStartupCredential({ defaultPath: bad, port: 0, portExplicit: false }),
        /malformed JSON/,
      );
    });
  });

  it("requires an explicit non-zero port for allowedHosts and every entry's port to match the bound port", async () => {
    const hostsCredential = (allowedHosts: string[]): AuthCredential => ({ ...CREDENTIAL, allowedHosts });
    const reader = (value: AuthCredential) => async (): Promise<AuthCredential> => value;

    await assert.rejects(
      resolveStartupCredential({ explicitAuthPath: "x", host: "0.0.0.0", port: 0, portExplicit: false, readExplicit: reader(hostsCredential(["10.8.0.2:8123"])) }),
      /requires an explicit --port with a non-zero port/,
    );
    await assert.rejects(
      resolveStartupCredential({ defaultPath: "x", host: "10.8.0.2", port: 0, portExplicit: true, readOptionalDefault: reader(hostsCredential(["10.8.0.2:8123"])) }),
      /requires an explicit --port with a non-zero port/,
    );
    await assert.rejects(
      resolveStartupCredential({ explicitAuthPath: "x", host: "0.0.0.0", port: 8124, portExplicit: true, readExplicit: reader(hostsCredential(["10.8.0.2:8123"])) }),
      /does not match the bound port 8124/,
    );
    assert.deepEqual(
      await resolveStartupCredential({ explicitAuthPath: "x", host: "0.0.0.0", port: 8123, portExplicit: true, readExplicit: reader(hostsCredential(["10.8.0.2:8123"])) }),
      hostsCredential(["10.8.0.2:8123"]),
    );

    // A restart handoff bypasses the explicit-port requirement but still checks the handed-off port.
    assert.deepEqual(
      await resolveStartupCredential({
        handoff: { auth: { token: TOKEN, credential: hostsCredential(["10.8.0.2:8123"]) }, port: 8123 },
        port: 0,
        portExplicit: false,
        readExplicit: async () => { throw new Error("handoff path must not read files"); },
      }),
      hostsCredential(["10.8.0.2:8123"]),
    );
    await assert.rejects(
      resolveStartupCredential({
        handoff: { auth: { token: TOKEN, credential: hostsCredential(["10.8.0.2:8123"]) }, host: "10.8.0.2", port: 9000 },
        port: 0,
        portExplicit: false,
      }),
      /does not match the bound port 9000/,
    );
    await assert.rejects(
      resolveStartupCredential({
        explicitAuthPath: "x",
        host: "0.0.0.0",
        port: 8123,
        portExplicit: true,
        readExplicit: reader(hostsCredential(["not-a-host"])),
      }),
      /allowedHosts entry is malformed/,
    );
  });

  it("allows allowedHosts on a loopback bind with port 0 and keeps the loopback notice", async () => {
    const credential = { ...CREDENTIAL, allowedHosts: ["10.8.0.2:8123"] };
    const reader = async (): Promise<AuthCredential> => credential;
    for (const host of [undefined, "127.0.0.1", "localhost", "::1", "[::1]"]) {
      assert.deepEqual(
        await resolveStartupCredential({
          explicitAuthPath: "x",
          ...(host === undefined ? {} : { host }),
          port: 0,
          portExplicit: false,
          readExplicit: reader,
        }),
        credential,
        String(host),
      );
    }
    const notices = startupAuthNotices(credential, "127.0.0.1");
    assert.equal(notices[0], "password sign-in enabled");
    assert.equal(notices.some(line => line.includes("no effect on a loopback bind")), true);
  });
});

describe("startup auth notices", () => {
  it("is silent when password auth is disabled", () => {
    assert.deepEqual(startupAuthNotices(undefined, "127.0.0.1"), []);
    assert.deepEqual(startupAuthNotices(undefined, "0.0.0.0"), []);
  });

  it("announces password sign-in on a loopback bind, with a note when allowedHosts has no effect", () => {
    assert.deepEqual(startupAuthNotices(CREDENTIAL, "127.0.0.1"), ["password sign-in enabled"]);
    const withHosts = startupAuthNotices({ ...CREDENTIAL, allowedHosts: ["10.8.0.2:8123"] }, "localhost");
    assert.equal(withHosts[0], "password sign-in enabled");
    assert.equal(withHosts.some(line => line.includes("allowedHosts")), true);
    assert.equal(withHosts.some(line => line.includes("plain HTTP")), false);
  });

  it("warns about plain HTTP on a network bind and about DNS rebinding without allowedHosts", () => {
    const withoutHosts = startupAuthNotices(CREDENTIAL, "0.0.0.0");
    assert.equal(withoutHosts[0], "password sign-in enabled");
    assert.equal(withoutHosts.some(line => line.includes("plain HTTP")), true);
    assert.equal(withoutHosts.some(line => line.includes("DNS rebinding")), true);

    const withHosts = startupAuthNotices({ ...CREDENTIAL, allowedHosts: ["10.8.0.2:8123"] }, "10.8.0.2");
    assert.equal(withHosts.some(line => line.includes("plain HTTP")), true);
    assert.equal(withHosts.some(line => line.includes("DNS rebinding")), false);
    const withOrigin = startupAuthNotices({ ...CREDENTIAL, publicOrigins: ["https://chat.example"] }, "0.0.0.0");
    assert.equal(withOrigin.some(line => line.includes("DNS rebinding")), false);
    assert.equal(withHosts.some(line => line.includes("no effect on a loopback bind")), false);
  });
});

describe("network exposure warning", () => {
  it("is silent on loopback hosts and names a non-loopback bind", () => {
    for (const host of ["127.0.0.1", "localhost", "::1"]) {
      assert.equal(networkExposureWarning(host), undefined, host);
    }
    for (const host of ["0.0.0.0", "::", "192.168.1.20"]) {
      const warning = networkExposureWarning(host) ?? "";
      assert.ok(warning.startsWith("warning: "), host);
      assert.ok(warning.includes(`address ${host};`), host);
      assert.match(warning, /reachable from the network/);
    }
  });
});
