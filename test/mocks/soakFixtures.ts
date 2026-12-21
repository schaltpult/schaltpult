// 21-06: pure soak fixtures, split out of mocks/agent.ts — no SDK imports,
// so browser specs (Playwright's strip-types loader) can consume them without
// the tsconfig-paths .d.ts mapping that only TypeScript resolution supports.
// agent.ts re-exports these for the unit suites (import paths unchanged).
import type {
  ContentBlock,
  InitializeResponse,
  SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";

export const SOAK_IMAGE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** 15-04 (IMG-09): real two-frame animated GIF87a (8×8, 173 B — well under
 * the 2 MiB cap) with a valid logical screen descriptor, so the header parse
 * yields real dimensions and the Phase-16 IMG-10 soak can reuse it. */
export const SOAK_IMAGE_GIF_BASE64 =
  "R0lGODdhCAAIAIEAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAACAAIAAACLgQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAIAIfkEAAoAAAAsAAAAAAgACAAAAi4EAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIACADs=";

/** 16-02 (IMG-10): decoded byte length of the near-cap soak fixture — just
 * under the 2 MiB per-image cap (2_097_152) and sized so 30 of them fit the
 * 64 MiB per-chat budget with room for the small-image bulk (30 × 2_097_000 =
 * 62_910_000 < 67_108_864). */
export const SOAK_HEAVY_IMAGE_DECODED_BYTES = 2_097_000;

const heavyB64Cache = new Map<number, string>();

/** 16-02 (IMG-10): deterministic near-cap (~2 MiB) valid PNG, built by byte
 * repetition of the minimal 70 B PNG body above — the first copy keeps the
 * signature and the IHDR (1×1 dims) at the offsets the sniffer and the PNG
 * dimension parser read; every later byte is filler. The seed is folded into
 * two filler bytes past the IHDR so per-chat hashes differ. No I/O. */
export function soakHeavyImageBase64(seed: number): string {
  const cached = heavyB64Cache.get(seed);
  if (cached !== undefined) return cached;
  const small = Buffer.from(SOAK_IMAGE_PNG_BASE64, "base64");
  const out = Buffer.alloc(SOAK_HEAVY_IMAGE_DECODED_BYTES);
  for (let i = 0; i < out.length; i++) out[i] = small[i % small.length]!;
  // Filler-only variation (offsets 24+ never reach the IHDR parse).
  out[64] = (out[64]! ^ seed) & 0xff;
  out[128] = (out[128]! ^ (seed >> 1)) & 0xff;
  const b64 = out.toString("base64");
  heavyB64Cache.set(seed, b64);
  return b64;
}

/** 16-02 (IMG-10): the near-cap fixture as an agent image content block. */
export function soakHeavyImageBlock(seed: number): ContentBlock {
  return { type: "image", data: soakHeavyImageBase64(seed), mimeType: "image/png" };
}

/** 10-02 (D-01): soak initialize — advertises the attachment
 * promptCapabilities with the exact strict-true field names the host's
 * mapAgentCapabilities reads (§2.4; image + embeddedContext), plus session
 * resume so reconnect loops restore the retained transcript exactly. */
export function soakInitializeResponse(): InitializeResponse {
  return {
    protocolVersion: 1,
    agentCapabilities: {
      promptCapabilities: { image: true, embeddedContext: true },
      sessionCapabilities: { resume: {} },
    },
    agentInfo: { name: "soak-mock", version: "0" },
    authMethods: [],
  };
}

/** 10-02 (D-01): one deterministic content block of each attachment-bearing
 * kind (text / image / resource_link / embedded-text resource; 15-04 adds a
 * second image slot — the animated GIF), cycling on the item index — every
 * kind reaches the reducer, none is dropped. */
export function soakContentBlock(index: number): ContentBlock {
  const kind = index % 5;
  if (kind === 0) return { type: "text", text: `soak chunk ${index}` };
  if (kind === 1) return { type: "image", data: SOAK_IMAGE_PNG_BASE64, mimeType: "image/png" };
  if (kind === 2) return { type: "resource_link", uri: `file:///soak/r${index}.txt`, name: `r${index}.txt` };
  if (kind === 3) return { type: "resource", resource: { uri: `attachment://soak/e${index}`, text: `embedded ${index}` } };
  return { type: "image", data: SOAK_IMAGE_GIF_BASE64, mimeType: "image/gif" };
}

/** 10-02 (D-01): deterministic ≥items session-update trace with a distinct
 * messageId per chunk (every chunk appends exactly one timeline item). */
export function soakTrace(items: number, seed: number): SessionUpdate[] {
  const updates: SessionUpdate[] = [];
  for (let i = 0; i < items; i++) {
    updates.push({
      sessionUpdate: "agent_message_chunk",
      messageId: `soak-${seed}-${i}`,
      content: soakContentBlock(i + seed),
    });
  }
  return updates;
}
