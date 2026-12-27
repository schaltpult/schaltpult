// 57-01 browser-evidence fixture: a REAL ACP agent that advertises session
// list/load/resume, pages a configurable session list and records every
// observable event to HISTORY_MARKER. A session/delete is always
// recorded, so a test can prove that Forget never sends one.
//
// Environment:
//   HISTORY_MARKER         marker file path
//   HISTORY_CAPS           comma list of list,load,resume,delete (default the first three)
//   HISTORY_SESSIONS       number of listed sessions (default 0)
//   HISTORY_PAGE           page size (default 2)
//   HISTORY_AUTH           none|required (default none)
//   HISTORY_AUTH_METHODS   default|none (advertised methods when auth is required)
//   HISTORY_AUTH_FAIL      1 makes authenticate reject
//   HISTORY_AUTH_DELAY_MS  delay added to every authenticate request
//   HISTORY_LIST_DELAY_MS  delay added to every list page
//   HISTORY_LIST_FAIL      first|second|none (default none) makes that page fail
//   HISTORY_LOAD_DELAY_MS  delay added to every session/load and session/resume
//   HISTORY_TITLES         plain|markup (default plain) markup gives the newest session a markup-bearing title
//   HISTORY_LOAD           gone|unsupported|error|ok (default ok)
//   HISTORY_DELETE         ok|gone|error|exit|hang (default ok); exit ends the process instead of answering
//   HISTORY_DELETE_DELAY_MS delay added to every session/delete
//   HISTORY_UPDATED        newest|ascending|equal (default newest) newest lists newest first; ascending
//                          lists the OLDEST first (page order contradicts time order); equal gives every
//                          row one timestamp. Used to prove the host never re-sorts the agent's page order.
//   HISTORY_PROMPT_HANG    1 never answers session/prompt (a turn that is still running)
//   HISTORY_REPLAY_ITEMS   session/update notifications sent before session/load answers (default 0);
//                          each is an agent_message_chunk with its own messageId, the same shape
//                          the subagent smoke fixture's load replay uses
import { Readable, Writable } from 'node:stream';
import { appendFileSync } from 'node:fs';
import { agent, methods, ndJsonStream, RequestError, type AgentConnection } from '@agentclientprotocol/sdk/unstable';

const mark = (line: string): void => {
  if (process.env.HISTORY_MARKER) {
    try { appendFileSync(process.env.HISTORY_MARKER, `${line}\n`); } catch { /* markers are best-effort */ }
  }
};

const capNames = (process.env.HISTORY_CAPS ?? 'list,load,resume')
  .split(',')
  .map(name => name.trim())
  .filter(name => name.length > 0);

const sessions = Number.parseInt(process.env.HISTORY_SESSIONS ?? '0', 10) || 0;
const pageSize = Number.parseInt(process.env.HISTORY_PAGE ?? '2', 10) || 2;
const authMode = process.env.HISTORY_AUTH ?? 'none';
const authMethodsMode = process.env.HISTORY_AUTH_METHODS ?? 'default';
const authFail = process.env.HISTORY_AUTH_FAIL === '1';
const authDelayMs = Number.parseInt(process.env.HISTORY_AUTH_DELAY_MS ?? '0', 10) || 0;
const listDelayMs = Number.parseInt(process.env.HISTORY_LIST_DELAY_MS ?? '0', 10) || 0;
const listFail = process.env.HISTORY_LIST_FAIL ?? 'none';
const loadDelayMs = Number.parseInt(process.env.HISTORY_LOAD_DELAY_MS ?? '0', 10) || 0;
const loadMode = process.env.HISTORY_LOAD ?? 'ok';
const updatedMode = process.env.HISTORY_UPDATED ?? 'newest';
const replayItems = Number.parseInt(process.env.HISTORY_REPLAY_ITEMS ?? '0', 10) || 0;
const markupTitles = process.env.HISTORY_TITLES === 'markup';

let authenticated = authMode !== 'required';
let newSessionCount = 0;

const authMethods = authMode === 'required' && authMethodsMode !== 'none'
  ? [
      { id: 'agent-login', name: 'Agent login', type: 'agent' },
      {
        id: 'terminal-login',
        name: 'Terminal login',
        type: 'terminal',
        args: ['--login'],
        env: { HISTORY_TERMINAL_TOKEN: 'terminal-secret-value' },
      },
    ]
  : [];

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** A cancellation-aware delay: an aborted request answers -32800, exactly as
 * a real agent's cancelled load does. */
const cancellableDelay = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new RequestError(-32800, 'cancelled'));
    }, { once: true });
  });
};

const sessionId = (n: number): string => `hist-session-${String(n).padStart(2, '0')}`;

type ListRow = { sessionId: string; cwd: string; title: string; updatedAt: string };

/** One page of the synthetic list; cursor is "page-N" (1-based). */
function pageOf(cursor: unknown, cwd: unknown): { sessions: ListRow[]; nextCursor?: string } {
  const page = cursor === undefined || cursor === null ? 1 : Number.parseInt(String(cursor).replace(/^page-/, ''), 10) || 1;
  const start = (page - 1) * pageSize;
  const end = Math.min(start + pageSize, sessions);
  const rows: ListRow[] = [];
  for (let index = start; index < end; index++) {
    const n = sessions - index;
    rows.push({
      sessionId: sessionId(n),
      cwd: typeof cwd === 'string' ? cwd : process.cwd(),
      title: markupTitles && n === sessions
        ? '<img src=x onerror="window.__historyXss=1"><b>History</b>'
        : `History ${String(n).padStart(2, '0')}`,
      updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, updatedMode === 'equal' ? 1 : updatedMode === 'ascending' ? index + 1 : n)).toISOString(),
    });
  }
  const next = end < sessions ? { nextCursor: `page-${page + 1}` } : {};
  return { sessions: rows, ...next };
}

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

let connection: AgentConnection;

/** Replay the saved transcript as session updates, before the load answers. */
async function replayTranscript(id: string): Promise<void> {
  for (let item = 1; item <= replayItems; item++) {
    await connection.client.notify(methods.client.session.update, {
      sessionId: id,
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId: `replay-${item}`,
        content: { type: 'text', text: `Replayed item ${item}` },
      },
    });
  }
  if (replayItems > 0) mark(`replayed ${replayItems} ${id}`);
}

const app = agent({ name: 'history-agent' })
  .onRequest(methods.agent.initialize, () => {
    mark('initialize');
    return {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: capNames.includes('load'),
        sessionCapabilities: {
          ...(capNames.includes('list') ? { list: {} } : {}),
          ...(capNames.includes('resume') ? { resume: {} } : {}),
          ...(capNames.includes('delete') ? { delete: {} } : {}),
        },
      },
      agentInfo: { name: 'history-agent', version: '1' },
      authMethods,
    };
  })
  .onRequest(methods.agent.authenticate, async ({ params }) => {
    mark(`authenticate ${String((params as { methodId?: unknown }).methodId)}`);
    if (authDelayMs > 0) await delay(authDelayMs);
    if (authFail) throw new RequestError(-32000, 'Sign-in failed');
    authenticated = true;
    return {};
  })
  .onRequest(methods.agent.session.new, () => {
    newSessionCount += 1;
    mark('session-new');
    return {
      sessionId: `new-session-${newSessionCount}`,
      configOptions: [{
        id: 'model',
        name: 'Model',
        type: 'select',
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }],
      }],
    };
  })
  .onRequest(methods.agent.session.list, async ({ params }) => {
    const { cwd, cursor } = params as { cwd?: unknown; cursor?: unknown };
    mark(`session-list ${cursor === undefined ? 'first' : String(cursor)} ${String(cwd)}`);
    if (!authenticated) throw new RequestError(-32000, 'Authentication required');
    if (listDelayMs > 0) await delay(listDelayMs);
    if (listFail === 'first' && cursor === undefined) throw new RequestError(-32603, 'session/list failed');
    if (listFail === 'second' && cursor !== undefined) throw new RequestError(-32603, 'session/list failed');
    return pageOf(cursor, cwd);
  })
  .onRequest(methods.agent.session.delete, async ({ params }) => {
    const id = String((params as { sessionId?: unknown }).sessionId);
    mark(`session-delete ${id}`);
    await delay(Number.parseInt(process.env.HISTORY_DELETE_DELAY_MS ?? '0', 10) || 0);
    switch (process.env.HISTORY_DELETE) {
      case 'gone': throw new RequestError(-32002, 'session not found', { sessionId: id });
      case 'error': throw new RequestError(-32603, 'the disk is full');
      case 'exit': return process.exit(3);
      case 'hang': return new Promise<never>(() => {});
      default: return {};
    }
  })
  .onRequest(methods.agent.session.load, async ({ params, signal }) => {
    const id = String((params as { sessionId?: unknown }).sessionId);
    mark(`session-load ${id}`);
    await cancellableDelay(loadDelayMs, signal);
    if (!authenticated) throw new RequestError(-32000, 'Authentication required');
    if (loadMode === 'gone') throw new RequestError(-32002, 'session not found', { sessionId: id });
    if (loadMode === 'unsupported') throw new RequestError(-32601, 'session/load is not supported');
    if (loadMode === 'error') throw new RequestError(-32603, 'session/load failed');
    await replayTranscript(id);
    return {};
  })
  .onRequest(methods.agent.session.resume, async ({ params, signal }) => {
    const id = String((params as { sessionId?: unknown }).sessionId);
    mark(`session-resume ${id}`);
    await cancellableDelay(loadDelayMs, signal);
    if (!authenticated) throw new RequestError(-32000, 'Authentication required');
    if (loadMode === 'gone') throw new RequestError(-32002, 'session not found', { sessionId: id });
    if (loadMode === 'unsupported') throw new RequestError(-32601, 'session/resume is not supported');
    if (loadMode === 'error') throw new RequestError(-32603, 'session/resume failed');
    return {};
  })
  .onRequest(methods.agent.session.prompt, ({ params }) => {
    const blocks = (params as { prompt?: unknown }).prompt;
    const list = Array.isArray(blocks) ? blocks as Array<{ type?: unknown; text?: unknown }> : [];
    const text = list.filter(block => block.type === 'text').map(block => String(block.text ?? '')).join(' ');
    mark(`prompt-text ${text.slice(0, 40)}`);
    if (process.env.HISTORY_PROMPT_HANG === '1') return new Promise<never>(() => {});
    return { stopReason: 'end_turn' };
  });

connection = app.connect(ndJsonStream(
  Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
));
process.stdin.resume();
mark(`pid:${process.pid}`);
mark('agent-started');
