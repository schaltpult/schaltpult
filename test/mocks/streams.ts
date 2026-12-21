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
