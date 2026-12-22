import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

/**
 * Portable VSIX inspection (06.2-29, T03/T04).
 *
 * Archive identity (name/version) is derived from the repo manifest — never a
 * hardcoded archive path. Inspection uses only platform-available tools with
 * literal execFile argv (no shell, no new dependency):
 *   - Linux/macOS: unzip(1)
 *   - Windows: PowerShell + .NET System.IO.Compression (base64 for bytes)
 */

const ROOT = join(__dirname, "..", "..", "..");
const BUILD_COUNTER = ".vsix-version";

/**
 * The archive version follows the per-build counter written by
 * scripts/package-vsix.mjs, falling back to the manifest release version
 * before the first package run.
 */
export function vsixVersion(): string {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  try {
    const counter = readFileSync(join(ROOT, BUILD_COUNTER), "utf8").trim();
    if (/^\d+\.\d+\.\d+$/.test(counter)) return counter;
  } catch {
    // no per-build counter yet
  }
  return manifest.version;
}

export function vsixPath(): string {
  const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  return join(ROOT, "artifacts", `${manifest.name}-${vsixVersion()}.vsix`);
}

function powerShell(script: string, args: string[]): string {
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
      ...args,
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
}

export function archiveListing(vsix: string): string[] {
  if (process.platform === "win32") {
    return powerShell(
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
        "[IO.Compression.ZipFile]::OpenRead($args[0]).Entries | " +
        "ForEach-Object { $_.FullName }",
      [vsix],
    )
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }
  return execFileSync("unzip", ["-Z1", vsix], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export function archiveEntry(vsix: string, entry: string): Buffer {
  if (process.platform === "win32") {
    const b64 = powerShell(
      "Add-Type -AssemblyName System.IO.Compression.FileSystem; " +
        "$z=[IO.Compression.ZipFile]::OpenRead($args[0]); try { " +
        "$e=$z.GetEntry($args[1]); if ($null -eq $e) { throw \"missing entry\" }; " +
        "$m=New-Object IO.MemoryStream; $e.Open().CopyTo($m); " +
        "[Convert]::ToBase64String($m.ToArray()) } finally { $z.Dispose() }",
      [vsix, entry],
    ).trim();
    return Buffer.from(b64, "base64");
  }
  return execFileSync("unzip", ["-p", vsix, entry], {
    cwd: ROOT,
    maxBuffer: 64 * 1024 * 1024,
  });
}

/**
 * Freshness core: packaged entry bytes must equal the freshly built artifact
 * byte-for-byte. Exposed so tamper tests can prove stale renderer/bridge/host
 * content is actually detected (T-06.2-47).
 */
export function assertFreshEntry(
  packaged: Buffer,
  fresh: Buffer,
  label: string,
): void {
  assert.ok(
    packaged.equals(fresh),
    `packaged ${label} differs from fresh build — archive is stale`,
  );
}

export function assertVsixExists(vsix: string): void {
  assert.ok(
    existsSync(vsix),
    `${vsix} missing — run npm run package (gated by ACP_VERIFY_PACKAGE=1)`,
  );
}
