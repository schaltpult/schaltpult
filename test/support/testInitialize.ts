// Shared initialize helpers for fixtures: production resolves the client
// version from package metadata, tests use one fixed sentinel.

import type { ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { initializeConnection, type ClientProfile } from "../../src/connection/connection.js";
import type { InitializeResult } from "../../src/connection/initializeTypes.js";
import { createV1Peer } from "../../src/protocol/v1/peer.js";
import type { AcpPeer } from "../../src/protocol/peer.js";
import type { ChatConnection } from "../../src/chat/chatTypes.js";

export const TEST_CLIENT_VERSION = "0.0.0-test";

export function testInitDeps(
  logLine: (line: string) => void = () => {},
): { logLine(line: string): void } {
  return { logLine };
}

/** Preserves the old two-argument call shape at fixture sites. */
export function initializeForTest(
  conn: ClientConnection,
  logLine: (line: string) => void = () => {},
): Promise<InitializeResult> {
  return initializeConnection(conn, testInitDeps(logLine), TEST_CLIENT_VERSION);
}

/** The v1 port over a raw SDK connection (fixture seam). */
export function testV1Peer(
  conn: ClientConnection,
  logLine: (line: string) => void = () => {},
  profile?: ClientProfile,
): AcpPeer {
  return createV1Peer(conn, profile, { clientVersion: TEST_CLIENT_VERSION, logLine });
}

/** The aggregate's connection shape over a raw SDK connection. */
export function testV1Connection(conn: ClientConnection, profile?: ClientProfile): ChatConnection {
  return { peer: testV1Peer(conn, () => {}, profile), close: (error) => conn.close(error) };
}
