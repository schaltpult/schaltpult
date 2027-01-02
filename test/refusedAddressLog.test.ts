import { strict as assert } from "node:assert";
import { createRefusedAddressLog, REFUSED_LOG_INTERVAL_MS, type RefusedAddressLogOptions } from "../src/server/refusedAddressLog.js";

describe("log of refused addresses", () => {
  function setup(options: Partial<RefusedAddressLogOptions> = {}) {
    const lines: string[] = [];
    const clock = { time: 0 };
    const refused = createRefusedAddressLog({ log: { warn: line => lines.push(line) }, networkExposed: false, now: () => clock.time, ...options });
    return { lines, clock, refused };
  }

  it("names the received and the accepted addresses", () => {
    const proxied = setup({ publicOrigins: ["https://box.local:8443", "https://10.0.0.5:8443"] });
    proxied.refused({ headers: { host: "box:8443", origin: "https://box:8443" } }, 8080);
    assert.deepEqual(proxied.lines, ["server: refused a request with Host box:8443 and Origin https://box:8443; accepted addresses: https://box.local:8443, https://10.0.0.5:8443, http://127.0.0.1:8080, http://localhost:8080"]);

    const loopback = setup({ allowedHosts: ["box:8080"] });
    loopback.refused({ headers: { host: "box:8080" } }, 8080);
    assert.match(loopback.lines[0]!, /Origin none; accepted addresses: http:\/\/127\.0\.0\.1:8080, http:\/\/localhost:8080$/, "allowedHosts has no effect on a loopback bind");

    const open = setup({ networkExposed: true });
    open.refused({ headers: { host: "box:8080", origin: "https://evil.example", "sec-fetch-site": "cross-site" } }, 8080);
    assert.match(open.lines[0]!, /sent by another site \(cross-site\); accepted addresses: http:\/\/<any name>:8080$/);
  });

  it("writes one line per interval and counts the rest", () => {
    const { lines, clock, refused } = setup();
    for (let i = 0; i < 4; i++) refused({ headers: { host: "a" } }, 1);
    assert.equal(lines.length, 1);
    clock.time = REFUSED_LOG_INTERVAL_MS;
    refused({ headers: { host: "b" } }, 1);
    assert.equal(lines.length, 2);
    assert.match(lines[1]!, /Host b .*\(3 more since the last such line\)$/);
  });

  it("shows only printable text of limited length", () => {
    const { lines, refused } = setup();
    refused({ headers: { host: "a\x1b[2J\x9b\n", origin: "x".repeat(5000) } }, 1);
    assert.match(lines[0]!, /Host a\?\[2J\?\? and/);
    assert.ok(lines[0]!.length < 500);
  });
});
