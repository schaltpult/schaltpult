// One bounded request-body reader for the HTTP routes. It collects Buffers and
// decodes once at the end, so a chunk boundary can never split a multibyte
// character. `undefined` means the byte limit was exceeded; the rest is then read
// and thrown away, or the next request on this connection would wait for it. An
// aborted body rejects.

import type { IncomingMessage } from "node:http";

export async function readBoundedBody(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array);
    size += buffer.length;
    if (size > limit) break;
    chunks.push(buffer);
  }
  if (size <= limit) return Buffer.concat(chunks, size);
  // Only after the loop: while it runs, the iterator decides when to read.
  req.resume();
  return undefined;
}
