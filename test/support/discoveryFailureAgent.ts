// 45-02 discovery failure agent: a real stdio ACP child whose failure phase is
// selected by env, so the operation registry can be driven through every
// distinct diagnostic path. Markers are real-fs evidence the tests own.
// 57-04 adds the pagination/auth/slow-page/list-error modes used by the
// retained-operation tests; existing modes stay byte-compatible.
import { Readable, Writable } from 'node:stream';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk/unstable';

/** `%n` in the path: the first number no earlier process has taken. */
function markerPath(): string | undefined {
  const path = process.env.DISCOVERY_MARKER;
  if (path?.includes('%n') !== true) return path;
  for (let ordinal = 1; ; ordinal++) {
    const own = path.replace('%n', String(ordinal));
    try {
      writeFileSync(own, '', { flag: 'wx' });
      return own;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return undefined;
    }
  }
}
const marker = markerPath();
const mark = (line: string): void => {
  if (!marker) return;
  try { appendFileSync(marker, `${line}\n`); } catch { /* markers are best-effort */ }
};

const mode = process.env.DISCOVERY_MODE ?? 'session-list';

const CURSOR_MARKER_MODES = new Set(['pages', 'auth', 'slow-page', 'list-error-second-page']);

mark(`pid:${process.pid}`);
mark(`mode:${mode}`);

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Slow-page releases only when the host creates the named file. */
async function waitForRelease(): Promise<void> {
  const path = process.env.DISCOVERY_RELEASE;
  if (!path) return;
  const deadline = Date.now() + 30_000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error('slow-page release never appeared');
    await delay(5);
  }
}

/** Synthetic rows for one 1-based page (two per page). */
type FixtureRow = { sessionId: string; cwd: string; title: string; updatedAt: string };

function pageRows(page: number, cwd: string, idPrefix = 'page-session'): FixtureRow[] {
  return [1, 2].map(offset => ({
    sessionId: `${idPrefix}-${page}-${offset}`,
    cwd,
    title: `Page ${page} row ${offset}`,
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, page * 2 + offset)).toISOString(),
  }));
}

function pageOf(cursor: unknown): number {
  if (cursor === undefined || cursor === null || cursor === '') return 1;
  return Number.parseInt(String(cursor).replace(/^cursor-/, ''), 10) || 1;
}

if (mode === 'stderr') {
  // Stay alive without answering initialize: the handshake pends while the
  // stderr/stdout diagnostic paths are exercised.
  // Write only once the host has sent its initialize frame: the spawn wrapper
  // attaches its stderr observer after launch, so an immediate write would be
  // lost on the pipe (the same window a real agent leaves by starting up).
  process.stdin.once('data', () => {
    process.stderr.write('discovery fixture: stderr marker\n');
    const secret = process.env.DISCOVERY_SECRET;
    if (secret) process.stderr.write(`credential=${secret}\n`);
    process.stderr.write('control\u0007byte\n');
    mark('stderr');
  });
  process.stdin.resume();
} else if (mode === 'exit-before-init') {
  process.stderr.write('discovery fixture: dying before initialize\n');
  mark('exit-before-init');
  // No ACP connection: initialize can never be answered.
  process.exit(3);
} else {
  // The capability test flips this advertisement for a second start.
  const withSessionList = mode !== 'no-session-list' && process.env.DISCOVERY_NO_LIST !== '1';
  const isAuthMode = mode === 'auth';
  const authMethods = isAuthMode
    ? [
        { id: 'agent-login', name: 'Agent login', type: 'agent' as const },
        { id: 'terminal-login', name: 'Terminal login', type: 'terminal' as const },
      ]
    : [];
  let authenticated = !isAuthMode;
  const app = agent({ name: 'discovery-fixture' })
    .onRequest(methods.agent.initialize, ({ params }) => {
      mark('initialize');
      // Each negotiation attempt spawns a fresh process: the v2 probe asks
      // for v2 and answers v1, while the v1 fallback asks for v1 and fails.
      if (mode === 'fail-v1-fallback' && (params as { protocolVersion?: unknown } | undefined)?.protocolVersion === 1) {
        throw new RequestError(-32603, 'v1 fallback initialize failed');
      }
      return {
        protocolVersion: 1,
        agentCapabilities: withSessionList ? { sessionCapabilities: { list: {} } } : {},
        agentInfo: { name: 'discovery-fixture', version: '1' },
        authMethods,
      };
    })
    .onRequest(methods.agent.authenticate, ({ params }) => {
      const methodId = String((params as { methodId?: unknown }).methodId);
      mark(`authenticate ${methodId}`);
      if (methodId === 'agent-login') authenticated = true;
      return {};
    })
    .onRequest(methods.agent.session.list, async ({ params: { cwd, cursor } }) => {
      const cwdValue = typeof cwd === 'string' ? cwd : process.cwd();
      if (CURSOR_MARKER_MODES.has(mode)) {
        mark(`session-list ${cursor === undefined || cursor === null ? 'first' : String(cursor)}`);
      } else {
        mark('session-list');
      }
      if (mode === 'hold') {
        mark('holding');
        // Never settle: the registry retires this process, it never times out.
        await new Promise<void>(() => {});
      }
      if (mode === 'pages') {
        const page = pageOf(cursor);
        return {
          sessions: pageRows(page, cwdValue),
          ...(page < 3 ? { nextCursor: `cursor-${page + 1}` } : {}),
        };
      }
      if (isAuthMode) {
        if (!authenticated) throw new RequestError(-32000, 'Authentication required');
        return {
          sessions: [{ sessionId: 'auth-session', cwd: cwdValue, title: 'auth' }],
          nextCursor: null,
        };
      }
      if (mode === 'slow-page') {
        const page = pageOf(cursor);
        if (page === 1) {
          return { sessions: pageRows(1, cwdValue, 'slow-session'), nextCursor: 'cursor-2' };
        }
        await waitForRelease();
        return { sessions: pageRows(2, cwdValue, 'slow-session'), nextCursor: null };
      }
      if (mode === 'list-error-second-page') {
        const page = pageOf(cursor);
        if (page >= 2) throw new RequestError(-32603, 'list failed on the second page');
        return { sessions: pageRows(1, cwdValue, 'err-session'), nextCursor: 'cursor-2' };
      }
      return {
        sessions: [{ sessionId: 'fixture-session', cwd: cwdValue, title: 'fixture' }],
        nextCursor: null,
      };
    });
  app.connect(ndJsonStream(
    Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  ));
  process.stdin.resume();
  mark('agent-started');
}
