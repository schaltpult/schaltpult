import assert from "node:assert/strict";
import { LOGIN_URL_VARIABLE, parseLoginLink, parseOptions, UsageError } from "../src/tui/options.js";
import { parseBindHost } from "../src/util/bindAddress.js";

const TOKEN = "A".repeat(43);
const parse = (args: string[], env: NodeJS.ProcessEnv = {}) => parseOptions(args, env, "/work");
const refused = (args: string[], env: NodeJS.ProcessEnv, pattern: RegExp): void => {
  assert.throws(() => parse(args, env), (error: unknown) => {
    assert.ok(error instanceof UsageError);
    assert.match(error.message, pattern);
    // A refusal ends up on screen and in shell logs.
    assert.doesNotMatch(error.message, /AAAA|hunter2/);
    return true;
  });
};

describe("terminal client options", () => {
  it("starts its own server without a target", () => {
    assert.deepEqual(parse([]), { kind: "run", target: { kind: "own", serverArgs: [] } });
    assert.deepEqual(parse(["--config", "a.json", "--project", "p"]), {
      kind: "run", target: { kind: "own", serverArgs: ["--config", "/work/a.json"] }, project: "/work/p",
    });
  });

  it("passes an address to the server it starts, and marks one that the network reaches", () => {
    assert.deepEqual(parse(["--host", "0.0.0.0", "--port", "8080", "--auth-file", "auth.json"]), {
      kind: "run", target: { kind: "own", serverArgs: ["--host", "0.0.0.0", "--port", "8080", "--auth-file", "/work/auth.json"], exposedHost: "0.0.0.0" },
    });
    assert.deepEqual(parse(["--host", "[::1]"]), { kind: "run", target: { kind: "own", serverArgs: ["--host", "::1"] } });
    assert.equal(parseBindHost("[]"), undefined, "an empty bracketed address is no host");
    refused(["--host", "[]"], {}, /--host needs/);
    refused(["--host", "a b"], {}, /--host needs/);
    refused(["--port", "70000"], {}, /--port needs/);
    refused(["--server", "http://box", "--host", "0.0.0.0"], {}, /--host only applies/);
  });

  it("connects to a named server and leaves its paths alone", () => {
    assert.deepEqual(parse(["--server", "http://box:8080/", "--project", "/srv/p"]), {
      kind: "run", target: { kind: "remote", origin: "http://box:8080" }, project: "/srv/p",
    });
  });

  it("takes a login link from the environment only", () => {
    const link = `http://127.0.0.1:9/#${TOKEN}`;
    assert.deepEqual(parse([], { [LOGIN_URL_VARIABLE]: link }), {
      kind: "run", target: { kind: "remote", origin: "http://127.0.0.1:9", token: TOKEN },
    });
    refused(["--server", link], {}, /address only/);
    refused([link], {}, /Do not pass a login link/);
    refused(["--server", "http://other:1"], { [LOGIN_URL_VARIABLE]: link }, /another address/);
    refused([], { [LOGIN_URL_VARIABLE]: "http://127.0.0.1:9/" }, /not a Schaltpult login link/);
  });

  it("passes a change of the saved addresses to the server, with nothing else", () => {
    assert.deepEqual(parse(["--add-public-origin", "https://a", "--remove-public-origin", "https://b", "--auth-file", "a.json"]), {
      kind: "setAuth", serverArgs: ["--add-public-origin", "https://a", "--remove-public-origin", "https://b", "--auth-file", "/work/a.json"],
    });
    refused(["--add-public-origin"], {}, /needs a value/);
    refused(["--add-public-origin", "https://a", "--set-auth"], {}, /only go with --auth-file/);
    refused(["--port", "1", "--add-public-origin", "https://a"], {}, /only go with --auth-file/);
  });

  it("passes credential setup to the server and takes only its options", () => {
    assert.deepEqual(parse(["--set-auth"]), { kind: "setAuth", serverArgs: ["--set-auth"] });
    assert.deepEqual(parse(["--auth-file", "a.json", "--set-auth", "--public-origin", "https://box", "--public-origin", "https://vpn", "--allowed-host", "box:443", "--force"]), {
      kind: "setAuth", serverArgs: ["--auth-file", "/work/a.json", "--set-auth", "--public-origin", "https://box", "--public-origin", "https://vpn", "--allowed-host", "box:443", "--force"],
    });
    refused(["--set-auth", "hunter2"], {}, /You are asked for/);
    refused(["--set-auth", "--port", "1"], {}, /only writes the password file and exits, so it does not take --port\./);
    refused(["--host", "0.0.0.0", "--port", "1", "--set-auth", "--force"], {}, /does not take --host, --port\. Run it without --host, --port first/);
    refused(["--set-auth", "--auth-file"], {}, /needs a value/);
    refused(["--force"], {}, /only goes with --set-auth/);
    refused(["--allowed-host", "box:443"], {}, /only goes with --set-auth/);
    refused(["--public-origin", "https://box"], {}, /only goes with --set-auth/);
  });

  it("accepts an https address behind a reverse proxy", () => {
    assert.deepEqual(parse(["--server", "https://box:8443/", "--project", "/srv/p"]), {
      kind: "run", target: { kind: "remote", origin: "https://box:8443" }, project: "/srv/p",
    });
    const link = `https://chat.example/#${TOKEN}`;
    assert.deepEqual(parse([], { [LOGIN_URL_VARIABLE]: link }), {
      kind: "run", target: { kind: "remote", origin: "https://chat.example", token: TOKEN },
    });
    assert.deepEqual(parse(["--server", "https://chat.example"], { [LOGIN_URL_VARIABLE]: link }), {
      kind: "run", target: { kind: "remote", origin: "https://chat.example", token: TOKEN },
    });
    assert.deepEqual(parseLoginLink(` https://chat.example/#${TOKEN}\n`), { origin: "https://chat.example", token: TOKEN });
  });

  it("refuses what it cannot do", () => {
    refused(["--server", "ftp://box"], {}, /needs an http/);
    refused(["--server", "http://me:hunter2@box"], {}, /username or password/);
    refused(["--server", "http://box", "--config", "a"], {}, /--config/);
    refused(["--project"], {}, /needs a value/);
    refused(["--nope"], {}, /Unknown option/);
  });

  it("reads a login link only when its token has the server's form", () => {
    assert.deepEqual(parseLoginLink(` http://127.0.0.1:9/#${TOKEN}\n`), { origin: "http://127.0.0.1:9", token: TOKEN });
    assert.equal(parseLoginLink("http://127.0.0.1:9/#short"), undefined);
    assert.equal(parseLoginLink("alice"), undefined);
  });
});
