// 55-01 browser-evidence fixture: a REAL ACP agent that records the prompt
// blocks it receives, so an upload can be proven to arrive as data rather
// than as a link. Every observable event is appended to UPLOAD_MARKER.
//
// Environment:
//   UPLOAD_CAPS        comma list of image,audio,embedded (default all three)
//   UPLOAD_MARKER      marker file path
//   UPLOAD_REFUSE_ONCE a prompt exactly equal to this value is refused once,
//                      identical later sends are answered
//   UPLOAD_RELEASE     prompts starting with "hold" answer only once this
//                      file exists
//
// Marker lines per prompt: "prompt-blocks <json>" (block type, mime and the
// data/text length only — never content) then "prompt-text <first 80 chars>".
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync } from 'node:fs';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk/unstable';

const mark = (line: string): void => {
  if (process.env.UPLOAD_MARKER) {
    try { appendFileSync(process.env.UPLOAD_MARKER, `${line}\n`); } catch { /* markers are best-effort evidence */ }
  }
};

const capsFromEnv = (): Record<string, boolean> => {
  const raw = process.env.UPLOAD_CAPS;
  const names = raw === undefined ? ['image', 'audio', 'embedded'] : raw.split(',').map(s => s.trim()).filter(s => s.length > 0);
  return {
    image: names.includes('image'),
    audio: names.includes('audio'),
    embeddedContext: names.includes('embedded'),
  };
};

const releasePath = process.env.UPLOAD_RELEASE;
const refuseOnce = process.env.UPLOAD_REFUSE_ONCE;
let refusedOnce = false;

// A vanished parent closes the transport; without this a gated prompt would
// outlive the server that owned it.
const transportClosed = new AbortController();
const onTransportClosed = (): void => { transportClosed.abort(); };
process.stdin.once('end', onTransportClosed);
process.stdin.once('close', onTransportClosed);
process.stdin.once('error', onTransportClosed);
process.once('disconnect', onTransportClosed);
transportClosed.signal.addEventListener('abort', () => {
  mark('transport-closed');
  process.exit(0);
}, { once: true });

const waitForRelease = async (): Promise<void> => {
  if (releasePath === undefined) return;
  while (!existsSync(releasePath)) {
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    if (transportClosed.signal.aborted) return;
  }
};

type PromptBlock = {
  type: string;
  mimeType?: string;
  data?: string;
  text?: string;
  resource?: { uri?: string; text?: string; mimeType?: string; blob?: string };
};

/** Block identity only: the type, an optional mime and a length. */
const describeBlock = (block: PromptBlock): Record<string, string | number> => {
  const described: Record<string, string | number> = { type: block.type };
  const mimeType = block.mimeType ?? block.resource?.mimeType;
  if (typeof mimeType === 'string') described.mimeType = mimeType;
  if (typeof block.data === 'string') described.dataLength = block.data.length;
  if (typeof block.text === 'string') described.textLength = block.text.length;
  if (typeof block.resource?.text === 'string') described.textLength = block.resource.text.length;
  return described;
};

const app = agent({ name: 'upload-smoke' })
  .onRequest(methods.agent.initialize, () => {
    mark('initialize');
    return {
      protocolVersion: 1,
      agentCapabilities: { promptCapabilities: capsFromEnv() },
      agentInfo: { name: 'upload-smoke', version: '1' },
      authMethods: [],
    };
  })
  .onRequest(methods.agent.session.new, () => {
    mark('session-new');
    return { sessionId: 'upload-session' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params }) => {
    const prompt = params.prompt as unknown as PromptBlock[];
    const text = prompt.filter(block => block.type === 'text').map(block => block.text ?? '').join(' ');
    mark(`prompt-blocks ${JSON.stringify(prompt.map(describeBlock))}`);
    mark(`prompt-text ${text.slice(0, 80)}`);

    const refuseFirstTime = refuseOnce !== undefined && text === refuseOnce && !refusedOnce;
    if (text.startsWith('refuse') || refuseFirstTime) {
      refusedOnce = true;
      mark('prompt-refused');
      throw new RequestError(-32602, 'upload smoke refuses the prompt');
    }
    if (text.startsWith('hold')) {
      await waitForRelease();
      mark('prompt-held');
      return { stopReason: 'end_turn' };
    }
    mark('prompt-sent');
    return { stopReason: 'end_turn' };
  });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark(`pid:${process.pid}`);
mark('agent-started');
