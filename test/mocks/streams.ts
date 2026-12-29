import { ndJsonStream, type Stream } from "@agentclientprotocol/sdk/unstable";

export type MemoryStreamPair = {
  /** Stream for the client side of the pair. */
  clientStream: Stream;
  /** Stream for the agent side of the pair. */
  agentStream: Stream;
  /** Complete ndJSON lines (no trailing newline) sent client → agent. */
  clientToAgentLines(): string[];
  /** Complete ndJSON lines (no trailing newline) sent agent → client. */
  agentToClientLines(): string[];
  sendAgentFrame(frame: unknown): Promise<void>;
};

export function memoryStreamPair(): MemoryStreamPair {
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  const fromClient: string[] = [];
  const fromAgent: string[] = [];
  const agentWriter = agentToClient.writable.getWriter();

  const clientStream = ndJsonStream(
    recordingWritable(clientToAgent.writable, fromClient),
    agentToClient.readable,
  );
  const agentStream = ndJsonStream(
    new WritableStream<Uint8Array>({ write(chunk) { fromAgent.push(new TextDecoder().decode(chunk)); return agentWriter.write(chunk); } }),
    clientToAgent.readable,
  );
  return {
    clientStream,
    agentStream,
    clientToAgentLines: () => ndJsonLines(fromClient),
    agentToClientLines: () => ndJsonLines(fromAgent),
    sendAgentFrame: async (frame) => {
      await agentWriter.write(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
      // Flush the SDK write queue so observers synchronously read the frame.
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

function recordingWritable(
  inner: WritableStream<Uint8Array>,
  chunks: string[],
): WritableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const writer = inner.getWriter();
  return new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(decoder.decode(chunk, { stream: true }));
      return writer.write(chunk);
    },
  });
}

function ndJsonLines(chunks: string[]): string[] {
  return chunks
    .join("")
    .split("\n")
    .filter((line) => line.length > 0);
}

/** A client stream whose agent→client direction is fed raw frame text. */
export type RawInjectPair<C> = {
  /** The stream handed to `connect`. */
  clientStream: Stream;
  /** Writable that injects raw lines into the agent→client direction. */
  inject: WritableStream<Uint8Array>;
  /** Whatever `connect` returned. */
  connection: C;
};

/** Build a raw-inject transport pair and connect the client to it. */
export function rawInjectPair<C>(connect: (stream: Stream) => C): RawInjectPair<C> {
  const agentToClient = new TransformStream<Uint8Array, Uint8Array>();
  const clientToAgent = new TransformStream<Uint8Array, Uint8Array>();
  const inject = new TransformStream<Uint8Array, Uint8Array>();
  void inject.readable.pipeTo(agentToClient.writable).catch(() => {});
  void clientToAgent.readable.pipeTo(new WritableStream({ write() {} })).catch(() => {});
  const clientStream = ndJsonStream(clientToAgent.writable, agentToClient.readable);
  return { clientStream, inject: inject.writable, connection: connect(clientStream) };
}

/** One `session/update` JSON-RPC frame. */
export function sessionUpdateFrame(update: unknown, sessionId = "s-raw"): unknown {
  return { jsonrpc: "2.0", method: "session/update", params: { sessionId, update } };
}

/** Write one raw ndJSON line into a writable, then release the lock. */
export async function sendRawLine(to: WritableStream<Uint8Array>, line: string): Promise<void> {
  const writer = to.getWriter();
  try {
    await writer.write(new TextEncoder().encode(`${line}\n`));
  } finally {
    writer.releaseLock();
  }
}
