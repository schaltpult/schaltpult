// A static file with its gzip form, read once and kept in memory.
// Only for public files: compressing private data beside input that others can
// influence can leak it through the length (BREACH).

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

export type CompressedAsset = {
  plain: Buffer;
  gzipped: Buffer;
  /** Weak, because both forms share it: it names the content, not the bytes sent. */
  etag: string;
};

/** The file as it is now, however often it is replaced later: a running server
 * keeps sending what it was started with. A file that cannot be read yet is
 * tried again on the next call. */
export function createCompressedAsset(path: string): () => Promise<CompressedAsset> {
  const load = async (): Promise<CompressedAsset> => {
    const plain = await readFile(path);
    return {
      plain,
      gzipped: await gzipAsync(plain),
      etag: `W/"${createHash("sha256").update(plain).digest("base64url")}"`,
    };
  };
  let asset: Promise<CompressedAsset> | undefined;
  const read = (): Promise<CompressedAsset> => {
    if (asset !== undefined) return asset;
    const started = load();
    asset = started;
    started.catch(() => { if (asset === started) asset = undefined; });
    return started;
  };
  void read().catch(() => {});
  return read;
}

/** Whether an If-None-Match header names `etag` (weak comparison, RFC 9110). */
export function matchesEtag(header: string | undefined, etag: string): boolean {
  const opaque = (tag: string): string => tag.trim().replace(/^W\//, "");
  return (header ?? "").split(",").some(tag => tag.trim() === "*" || opaque(tag) === opaque(etag));
}

/** Whether an Accept-Encoding header allows gzip; an explicit entry beats `*`. */
export function acceptsGzip(header: string | undefined): boolean {
  let wildcard = false;
  for (const part of (header ?? "").toLowerCase().split(",")) {
    const [coding, ...parameters] = part.split(";").map(piece => piece.trim());
    if (coding !== "gzip" && coding !== "*") continue;
    const quality = parameters.find(parameter => parameter.startsWith("q="));
    const allowed = quality === undefined || Number(quality.slice(2)) > 0;
    if (coding === "gzip") return allowed;
    wildcard = allowed;
  }
  return wildcard;
}
