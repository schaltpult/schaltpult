import assert from "node:assert/strict";
import { networkOrigins } from "../src/server/networkOrigins.js";
import { parseSessionLink } from "../src/wire/sessionLink.js";

describe("network origins of the server", () => {
  const addresses = (): string[] => ["192.168.1.5", "10.0.0.2"];
  it("lists every address of a wildcard bind, the bound one, or none on loopback", () => {
    assert.deepEqual(networkOrigins("127.0.0.1", 80, {}, addresses), []);
    assert.deepEqual(networkOrigins("0.0.0.0", 8080, {}, addresses), ["http://192.168.1.5:8080", "http://10.0.0.2:8080"]);
    assert.deepEqual(networkOrigins("fd00::1", 8080, {}, addresses), ["http://[fd00::1]:8080"]);
  });
  it("lists only the names the server answers to", () => {
    assert.deepEqual(networkOrigins("0.0.0.0", 8080, { allowedHosts: ["box.example:8080"] }, addresses), ["http://box.example:8080"]);
    const publicOrigins = ["https://chat.example", "https://10.0.0.5:8443"];
    assert.deepEqual(networkOrigins("127.0.0.1", 8080, { publicOrigins }, addresses), publicOrigins);
    assert.deepEqual(networkOrigins("0.0.0.0", 8080, { publicOrigins, allowedHosts: ["box.example:8080"] }, addresses), [...publicOrigins, "http://box.example:8080"]);
  });
  it("a client takes only plain origins from the server", () => {
    const token = "A".repeat(43);
    assert.deepEqual(parseSessionLink({ token, expiresInMs: 1, origins: ["http://a:1", "https://b", "http://a:1/x", "javascript:alert(1)", "http://a\x1b[2J", 3] })?.origins, ["http://a:1", "https://b"]);
    assert.deepEqual(parseSessionLink({ token, expiresInMs: 1 })?.origins, []);
  });
});
