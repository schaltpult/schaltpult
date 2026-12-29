// Evidence runner capture: child output must decode UTF-8 across chunk
// boundaries instead of turning split multibyte characters into replacements.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const requireFromTest = createRequire(__filename);

interface Runner {
  done: Promise<{ status: number | null; stdout: string; stderr: string }>;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
  stop(): void;
}

interface EvidenceApi {
  spawnPlaywright(args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv }): Runner;
}

const evidence = requireFromTest("../../scripts/lib/evidenceRunner.mjs") as EvidenceApi;

describe("evidence runner output capture", () => {
  it("decodes multibyte characters split across stdout and stderr chunks", async () => {
    const root = mkdtempSync(join(tmpdir(), "evidence-utf8-"));
    try {
      mkdirSync(join(root, "node_modules", "playwright"), { recursive: true });
      writeFileSync(join(root, "node_modules", "playwright", "cli.js"), [
        'const send = (stream, text) => {',
        '  const bytes = Buffer.from(text, "utf8");',
        '  let offset = 0;',
        '  const next = () => {',
        '    if (offset >= bytes.length) return;',
        '    const end = Math.min(offset + 1, bytes.length);',
        '    stream.write(bytes.subarray(offset, end));',
        '    offset = end;',
        '    setTimeout(next, 3);',
        '  };',
        '  next();',
        '};',
        'send(process.stdout, "€😀ok");',
        'send(process.stderr, "é✨done");',
      ].join("\n"));
      const runner = evidence.spawnPlaywright([], { cwd: root });
      const result = await runner.done;
      assert.equal(result.status, 0);
      assert.equal(result.stdout, "€😀ok");
      assert.equal(result.stderr, "é✨done");
      assert.equal(runner.stdout, "€😀ok");
      assert.equal(runner.stderr, "é✨done");
      assert.equal(runner.output, "€😀oké✨done");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
