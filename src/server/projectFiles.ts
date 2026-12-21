// Descriptor/use-time contained directory listing and file
// reads for the standalone browser. Every request re-derives containment; no
// watcher, no cached decision, no writes.
//
// TOCTOU argument: the window is between open and
// the identity check. It is not closed by re-checking a path — it is closed by
// (i) comparing the opened descriptor's dev/ino to stat(realpath(candidate))
// and (ii) reading through the descriptor afterwards. A swap before realpath
// makes containment refuse (the new target is outside) or identity refuse (the
// canonical object differs); a swap after the identity check cannot redirect
// the already-open descriptor. A platform that cannot prove identity (ino 0n)
// fails closed. Limitation: a hardlink created inside the project that points
// at an outside inode is indistinguishable from a project file — path
// containment is not an OS sandbox.

import { isUtf8 } from "node:buffer";
import * as fsp from "node:fs/promises";
import type { BigIntStats, Dirent, Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import {
  MAX_FILE_BYTES,
  MAX_FILE_LINES,
  SNIFF_BYTES,
  type FilesEntryView,
  type FilesRefusal,
} from "../files/contract.js";
import { isContained, validateRelPath } from "./filesPath.js";
import { canonicalDirectoryState } from "./projects.js";
import { fieldsOf } from "../util/guards.js";

/** The filesystem surface this module uses; production passes the default. */
export type ProjectFilesIo = {
  open(path: string, flags: string): Promise<FileHandle>;
  lstat(path: string): Promise<Stats>;
  realpath(path: string): Promise<string>;
  stat(path: string): Promise<Stats>;
  stat(path: string, options: { bigint: true }): Promise<BigIntStats>;
  readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>;
};

const defaultIo: ProjectFilesIo = fsp;

export type ReadProjectFileResult =
  | { ok: true; text: string; bytes: number; lineCount: number }
  | { ok: false; reason: FilesRefusal };

export type ListProjectDirectoryResult =
  | { ok: true; entries: FilesEntryView[] }
  | { ok: false; reason: FilesRefusal };

function refused(reason: FilesRefusal): { ok: false; reason: FilesRefusal } {
  return { ok: false, reason };
}

/** Map fs errors to the stable vocabulary only — never err.message or a path. */
function fsReason(error: unknown): FilesRefusal {
  const code = fieldsOf(error).code;
  switch (code) {
    case "ENOENT":
    case "ENOTDIR":
      return "missing";
    case "EACCES":
    case "EPERM":
      return "unreadable";
    case "ELOOP":
      return "symlink-loop";
    case "EISDIR":
      return "not-a-file";
    case "ENAMETOOLONG":
      return "malformed";
    default:
      return "unreadable";
  }
}

/** Content classification: whole-file refusal, never truncation. */
function classify(buf: Buffer): ReadProjectFileResult {
  const utf16Bom = buf.length >= 2
    && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));
  if (utf16Bom) return refused("unsupported-encoding");
  if (!isUtf8(buf)) return refused("binary");
  const sniffEnd = Math.min(buf.length, SNIFF_BYTES);
  for (let i = 0; i < sniffEnd; i += 1) {
    if (buf[i] === 0) return refused("binary");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return refused("binary");
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // A single trailing newline terminates the last line, it does not
  // add a line; the ceiling counts lines, not split segments.
  const lineCount = text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
  if (lineCount > MAX_FILE_LINES) return refused("too-many-lines");
  return { ok: true, text, bytes: buf.length, lineCount };
}

/**
 * Steps 1-13, in order. `root` is the project's resolved canonicalDir,
 * never a client value; `rawPath` is project-relative.
 */
export async function readProjectFile(
  root: string,
  rawPath: unknown,
  io: ProjectFilesIo = defaultIo,
): Promise<ReadProjectFileResult> {
  // 1. Lexical refusal with zero filesystem calls.
  const relative = validateRelPath(rawPath);
  if (!relative.ok) return refused(relative.reason);

  // 2. Project identity revalidated at use.
  if (await canonicalDirectoryState(root) !== "available") return refused("project-changed");

  // 3. Candidate path from validated segments only.
  const candidate = path.join(root, ...relative.segments);

  // 4. Cheap pre-gate: refuse FIFOs/sockets/devices before a blocking open.
  let pre: Stats;
  try {
    pre = await io.lstat(candidate);
  } catch (error) {
    return refused(fsReason(error));
  }
  if (!pre.isFile() && !pre.isSymbolicLink()) return refused("not-a-file");

  // Classify the followed target before opening it. `open` on a FIFO
  // blocks until a writer appears, so a symlink to one must be refused here;
  // `stat` follows the link without opening the target.
  if (pre.isSymbolicLink()) {
    let followed: Stats;
    try {
      followed = await io.stat(candidate);
    } catch (error) {
      return refused(fsReason(error));
    }
    if (!followed.isFile()) return refused("not-a-file");
  }

  // 5. Open, following symlinks (a contained symlink is allowed).
  let fh: FileHandle;
  try {
    fh = await io.open(candidate, "r");
  } catch (error) {
    return refused(fsReason(error));
  }
  try {
    // 6. Descriptor identity and size ceiling.
    // A failure here must be a typed refusal, not a rejected promise
    // (the channel logs raw messages for rejections and sends no frame).
    let st: BigIntStats;
    try {
      st = await fh.stat({ bigint: true });
    } catch (error) {
      return refused(fsReason(error));
    }
    if (!st.isFile()) return refused("not-a-file");
    if (st.size > BigInt(MAX_FILE_BYTES)) return refused("too-large");

    // 7. Canonical target of the same path.
    let canonical: string;
    try {
      canonical = await io.realpath(candidate);
    } catch {
      return refused("changed");
    }

    // 8. Portable containment compare.
    if (!isContained(root, canonical)) return refused("outside-project");

    // 9. The opened descriptor must be the canonical object. Fail closed when
    // the platform cannot report an inode.
    let cs: BigIntStats;
    try {
      cs = await io.stat(canonical, { bigint: true });
    } catch {
      return refused("changed");
    }
    if (st.ino === 0n) return refused("identity-unavailable");
    if (cs.dev !== st.dev || cs.ino !== st.ino) return refused("changed");

    // 10. Read through the verified descriptor — never a second path read.
    let buf: Buffer;
    try {
      buf = await fh.readFile();
    } catch (error) {
      return refused(fsReason(error));
    }

    // Re-check the ceiling and classify the whole file.
    if (buf.length > MAX_FILE_BYTES) return refused("too-large");
    return classify(buf);
  } finally {
    // 13. Close on every path.
    await fh.close().catch(() => undefined);
  }
}

/** One directory per request; `""` (or ".") is the canonical root. */
export async function listProjectDirectory(
  root: string,
  rawPath: unknown,
  io: ProjectFilesIo = defaultIo,
): Promise<ListProjectDirectoryResult> {
  const relative = validateRelPath(rawPath);
  if (!relative.ok) return refused(relative.reason);
  if (await canonicalDirectoryState(root) !== "available") return refused("project-changed");

  const candidate = path.join(root, ...relative.segments);
  let canonical: string;
  try {
    canonical = await io.realpath(candidate);
  } catch (error) {
    return refused(fsReason(error));
  }
  // The canonical root itself is a valid listing target (directly or through a
  // symlink to it); isContained refuses "" by design because the root is not a
  // file target. That strictness is only correct for reads.
  const isRootListing = path.relative(root, canonical) === "";
  if (!isRootListing && !isContained(root, canonical)) return refused("outside-project");

  let info: BigIntStats;
  try {
    info = await io.stat(canonical, { bigint: true });
  } catch (error) {
    return refused(fsReason(error));
  }
  if (!info.isDirectory()) return refused("not-a-directory");

  let dirents: Dirent[];
  try {
    dirents = await io.readdir(canonical, { withFileTypes: true });
  } catch (error) {
    return refused(fsReason(error));
  }

  // Re-derive the canonical target and its identity after readdir.
  // A component swapped between realpath and readdir would have enumerated an
  // outside directory; the same path now resolves outside or to a different
  // inode, so the listing is refused. Fail closed when identity is unavailable.
  let after: string;
  try {
    after = await io.realpath(candidate);
  } catch (error) {
    return refused(await canonicalDirectoryState(root) !== "available" ? "project-changed" : "changed");
  }
  const afterIsRoot = path.relative(root, after) === "";
  if (!afterIsRoot && !isContained(root, after)) return refused("outside-project");
  let afterStat: BigIntStats;
  try {
    afterStat = await io.stat(after, { bigint: true });
  } catch {
    return refused("changed");
  }
  if (afterStat.ino === 0n) return refused("identity-unavailable");
  if (afterStat.dev !== info.dev || afterStat.ino !== info.ino) return refused("changed");

  const entries: FilesEntryView[] = [];
  for (const dirent of dirents) {
    if (!dirent.isSymbolicLink()) {
      entries.push({ name: dirent.name, kind: dirent.isDirectory() ? "dir" : "file", symlink: false });
      continue;
    }
    // Symlink rows only: a display hint. Every later list/read re-checks.
    let target: string | undefined;
    try {
      target = await io.realpath(path.join(canonical, dirent.name));
    } catch {
      entries.push({ name: dirent.name, kind: "file", symlink: true, linkTarget: "missing" });
      continue;
    }
    // A link whose target is the project root is contained, even
    // though isContained refuses "" for a file target.
    if (!isContained(root, target) && path.relative(root, target) !== "") {
      entries.push({ name: dirent.name, kind: "file", symlink: true, linkTarget: "outside" });
      continue;
    }
    let kind: "dir" | "file" = "file";
    try {
      kind = (await io.stat(target)).isDirectory() ? "dir" : "file";
    } catch {
      kind = "file";
    }
    entries.push({ name: dirent.name, kind, symlink: true, linkTarget: "inside" });
  }

  entries.sort((a, b) => {
    const groupA = a.kind === "dir" ? 0 : 1;
    const groupB = b.kind === "dir" ? 0 : 1;
    if (groupA !== groupB) return groupA - groupB;
    const folded = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    if (folded !== 0) return folded;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  // Post-read root revalidation: a retargeted root invalidates the listing.
  if (await canonicalDirectoryState(root) !== "available") return refused("project-changed");
  return { ok: true, entries };
}
