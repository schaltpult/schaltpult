// A client says once that its server is of another build, and which files make one.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBuildCheck } from "../src/client/buildCheck.js";
import { createLocalStatus, LOCAL_KEYS } from "../src/client/localMessages.js";
import type { UserMessage } from "../src/messages/model.js";
import { BUILD_ID_HEADER } from "../src/wire/buildId.js";

const { sourceBuildId } = createRequire(__filename)("../../scripts/lib/buildId.mjs") as { sourceBuildId(root: string): string };

describe("build check", () => {
  function client(own: string | undefined) {
    const bar = new Map<string, UserMessage>();
    let server: string | undefined;
    const http = withBuildCheck(
      async () => ({ ok: true, status: 200, json: async () => ({}), headers: { get: name => name === BUILD_ID_HEADER ? server ?? null : null } }),
      {
        localStatus: createLocalStatus({ set: message => { bar.set(message.key, message); }, clear: key => { bar.delete(key); } }),
        code: "connection.page-other-build",
        own,
      },
    );
    return { bar, answerFrom: async (build: string | undefined) => { server = build; await http("/api/session"); return bar.get(LOCAL_KEYS.build)?.code; } };
  }

  it("raises the message for another build, once until the build changes again", async () => {
    const f = client("a");
    assert.equal(await f.answerFrom("a"), undefined);
    assert.equal(await f.answerFrom("b"), "connection.page-other-build");
    f.bar.clear(); // dismissed
    assert.equal(await f.answerFrom("b"), undefined);
    assert.equal(await f.answerFrom("c"), "connection.page-other-build");
    assert.equal(await f.answerFrom("a"), undefined);
  });

  it("compares nothing when one side names no build", async () => {
    assert.equal(await client(undefined).answerFrom("b"), undefined);
    assert.equal(await client("a").answerFrom(undefined), undefined);
  });

  it("gives the same id for the same sources and another one after an edit", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-build-id-"));
    try {
      const [one, two] = [join(root, "one"), join(root, "two")];
      await mkdir(join(one, "src", "deep"), { recursive: true });
      for (const file of ["package.json", "package-lock.json", "src/a.ts", "src/deep/b.ts"]) await writeFile(join(one, file), file);
      await cp(one, two, { recursive: true });
      assert.equal(sourceBuildId(two), sourceBuildId(one));
      await writeFile(join(two, "src/deep/b.ts"), "changed");
      assert.notEqual(sourceBuildId(two), sourceBuildId(one));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
