// 49-14 browser-evidence fixture: a REAL ACP agent whose prompt answers give the
// browser deterministic submission-receipt outcomes. Every observable event is
// appended to SMOKE_MARKER.
//
// Triggers (prefix, so the rest of the text stays a normal prompt):
//   "vanish" — exit the process once the prompt arrived (transport close).
//   "refuse" — answer with a JSON-RPC error (a definite agent refusal).
//   "hold"   — answer only after the SMOKE_RELEASE file appears.
// SMOKE_REFUSE_ONCE=<text> refuses the FIRST prompt exactly equal to that value
// and answers the later identical sends, so two sends can share one text.
//
// A configured SMOKE_RELEASE also gates a refusal: the UI-SPEC §9.2 copy depends
// on what the composer holds when the failure lands, so the spec owns that moment.
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync } from 'node:fs';
import { agent, methods, ndJsonStream, RequestError, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

const mark = (line: string) => {
  if (process.env.SMOKE_MARKER) {
    try { appendFileSync(process.env.SMOKE_MARKER, `${line}\n`); } catch { /* markers are best-effort evidence */ }
  }
};

const releasePath = process.env.SMOKE_RELEASE;
// 51-08: a second gate so a queued `hold2` delivery can stay in flight while
// the first `hold` turn settles — the only way to observe the delivering row.
const release2Path = process.env.SMOKE_RELEASE_2;
const refuseOnce = process.env.SMOKE_REFUSE_ONCE;
// Holds the initialize answer until this file exists: the request has
// arrived (marker written) but the host's chat is still connecting.
const initializeGatePath = process.env.SMOKE_INITIALIZE_GATE;
// SMOKE_RESUME=1 advertises session/resume, so a reconnect restores the chat.
const resumable = process.env.SMOKE_RESUME === '1';
let refusedOnce = false;

// A vanished parent closes the transport. A gated prompt waits on a plain
// timer, so without this the agent would outlive the server that owned it.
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

const waitForRelease = async (path = releasePath): Promise<void> => {
  if (path === undefined) return;
  while (!existsSync(path)) {
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    if (transportClosed.signal.aborted) return;
  }
};

let connection: AgentConnection;

const app = agent({ name: 'receipt-smoke' })
  .onConnect(conn => { connection = conn; })
  .onRequest(methods.agent.initialize, async () => {
    mark('initialize');
    if (initializeGatePath !== undefined) await waitForRelease(initializeGatePath);
    return { protocolVersion: 1, agentCapabilities: resumable ? { sessionCapabilities: { resume: {} } } : {}, agentInfo: { name: 'receipt-smoke', version: '1' }, authMethods: [] };
  })
  .onRequest(methods.agent.session.new, () => {
    mark('session-new');
    return { sessionId: 'receipt-session' };
  })
  .onRequest(methods.agent.session.resume, () => {
    mark('session-resume');
    return {};
  })
  .onRequest(methods.agent.session.prompt, async ({ params: { sessionId, prompt } }) => {
    const text = prompt.filter(block => block.type === 'text').map(block => block.type === 'text' ? block.text : '').join(' ');
    const update = (value: string) => connection.client.notify(methods.client.session.update, {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } },
    });
    mark(`prompt-start:${text.slice(0, 40)}`);

    if (text.startsWith('vanish')) {
      mark('prompt-vanish');
      process.exit(0);
    }

    const refuseFirstTime = refuseOnce !== undefined && text === refuseOnce && !refusedOnce;
    if (text.startsWith('refuse') || refuseFirstTime) {
      refusedOnce = true;
      await waitForRelease();
      mark('prompt-refused');
      // -32602 (invalid params): a definite refusal that proves the request
      // never ran (49 WR-01); auth/session codes have their own host copy.
      throw new RequestError(-32602, `receipt smoke refuses the prompt${text.includes('and leak') ? ` ${process.env.SMOKE_MARKER}` : ''}`);
    }

    if (text.startsWith('hold')) {
      await waitForRelease(text.startsWith('hold2') ? release2Path : releasePath);
      await update('Held turn settled.');
      mark('prompt-held');
      return { stopReason: 'end_turn' };
    }

    await update('Receipt smoke stream.');
    mark('prompt-sent');
    return { stopReason: 'end_turn' };
  })
  // 51-10: the cancel fence evidence needs a marker for a cancel that really
  // reached this agent; a refused (retired) cancel never produces one.
  .onNotification(methods.agent.session.cancel, () => { mark('session-cancel'); });

app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark(`pid:${process.pid}`);
mark('agent-started');
