// The simulated chat in the landing page's hero: one state, drawn on three screens.
// Pure text in, HTML out, so the page is complete before any script runs.
export type DemoState = 'idle' | 'working' | 'asking' | 'resuming' | 'done' | 'rejected';
export type DemoAction = 'send' | 'allow' | 'always' | 'reject' | 'restart';

const PROMPT = 'Harden the retry logic in the http client';
const TEST_FILE = 'test/http/retry.test.ts';

/** The browser and the phone run the same web app; the terminal client words its rows differently. */
export type DemoScreen = 'browser' | 'phone' | 'terminal';

export type DemoEntry =
  | { kind: 'mine' | 'agent'; text: string }
  | { kind: 'tool'; title: string; status: 'done' | 'failed'; lines?: { added: number; removed: number }; output?: string }
  | { kind: 'receipt'; outcome: 'Allowed' | 'Rejected'; title: string };

const EDIT: DemoEntry = { kind: 'tool', title: 'Edit src/http/client.ts', status: 'done', lines: { added: 3, removed: 3 } };
const FAILED: DemoEntry[] = [
  { kind: 'tool', title: 'npm test', status: 'failed', output: '41 passing, 1 failing' },
  { kind: 'agent', text: 'One test still expects a fixed delay. Want me to update it?' },
];
const YES: DemoEntry = { kind: 'mine', text: 'Yes, update the test' };
const TASK: DemoEntry = { kind: 'mine', text: PROMPT };

/** One transcript row in the words and order of the real client. */
export function row(entry: DemoEntry, screen: DemoScreen): string {
  const terminal = screen === 'terminal';
  switch (entry.kind) {
    case 'mine':
      return terminal ? `<div><b class="you">You</b><br>${entry.text}</div>` : `<div class="mine">${entry.text}</div>`;
    case 'agent':
      return terminal ? `<div><b>Agent</b><br>${entry.text}</div>` : `<p>${entry.text}</p>`;
    case 'receipt': {
      const mark = entry.outcome === 'Allowed' ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>';
      return `<div class="receipt">${mark} ${entry.outcome} · ${entry.title}</div>`;
    }
    case 'tool': {
      const { title, status, lines, output } = entry;
      const failed = status === 'failed';
      const below = output ? `<div class="output">${output}</div>` : '';
      if (terminal) {
        const mark = failed ? '<span class="bad">✗</span>' : '<span class="ok">✓</span>';
        const facts = lines ? `${status}, 1 changed file +${lines.added} -${lines.removed}` : status;
        return `<div class="tool">${mark} <span class="dim">${facts}:</span> ${title}${below}</div>`;
      }
      const label = failed
        ? '<b class="bad">failed</b>'
        : lines ? `<b><span class="ok">+${lines.added}</span> <span class="bad">-${lines.removed}</span></b>` : '';
      return `<div class="tool">${label}${title}${below}</div>`;
    }
  }
}

export const SIMULATION_NOTE = 'A simulation of one Schaltpult chat. No agent is running.';
export const STATUS: Record<DemoState, string> = {
  idle: 'Ready',
  working: 'Working',
  asking: 'Needs input',
  resuming: 'Working',
  done: 'Ready',
  rejected: 'Ready',
};

export interface DemoStep {
  /** Milliseconds after the previous step. */
  after: number;
  state: DemoState;
  add: DemoEntry[];
  /** Replaces the whole log instead of adding to it. */
  clear?: boolean;
  note?: string;
}

export const OPENING: { state: DemoState; log: DemoEntry[] } = {
  state: 'asking',
  log: [TASK, EDIT, ...FAILED, YES],
};

/** What follows an answer given on `screen`. */
export function stepsFor(action: DemoAction, screen: string): DemoStep[] {
  switch (action) {
    case 'allow':
    case 'always':
      return [
        { after: 0, state: 'resuming', add: [{ kind: 'receipt', outcome: 'Allowed', title: `Edit ${TEST_FILE}${action === 'always' ? ' (Always allow edits)' : ''}` }], note: `Allowed from the ${screen}. All three screens know.` },
        { after: 1500, state: 'done', add: [{ kind: 'tool', title: 'npm test', status: 'done', output: '42 passing' }, { kind: 'agent', text: 'All tests pass. The retry logic is ready for review.' }] },
      ];
    case 'reject':
      return [{ after: 0, state: 'rejected', add: [{ kind: 'receipt', outcome: 'Rejected', title: `Edit ${TEST_FILE}` }, { kind: 'agent', text: 'I left the test unchanged. One test still fails.' }], note: `Rejected from the ${screen}. All three screens know.` }];
    case 'restart':
      return [{ after: 0, state: 'idle', add: [], clear: true, note: 'Send the task from any screen.' }];
    case 'send':
      return [
        { after: 0, state: 'working', add: [TASK], note: `Sent from the ${screen}. Every screen follows along.` },
        { after: 1000, state: 'working', add: [EDIT] },
        { after: 1000, state: 'working', add: FAILED },
        { after: 1300, state: 'asking', add: [YES], note: 'The agent needs an answer. Give it from any screen.' },
      ];
  }
}

const button = (action: DemoAction, label: string, tone = '') =>
  `<button type="button" data-action="${action}" class="${tone}">${label}</button>`;

/** The controls below the log. */
export function footer(state: DemoState, screen: DemoScreen): string {
  switch (state) {
    case 'asking':
      return `<strong>${screen === 'terminal' ? 'The agent asks for permission' : 'Agent needs permission'}</strong><code>Edit ${TEST_FILE}</code><div class="answers">${button('allow', 'Allow', 'yes')}${button('always', 'Always allow edits')}${button('reject', 'Reject', 'no')}</div>`;
    case 'idle':
      return `<strong>${PROMPT}</strong><div class="answers">${button('send', 'Send', 'yes')}</div>`;
    case 'working':
    case 'resuming':
      return '<div class="quiet">Working…</div>';
    default:
      return `<div class="answers">${button('restart', 'Start a new task')}</div>`;
  }
}
