// One bounded request-body reader for the HTTP routes. It collects Buffers and
// decodes once at the end, so a chunk boundary can never split a multibyte
// character. `undefined` means the byte limit was exceeded; an aborted body
// rejects, as the caller's `for await` loop did.

import type { IncomingMessage } from "node:http";

export async function readBoundedBody(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string | Uint8Array);
    size += buffer.length;
    if (size > limit) return undefined;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, size);
}
