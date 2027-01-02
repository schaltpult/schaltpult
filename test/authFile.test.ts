import { strict as assert } from "node:assert";
import { chmod, chown, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hashPassword,
  parseAllowedHost,
  parseAuthFile,
  parsePasswordHash,
  readAuthFile,
  readOptionalAuthFile,
  validateAllowedHosts,
  verifyCredential,
  verifyPassword,
  writeAuthFile,
  type AuthCredential,
} from "../src/server/authFile.js";

// NFC and NFD spellings of the same password.
const NFC_PASSWORD = `Caf\u00e9${"x".repeat(12)}`;
const NFD_PASSWORD = `Cafe\u0301${"x".repeat(12)}`;

describe("auth file parsing and hashing", () => {
  let hash: string;

  before(async () => {
    hash = await hashPassword(NFC_PASSWORD);
  });

  describe("parseAuthFile", () => {
    it("round-trips a valid version 1 credential, with optional allowedHosts preserved", () => {
      const withHosts = parseAuthFile(JSON.stringify({
        version: 1,
        username: "alice",
        passwordHash: hash,
        allowedHosts: ["10.8.0.2:8123", "[2001:db8::1]:8123"],
      }));
      assert.deepEqual(withHosts, {
        username: "alice",
        passwordHash: hash,
        allowedHosts: ["10.8.0.2:8123", "[2001:db8::1]:8123"],
      });
      const withoutHosts = parseAuthFile(JSON.stringify({ version: 1, username: "alice", passwordHash: hash }));
      assert.deepEqual(withoutHosts, { username: "alice", passwordHash: hash });
      assert.equal("allowedHosts" in withoutHosts, false);
    });

    it("rejects malformed JSON and non-object documents", () => {
      assert.throws(() => parseAuthFile("{not json", "/tmp/auth.json"), /malformed JSON/);
      assert.throws(() => parseAuthFile("{bad", "/tmp/auth.json"), /auth file \/tmp\/auth\.json: malformed JSON/);
      for (const text of ["[]", "null", "1", '"str"', "true"]) {
        assert.throws(() => parseAuthFile(text), /must be a JSON object/);
      }
      // sanity: the validator above returned without throwing for a valid document
      assert.doesNotThrow(() => parseAuthFile(JSON.stringify({ version: 1, username: "alice", passwordHash: hash })));
    });

    it("rejects wrong versions, missing/empty username and missing or malformed passwordHash", () => {
      for (const version of [2, "1", undefined, null]) {
        assert.throws(() => parseAuthFile(JSON.stringify({ version, username: "alice", passwordHash: hash })), /unsupported version/);
      }
      for (const username of [undefined, "", 42, null]) {
        assert.throws(() => parseAuthFile(JSON.stringify({ version: 1, username, passwordHash: hash })), /username must be a non-empty string/);
      }
      for (const passwordHash of [undefined, 42, null]) {
        assert.throws(() => parseAuthFile(JSON.stringify({ version: 1, username: "alice", passwordHash })), /passwordHash must be a string/);
      }
      const malformed = [
        "not-a-hash",
        "bcrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "scrypt$short$short",
        "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        "scrypt$AAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        `scrypt$${"A".repeat(22)}$PLAINTEXT_SECRET_HASH`,
        `scrypt$PLAINTEXT_SECRET_HASH$${"B".repeat(43)}`,
        `scrypt$${"A".repeat(22)}$B`,
      ];
      for (const passwordHash of malformed) {
        assert.throws(() => parseAuthFile(JSON.stringify({ version: 1, username: "alice", passwordHash })), /passwordHash must be scrypt\$/);
      }
    });

    it("rejects a plaintext password field and any other unknown key", () => {
      assert.throws(() => parseAuthFile(JSON.stringify({
        version: 1,
        username: "alice",
        passwordHash: hash,
        password: "PLAINTEXT_PASSWORD_SECRET",
      })), /unknown key password/);
      assert.throws(() => parseAuthFile(JSON.stringify({
        version: 1,
        username: "alice",
        passwordHash: hash,
        extra: "PLAINTEXT_PASSWORD_SECRET",
      })), /unknown key extra/);
    });

    it("takes a publicOrigin in canonical form and nothing but an https address", () => {
      const base = { version: 1, username: "alice", passwordHash: `scrypt$${Buffer.alloc(16).toString("base64url")}$${Buffer.alloc(32).toString("base64url")}` };
      const parse = (publicOrigin: unknown): string[] | undefined => parseAuthFile(JSON.stringify({ ...base, publicOrigin })).publicOrigins;
      assert.deepEqual(parse("https://Chat.Example:443/"), ["https://chat.example"]);
      assert.deepEqual(parse("https://chat.example:8443"), ["https://chat.example:8443"]);
      assert.deepEqual(parse(["https://A.example", "https://b.example:8443", "https://a.example/"]), ["https://a.example", "https://b.example:8443"]);
      for (const bad of ["http://chat.example", "chat.example", "https://chat.example/x", "https://chat.example/#t", "https://me:pw@chat.example", "https://", "https://chat.example:0", "", 3, null, [], ["https://a.example", "http://b.example"], [["https://a.example"]]]) {
        assert.throws(() => parse(bad), /publicOrigin must be an https address/, String(bad));
      }
    });

    it("rejects malformed allowedHosts shapes and entries", () => {
      const base = { version: 1, username: "alice", passwordHash: hash };
      for (const allowedHosts of ["x", {}, 3, null]) {
        assert.throws(() => parseAuthFile(JSON.stringify({ ...base, allowedHosts })), /allowedHosts must be a non-empty array/);
      }
      assert.throws(() => parseAuthFile(JSON.stringify({ ...base, allowedHosts: [] })), /allowedHosts must be a non-empty array/);
      for (const allowedHosts of [[42], ["SECRET_HOST_VALUE"], ["example.com"], ["example.com:0"], ["example.com:080"], ["example.com:65536"]]) {
        assert.throws(() => parseAuthFile(JSON.stringify({ ...base, allowedHosts })), /allowedHosts\[0\] is not a valid host:port/);
      }
      assert.throws(() => parseAuthFile(JSON.stringify({ ...base, allowedHosts: ["10.8.0.39:8123", "bad"] })), /allowedHosts\[1\] is not a valid host:port/);
    });

    it("never echoes the hash, a plaintext password, a host entry or file contents in errors", () => {
      const secret = "PLAINTEXT_PASSWORD_SECRET";
      const failing: Array<{ text: string; thrower: RegExp }> = [
        { text: `{"version":1,"username":"alice","passwordHash":"${secret}"`, thrower: /malformed JSON/ },
        { text: JSON.stringify({ version: 1, username: "alice", passwordHash: secret }), thrower: /passwordHash/ },
        { text: JSON.stringify({ version: 1, username: "alice", passwordHash: hash, password: secret }), thrower: /unknown key/ },
        { text: JSON.stringify({ version: 1, username: "alice", passwordHash: hash, allowedHosts: [secret] }), thrower: /allowedHosts/ },
        { text: `{"version":2,"username":"alice","passwordHash":"${hash}","note":"${secret}"}`, thrower: /unknown key/ },
      ];
      for (const { text, thrower } of failing) {
        let caught: unknown;
        try {
          parseAuthFile(text, "/tmp/auth.json");
        } catch (error) {
          caught = error;
        }
        assert.ok(caught instanceof Error, "expected parseAuthFile to throw");
        assert.match(caught.message, thrower);
        assert.equal(caught.message.includes(hash), false, `hash leaked in: ${caught.message}`);
        assert.equal(caught.message.includes(secret), false, `secret leaked in: ${caught.message}`);
      }
    });
  });

  describe("hashPassword / verifyPassword / verifyCredential", () => {
    it("hashes as scrypt$<16-byte salt>$<32-byte hash> with distinct salts and verifies NFC/NFD variants", async function () {
      this.timeout(30_000);
      const format = /^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/;
      assert.match(hash, format);
      const parts = hash.split("$");
      assert.equal(parts.length, 3);
      assert.equal(Buffer.from(parts[1]!, "base64url").length, 16);
      assert.equal(Buffer.from(parts[2]!, "base64url").length, 32);
      assert.deepEqual(parsePasswordHash(hash) !== undefined, true);

      const second = await hashPassword(NFD_PASSWORD);
      assert.notEqual(second, hash, "fresh random salt per hash");
      assert.equal(await verifyPassword(NFC_PASSWORD, hash), true);
      assert.equal(await verifyPassword(NFD_PASSWORD, hash), true, "NFD verifies against an NFC-normalized hash");
      assert.equal(await verifyPassword(NFC_PASSWORD, second), true, "NFC verifies against an NFD-normalized hash");
      assert.equal(await verifyPassword("wrong-password", hash), false);
      assert.equal(await verifyPassword(NFC_PASSWORD, "not-a-valid-hash"), false);
    });

    it("verifyCredential accepts only the right username and password", async function () {
      this.timeout(30_000);
      const credential: AuthCredential = { username: "alice", passwordHash: hash };
      assert.equal(await verifyCredential(credential, "alice", NFC_PASSWORD), true);
      assert.equal(await verifyCredential(credential, "bob", NFC_PASSWORD), false);
      assert.equal(await verifyCredential(credential, "alice", "wrong-password"), false);
      assert.equal(await verifyCredential(credential, "  alice  ", NFC_PASSWORD), true, "username is trimmed");
      const composed: AuthCredential = { username: "Caf\u00e9", passwordHash: hash };
      assert.equal(await verifyCredential(composed, "Cafe\u0301", NFC_PASSWORD), true, "NFD username matches an NFC credential");
      assert.equal(await verifyCredential(composed, "Caf\u00e9", NFC_PASSWORD), true);
    });
  });

  describe("parseAllowedHost / validateAllowedHosts", () => {
    it("accepts hostnames, IPv4 and bracketed IPv6 with ports 1..65535", () => {
      const valid: Array<[string, string, number]> = [
        ["example.com:8080", "example.com", 8080],
        ["10.8.0.2:8123", "10.8.0.2", 8123],
        ["[2001:db8::1]:443", "[2001:db8::1]", 443],
        ["[::1]:1", "[::1]", 1],
        ["a:65535", "a", 65535],
        ["vm.wg:8123", "vm.wg", 8123],
        ["localhost:80", "localhost", 80],
      ];
      for (const [entry, host, port] of valid) {
        assert.deepEqual(parseAllowedHost(entry), { host, port }, entry);
      }
    });

    it("rejects whitespace, missing/zero/out-of-range/leading-zero ports and malformed hosts", () => {
      const invalid = [
        "",
        " example.com:80",
        "example.com:80 ",
        "example.com",
        "example.com:",
        "example.com:0",
        "example.com:65536",
        "example.com:080",
        "example.com:-1",
        "example.com:abc",
        ":80",
        "a b:80",
        "[2001:db8::1]",
        "[2001:db8::1]:0",
        "[2001:db8::1]:080",
        "[not-an-ip]:80",
        "host_name:80",
        "host:80/path",
        "host:1 2",
        "::1:80",
      ];
      for (const entry of invalid) {
        assert.equal(parseAllowedHost(entry), undefined, entry);
      }
    });

    it("validateAllowedHosts preserves valid lists and rejects empty or malformed entries", () => {
      assert.deepEqual(validateAllowedHosts(["10.8.0.2:8123", "vm.wg:8123"]), ["10.8.0.2:8123", "vm.wg:8123"]);
      assert.throws(() => validateAllowedHosts([]), /non-empty array/);
      assert.throws(() => validateAllowedHosts(["example.com"]), /not a valid host:port/);
      assert.throws(() => validateAllowedHosts(["10.8.0.2:8123", "bad"]), /not a valid host:port/);
      assert.throws(() => validateAllowedHosts([42 as unknown as string]), /not a valid host:port/);
    });

    it("canonicalizes allowed hosts: lowercase DNS and compressed lowercase IPv6", () => {
      assert.deepEqual(parseAllowedHost("MyBox.lan:8080"), { host: "mybox.lan", port: 8080 });
      assert.deepEqual(parseAllowedHost("[FE80:0::1]:8080"), { host: "[fe80::1]", port: 8080 });
      assert.deepEqual(
        validateAllowedHosts(["MyBox.lan:8080", "[FE80:0::1]:8080"]),
        ["mybox.lan:8080", "[fe80::1]:8080"],
      );
      const parsed = parseAuthFile(JSON.stringify({
        version: 1,
        username: "alice",
        passwordHash: hash,
        allowedHosts: ["MyBox.lan:8080", "[FE80:0::1]:8080"],
      }));
      assert.deepEqual(parsed.allowedHosts, ["mybox.lan:8080", "[fe80::1]:8080"]);
    });
  });

  describe("auth file read/write", () => {
    const credential: AuthCredential = { username: "alice", passwordHash: `scrypt$${"A".repeat(22)}$${"A".repeat(43)}` };

    async function withTempRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
      const root = await mkdtemp(join(tmpdir(), "acp-auth-file-"));
      try {
        return await run(root);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }

    it("writes version 1 JSON with mode 0600 in a 0700 directory and round-trips through the readers", async () => {
      await withTempRoot(async root => {
        const path = join(root, "config", "auth.json");
        const withHosts: AuthCredential = { ...credential, allowedHosts: ["10.8.0.2:8123"] };
        await writeAuthFile(path, withHosts);
        const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        assert.deepEqual(raw, { version: 1, username: "alice", passwordHash: credential.passwordHash, allowedHosts: ["10.8.0.2:8123"] });
        assert.deepEqual(await readAuthFile(path), withHosts);
        assert.deepEqual(await readOptionalAuthFile(path), withHosts);
        if (process.platform !== "win32") {
          assert.equal((await stat(path)).mode & 0o777, 0o600);
          assert.equal((await stat(join(root, "config"))).mode & 0o777, 0o700);
        }
      });
    });

    it("rejects a file whose mode is not 0600", async () => {
      if (process.platform === "win32") return;
      await withTempRoot(async root => {
        const path = join(root, "auth.json");
        await writeAuthFile(path, credential);
        await chmod(path, 0o644);
        await assert.rejects(readAuthFile(path), /must have mode 0600/);
        await assert.rejects(readOptionalAuthFile(path), /must have mode 0600/);
      });
    });

    it("returns undefined for a missing optional file and throws a clear not-found error for a required one", async () => {
      await withTempRoot(async root => {
        const missing = join(root, "missing.json");
        await assert.rejects(readAuthFile(missing), /auth file not found/);
        assert.equal(await readOptionalAuthFile(missing), undefined);
      });
    });

    it("throws for a malformed JSON file (optional or required) once ownership and mode are valid", async () => {
      await withTempRoot(async root => {
        const path = join(root, "bad.json");
        await writeFile(path, '{"version": 1, "username": ', { mode: 0o600 });
        await chmod(path, 0o600);
        await assert.rejects(readAuthFile(path), /malformed JSON/);
        await assert.rejects(readOptionalAuthFile(path), /malformed JSON/);
      });
    });

    it("rejects a file owned by a different uid", async function () {
      if (process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() !== 0) this.skip();
      await withTempRoot(async root => {
        const path = join(root, "foreign.json");
        await writeAuthFile(path, credential);
        await chown(path, 65534, 65534);
        await assert.rejects(readAuthFile(path), /must be owned by the current user/);
      });
    });

    it("follows a symlink and checks mode on the target", async () => {
      if (process.platform === "win32") return;
      await withTempRoot(async root => {
        const target = join(root, "target.json");
        const link = join(root, "link.json");
        await writeAuthFile(target, credential);
        await symlink(target, link);
        assert.deepEqual(await readAuthFile(link), credential);
        await chmod(target, 0o644);
        await assert.rejects(readAuthFile(link), /must have mode 0600/);
      });
    });
  });
});
