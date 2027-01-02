import { strict as assert } from "node:assert";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { finished } from "node:stream/promises";
import { readAuthFile, writeAuthFile, type AuthCredential } from "../src/server/authFile.js";
import { editPublicOrigins } from "../src/server/publicOriginEdit.js";
import { withTempDir } from "./support/tempDir.js";

describe("changing the public addresses", () => {
  const credential: AuthCredential = {
    username: "alice",
    passwordHash: `scrypt$${Buffer.alloc(16).toString("base64url")}$${Buffer.alloc(32).toString("base64url")}`,
    allowedHosts: ["box:8080"],
  };
  async function edit(path: string, add: string[], remove: string[] = []): Promise<string> {
    const output = new PassThrough({ encoding: "utf8" });
    let text = "";
    output.on("data", chunk => { text += chunk; });
    await editPublicOrigins({ path, add, remove, output });
    await finished(output.end());
    return text;
  }

  it("adds and removes addresses and keeps the password and the allowed hosts", async () => {
    await withTempDir("acp-origins-", async root => {
      const path = join(root, "auth.json");
      await writeAuthFile(path, credential);
      assert.match(await edit(path, ["https://Box.local:8443/", "https://box.local:8443"]), /Public addresses:\n {2}https:\/\/box\.local:8443\nThis takes effect/);
      await edit(path, ["https://10.0.0.5:8443"]);
      assert.deepEqual(await readAuthFile(path), { ...credential, publicOrigins: ["https://box.local:8443", "https://10.0.0.5:8443"] });
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      await edit(path, ["https://new.example"], ["https://box.local:8443"]);
      assert.deepEqual((await readAuthFile(path)).publicOrigins, ["https://10.0.0.5:8443", "https://new.example"]);
      assert.match(await edit(path, [], ["https://10.0.0.5:8443", "https://new.example"]), /No public address is saved/);
      assert.deepEqual(await readAuthFile(path), credential);
    });
  });

  it("changes nothing when an address is wrong, unknown or named twice, or the file is missing", async () => {
    await withTempDir("acp-origins-", async root => {
      const path = join(root, "auth.json");
      await assert.rejects(edit(path, ["https://a.example"]), /auth file not found/);
      await writeAuthFile(path, credential);
      const before = await readFile(path, "utf8");
      await assert.rejects(edit(path, ["http://secret.example"]), (error: Error) => /--add-public-origin needs an https address/.test(error.message) && !error.message.includes("secret"));
      await assert.rejects(edit(path, [], ["https://a.example"]), /is not saved in .* Saved: none\./);
      await assert.rejects(edit(path, ["https://a.example"], ["https://a.example"]), /not both/);
      assert.equal(await readFile(path, "utf8"), before);
    });
  });
});
