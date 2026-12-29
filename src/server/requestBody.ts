// One bounded request-body reader for the HTTP routes. It collects Buffers and
// decodes once at the end, so a chunk boundary can never split a multibyte
// character. `undefined` means the byte limit was exceeded; the rest is then read
// and thrown away, or the next request on this connection would wait for it. An
// aborted body rejects.

import type { IncomingMessage } from "node:http";

export const INVALID_REQUEST_BODY = '{"error":"invalid request"}';

/** Answer the shared 400 for a missing, malformed or oversized request body. */
export function sendInvalid(send: (status: number, body: string, type?: string) => void): void {
  send(400, INVALID_REQUEST_BODY);
}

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

/** Read a bounded JSON body and answer `undefined` when the body is missing,
 * invalid, over the limit or rejected by the shape check. The check sees the
 * parsed value and the raw text (for exact-token bodies). */
export async function readJsonBody(
  req: IncomingMessage,
  limit: number,
  isValid: (value: unknown, text: string) => boolean = () => true,
): Promise<unknown | undefined> {
  let body: Buffer | undefined;
  try { body = await readBoundedBody(req, limit); } catch { return undefined; }
  if (body === undefined) return undefined;
  const text = body.toString("utf8");
  let data: unknown;
  try { data = JSON.parse(text); } catch { return undefined; }
  return isValid(data, text) ? data : undefined;
}
