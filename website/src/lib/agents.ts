/** Ready-made ACP agent definitions shown on the landing page and in the
 * ACP agent configuration guide. One catalogue, so the two cannot drift. */
export interface AgentCatalogEntry {
  name: string;
  /** Short qualifier on the landing page. */
  detail?: string;
  /** Install command in the guide table. */
  install: string;
  /** Key in the `schaltpult.agents` map and agents.json examples. */
  configKey: string;
  command: string;
  args: readonly string[];
}

/** Landing-page order; the guide table sorts a copy by name. */
export const AGENTS: readonly AgentCatalogEntry[] = [
  {
    name: 'Claude Code',
    configKey: 'claude-code',
    detail: 'with your Claude subscription',
    install: 'npm install -g @agentclientprotocol/claude-agent-acp',
    command: 'claude-agent-acp',
    args: [],
  },
  {
    name: 'Google Antigravity',
    configKey: 'antigravity',
    detail: 'with Gemini',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    command: 'agy',
    args: ['acp', '--process-per-session'],
  },
  {
    name: 'Cursor',
    configKey: 'cursor',
    install: 'curl https://cursor.com/install -fsS | bash',
    command: 'cursor-agent',
    args: ['acp'],
  },
  {
    name: 'OpenCode 2',
    configKey: 'opencode2',
    install: 'npm install -g @opencode/cli',
    command: 'opencode2',
    args: ['acp'],
  },
  {
    name: 'Codex',
    configKey: 'codex',
    install: 'npm install -g @agentclientprotocol/codex-acp',
    command: 'codex-acp',
    args: [],
  },
  {
    name: 'GitHub Copilot',
    configKey: 'copilot',
    install: 'npm install -g @github/copilot',
    command: 'copilot',
    args: ['--acp'],
  },
  {
    name: 'Cline',
    configKey: 'cline',
    install: 'npm install -g cline',
    command: 'cline',
    args: ['--acp'],
  },
  {
    name: 'Kilo',
    configKey: 'kilo',
    install: 'npm install -g @kilocode/cli',
    command: 'kilo',
    args: ['acp'],
  },
  {
    name: 'Pi',
    configKey: 'pi',
    install: 'curl -fsSL https://pi.dev/install.sh | sh && npm install -g pi-acp',
    command: 'pi-acp',
    args: [],
  },
];

/** The catch-all row after the ready-made definitions on the landing page. */
export const OTHER_AGENT = { name: 'Any other', detail: 'that speaks ACP over stdio' } as const;
