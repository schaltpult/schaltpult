// Isolated B07 installer fixture: disposable HOME, fake bin (no codium CLI),
// failure-injection wrappers for unzip/mv, and a pure-TS stored-ZIP writer so
// tests never inspect real extension directories or need a `zip` binary.
import { spawnSync } from "child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "fs";
import { createHash } from "crypto";
import * as os from "os";
import * as path from "path";

export interface VsixEntry {
  name: string; // zip entry name, e.g. "extension/package.json"
  content: string | Buffer;
}

// --- minimal stored (uncompressed) ZIP writer -------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function makeZip(entries: VsixEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, "utf8");
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0, 6); // flags
    lh.writeUInt16LE(0, 8); // method: stored
    lh.writeUInt16LE(1, 10); // time
    lh.writeUInt16LE(0x21, 12); // date (1980-01-01)
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28); // extra len
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0, 8); // flags
    ch.writeUInt16LE(0, 10); // method
    ch.writeUInt16LE(1, 12);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30); // extra
    ch.writeUInt16LE(0, 32); // comment
    ch.writeUInt16LE(0, 34); // disk
    ch.writeUInt16LE(0, 36); // internal attrs
    ch.writeUInt32LE(0, 38); // external attrs
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

// --- fixture ----------------------------------------------------------------
export interface InstallRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface InstallFixture {
  home: string;
  bin: string;
  sandbox: string; // holds install-vsix.sh copy (no package.json → no rebuild path)
  script: string;
  extDir: string;
  vsixFile: string;
  /** Write a valid-shaped VSIX; individual tests omit entries to test validation. */
  makeVsix(entries: VsixEntry[]): string;
  makeCorruptVsix(): string;
  defaultEntries(version?: string, publisher?: string): VsixEntry[];
  /** Seed a pre-existing installation of a given version; returns its dir. */
  seedInstall(version: string, files: Record<string, string>): string;
  /**
   * Turn the sandbox into a source checkout whose inputs are newer than the
   * VSIX, with an `npm` shim that records the call and fails. Proves whether
   * the rebuild branch would have run.
   */
  seedSourceCheckout(): void;
  npmInvocations(): string[];
  /** Recursive relpath → sha1(content) map of everything under extDir. */
  snapshot(): Record<string, string>;
  /** Run install-vsix.sh with the fixture VSIX path. */
  run(vsix?: string): InstallRunResult;
  /** Run install-vsix.sh with no VSIX argument (the version-derived default path). */
  runDefault(): InstallRunResult;
  failUnzip(): void;
  /** Fail the fake mv when its last argument equals `dest`. */
  failMvTo(dest: string): void;
  /** Fail the fake mv when its first argument equals `src`. */
  failMvFrom(src: string): void;
  /** Restrict PATH to the tools the fallback needs except node: the registry
   * guard must refuse before touching the extensions dir. */
  hideNode(): void;
  /** Put a failing `node` first on PATH: the registry update fails after the
   * folder is promoted. */
  failNode(): void;
  dispose(): void;
}

export function createInstallFixture(): InstallFixture {
  const root = mkdtempSync(path.join(os.tmpdir(), "acp-b07-"));
  const home = path.join(root, "home");
  const sandbox = path.join(root, "sandbox");
  const bin = path.join(root, "bin");
  mkdirSync(home);
  mkdirSync(sandbox);
  mkdirSync(bin);

  const extDir = path.join(home, ".vscodium-server", "extensions");
  mkdirSync(extDir, { recursive: true });

  // Sandbox copy of install-vsix.sh: no package.json next to it, so the rebuild
  // branch is skipped ("No source checkout") and the test exercises the
  // manual fallback deterministically.
  const script = path.join(sandbox, "install-vsix.sh");
  writeFileSync(script, readFileSync(path.resolve(__dirname, "../../../scripts/install-vsix.sh")));

  // Failure-injection wrappers. Real binaries are exec'd through; a marker
  // file under the fixture root turns the next matching call into a failure.
  writeFileSync(
    path.join(bin, "unzip"),
    `#!/bin/sh\n[ -f "${root}/fail-unzip" ] && exit 9\nexec /usr/bin/unzip "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(bin, "mv"),
    `#!/bin/sh\nf="${root}/fail-mv"\nif [ -f "$f" ] && [ "$#" -gt 0 ]; then\n  want=$(cat "$f")\n  first=$1\n  last=\n  for a in "$@"; do last=$a; done\n  hit=0\n  case "$want" in\n    src:*) [ "$first" = "\${want#src:}" ] && hit=1 ;;\n    *) [ "$last" = "$want" ] && hit=1 ;;\n  esac\n  if [ "$hit" -eq 1 ]; then rm -f "$f"; exit 1; fi\nfi\nexec /bin/mv "$@"\n`,
    { mode: 0o755 },
  );
  const env = {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
    HOME: home,
  };

  const vsixFile = path.join(sandbox, "fixture.vsix");

  function makeVsix(entries: VsixEntry[]): string {
    writeFileSync(vsixFile, makeZip(entries));
    return vsixFile;
  }
  function makeCorruptVsix(): string {
    writeFileSync(vsixFile, "this is not a zip archive");
    return vsixFile;
  }
  function defaultEntries(version = "0.2.0", publisher = "schaltpult-dev"): VsixEntry[] {
    return [
      {
        name: "extension/package.json",
        content: JSON.stringify({
          name: "schaltpult",
          publisher,
          version,
          main: "./dist/extension.js",
        }),
      },
      { name: "extension/dist/extension.js", content: "// host/browser/windows bundle\n" },
      { name: "extension/README.md", content: "# schaltpult fixture\n" },
    ];
  }
  function seedInstall(version: string, files: Record<string, string>): string {
    const dir = path.join(extDir, `schaltpult-dev.schaltpult-${version}`);
    for (const [rel, content] of Object.entries(files)) {
      const p = path.join(dir, rel);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, content);
    }
    return dir;
  }
  function seedSourceCheckout(): void {
    writeFileSync(
      path.join(sandbox, "package.json"),
      '{"name":"schaltpult","publisher":"schaltpult-dev","version":"9.9.9"}\n',
    );
    // Deterministic staleness: the VSIX is an hour old, its inputs are not.
    const old = new Date(Date.now() - 3600_000);
    utimesSync(vsixFile, old, old);
    mkdirSync(path.join(sandbox, "src"), { recursive: true });
    writeFileSync(path.join(sandbox, "src", "newer.ts"), "// newer than the vsix\n");
    writeFileSync(
      path.join(bin, "npm"),
      `#!/bin/sh\necho "$@" >> "${root}/npm-invocations"\nexit 1\n`,
      { mode: 0o755 },
    );
  }
  function npmInvocations(): string[] {
    const marker = path.join(root, "npm-invocations");
    if (!existsSync(marker)) return [];
    return readFileSync(marker, "utf8").split("\n").filter(Boolean);
  }
  function walk(dir: string, prefix: string, out: Record<string, string>): void {
    if (!existsSync(dir)) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, rel, out);
      else if (ent.isFile())
        out[rel] = createHash("sha1").update(readFileSync(p)).digest("hex");
    }
  }
  function snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    walk(extDir, "", out);
    return out;
  }
  function spawnInstall(args: string[]): InstallRunResult {
    const r = spawnSync("/bin/sh", [script, ...args], { env, encoding: "utf8" });
    return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }
  function run(vsix?: string): InstallRunResult {
    return spawnInstall([vsix ?? vsixFile]);
  }
  function runDefault(): InstallRunResult {
    return spawnInstall([]);
  }
  function failUnzip(): void {
    writeFileSync(path.join(root, "fail-unzip"), "1");
  }
  function failMvTo(dest: string): void {
    writeFileSync(path.join(root, "fail-mv"), dest);
  }
  function failMvFrom(src: string): void {
    writeFileSync(path.join(root, "fail-mv"), `src:${src}`);
  }
  function hideNode(): void {
    const tools = path.join(root, "bin-nonode");
    mkdirSync(tools, { recursive: true });
    for (const tool of ["tr", "sed", "find", "head", "mkdir", "mktemp", "rm", "basename", "dirname", "cat", "grep"]) {
      symlinkSync(`/usr/bin/${tool}`, path.join(tools, tool));
    }
    for (const wrapper of ["unzip", "mv"]) copyFileSync(path.join(bin, wrapper), path.join(tools, wrapper));
    env.PATH = tools;
  }
  function failNode(): void {
    writeFileSync(path.join(bin, "node"), `#!/bin/sh\necho "node: registry unavailable" >&2\nexit 1\n`, { mode: 0o755 });
  }
  function dispose(): void {
    rmSync(root, { recursive: true, force: true });
  }

  return {
    home,
    bin,
    sandbox,
    script,
    extDir,
    vsixFile,
    makeVsix,
    makeCorruptVsix,
    defaultEntries,
    seedInstall,
    seedSourceCheckout,
    npmInvocations,
    snapshot,
    run,
    runDefault,
    failUnzip,
    failMvTo,
    failMvFrom,
    hideNode,
    failNode,
    dispose,
  };
}
