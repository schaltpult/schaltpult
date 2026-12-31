// GET /main.js: gzip only for clients that accept it, and never a stale copy.
import { strict as assert } from "node:assert";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http, { type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { acceptsGzip, matchesEtag } from "../src/server/compressedAsset.js";
import { BUILD_ID_HEADER } from "../src/wire/buildId.js";
import { request, startHttpServer, type HttpServerHandle } from "./support/httpServer.js";

type RawResult = { status: number | undefined; headers: IncomingHttpHeaders; body: Buffer };

/** The shared `request` decodes to text, which would damage gzip bytes. */
function fetchScript(port: number, acceptEncoding?: string, ifNoneMatch?: string): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    http.get({
      host: "127.0.0.1", port, path: "/main.js",
      headers: {
        ...(acceptEncoding === undefined ? {} : { "accept-encoding": acceptEncoding }),
        ...(ifNoneMatch === undefined ? {} : { "if-none-match": ifNoneMatch }),
      },
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

describe("compressed web app script", () => {
  const script = `console.log("Grüße");\n`.repeat(500);
  let root: string;
  let handle: HttpServerHandle | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "acp-gzip-"));
    await writeFile(join(root, "agents.json"), "{}");
    await writeFile(join(root, "main.js"), script);
    handle = await startHttpServer({ root, webappMainPath: join(root, "main.js") });
  });

  afterEach(async () => {
    await handle?.dispose();
    handle = undefined;
    await rm(root, { recursive: true, force: true });
  });

  it("sends gzip to a client that accepts it", async () => {
    const result = await fetchScript(handle!.port, "gzip, deflate, br");
    assert.equal(result.status, 200);
    assert.equal(result.headers["content-encoding"], "gzip");
    assert.equal(result.headers.vary, "Accept-Encoding");
    assert.equal(result.headers["cache-control"], "no-cache");
    assert.equal(result.headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal(Number(result.headers["content-length"]), result.body.length);
    assert.ok(result.body.length < Buffer.byteLength(script));
    assert.equal(gunzipSync(result.body).toString("utf8"), script);
  });

  it("sends the plain file to a client that does not accept gzip", async () => {
    for (const header of [undefined, "br", "gzip;q=0"]) {
      const result = await fetchScript(handle!.port, header);
      assert.equal(result.status, 200);
      assert.equal(result.headers["content-encoding"], undefined);
      assert.equal(result.headers.vary, "Accept-Encoding");
      assert.equal(result.body.toString("utf8"), script);
    }
  });

  it("keeps sending the file it was started with", async () => {
    const path = join(root, "main.js");
    const etag = (await fetchScript(handle!.port, "gzip")).headers.etag;
    await writeFile(path, "changed();\n");
    const changed = await fetchScript(handle!.port, "gzip");
    assert.equal(gunzipSync(changed.body).toString("utf8"), script);
    assert.equal(changed.headers.etag, etag);
    await rm(path);
    assert.equal((await fetchScript(handle!.port, "gzip")).status, 200);
  });

  it("answers 404 while the file is missing and sends it once it is there", async () => {
    const path = join(root, "late.js");
    const late = await startHttpServer({ root: join(root, "late"), webappMainPath: path });
    try {
      assert.equal((await fetchScript(late.port)).status, 404);
      await writeFile(path, "late();\n");
      assert.equal((await fetchScript(late.port)).body.toString("utf8"), "late();\n");
    } finally {
      await late.dispose();
    }
  });

  it("answers 304 to a current copy", async () => {
    const first = await fetchScript(handle!.port, "gzip");
    const etag = first.headers.etag;
    assert.ok(etag);
    for (const encoding of ["gzip", undefined]) {
      const repeat = await fetchScript(handle!.port, encoding, etag);
      assert.equal(repeat.status, 304);
      assert.equal(repeat.body.length, 0);
      assert.equal(repeat.headers.etag, etag);
      assert.equal(repeat.headers["cache-control"], "no-cache");
      assert.equal(repeat.headers.vary, "Accept-Encoding");
    }
  });

  it("sends an updated file with a new ETag after a restart", async () => {
    const etag = (await fetchScript(handle!.port, "gzip")).headers.etag;
    await writeFile(join(root, "main.js"), "changed();\n");
    await handle!.dispose();
    handle = await startHttpServer({ root, webappMainPath: join(root, "main.js") });
    const changed = await fetchScript(handle.port, "gzip", etag);
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.etag, etag);
    assert.equal(gunzipSync(changed.body).toString("utf8"), "changed();\n");
  });

  it("names its build on every response, also a refused one", async () => {
    assert.equal((await fetchScript(handle!.port)).headers[BUILD_ID_HEADER], undefined);
    const built = await startHttpServer({ root: join(root, "built"), buildId: "b1" });
    try {
      for (const path of ["/", "/api/session", "/api/projects", "/nothing"]) {
        assert.equal((await request(built.port, { path })).headers[BUILD_ID_HEADER], "b1", path);
      }
    } finally {
      await built.dispose();
    }
  });

  it("compares If-None-Match lists weakly", () => {
    for (const header of ['W/"a"', '"a"', '"b", W/"a"', "*"]) assert.equal(matchesEtag(header, 'W/"a"'), true, header);
    for (const header of [undefined, "", '"b"']) assert.equal(matchesEtag(header, 'W/"a"'), false, String(header));
  });

  it("reads Accept-Encoding with quality values and the wildcard", () => {
    for (const header of ["gzip", "br, GZIP;q=0.5", "*", "*;q=0, gzip"]) assert.equal(acceptsGzip(header), true, header);
    for (const header of [undefined, "", "br", "identity", "gzip; q=0", "gzip;q=0.0, *", "*;q=0"]) assert.equal(acceptsGzip(header), false, String(header));
  });
});
