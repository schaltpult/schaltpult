// Characterisation of the two startup-auth loopback checks: the credential
// resolver strips IPv6 brackets, the notice text does not. Both answers are
// pinned for the same host list.

import { strict as assert } from "node:assert";
import type { AuthCredential } from "../src/server/authFile.js";
import { resolveStartupCredential, startupAuthNotices } from "../src/server/startupAuth.js";

const CREDENTIAL: AuthCredential = {
  username: "alice",
  passwordHash: "scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  allowedHosts: ["10.8.0.2:9999"],
};

describe("startup auth loopback checks", () => {
  it("pins each site's answers for localhost, 127.0.0.1, ::1, [::1] and a non-loopback host", async () => {
    const cases: Array<{ host: string; resolverLoopback: boolean; noticesLoopback: boolean }> = [
      { host: "localhost", resolverLoopback: true, noticesLoopback: true },
      { host: "127.0.0.1", resolverLoopback: true, noticesLoopback: true },
      { host: "::1", resolverLoopback: true, noticesLoopback: true },
      { host: "[::1]", resolverLoopback: true, noticesLoopback: false },
      { host: "10.0.0.2", resolverLoopback: false, noticesLoopback: false },
    ];
    for (const entry of cases) {
      let resolverLoopback = false;
      try {
        await resolveStartupCredential({
          explicitAuthPath: "x",
          host: entry.host,
          port: 0,
          portExplicit: false,
          readExplicit: async () => CREDENTIAL,
        });
        resolverLoopback = true;
      } catch (error) {
        assert.match(String(error), /requires an explicit --port with a non-zero port|does not match the bound port/);
        resolverLoopback = false;
      }
      assert.equal(resolverLoopback, entry.resolverLoopback, `resolver ${entry.host}`);
      const notices = startupAuthNotices(CREDENTIAL, entry.host);
      const warnings = notices.some(line => line.includes("plain HTTP on a non-loopback address"));
      assert.equal(!warnings, entry.noticesLoopback, `notices ${entry.host}`);
    }
  });
});
