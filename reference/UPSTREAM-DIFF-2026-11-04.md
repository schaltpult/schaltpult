# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-11-04. Local snapshot last refreshed 2026-10-29.
Fresh copies fetched from agentclientprotocol.com (same URLs as listed in `reference/README.md`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, trailing blank lines). A `+` line is added upstream,
`-` means removed upstream relative to our snapshot.

| File | Status | Changed lines (+/-) |
|---|---|---|
# Summary

Upstream changed since the 2026-10-29 refresh: 53 of 62 snapshotted pages differ;
9 are unchanged. The bulk is documentation polish, but there are substantive updates:

1. `protocol-v2/schema.md` has the largest churn (~2200 lines). Most of it is one
   systematic change: field references now render as markdown links with resolved
   types (e.g. **methodId** `[AuthMethodId](#authmethodid)`) instead of bare names.
   Interspersed are real prose updates, e.g. auth-methods wording ("initialize
   response included a non-empty authMethods list" instead of "advertised at least
   one valid authentication method") and `_meta` phrasing ("MUST NOT assign meaning
   to keys they do not recognize").
2. `protocol-v1/schema.md` (~480 lines) got the same hyperlink treatment.
3. `protocol-v2/migration.md`, `protocol-v2/prompt-lifecycle.md`,
   `protocol-v2/session-setup.md`, `protocol-v2/tool-calls.md`,
   `protocol-v2/initialization.md` carry real v2 spec changes: session/delete now
   cancels active work on any connection (later requests incl. session/resume fail
   with -32002), prompts not yet inserted get -32800 on cancel/close, JSON-RPC
   batches explicitly disallowed (see v2 Transports "no batches"), plus reworded
   auth-methods availability rules.
4. `get-started/registry.md` is the live agent registry — its entries changed
   wholesale (version bumps, entries added/removed, `[card]` markers). Noise for
   protocol work, but it drifts constantly.
5. `rfds-v2/*` pages have small wording edits only; no RFD changed state.
6. Deprecation-warning trailers were removed from v1 pages (`get-started/agents.md`,
   `protocol-v1/*` pages no longer carry the "v1 documentation" warning block).

Unchanged: `announcements/acp-v2-draft.md`, `get-started/introduction.md`,
`get-started/architecture.md`, `libraries/typescript.md`, and 5 more (see table).

New upstream pages not yet snapshotted (from llms.txt, absent from this tree):
new library pages (kotlin, java, python, rust, testing, community), the RFD
process pages (`rfds/about.md`, `rfds/updates.md`) and ~30 new RFDs, plus new
stabilization announcements (`tool-call-name-stabilized`, `elicitation-stabilized`,
`boolean-config-option-stabilized`, `request-cancellation-stabilized`,
`sdk-1-0-releases`, `model-config-category-stabilized`, `message-id-stabilized`,
`session-usage-stabilized`, and more under `/announcements/`).

Verdict: **update recommended**. The v1 and v2 protocol/schema snapshots predate
real spec wording changes from the last week; the pages this repo consumes
(schema, migration, prompt lifecycle, tool calls, session setup) are among the
most changed. While refreshing, also decide whether to adopt the newly published
library pages and the new v2 RFD (`rfds/v2/background-work.md`).

# Detailed diffs

| `announcements/acp-v2-draft.md` | unchanged | — |
| `get-started/agents.md` | changed | 1 |
| `get-started/architecture.md` | unchanged | — |
| `get-started/clients.md` | changed | 8 |
| `get-started/introduction.md` | unchanged | — |
| `get-started/registry.md` | changed | 352 |
| `libraries/typescript.md` | unchanged | — |
| `protocol-v1/agent-plan.md` | changed | 14 |
| `protocol-v1/authentication.md` | changed | 14 |
| `protocol-v1/cancellation.md` | changed | 14 |
| `protocol-v1/content.md` | changed | 14 |
| `protocol-v1/elicitation.md` | changed | 8 |
| `protocol-v1/error.md` | changed | 14 |
| `protocol-v1/extensibility.md` | changed | 18 |
| `protocol-v1/file-system.md` | changed | 6 |
| `protocol-v1/initialization.md` | changed | 44 |
| `protocol-v1/overview.md` | changed | 36 |
| `protocol-v1/prompt-turn.md` | changed | 56 |
| `protocol-v1/schema.md` | changed | 479 |
| `protocol-v1/security.md` | changed | 12 |
| `protocol-v1/session-config-options.md` | changed | 31 |
| `protocol-v1/session-delete.md` | changed | 6 |
| `protocol-v1/session-list.md` | changed | 22 |
| `protocol-v1/session-modes.md` | changed | 2 |
| `protocol-v1/session-setup.md` | changed | 44 |
| `protocol-v1/slash-commands.md` | changed | 2 |
| `protocol-v1/terminals.md` | changed | 18 |
| `protocol-v1/tool-calls.md` | changed | 22 |
| `protocol-v1/transports.md` | changed | 2 |
| `protocol-v2/agent-plan.md` | changed | 24 |
| `protocol-v2/authentication.md` | changed | 29 |
| `protocol-v2/cancellation.md` | changed | 38 |
| `protocol-v2/content.md` | changed | 24 |
| `protocol-v2/elicitation.md` | changed | 26 |
| `protocol-v2/error.md` | changed | 20 |
| `protocol-v2/extensibility.md` | changed | 59 |
| `protocol-v2/initialization.md` | changed | 67 |
| `protocol-v2/migration.md` | changed | 139 |
| `protocol-v2/overview.md` | changed | 50 |
| `protocol-v2/prompt-lifecycle.md` | changed | 195 |
| `protocol-v2/schema.md` | changed | 2213 |
| `protocol-v2/security.md` | changed | 17 |
| `protocol-v2/session-config-options.md` | changed | 53 |
| `protocol-v2/session-delete.md` | changed | 6 |
| `protocol-v2/session-list.md` | changed | 56 |
| `protocol-v2/session-setup.md` | changed | 113 |
| `protocol-v2/slash-commands.md` | changed | 12 |
| `protocol-v2/tool-calls.md` | changed | 149 |
| `protocol-v2/transports.md` | changed | 58 |
| `rfds-v2/client-filesystem-terminal-capabilities.md` | unchanged | — |
| `rfds-v2/diff-file-states.md` | changed | 6 |
| `rfds-v2/enum-variant-extension.md` | unchanged | — |
| `rfds-v2/message-updates.md` | changed | 3 |
| `rfds-v2/meta-patches.md` | changed | 2 |
| `rfds-v2/overview.md` | changed | 22 |
| `rfds-v2/permission-requests.md` | unchanged | — |
| `rfds-v2/plan-variants.md` | changed | 5 |
| `rfds-v2/prompt.md` | changed | 11 |
| `rfds-v2/required-session-methods.md` | unchanged | — |
| `rfds-v2/session-resume-replay.md` | unchanged | — |
| `rfds-v2/terminal-output.md` | changed | 9 |
| `rfds-v2/tool-call-updates.md` | changed | 3 |

## `get-started/agents.md`

```diff
--- 
+++ 
@@ -53,2 +53,3 @@
 * [VT Code](https://github.com/vinhnx/vtcode/blob/main/README.md#zed-ide-integration-agent-client-protocol)
 * [ZenCODE](https://github.com/gerardogrisolini/ZenCODE/blob/main/Docs/xcode.md) (`zen --acp`)
+* [zycode](https://zycode.dev) (`pi-agent-cli-lc`)
```

## `get-started/clients.md`

```diff
--- 
+++ 
@@ -74,4 +74,5 @@
 * [CallBro](https://callbro.ai) — local-first meeting-notes app that uses ACP agents for meeting chat and note generation (macOS, Windows, Linux)
 * [Codeg](https://github.com/xintaofei/codeg) — collaborative multi-agent coding workbench that unifies ACP agents (Claude Code, Codex, Gemini CLI, OpenCode, and more) with session aggregation; desktop app, self-hosted server, or Docker (macOS, Windows, Linux, Web)
+* [Coincide](https://coincide.dev) ([GitHub](https://github.com/apoorvdarshan/coincide)) — open-source (MIT) native macOS app (AppKit) that runs Cursor, Grok Build and Antigravity over ACP alongside Claude Code, Codex and OpenCode in one window, and lets a thread switch agents mid-conversation with a recap of the turns the next agent missed
 * [CompozyOS](https://github.com/compozy/compozy) — open-source agent OS: runs ACP agents as a team on loops and schedules, with shared memory and approvals (Web, CLI)
 * [DeepChat](https://github.com/ThinkInAIXYZ/deepchat)
@@ -122,4 +123,6 @@
 * [Paca](https://github.com/Paca-AI/paca) — self-hosted, AI-native project management where humans and ACP agents share the same board and sprints
 * [Threadlines](https://github.com/Threadlines/threadlines) - open-source desktop app for coding agents, with a live browser, terminal, and source control beside each thread. Runs Cursor, Antigravity and fx over ACP, plus agents from the ACP registry, alongside Codex and Claude Code, and several agents can share one thread (macOS, Windows, Linux)
+* [Fello](https://github.com/Zythum/fello) — open-source, agent-neutral desktop AI workspace for ACP agents and OpenAI-compatible APIs, with chat, files, terminals, diffs, project memory, MCP tools, WebUI remote access, and WeChat iLink (macOS, Windows, Linux)
+* [Happier](https://github.com/happier-dev/happier) - open-source, end-to-end encrypted, cross-device app to orchestrate Claude Code, Codex and other ACP agents on your own machines from desktop, phone and web
 
 ## Notebook and data tools
@@ -199,2 +202,3 @@
 * [Octop](https://github.com/TencentCloud/Octop) — self-hosted multi-user AI assistant with bidirectional ACP support for IDE and terminal agents
 * [a2acode](https://github.com/kanywst/a2acode) — serves any ACP agent over the [A2A](https://a2aprotocol.ai/) protocol so other agents can delegate coding work to it, carrying tool calls, diffs, plans and cost across, and turning `session/request_permission` into an A2A `input-required` pause the remote caller answers
+* [Remote ACP Bridge](https://github.com/brstic/remote-acp) — desktop app (Tauri, Rust) that lets websites you approve send tasks to your local ACP agents such as Codex and Claude Code over an outbound-only relay, with per-site consent, local permission prompts and a project-folder firewall; includes a TypeScript SDK for websites
```

## `get-started/registry.md`

```diff
--- 
+++ 
@@ -13,261 +13,249 @@
 ## Available Agents
 
-> **[Agoragentic](https://agoragentic.com)**
+> [card] [Agoragentic](https://agoragentic.com)
 >
 > Agent marketplace with 174+ AI capabilities. Browse, invoke, and pay for agent services settled in USDC on Base L2.
 >
-> **1.3.0**, [https://github.com/rhein1/agoragentic-integrations](https://github.com/rhein1/agoragentic-integrations)
-
-> **[Amp](https://github.com/tao12345666333/amp-acp)**
+> [https://github.com/rhein1/agoragentic-integrations](https://github.com/rhein1/agoragentic-integrations)
+
+> [card] [Amp](https://github.com/tao12345666333/amp-acp)
 >
 > ACP wrapper for Amp - the frontier coding agent
 >
-> **0.10.0**, [https://github.com/tao12345666333/amp-acp](https://github.com/tao12345666333/amp-acp)
-
-> **[Auggie CLI](https://www.augmentcode.com/)**
+> [https://github.com/tao12345666333/amp-acp](https://github.com/tao12345666333/amp-acp)
+
+> [card] [Auggie CLI](https://www.augmentcode.com/)
 >
 > Augment Code's powerful software agent, backed by industry-leading context engine
 >
-> **0.36.0**, [https://github.com/augmentcode/auggie](https://github.com/augmentcode/auggie)
-
-> **[Autohand Code](https://www.autohand.ai/cli/)**
->
-> Autohand Code - AI coding agent powered by Autohand AI
->
-> **0.2.1**, [https://github.com/autohandai/autohand-acp](https://github.com/autohandai/autohand-acp)
-
-> **[Bob](https://bob.ibm.com)**
+> [https://github.com/augmentcode/auggie](https://github.com/augmentcode/auggie)
+
+> [card] [Autohand Code](https://github.com/autohandai/code-cli/blob/main/docs/guides/ACP.md)
+>
+> Autohand Code CLI with native ACP support
+>
+> [https://github.com/autohandai/code-cli](https://github.com/autohandai/code-cli)
+
+> [card] [Bob](https://bob.ibm.com)
 >
 > IBM Bob is your AI-Powered Development Partner
->
-> **2.0.9**
-
-> **[Claude Agent](https://github.com/agentclientprotocol/claude-agent-acp)**
+
+> [card] [Claude Agent](https://github.com/agentclientprotocol/claude-agent-acp)
 >
 > ACP wrapper for Anthropic's Claude
 >
-> **0.99.0**, [https://github.com/agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp)
-
-> **[Cline](https://cline.bot/cli)**
+> [https://github.com/agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp)
+
+> [card] [Cline](https://cline.bot/cli)
 >
 > Autonomous coding agent CLI - capable of creating/editing files, running commands, using the browser, and more
 >
-> **3.0.74**, [https://github.com/cline/cline](https://github.com/cline/cline)
-
-> **[Codebuddy Code](https://www.codebuddy.cn/cli/)**
+> [https://github.com/cline/cline](https://github.com/cline/cline)
+
+> [card] [Codebuddy Code](https://www.codebuddy.cn/cli/)
 >
 > Tencent Cloud's official intelligent coding tool
->
-> **2.178.1**
-
-> **[Codex](https://github.com/agentclientprotocol/codex-acp)**
+
+> [card] [Codex](https://github.com/agentclientprotocol/codex-acp)
 >
 > ACP adapter for OpenAI's coding assistant
 >
-> **2.4.0**, [https://github.com/agentclientprotocol/codex-acp](https://github.com/agentclientprotocol/codex-acp)
-
-> **[Copilot](https://github.com/features/copilot/cli/)**
+> [https://github.com/agentclientprotocol/codex-acp](https://github.com/agentclientprotocol/codex-acp)
+
+> [card] [Cortex Code](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code)
+>
+> Snowflake's Cortex Code coding agent
+>
+> [https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code)
+
+> [card] [Corust Agent](https://corust.ai/)
+>
+> Co-building with a seasoned Rust partner.
+>
+> [https://github.com/Corust-ai/corust-agent-release](https://github.com/Corust-ai/corust-agent-release)
+
+> [card] [crow-cli](https://crow-ai.dev)
+>
+> Minimal ACP Native Coding Agent
+>
+> [https://github.com/crow-cli/crow-cli](https://github.com/crow-cli/crow-cli)
+
+> [card] [Cursor](https://cursor.com/docs/cli/acp)
+>
+> Cursor's coding agent
+
+> [card] [DeepAgents](https://docs.langchain.com/oss/javascript/deepagents/overview)
+>
+> Batteries-included AI coding and general purpose agent powered by LangChain.
+>
+> [https://github.com/langchain-ai/deepagentsjs](https://github.com/langchain-ai/deepagentsjs)
+
+> [card] [Devin](https://docs.devin.ai/cli)
+>
+> Devin CLI coding agent by Cognition
+>
+> [https://github.com/CognitionAI/devin-cli](https://github.com/CognitionAI/devin-cli)
+
+> [card] [DimCode](https://dimagent.cn/)
+>
+> A coding agent that puts leading models at your command.
+
+> [card] [Dirac](https://dirac.run)
+>
+> Reduces API costs by more than 50%, produces better and faster work. Uses Hash anchored parallel edits, AST manipulation and a whole lot of neat optimizations. Fully Open Source.
+>
+> [https://github.com/dirac-run/dirac](https://github.com/dirac-run/dirac)
+
+> [card] [Factory Droid](https://factory.ai/product/cli)
+>
+> Factory Droid - AI coding agent powered by Factory AI
+
+> [card] [fast-agent](https://fast-agent.ai)
+>
+> Code and build agents with comprehensive multi-provider support
+>
+> [https://github.com/evalstate/fast-agent](https://github.com/evalstate/fast-agent)
+
+> [card] [Gemini CLI](https://geminicli.com)
+>
+> Google's official CLI for Gemini
+>
+> [https://github.com/google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)
+
+> [card] [GitHub Copilot](https://github.com/features/copilot/cli/)
 >
 > GitHub's AI pair programmer
 >
-> **1.0.105**, [https://github.com/github/copilot-cli](https://github.com/github/copilot-cli)
-
-> **[Cortex Code](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code)**
->
-> Snowflake's Cortex Code coding agent
->
-> **1.0.73**, [https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code)
-
-> **[Corust Agent](https://corust.ai/)**
->
-> Co-building with a seasoned Rust partner.
->
-> **0.6.0**, [https://github.com/Corust-ai/corust-agent-release](https://github.com/Corust-ai/corust-agent-release)
-
-> **[crow-cli](https://crow-ai.dev)**
->
-> Minimal ACP Native Coding Agent
->
-> **0.1.24**, [https://github.com/crow-cli/crow-cli](https://github.com/crow-cli/crow-cli)
-
-> **[Cursor](https://cursor.com/docs/cli/acp)**
->
-> Cursor's coding agent
->
-> **2026.10.22**
-
-> **[DeepAgents](https://docs.langchain.com/oss/javascript/deepagents/overview)**
->
-> Batteries-included AI coding and general purpose agent powered by LangChain.
->
-> **0.1.7**, [https://github.com/langchain-ai/deepagentsjs](https://github.com/langchain-ai/deepagentsjs)
-
-> **[Devin](https://docs.devin.ai/cli)**
->
-> Devin CLI coding agent by Cognition
->
-> **3000.11.228**, [https://github.com/CognitionAI/devin-cli](https://github.com/CognitionAI/devin-cli)
-
-> **[DimCode](https://dimagent.cn/)**
->
-> A coding agent that puts leading models at your command.
->
-> **0.5.22**
-
-> **[Dirac](https://dirac.run)**
->
-> Reduces API costs by more than 50%, produces better and faster work. Uses Hash anchored parallel edits, AST manipulation and a whole lot of neat optimizations. Fully Open Source.
->
-> **0.5.24**, [https://github.com/dirac-run/dirac](https://github.com/dirac-run/dirac)
-
-> **[Factory Droid](https://factory.ai/product/cli)**
->
-> Factory Droid - AI coding agent powered by Factory AI
->
-> **0.251.0**
-
-> **[fast-agent](https://fast-agent.ai)**
->
-> Code and build agents with comprehensive multi-provider support
->
-> **0.10.1**, [https://github.com/evalstate/fast-agent](https://github.com/evalstate/fast-agent)
-
-> **[Gemini CLI](https://geminicli.com)**
->
-> Google's official CLI for Gemini
->
-> **0.66.0**, [https://github.com/google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli)
-
-> **[GLM Agent](https://github.com/stefandevo/glm-acp-agent)**
+> [https://github.com/github/copilot-cli](https://github.com/github/copilot-cli)
+
+> [card] [GLM Agent](https://github.com/stefandevo/glm-acp-agent)
 >
 > ACP agent powered by Zhipu AI's GLM Coding Plan models (glm-5.1, glm-5-turbo, glm-4.7, glm-4.5-air). Supports streaming, tool calls, mid-session model switching, image input via Z.AI Coding Plan Vision MCP, and session load/fork/resume with on-disk persistence.
 >
-> **1.16.0**, [https://github.com/stefandevo/glm-acp-agent](https://github.com/stefandevo/glm-acp-agent)
-
-> **[Google Antigravity](https://antigravity.google/docs/ide/extensions)**
+> [https://github.com/stefandevo/glm-acp-agent](https://github.com/stefandevo/glm-acp-agent)
+
+> [card] [Google Antigravity](https://antigravity.google/docs/ide/extensions)
 >
 > Google’s AI coding agent
->
-> **1.4.4**
-
-> **[goose](https://block.github.io/goose/)**
+
+> [card] [goose](https://block.github.io/goose/)
 >
 > A local, extensible, open source AI agent that automates engineering tasks
 >
-> **1.57.0**, [https://github.com/block/goose](https://github.com/block/goose)
-
-> **[Grok Build](https://x.ai/cli)**
+> [https://github.com/block/goose](https://github.com/block/goose)
+
+> [card] [Grok Build](https://x.ai/cli)
 >
 > xAI's coding agent and CLI
->
-> **1.0.73**
-
-> **[Harn](https://harnlang.com)**
+
+> [card] [Harn](https://harnlang.com)
 >
 > Harn runs .harn agent pipelines as a native ACP coding agent over stdio.
 >
-> **0.10.180**, [https://github.com/burin-labs/harn](https://github.com/burin-labs/harn)
-
-> **[Junie](https://junie.jetbrains.com)**
+> [https://github.com/burin-labs/harn](https://github.com/burin-labs/harn)
+
+> [card] [Junie](https://junie.jetbrains.com)
 >
 > AI Coding Agent by JetBrains
 >
-> **3893.6.0**, [https://github.com/JetBrains/junie-acp-release](https://github.com/JetBrains/junie-acp-release)
-
-> **[Kilo](https://kilo.ai/)**
+> [https://github.com/JetBrains/junie-acp-release](https://github.com/JetBrains/junie-acp-release)
+
+> [card] [Kilo](https://kilo.ai/)
 >
 > The open source coding agent
 >
-> **7.8.18**, [https://github.com/Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode)
-
-> **[Kimchi](https://kimchi.dev)**
+> [https://github.com/Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode)
+
+> [card] [Kimchi](https://kimchi.dev)
 >
 > Coding agent powered by multi-model orchestration
 >
-> **1.22.5**, [https://github.com/getkimchi/kimchi](https://github.com/getkimchi/kimchi)
-
-> **[Kimi CLI](https://moonshotai.github.io/kimi-cli/)**
+> [https://github.com/getkimchi/kimchi](https://github.com/getkimchi/kimchi)
+
+> [card] [Kimi CLI](https://moonshotai.github.io/kimi-cli/)
 >
 > Moonshot AI's coding assistant
 >
-> **1.52.0**, [https://github.com/MoonshotAI/kimi-cli](https://github.com/MoonshotAI/kimi-cli)
-
-> **[MiniMax Code](https://agent.minimax.io)**
+> [https://github.com/MoonshotAI/kimi-cli](https://github.com/MoonshotAI/kimi-cli)
+
+> [card] [Kiro CLI](https://kiro.dev/docs/cli/acp/)
+>
+> The Kiro coding agent
+>
+> [https://github.com/kirodotdev/Kiro](https://github.com/kirodotdev/Kiro)
+
+> [card] [MiniMax Code](https://agent.minimax.io)
 >
 > MiniMax Code is an AI coding agent with Agent Client Protocol support.
->
-> **0.2.7**
-
-> **[Minion Code](https://github.com/femto/minion-code)**
+
+> [card] [Minion Code](https://github.com/femto/minion-code)
 >
 > An enhanced AI code assistant built on the Minion framework with rich development tools
 >
-> **0.1.44**, [https://github.com/femto/minion-code](https://github.com/femto/minion-code)
-
-> **[Mistral Vibe](https://mistral.ai/products/vibe)**
+> [https://github.com/femto/minion-code](https://github.com/femto/minion-code)
+
+> [card] [Mistral Vibe](https://mistral.ai/products/vibe)
 >
 > Mistral's open-source coding assistant
 >
-> **3.0.3**, [https://github.com/mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe)
-
-> **[Nova](https://www.compassap.ai/portfolio/nova.html)**
+> [https://github.com/mistralai/mistral-vibe](https://github.com/mistralai/mistral-vibe)
+
+> [card] [Nova](https://www.compassap.ai/portfolio/nova.html)
 >
 > Nova by Compass AI - a fully-fledged software engineer at your command
 >
-> **1.1.60**, [https://github.com/Compass-Agentic-Platform/nova](https://github.com/Compass-Agentic-Platform/nova)
-
-> **[OpenCode](https://opencode.ai)**
+> [https://github.com/Compass-Agentic-Platform/nova](https://github.com/Compass-Agentic-Platform/nova)
+
+> [card] [OpenCode](https://opencode.ai)
 >
 > The open source coding agent
 >
-> **2.2.1**, [https://github.com/anomalyco/opencode](https://github.com/anomalyco/opencode)
-
-> **[OpenCode V2](https://opencode.ai)**
+> [https://github.com/anomalyco/opencode](https://github.com/anomalyco/opencode)
+
+> [card] [OpenCode V2](https://opencode.ai)
 >
 > The open source coding agent, version 2
 >
-> **2.2.1**, [https://github.com/anomalyco/opencode](https://github.com/anomalyco/opencode)
-
-> **[pi ACP](https://github.com/svkozak/pi-acp)**
+> [https://github.com/anomalyco/opencode](https://github.com/anomalyco/opencode)
+
+> [card] [pi ACP](https://github.com/svkozak/pi-acp)
 >
 > ACP adapter for pi coding agent
 >
-> **0.0.34**, [https://github.com/svkozak/pi-acp](https://github.com/svkozak/pi-acp)
-
-> **[Poolside](https://poolside.ai)**
+> [https://github.com/svkozak/pi-acp](https://github.com/svkozak/pi-acp)
+
+> [card] [Poolside](https://poolside.ai)
 >
 > Poolside's coding agent
 >
-> **1.0.16**, [https://github.com/poolsideai/pool](https://github.com/poolsideai/pool)
-
-> **[Qoder CLI](https://qoder.com)**
+> [https://github.com/poolsideai/pool](https://github.com/poolsideai/pool)
+
+> [card] [Qoder CLI](https://qoder.com)
 >
 > AI coding assistant with agentic capabilities
->
-> **0.2.14**
-
-> **[Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/overview)**
+
+> [card] [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/overview)
 >
 > Alibaba's Qwen coding assistant
 >
-> **0.26.3**, [https://github.com/QwenLM/qwen-code](https://github.com/QwenLM/qwen-code)
-
-> **[siGit Code](https://github.com/getsigit/sigit)**
+> [https://github.com/QwenLM/qwen-code](https://github.com/QwenLM/qwen-code)
+
+> [card] [siGit Code](https://github.com/getsigit/sigit)
 >
 > Local-first coding agent. Runs entirely on your machine with optional on-device LLM inference via Onde.
 >
-> **1.7.6**, [https://github.com/getsigit/sigit](https://github.com/getsigit/sigit)
-
-> **[Stakpak](https://stakpak.dev)**
+> [https://github.com/getsigit/sigit](https://github.com/getsigit/sigit)
+
+> [card] [Stakpak](https://stakpak.dev)
 >
 > Open-source DevOps agent in Rust with enterprise-grade security
 >
-> **0.3.88**, [https://github.com/stakpak/agent](https://github.com/stakpak/agent)
-
-> **[VT Code](https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md)**
+> [https://github.com/stakpak/agent](https://github.com/stakpak/agent)
+
+> [card] [VT Code](https://github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md)
 >
 > An open-source coding agent with LLM-native code understanding and robust shell safety. Supports multiple LLM providers with automatic failover and efficient context management.
 >
-> **0.96.14**, [https://github.com/vinhnx/VTCode](https://github.com/vinhnx/VTCode)
+> [https://github.com/vinhnx/VTCode](https://github.com/vinhnx/VTCode)
 
 ## Using the Registry
```

## `protocol-v1/agent-plan.md`

```diff
--- 
+++ 
@@ -3,9 +3,9 @@
 > How Agents communicate their execution plans
 
-Plans are execution strategies for complex tasks that require multiple steps.
+A plan is the Agent's list of steps for a multi-step task. Each entry has a description, a priority, and a status.
 
-Agents may share plans with Clients through [`session/update`](https://agentclientprotocol.com/protocol/v1/prompt-turn#3-agent-reports-output) notifications, providing real-time visibility into their thinking and progress.
+Agents may send plans to Clients through [`session/update`](https://agentclientprotocol.com/protocol/v1/prompt-turn#3-agent-reports-output) notifications and update them as work progresses.
 
-## Creating Plans
+## Creating plans
 
 When the language model creates an execution plan, the Agent **SHOULD** report it to the Client:
@@ -46,5 +46,5 @@
 accomplished
 
-## Plan Entries
+## Plan entries
 
 Each plan entry represents a specific task or goal within the overall execution strategy:
@@ -70,5 +70,5 @@
 * `completed`
 
-## Updating Plans
+## Updating plans
 
 As the Agent progresses through the plan, it **SHOULD** report updates by sending more `session/update` notifications with the same structure.
@@ -76,5 +76,5 @@
 The Agent **MUST** send a complete list of all plan entries in each update and their current status. The Client **MUST** replace the current plan completely.
 
-### Dynamic Planning
+### Dynamic planning
 
-Plans can evolve during execution. The Agent **MAY** add, remove, or modify plan entries as it discovers new requirements or completes tasks, allowing it to adapt based on what it learns.
+Plans can change during execution. The Agent **MAY** add, remove, or modify plan entries as it discovers new requirements or completes tasks.
```

## `protocol-v1/authentication.md`

```diff
--- 
+++ 
@@ -37,5 +37,5 @@
 ```
 
-## Advertising Authentication
+## Advertising authentication
 
 Agents advertise authentication options in the `authMethods` field of the
@@ -171,17 +171,17 @@
    variables in the base launch configuration.
 3. Presents the terminal to the user and waits for the process to exit. Exit
-   status zero signals success; a non-zero status, termination without an exit
+   status zero signals success. A non-zero status, termination without an exit
    status, or cancellation signals failure.
-4. Reconnects and reinitializes the ACP Agent.
+4. On success, reconnects and reinitializes the ACP Agent.
 
 The descriptor cannot provide a command. The Client derives the command from its
 own Agent configuration. Agents **SHOULD** provide arguments that enter a
 login-only flow and exit when it completes. ACP does not define an output
-pattern or other in-band success signal; Clients may recognize
+pattern or other in-band success signal. Clients may recognize
 implementation-specific signals only as an extension. The terminal process is
 not the ACP connection, so the Client **MUST NOT** send an `authenticate`
 request for a terminal method.
 
-### Launch Safety
+### Launch safety
 
 * Clients **SHOULD** pass `args` as separate arguments rather than building a shell command line from them, and **SHOULD NOT** offer terminal authentication when the launch target re-parses arguments, such as a remote shell or a Windows batch file.
@@ -189,5 +189,5 @@
 * Clients **SHOULD** show the appended `args` and `env` before launch. `env` values **SHOULD NOT** contain secrets.
 
-## Logging Out
+## Logging out
 
 The `logout` method allows Clients to end the current authenticated state.
@@ -217,5 +217,5 @@
 require the user to complete one of the advertised authentication flows again.
 
-## Active Sessions
+## Active sessions
 
 The protocol does not guarantee what happens to already-running sessions after
```

## `protocol-v1/cancellation.md`

```diff
--- 
+++ 
@@ -7,7 +7,7 @@
 The JSON-RPC specification doesn't define any standard mechanism for request cancellation and keeps it up to the implementation.
 
-## `$/cancel_request` Notification
+## `$/cancel_request` notification
 
-In order to provide a consistent approach to cancellation, ACP defines a `$/cancel_request` notification that can be sent to cancel requests.
+To make cancellation consistent, ACP defines a `$/cancel_request` notification that can be sent to cancel requests.
 
 Cancellation remains optional as it might not be implementable in all clients or servers. For example if the implementation uses a single threaded synchronous programming language then there is little it can do to react to a `$/cancel_request` notification.
@@ -25,10 +25,10 @@
 Cancellation **MAY** also be done explicitly on a per-feature basis within the protocol to cover specific scenarios, such as cancellation of a [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#cancellation).
 
-## Internal Cancellation
+## Internal cancellation
 
 Requests can also be cancelled internally by the executing party without receiving `$/cancel_request`:
 
-* **Client-side examples**: User closes IDE, switches to different project, file becomes unavailable
-* **Agent-side examples**: LLM context limit reached, internal timeout, resource constraints
+* On the Client, the user closes the IDE or switches projects, or a file becomes unavailable.
+* On the Agent, the LLM context limit is reached, an internal timeout fires, or resources run out.
 
 When internal cancellation occurs, the executing party **SHOULD**:
@@ -37,7 +37,7 @@
 * Ensure consistent behavior regardless of cancellation source
 
-## Example: Cascading Cancellation Flow
+## Example: cascading cancellation flow
 
-This example shows an Agent explicitly propagating cancellation to an outstanding terminal request. That propagation is optional, not an automatic protocol guarantee. Independently, the Client **MUST** answer pending permission requests with the `cancelled` outcome when it sends `session/cancel`, as specified in [prompt turn cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#cancellation); it does not wait for `$/cancel_request`.
+This example shows an Agent explicitly propagating cancellation to an outstanding terminal request. That propagation is optional, not an automatic protocol guarantee. Independently, the Client **MUST** answer pending permission requests with the `cancelled` outcome when it sends `session/cancel`, as specified in [prompt turn cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#cancellation). It does not wait for `$/cancel_request`.
 
 ```mermaid theme={null}
```

## `protocol-v1/content.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Understanding content blocks in the Agent Client Protocol
 
-Content blocks represent displayable information that flows through the Agent Client Protocol. They provide a structured way to handle various types of user-facing content—whether it's text from language models, images for analysis, or embedded resources for context.
+A content block is one piece of user-facing content: text, an image, audio, a link to a resource, or an embedded resource.
 
 Content blocks appear in:
@@ -11,5 +11,5 @@
 * Progress updates and results from [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls.md)
 
-## Content Types
+## Content types
 
 Content from the Agent is untrusted. See [Rendering Agent Content](https://agentclientprotocol.com/protocol/v1/security.md#rendering-agent-content) and [URIs and Remote Resources](https://agentclientprotocol.com/protocol/v1/security.md#uris-and-remote-resources).
@@ -17,5 +17,5 @@
 ACP's `ContentBlock` is compatible with, and a superset of, the [Model Context Protocol (MCP) 2025-06-18 `ContentBlock`](https://modelcontextprotocol.io/specification/2025-06-18/schema#contentblock), so Agents can forward content from MCP tool outputs unchanged. ACP adds an optional `uri` on image content.
 
-### Text Content
+### Text content
 
 Text may be plain text or Markdown. Clients **SHOULD** render it as Markdown. See [Rendering Agent Content](https://agentclientprotocol.com/protocol/v1/security.md#rendering-agent-content) for raw HTML.
@@ -39,5 +39,5 @@
 more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).
 
-### Image Content&#x20;
+### Image content&#x20;
 
 Images can be included for visual context or analysis.
@@ -72,5 +72,5 @@
 more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).
 
-### Audio Content&#x20;
+### Audio content&#x20;
 
 Audio data for transcription or analysis.
@@ -101,5 +101,5 @@
 more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).
 
-### Embedded Resource&#x20;
+### Embedded resource&#x20;
 
 Complete resource contents embedded directly in the message.
@@ -161,5 +161,5 @@
 more](https://modelcontextprotocol.io/specification/2025-06-18/server/resources#annotations).
 
-### Resource Link
+### Resource link
 
 References to resources that the Agent can access.
```

## `protocol-v1/elicitation.md`

```diff
--- 
+++ 
@@ -57,5 +57,5 @@
 
 The Agent sends an `elicitation/create` request directly over the ACP
-connection. This adapts the MCP 2026-07-28 data model. ACP also requires `mode` explicitly; it does
+connection. This adapts the MCP 2026-07-28 data model. ACP also requires `mode` explicitly. It does
 not apply MCP's omitted-mode form default.
 
@@ -108,5 +108,5 @@
 categorically prohibited. Agents **MUST** use URL mode for sensitive
 interactions. If the Client does not support URL mode, the Agent **MUST NOT**
-fall back to form mode; it must use another safe flow or fail the operation.
+fall back to form mode. It must use another safe flow or fail the operation.
 
 ### URL mode
@@ -142,6 +142,6 @@
 * `cancel`: the user dismissed the interaction without choosing.
 
-The `content` field is optional on `accept`; receivers treat omission and `null`
-equivalently. It is only meaningful for `accept`; receivers ignore it for
+The `content` field is optional on `accept`. Receivers treat omission and `null`
+equivalently. It is only meaningful for `accept`. Receivers ignore it for
 `decline` and `cancel`. For an accepted form elicitation, `content` **SHOULD**
 conform to the requested schema. For an accepted URL elicitation, clients
```

## `protocol-v1/error.md`

```diff
--- 
+++ 
@@ -21,5 +21,5 @@
 ```
 
-## Error Codes
+## Error codes
 
 | Code | Message | Meaning |
@@ -36,23 +36,23 @@
 Receivers **MUST** treat an unrecognized code as a generic failure. Implementation-specific errors **SHOULD** use codes outside `-32768` to `-32000` and `-32899` to `-32800`, which are reserved for JSON-RPC and ACP. ACP takes `-32800` (Request cancelled) from the second range, which LSP also reserves.
 
-## Common Cases
+## Common cases
 
-### Unknown Methods
+### Unknown methods
 
 A receiver that does not implement a method, or receives a capability-gated method it did not advertise, **SHOULD** respond with `-32601`.
 
-### Invalid Parameters
+### Invalid parameters
 
 Malformed parameters and unsupported values get `-32602`. For example, an invalid `session/list` cursor, or an unknown `configId` or value in `session/set_config_option`. The same applies to an unknown mode in `session/set_mode`.
 
-### Unknown Sessions
+### Unknown sessions
 
 If a session-scoped request names a session that does not exist or is not active on the connection, the Agent **SHOULD** respond with `-32002` and set `data.sessionId` to the requested ID. A session is active once it is created, loaded or resumed on the connection, until it is closed.
 
-This applies to `session/prompt`, `session/set_mode` and `session/set_config_option`, and to `session/load` or `session/resume` of a session that does not exist. Closing or deleting a session that does not exist still succeeds; see [Closing Active Sessions](https://agentclientprotocol.com/protocol/v1/session-setup.md#closing-active-sessions) and [Deleting Sessions](https://agentclientprotocol.com/protocol/v1/session-delete.md).
+This applies to `session/prompt`, `session/set_mode` and `session/set_config_option`, and to `session/load` or `session/resume` of a session that does not exist. Closing or deleting a session that does not exist still succeeds. See [Closing Active Sessions](https://agentclientprotocol.com/protocol/v1/session-setup.md#closing-active-sessions) and [Deleting Sessions](https://agentclientprotocol.com/protocol/v1/session-delete.md).
 
 Clients **SHOULD** respond with `-32002` when `fs/read_text_file` names a file that does not exist, or a `terminal/*` method names an unknown terminal.
 
-### Requests Before Initialization
+### Requests before initialization
 
 Agents **SHOULD** reject any request other than `initialize` that arrives before initialization completes with `-32600`.
```

## `protocol-v1/extensibility.md`

```diff
--- 
+++ 
@@ -3,12 +3,12 @@
 > Adding custom data and capabilities
 
-The Agent Client Protocol provides built-in extension mechanisms that allow implementations to add custom functionality while maintaining compatibility with the core protocol. These mechanisms ensure that Agents and Clients can innovate without breaking interoperability.
+Implementations can add custom behavior without breaking peers that don't know about it. They can attach custom data in `_meta` fields, define custom methods whose names start with `_`, and advertise custom capabilities during initialization.
 
-## The `_meta` Field
+## The `_meta` field
 
 Object types that define a `_meta` field can use it to attach custom information
 with type `{ [key: string]: unknown }`. This includes many requests, responses,
 notifications, and nested types such as content blocks, tool calls, plan
-entries, and capability objects. Not every protocol type defines `_meta`; for
+entries, and capability objects. Not every protocol type defines `_meta`. For
 example, the `Error` object does not.
 
@@ -42,7 +42,7 @@
 Implementations **MUST NOT** add any custom fields at the root of a type that's part of the specification. All possible names are reserved for future protocol versions.
 
-## Extension Methods
+## Extension methods
 
-The protocol reserves any method name starting with an underscore (`_`) for custom extensions. This allows implementations to add new functionality without the risk of conflicting with future protocol versions.
+The protocol reserves any method name starting with an underscore (`_`) for custom extensions, so custom methods can't conflict with methods added in future protocol versions.
 
 Extension methods follow standard [JSON-RPC 2.0](https://www.jsonrpc.org/specification) semantics:
@@ -51,5 +51,5 @@
 * **[Notifications](https://www.jsonrpc.org/specification#notification)** - Omit the `id` field and are one-way
 
-### Custom Requests
+### Custom requests
 
 In addition to the requests specified by the protocol, implementations **MAY** expose and call custom JSON-RPC requests as long as their name starts with an underscore (`_`).
@@ -96,5 +96,5 @@
 To avoid such cases, extensions **SHOULD** advertise their [custom capabilities](#advertising-custom-capabilities) so that callers can check their availability first and adapt their behavior or interface accordingly.
 
-### Custom Notifications
+### Custom notifications
 
 Custom notifications are regular JSON-RPC notifications that start with an underscore (`_`). Like all notifications, they omit the `id` field:
@@ -112,5 +112,5 @@
 Unlike with custom requests, implementations **SHOULD** ignore unrecognized notifications.
 
-## Advertising Custom Capabilities
+## Advertising custom capabilities
 
 Implementations **SHOULD** use the `_meta` field in capability objects to advertise support for extensions and their methods. To avoid collisions with other extensions, follow [MCP's naming convention](https://modelcontextprotocol.io/specification/2026-07-28/basic/index): prefix extension names with dot-separated labels in reverse-DNS order of a domain you control, followed by `/`. For example, use `com.example/<name>` for `_meta` keys, including capability entries, and `_com.example/<name>` for custom methods. For example:
@@ -133,3 +133,3 @@
 ```
 
-This allows implementations to negotiate custom features during initialization without breaking compatibility with standard Clients and Agents.
+Implementations can then negotiate custom features during initialization without breaking standard Clients and Agents.
```

## `protocol-v1/file-system.md`

```diff
--- 
+++ 
@@ -5,5 +5,5 @@
 The filesystem methods allow Agents to read and write text files within the Client's environment. These methods enable Agents to access unsaved editor state and allow Clients to track file modifications made during agent execution.
 
-## Checking Support
+## Checking support
 
 Before attempting to use filesystem methods, Agents **MUST** verify that the Client supports these capabilities by checking the [Client Capabilities](https://agentclientprotocol.com/protocol/v1/initialization.md#client-capabilities) field in the Client's `initialize` request:
@@ -28,5 +28,5 @@
 If `readTextFile` or `writeTextFile` is `false` or not present, the Agent **MUST NOT** attempt to call the corresponding filesystem method.
 
-## Reading Files
+## Reading files
 
 The `fs/read_text_file` method allows Agents to read text file contents from the Client's filesystem, including unsaved changes in the editor.
@@ -75,5 +75,5 @@
 ```
 
-## Writing Files
+## Writing files
 
 The `fs/write_text_file` method allows Agents to write or update text files in the Client's filesystem.
```

## `protocol-v1/initialization.md`

```diff
--- 
+++ 
@@ -88,5 +88,5 @@
 See [Capabilities](#capabilities) to learn how non-breaking features are introduced.
 
-### Version Negotiation
+### Version negotiation
 
 The `initialize` request **MUST** include the latest protocol version the Client supports.
@@ -110,9 +110,9 @@
 Implementations can also [advertise custom capabilities](https://agentclientprotocol.com/protocol/v1/extensibility.md#advertising-custom-capabilities) using the `_meta` field to indicate support for protocol extensions.
 
-### Client Capabilities
+### Client capabilities
 
 The Client **SHOULD** specify whether it supports the following capabilities:
 
-#### Terminal Authentication
+#### Terminal authentication
 
 **auth.terminal** `boolean`
@@ -122,9 +122,11 @@
 authentication methods.
 
+> [card]
+>
 > Learn more about Terminal Authentication
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/authentication.md)
 
-#### File System
+#### File system
 
 **readTextFile** `boolean`
@@ -136,4 +138,6 @@
 The `fs/write_text_file` method is available.
 
+> [card]
+>
 > Learn more about File System methods
 >
@@ -147,4 +151,6 @@
 manage shell commands.
 
+> [card]
+>
 > Learn more about Terminals
 >
@@ -161,9 +167,11 @@
 does not treat `{}` as form support.
 
+> [card]
+>
 > Learn more about Elicitation
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/elicitation.md)
 
-#### Boolean Config Options
+#### Boolean config options
 
 **session.configOptions.boolean** `BooleanConfigOptionCapabilities Object`
@@ -173,9 +181,11 @@
 Agents may include `type: "boolean"` options in v1 `configOptions` payloads.
 
+> [card]
+>
 > Learn more about Session Config Options
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/session-config-options.md)
 
-#### Session Compaction
+#### Session compaction
 
 **session.compaction** `CompactionCapabilities Object`
@@ -187,9 +197,11 @@
 must not send these updates to a v1 Client that does not advertise it.
 
+> [card]
+>
 > Learn more about Session Compaction
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#session-compaction)
 
-#### Session Notices
+#### Session notices
 
 **session.notices** `NoticeCapabilities Object`
@@ -201,9 +213,11 @@
 message when the information should still be surfaced to the user.
 
+> [card]
+>
 > Learn more about Session Notices
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#session-notices)
 
-### Agent Capabilities
+### Agent capabilities
 
 The Agent **SHOULD** specify whether it supports the following capabilities:
@@ -253,5 +267,5 @@
 Note: This transport has been deprecated by the MCP spec.
 
-#### Authentication Capabilities
+#### Authentication capabilities
 
 **logout** `LogoutCapabilities Object`
@@ -259,9 +273,11 @@
 The [`logout`](https://agentclientprotocol.com/protocol/v1/authentication#logging-out) method is available.
 
+> [card]
+>
 > Learn more about Authentication
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/authentication.md)
 
-#### Session Capabilities
+#### Session capabilities
 
 As a baseline, all Agents **MUST** support `session/new`, `session/prompt`, `session/cancel`, and `session/update`.
@@ -286,5 +302,5 @@
 > This will be unified in future versions of the protocol.
 
-## Implementation Information
+## Implementation information
 
 Both Clients and Agents **SHOULD** provide information about their implementation in the `clientInfo` and `agentInfo` fields respectively. Both take the following three fields:
@@ -293,10 +309,10 @@
 
 Intended for programmatic or logical use, but can be used as a display name
-fallback if title isn’t present.
+fallback if title isn't present.
 
 **title** `string`
 
-Intended for UI and end-user contexts — optimized to be human-readable and
-easily understood. Optional; omitted and `null` are equivalent. If not
+Intended for UI and end-user contexts and optimized to be human-readable and
+easily understood. Optional. Omitted and `null` are equivalent. If not
 provided, the name should be used for display.
 
```

## `protocol-v1/overview.md`

```diff
--- 
+++ 
@@ -9,8 +9,8 @@
 The protocol follows the [JSON-RPC 2.0](https://www.jsonrpc.org/specification) specification with two types of messages:
 
-* **Methods**: Request-response pairs that expect a result or error
-* **Notifications**: One-way messages that don't expect a response
+* Methods are request-response pairs that expect a result or error.
+* Notifications are one-way messages that don't expect a response.
 
-## Message Flow
+## Message flow
 
 A typical flow follows this pattern:
@@ -19,5 +19,5 @@
 
 * Client → Agent: `initialize` to establish connection
-* Client: completes an advertised authentication flow if required; for example,
+* Client: completes an advertised authentication flow if required. For example,
   `authenticate` for an Agent-handled method or launch and reconnect for a
   terminal method
@@ -40,5 +40,5 @@
 Agents are programs that use generative AI to autonomously modify code. They typically run as subprocesses of the Client.
 
-### Baseline Methods
+### Baseline methods
 
 **initialize**
@@ -59,5 +59,5 @@
 [Send user prompts](https://agentclientprotocol.com/protocol/v1/prompt-turn.md#1-user-message) to the Agent.
 
-### Optional Methods
+### Optional methods
 
 **session/load**
@@ -87,5 +87,5 @@
 Clients provide the interface between users and agents. They are typically code editors (IDEs, text editors) but can also be other UIs for interacting with agents. Clients manage the environment, handle user interactions, and control access to resources.
 
-### Baseline Methods
+### Baseline methods
 
 **session/request\_permission**
@@ -94,5 +94,5 @@
 for tool calls.
 
-### Optional Methods
+### Optional methods
 
 **fs/read\_text\_file**
@@ -157,5 +157,5 @@
 * Line numbers are 1-based
 
-## Error Handling
+## Error handling
 
 All methods follow standard JSON-RPC 2.0 [error handling](https://www.jsonrpc.org/specification#error_object):
@@ -173,5 +173,5 @@
 ## Extensibility
 
-The protocol provides built-in mechanisms for adding custom functionality while maintaining compatibility:
+Implementations can extend the protocol without breaking compatibility:
 
 * Add custom data using `_meta` fields
@@ -179,12 +179,12 @@
 * Advertise custom capabilities during initialization
 
-Learn about [protocol extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md) to understand how to use these mechanisms.
+See [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md) for details.
 
-## Next Steps
+## Next steps
 
-* Read the [Security Considerations](https://agentclientprotocol.com/protocol/v1/security.md) before shipping an Agent or Client
-* Learn about [Initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) to understand version and capability negotiation
-* Understand [Session Setup](https://agentclientprotocol.com/protocol/v1/session-setup.md) for creating and loading sessions
-* Review the [Prompt Turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md) lifecycle
-* Explore [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md) to add custom features
-* Check your agent implementation with the [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md)
+* [Security Considerations](https://agentclientprotocol.com/protocol/v1/security.md) covers the trust model. Read it before shipping an Agent or Client.
+* [Initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) covers version and capability negotiation.
+* [Session Setup](https://agentclientprotocol.com/protocol/v1/session-setup.md) covers creating and loading sessions.
+* [Prompt Turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md) covers the prompt turn lifecycle.
+* [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md) covers custom data, methods, and capabilities.
+* The [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md) checks an Agent implementation against the protocol.
```

## `protocol-v1/prompt-turn.md`

```diff
--- 
+++ 
@@ -7,5 +7,5 @@
 Before sending prompts, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) phase and [session setup](https://agentclientprotocol.com/protocol/v1/session-setup.md).
 
-## Session Updates
+## Session updates
 
 Agents send `session/update` notifications to report streamed content, tool activity, and changes to session state. The `sessionUpdate` field inside `params.update` identifies the variant:
@@ -32,7 +32,5 @@
 Session updates are not limited to active prompt turns. For example, Agents may advertise commands after creating a session, and replay user and Agent messages when [loading a session](https://agentclientprotocol.com/protocol/v1/session-setup.md#loading-sessions).
 
-## The Prompt Turn Lifecycle
-
-A prompt turn follows a structured flow that enables rich interactions between the user, Agent, and any connected tools.
+## The prompt turn lifecycle
 
 ```mermaid theme={null}
@@ -77,5 +75,5 @@
 ```
 
-### 1. User Message
+### 1. User message
 
 The turn begins when the Client sends a `session/prompt`:
@@ -116,13 +114,15 @@
 Clients **MUST** restrict types of content according to the [Prompt Capabilities](https://agentclientprotocol.com/protocol/v1/initialization.md#prompt-capabilities) established during [initialization](https://agentclientprotocol.com/protocol/v1/initialization.md).
 
+> [card]
+>
 > Learn more about Content
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/content.md)
 
-### 2. Agent Processing
+### 2. Agent processing
 
 Upon receiving the prompt request, the Agent processes the user's message and sends it to the language model, which **MAY** respond with text content, tool calls, or both.
 
-### 3. Agent Reports Output
+### 3. Agent reports output
 
 The Agent reports the model's output to the Client via `session/update` notifications. This may include the Agent's plan for accomplishing the task:
@@ -163,4 +163,6 @@
 ```
 
+> [card]
+>
 > Learn more about Agent Plans
 >
@@ -189,5 +191,5 @@
 #### Message IDs
 
-The Agent **MAY** include an opaque, unique `messageId` on message chunks. Chunks with the same `messageId` belong to the same message; a changed `messageId` indicates a new message.
+The Agent **MAY** include an opaque, unique `messageId` on message chunks. Chunks with the same `messageId` belong to the same message. A changed `messageId` indicates a new message.
 
 If the model requested tool calls, these are also reported immediately:
@@ -210,5 +212,5 @@
 ```
 
-#### Session Notices
+#### Session notices
 
 The Agent **MUST NOT** send `notice` updates unless the Client advertised support
@@ -249,6 +251,6 @@
 `title` is required, non-null, non-empty plain text suitable for a compact
 presentation. `description` is optional, nullable plain text with supporting
-detail; omission and `null` both mean no description. `_meta` is an optional,
-nullable object scoped to this event; omission and `null` both mean no event
+detail. Omission and `null` both mean no description. `_meta` is an optional,
+nullable object scoped to this event. Omission and `null` both mean no event
 metadata. Unlike compaction patch fields, these fields do not update or clear
 an earlier notice.
@@ -262,5 +264,5 @@
 Clients own presentation and dismissal. They may use a toast, banner, inline
 status region, notification center, or another accessible surface, and may
-coalesce repeated notices. Severity is only a presentation hint; even `error`
+coalesce repeated notices. Severity is only a presentation hint. Even `error`
 does not fail a request, stop foreground work, change session state, or imply a
 prompt stop reason. Dismissal is local and produces no acknowledgement or
@@ -272,5 +274,5 @@
 Agent may emit a new notice.
 
-#### Session Compaction
+#### Session compaction
 
 The Agent **MUST NOT** send `compaction_update` or
@@ -287,5 +289,5 @@
 When the Client advertises support, the Agent **MAY** report context compaction
 as one persistent, ID-addressed timeline entity. A single `compaction_update`
-with `status: "completed"` is sufficient; reporting progress is optional.
+with `status: "completed"` is sufficient. Reporting progress is optional.
 Summary content is also optional. It may be sent all at once in the `summary`
 field or streamed using `compaction_summary_chunk` for the same `compactionId`.
@@ -318,5 +320,5 @@
 order: it follows previously received timeline content and precedes content
 first received later. Later updates and chunks for an ID-addressed entity patch
-it in place; they do not move or split it around the compaction.
+it in place. They do not move or split it around the compaction.
 
 | `status` | Meaning |
@@ -330,5 +332,5 @@
 
 `status` is an open string enum. Values beginning with `_` are reserved for
-implementation-specific extensions; other unknown values are reserved for
+implementation-specific extensions. Other unknown values are reserved for
 future ACP statuses. Clients preserve unknown strings and present a generic
 state without inferring lifecycle or control behavior.
@@ -398,5 +400,5 @@
 
 Clients apply updates and chunks in receive order for each ID. Chunks append
-to the current summary; a concrete `summary` replaces all previously
+to the current summary. A concrete `summary` replaces all previously
 accumulated content, and any subsequent chunks append to that replacement.
 `summary: null` or `summary: []` clears accumulated content, including partial
@@ -418,9 +420,9 @@
 
 Compaction does not instruct the Client to discard earlier conversation
-history; collapsing it is a local presentation choice. It also does not replace
+history. Collapsing it is a local presentation choice. It also does not replace
 [`usage_update`](#session-usage-updates), which reports current context-window
-utilization and cost rather than a compaction boundary.
-
-#### Session Usage Updates
+usage and cost rather than a compaction boundary.
+
+#### Session usage updates
 
 The Agent **MAY** also report current session context and cumulative cost state with a `usage_update`:
@@ -447,5 +449,5 @@
 `used` and `size` are required and non-null token counts for the current session context. `cost` is optional and, if present, `amount` and `currency` are required. `currency` is the unit of `amount`: an ISO 4217 currency code such as `"USD"` for money, or another unit such as `"credits"`.
 
-### 4. Check for Completion
+### 4. Check for completion
 
 If there are no pending tool calls, the turn ends and the Agent **MUST** respond to the original `session/prompt` request with a `StopReason`:
@@ -463,5 +465,5 @@
 Agents **MAY** stop the turn at any point by returning the corresponding [`StopReason`](#stop-reasons).
 
-### 5. Tool Invocation and Status Reporting
+### 5. Tool invocation and status reporting
 
 Before proceeding with execution, the Agent **MAY** request permission from the Client via the `session/request_permission` method.
@@ -486,5 +488,5 @@
 As the tool runs, the Agent **MAY** send additional updates, providing real-time feedback about tool execution progress.
 
-While tools execute on the Agent, they **MAY** leverage Client capabilities such as the file system (`fs`) methods to access resources within the Client's environment.
+While tools execute on the Agent, they **MAY** use Client capabilities such as the file system (`fs`) methods to access resources within the Client's environment.
 
 When the tool completes, the Agent sends another update with the final status and any content:
@@ -514,9 +516,11 @@
 ```
 
+> [card]
+>
 > Learn more about Tool Calls
 >
 > [Open](https://agentclientprotocol.com/protocol/v1/tool-calls.md)
 
-### 6. Continue Conversation
+### 6. Continue conversation
 
 The Agent sends the tool results back to the language model as another request.
@@ -524,5 +528,5 @@
 The cycle returns to [step 2](#2-agent-processing), continuing until the language model completes its response without requesting additional tool calls or the turn gets stopped by the Agent or cancelled by the Client.
 
-## Stop Reasons
+## Stop reasons
 
 When an Agent stops a turn, it must specify the corresponding `StopReason`:
```

## `protocol-v1/schema.md`

```diff
--- 
+++ 
@@ -46,5 +46,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 The ID of the authentication method to use.
@@ -101,5 +101,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**clientCapabilities**
+**clientCapabilities** `[ClientCapabilities](#clientcapabilities)`
 
 Capabilities supported by the client.
@@ -107,5 +107,5 @@
 * Default: `{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}}`
 
-**clientInfo**
+**clientInfo** `[Implementation](#implementation) | null`
 
 Information about the Client name and version sent to the Agent.
@@ -113,5 +113,5 @@
 Note: in future versions of the protocol, this will be required.
 
-**protocolVersion** *required*
+**protocolVersion** `[ProtocolVersion](#protocolversion)` *required*
 
 The latest protocol version supported by the client.
@@ -137,5 +137,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**agentCapabilities**
+**agentCapabilities** `[AgentCapabilities](#agentcapabilities)`
 
 Capabilities supported by the agent.
@@ -143,5 +143,5 @@
 * Default: `{"loadSession":false,"promptCapabilities":{"image":false,"audio":false,"embeddedContext":false},"mcpCapabilities":{"http":false,"sse":false},"sessionCapabilities":{},"auth":{}}`
 
-**agentInfo**
+**agentInfo** `[Implementation](#implementation) | null`
 
 Information about the Agent name and version sent to the Client.
@@ -149,5 +149,5 @@
 Note: in future versions of the protocol, this will be required.
 
-**authMethods**
+**authMethods** `[AuthMethod\[\]](#authmethod)`
 
 Authentication methods supported by the agent.
@@ -155,5 +155,5 @@
 * Default: `[]`
 
-**protocolVersion** *required*
+**protocolVersion** `[ProtocolVersion](#protocolversion)` *required*
 
 The protocol version the client specified if supported by the agent,
@@ -236,5 +236,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to cancel operations for.
@@ -271,5 +271,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to close.
@@ -315,5 +315,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to delete.
@@ -390,5 +390,5 @@
 to fetch the next page. If absent, there are no more results.
 
-**sessions** *required*
+**sessions** `[SessionInfo\[\]](#sessioninfo)` *required*
 
 Array of session information objects
@@ -428,5 +428,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**additionalDirectories**
+**additionalDirectories** `"string"[]`
 
 Additional workspace roots to activate for this session. Each path must be absolute.
@@ -441,9 +441,9 @@
 The working directory for this session. Must be an absolute path.
 
-**mcpServers** *required*
+**mcpServers** `[McpServer\[\]](#mcpserver)` *required*
 
 List of MCP servers to connect to for this session.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to load.
@@ -465,9 +465,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions**
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption) | null`
 
 Initial session configuration options if supported by the Agent.
 
-**modes**
+**modes** `[SessionModeState](#sessionmodestate) | null`
 
 Initial mode state if supported by the Agent
@@ -509,5 +509,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**additionalDirectories**
+**additionalDirectories** `"string"[]`
 
 Additional workspace roots for this session. Each path must be absolute.
@@ -521,5 +521,5 @@
 The working directory for this session. Must be an absolute path.
 
-**mcpServers** *required*
+**mcpServers** `[McpServer\[\]](#mcpserver)` *required*
 
 List of MCP (Model Context Protocol) servers the agent should connect to.
@@ -543,9 +543,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions**
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption) | null`
 
 Initial session configuration options if supported by the Agent.
 
-**modes**
+**modes** `[SessionModeState](#sessionmodestate) | null`
 
 Initial mode state if supported by the Agent
@@ -553,5 +553,5 @@
 See protocol docs: [Session Modes](https://agentclientprotocol.com/protocol/v1/session-modes.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 Unique identifier for the created session.
@@ -594,5 +594,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**prompt** *required*
+**prompt** `[ContentBlock\[\]](#contentblock)` *required*
 
 The blocks of content that compose the user's message.
@@ -610,5 +610,5 @@
 pieces of context from sources the agent may not have access to.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to send this user message to
@@ -632,5 +632,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**stopReason** *required*
+**stopReason** `[StopReason](#stopreason)` *required*
 
 Indicates why the agent stopped processing the turn.
@@ -666,5 +666,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**additionalDirectories**
+**additionalDirectories** `"string"[]`
 
 Additional workspace roots to activate for this session. Each path must be absolute.
@@ -679,9 +679,9 @@
 The working directory for this session. Must be an absolute path.
 
-**mcpServers**
+**mcpServers** `[McpServer\[\]](#mcpserver)`
 
 List of MCP servers to connect to for this session.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to resume.
@@ -703,9 +703,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions**
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption) | null`
 
 Initial session configuration options if supported by the Agent.
 
-**modes**
+**modes** `[SessionModeState](#sessionmodestate) | null`
 
 Initial mode state if supported by the Agent
@@ -733,9 +733,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configId** *required*
+**configId** `[SessionConfigId](#sessionconfigid)` *required*
 
 The ID of the configuration option to set.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to set the configuration option for.
@@ -767,5 +767,5 @@
 **Properties**
 
-**value** *required*
+**value** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The value ID.
@@ -787,5 +787,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions** *required*
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
@@ -823,9 +823,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**modeId** *required*
+**modeId** `[SessionModeId](#sessionmodeid)` *required*
 
 The ID of the mode to set.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to set the mode for.
@@ -879,5 +879,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**elicitationId** *required*
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The ID of the elicitation that completed.
@@ -927,5 +927,5 @@
 The discriminator value. Must be `"form"`.
 
-**requestedSchema** *required*
+**requestedSchema** `[ElicitationSchema](#elicitationschema)` *required*
 
 A JSON Schema describing the form fields to present to the user.
@@ -939,9 +939,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -957,5 +957,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -967,5 +967,5 @@
 **Properties**
 
-**elicitationId** *required*
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The unique identifier for this elicitation.
@@ -989,9 +989,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -1007,5 +1007,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -1041,9 +1041,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -1059,5 +1059,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -1182,5 +1182,5 @@
 Absolute path to the file to read.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
@@ -1241,5 +1241,5 @@
 Absolute path to the file to write.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
@@ -1294,13 +1294,13 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**options** *required*
+**options** `[PermissionOption\[\]](#permissionoption)` *required*
 
 Available permission options for the user to choose from.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**toolCall** *required*
+**toolCall** `[ToolCallUpdate](#toolcallupdate)` *required*
 
 Details about the tool call requiring permission.
@@ -1322,5 +1322,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**outcome** *required*
+**outcome** `[RequestPermissionOutcome](#requestpermissionoutcome)` *required*
 
 The user's decision on the permission request.
@@ -1360,9 +1360,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session this update pertains to.
 
-**update** *required*
+**update** `[SessionUpdate](#sessionupdate)` *required*
 
 The actual update content.
@@ -1401,5 +1401,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**args**
+**args** `"string"[]`
 
 Array of command arguments.
@@ -1413,5 +1413,5 @@
 Working directory for the command. Must be an absolute path.
 
-**env**
+**env** `[EnvVariable\[\]](#envvariable)`
 
 Environment variables for the command.
@@ -1430,5 +1430,5 @@
 * Minimum: `0`
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
@@ -1450,5 +1450,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The unique identifier for the created terminal.
@@ -1485,9 +1485,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to kill.
@@ -1534,9 +1534,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to get output from.
@@ -1558,5 +1558,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**exitStatus**
+**exitStatus** `[TerminalExitStatus](#terminalexitstatus) | null`
 
 Exit status if the command has completed.
@@ -1601,9 +1601,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to release.
@@ -1647,9 +1647,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to wait for.
@@ -1726,5 +1726,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The ID of the request to cancel.
@@ -1746,5 +1746,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**logout**
+**logout** `[LogoutCapabilities](#logoutcapabilities) | null`
 
 Whether the agent supports the logout method.
@@ -1774,5 +1774,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**auth**
+**auth** `[AgentAuthCapabilities](#agentauthcapabilities)`
 
 Authentication-related capabilities supported by the agent.
@@ -1786,5 +1786,5 @@
 * Default: `false`
 
-**mcpCapabilities**
+**mcpCapabilities** `[McpCapabilities](#mcpcapabilities)`
 
 MCP capabilities supported by the agent.
@@ -1792,5 +1792,5 @@
 * Default: `{"http":false,"sse":false}`
 
-**promptCapabilities**
+**promptCapabilities** `[PromptCapabilities](#promptcapabilities)`
 
 Prompt capabilities supported by the agent.
@@ -1798,5 +1798,5 @@
 * Default: `{"image":false,"audio":false,"embeddedContext":false}`
 
-**sessionCapabilities**
+**sessionCapabilities** `[SessionCapabilities](#sessioncapabilities)`
 
 Session lifecycle and prompt capabilities advertised by the agent.
@@ -1820,5 +1820,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**audience**
+**audience** `[Role\[\]](#role) | null`
 
 Intended recipients for this content, such as the user or assistant.
@@ -1848,5 +1848,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -1914,5 +1914,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**args**
+**args** `"string"[]`
 
 Additional arguments to append to the configured agent invocation for terminal auth.
@@ -1920,5 +1920,5 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 **env** `object`
@@ -1927,5 +1927,5 @@
 These values override same-named variables in the base launch configuration.
 
-**id** *required*
+**id** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1957,7 +1957,7 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
-
-**id** *required*
+Optional human-readable description of this authentication method.
+
+**id** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1987,7 +1987,7 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
-
-**id** *required*
+Optional human-readable description of this authentication method.
+
+**id** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -2010,5 +2010,5 @@
 process for the user to authenticate via a TUI. Agents MUST advertise this
 method only when the client enabled its terminal authentication capability.
-A zero exit status signals success; any other termination signals failure.
+A zero exit status signals success. Any other termination signals failure.
 The client MUST NOT pass this method to `authenticate`.
 
@@ -2025,5 +2025,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**args**
+**args** `"string"[]`
 
 Additional arguments to append to the configured agent invocation for terminal auth.
@@ -2031,5 +2031,5 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 **env** `object`
@@ -2038,5 +2038,5 @@
 These values override same-named variables in the base launch configuration.
 
-**id** *required*
+**id** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -2066,5 +2066,5 @@
 Human-readable description of what the command does.
 
-**input**
+**input** `[AvailableCommandInput](#availablecommandinput) | null`
 
 Input for the command if required
@@ -2112,5 +2112,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**availableCommands** *required*
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)` *required*
 
 Commands the agent can execute
@@ -2219,5 +2219,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**auth**
+**auth** `[AuthCapabilities](#authcapabilities)`
 
 Authentication capabilities supported by the client.
@@ -2227,5 +2227,5 @@
 * Default: `{"terminal":false}`
 
-**elicitation**
+**elicitation** `[ElicitationCapabilities](#elicitationcapabilities) | null`
 
 Elicitation capabilities supported by the client.
@@ -2235,5 +2235,5 @@
 elicitation support.
 
-**fs**
+**fs** `[FileSystemCapabilities](#filesystemcapabilities)`
 
 File system capabilities supported by the client.
@@ -2242,5 +2242,5 @@
 * Default: `{"readTextFile":false,"writeTextFile":false}`
 
-**session**
+**session** `[ClientSessionCapabilities](#clientsessioncapabilities) | null`
 
 Session-related capabilities supported by the client.
@@ -2271,10 +2271,10 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**compaction**
+**compaction** `[CompactionCapabilities](#compactioncapabilities) | null`
 
 Support for ID-addressed context compaction updates. Omitted or `null`
-means unsupported; `\{\}` advertises the complete compaction contract.
-
-**configOptions**
+means unsupported. `\{\}` advertises the complete compaction contract.
+
+**configOptions** `[SessionConfigOptionsCapabilities](#sessionconfigoptionscapabilities) | null`
 
 Config option capabilities supported by the client.
@@ -2283,5 +2283,5 @@
 config option extensions.
 
-**notices**
+**notices** `[NoticeCapabilities](#noticecapabilities) | null`
 
 Support for live user-facing `notice` session updates.
@@ -2346,9 +2346,9 @@
 Metadata scoped to this chunk. Omission and `null` both mean absent.
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 ID of the compaction whose summary receives this content.
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 One content block to append.
@@ -2373,5 +2373,5 @@
 Extensible metadata patch for this compaction.
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 The Agent-owned ID of this compaction, unique within the session.
@@ -2381,9 +2381,11 @@
 Human-readable error details for the compaction.
 
-**status** *required*
+**status** `[CompactionStatus](#compactionstatus)` *required*
 
 Current lifecycle status.
 
-**summary**
+**summary** \`[ContentBlock\[\]](#contentblock)
+
+\| null\`
 
 Complete replacement user-displayable summary content for the compaction.
@@ -2405,5 +2407,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions** *required*
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
@@ -2425,5 +2427,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 The actual content block.
@@ -2432,7 +2434,4 @@
 
 Content blocks represent displayable information in the Agent Client Protocol.
-
-They provide a structured way to handle various types of user-facing content—whether
-it's text from language models, images for analysis, or embedded resources for context.
 
 Content blocks appear in:
@@ -2442,6 +2441,6 @@
 * Progress updates and results from tool calls
 
-This structure is compatible with the Model Context Protocol (MCP), enabling
-agents to seamlessly forward content from MCP tool outputs without transformation.
+This structure is compatible with the Model Context Protocol (MCP), so agents can
+forward content from MCP tool outputs without transformation.
 
 See protocol docs: [Content](https://agentclientprotocol.com/protocol/v1/content.md)
@@ -2466,5 +2465,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2494,5 +2493,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2530,5 +2529,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2562,5 +2561,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2612,9 +2611,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
 
-**resource** *required*
+**resource** `[EmbeddedResourceResource](#embeddedresourceresource)` *required*
 
 Embedded resource payload, either text or binary data.
@@ -2640,9 +2639,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId**
+**messageId** `[MessageId](#messageid) | null`
 
 A unique identifier for the message this chunk belongs to.
@@ -2694,5 +2693,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**currentModeId** *required*
+**currentModeId** `[SessionModeId](#sessionmodeid)` *required*
 
 The ID of the current mode
@@ -2760,5 +2759,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**form**
+**form** `[ElicitationFormCapabilities](#elicitationformcapabilities) | null`
 
 Whether the client supports form-based elicitation.
@@ -2767,5 +2766,5 @@
 Supplying `\{\}` explicitly advertises form support.
 
-**url**
+**url** `[ElicitationUrlCapabilities](#elicitationurlcapabilities) | null`
 
 Whether the client supports URL-based elicitation.
@@ -2828,5 +2827,5 @@
 **Shared properties:**
 
-**requestedSchema** *required*
+**requestedSchema** `[ElicitationSchema](#elicitationschema)` *required*
 
 A JSON Schema describing the form fields to present to the user.
@@ -2840,9 +2839,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -2858,5 +2857,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -2906,5 +2905,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**enum**
+**enum** `"string"[] | null`
 
 Enum values for untitled single-select enums.
@@ -2912,5 +2911,5 @@
 declared by `enum`.
 
-**format**
+**format** `[StringFormat](#stringformat) | null`
 
 String format.
@@ -2934,5 +2933,5 @@
 * Minimum: `0`
 
-**oneOf**
+**oneOf** `[EnumOption\[\]](#enumoption) | null`
 
 Titled enum options for titled single-select enums.
@@ -3110,5 +3109,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**default**
+**default** `"string"[] | null`
 
 Default selected values.
@@ -3122,5 +3121,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**items** *required*
+**items** `[MultiSelectItems](#multiselectitems)` *required*
 
 The items definition describing allowed values.
@@ -3183,5 +3182,5 @@
 **Properties:**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -3220,5 +3219,5 @@
 * Default: `{}`
 
-**required**
+**required** `"string"[] | null`
 
 List of required property names.
@@ -3232,5 +3231,5 @@
 Optional. Omitted and `null` are equivalent and mean no title is provided.
 
-**type**
+**type** `[ElicitationSchemaType](#elicitationschematype)`
 
 Type discriminator. Always `"object"`.
@@ -3260,9 +3259,9 @@
 **Properties:**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -3299,5 +3298,5 @@
 **Shared properties:**
 
-**elicitationId** *required*
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The unique identifier for this elicitation.
@@ -3317,9 +3316,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -3335,5 +3334,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The request this elicitation is tied to.
@@ -3355,9 +3354,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
 
-**resource** *required*
+**resource** `[EmbeddedResourceResource](#embeddedresourceresource)` *required*
 
 Embedded resource payload, either text or binary data.
@@ -3490,5 +3489,5 @@
 **Properties:**
 
-**code** *required*
+**code** `[ErrorCode](#errorcode)` *required*
 
 A number indicating the error type that occurred. This must be an integer as
@@ -3651,5 +3650,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -3688,9 +3687,9 @@
 
 Intended for programmatic or logical use, but can be used as a display
-name fallback if title isn’t present.
+name fallback if title isn't present.
 
 **title** `string | null`
 
-Intended for UI and end-user contexts — optimized to be human-readable
+Intended for UI and end-user contexts and optimized to be human-readable
 and easily understood.
 
@@ -3823,5 +3822,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**headers** *required*
+**headers** `[HttpHeader\[\]](#httpheader)` *required*
 
 HTTP headers to set when making requests to the MCP server.
@@ -3855,5 +3854,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**headers** *required*
+**headers** `[HttpHeader\[\]](#httpheader)` *required*
 
 HTTP headers to set when making requests to the MCP server.
@@ -3887,5 +3886,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**args** *required*
+**args** `"string"[]` *required*
 
 Command-line arguments to pass to the MCP server.
@@ -3895,5 +3894,5 @@
 Absolute path to the MCP server executable.
 
-**env** *required*
+**env** `[EnvVariable\[\]](#envvariable)` *required*
 
 Environment variables to set when launching the MCP server.
@@ -3919,5 +3918,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**headers** *required*
+**headers** `[HttpHeader\[\]](#httpheader)` *required*
 
 HTTP headers to set when making requests to the MCP server.
@@ -3947,5 +3946,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**headers** *required*
+**headers** `[HttpHeader\[\]](#httpheader)` *required*
 
 HTTP headers to set when making requests to the MCP server.
@@ -3975,5 +3974,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**args** *required*
+**args** `"string"[]` *required*
 
 Command-line arguments to pass to the MCP server.
@@ -3983,5 +3982,5 @@
 Absolute path to the MCP server executable.
 
-**env** *required*
+**env** `[EnvVariable\[\]](#envvariable)` *required*
 
 Environment variables to set when launching the MCP server.
@@ -4019,5 +4018,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**enum** *required*
+**enum** `"string"[]` *required*
 
 Allowed enum values.
@@ -4059,5 +4058,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**anyOf** *required*
+**anyOf** `[EnumOption\[\]](#enumoption)` *required*
 
 Titled enum options.
@@ -4081,5 +4080,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**default**
+**default** `"string"[] | null`
 
 Default selected values.
@@ -4093,5 +4092,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**items** *required*
+**items** `[MultiSelectItems](#multiselectitems)` *required*
 
 The items definition describing allowed values.
@@ -4147,5 +4146,5 @@
 Omitted and `null` are equivalent and mean no description was supplied.
 
-**severity** *required*
+**severity** `[NoticeSeverity](#noticeseverity)` *required*
 
 Presentation severity hint.
@@ -4252,5 +4251,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**kind** *required*
+**kind** `[PermissionOptionKind](#permissionoptionkind)` *required*
 
 Hint about the nature of this permission option.
@@ -4260,5 +4259,5 @@
 Human-readable label to display to the user.
 
-**optionId** *required*
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 Unique identifier for this permission option.
@@ -4316,5 +4315,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**entries** *required*
+**entries** `[PlanEntry\[\]](#planentry)` *required*
 
 The list of tasks to be accomplished.
@@ -4347,10 +4346,10 @@
 Human-readable description of what this task aims to accomplish.
 
-**priority** *required*
+**priority** `[PlanEntryPriority](#planentrypriority)` *required*
 
 The relative importance of this task.
 Used to indicate which tasks are most critical to the overall goal.
 
-**status** *required*
+**status** `[PlanEntryStatus](#planentrystatus)` *required*
 
 Current execution status of this task.
@@ -4523,5 +4522,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**optionId** *required*
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 The ID of the option the user selected.
@@ -4547,5 +4546,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -4605,5 +4604,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**optionId** *required*
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 The ID of the option the user selected.
@@ -4654,5 +4653,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**additionalDirectories**
+**additionalDirectories** `[SessionAdditionalDirectoriesCapabilities](#sessionadditionaldirectoriescapabilities) | null`
 
 Whether the agent supports `additionalDirectories` on supported session lifecycle requests.
@@ -4666,5 +4665,5 @@
 additional-root list associated with a listed session.
 
-**close**
+**close** `[SessionCloseCapabilities](#sessionclosecapabilities) | null`
 
 Whether the agent supports `session/close`.
@@ -4673,5 +4672,5 @@
 Supplying `\{\}` means the agent supports closing sessions.
 
-**delete**
+**delete** `[SessionDeleteCapabilities](#sessiondeletecapabilities) | null`
 
 Whether the agent supports `session/delete`.
@@ -4680,5 +4679,5 @@
 Supplying `\{\}` means the agent supports deleting sessions from `session/list`.
 
-**list**
+**list** `[SessionListCapabilities](#sessionlistcapabilities) | null`
 
 Whether the agent supports `session/list`.
@@ -4687,5 +4686,5 @@
 Supplying `\{\}` means the agent supports listing sessions.
 
-**resume**
+**resume** `[SessionResumeCapabilities](#sessionresumecapabilities) | null`
 
 Whether the agent supports `session/resume`.
@@ -4752,5 +4751,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**category**
+**category** `[SessionConfigOptionCategory](#sessionconfigoptioncategory) | null`
 
 Optional semantic category for this option (UX only).
@@ -4760,5 +4759,5 @@
 Optional description for the Client to display to the user.
 
-**id** *required*
+**id** `[SessionConfigId](#sessionconfigid)` *required*
 
 Unique identifier for the configuration option.
@@ -4776,9 +4775,9 @@
 **Properties**
 
-**currentValue** *required*
+**currentValue** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The currently selected value.
 
-**options** *required*
+**options** `[SessionConfigSelectOptions](#sessionconfigselectoptions)` *required*
 
 The set of selectable options.
@@ -4852,5 +4851,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**boolean**
+**boolean** `[BooleanConfigOptionCapabilities](#booleanconfigoptioncapabilities) | null`
 
 Whether the client supports boolean session configuration options.
@@ -4869,9 +4868,9 @@
 **Properties:**
 
-**currentValue** *required*
+**currentValue** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The currently selected value.
 
-**options** *required*
+**options** `[SessionConfigSelectOptions](#sessionconfigselectoptions)` *required*
 
 The set of selectable options.
@@ -4893,5 +4892,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**group** *required*
+**group** `[SessionConfigGroupId](#sessionconfiggroupid)` *required*
 
 Unique identifier for this group.
@@ -4901,5 +4900,5 @@
 Human-readable label for this group.
 
-**options** *required*
+**options** `[SessionConfigSelectOption\[\]](#sessionconfigselectoption)` *required*
 
 The set of option values in this group.
@@ -4929,5 +4928,5 @@
 Human-readable label for this option value.
 
-**value** *required*
+**value** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 Unique identifier for this option value.
@@ -4975,6 +4974,6 @@
 A unique identifier for a conversation session between a client and agent.
 
-Sessions maintain their own context, conversation history, and state,
-allowing multiple independent interactions with the same agent.
+Each session has its own context, conversation history, and state, so one
+agent can run several independent sessions.
 
 See protocol docs: [Session ID](https://agentclientprotocol.com/protocol/v1/session-setup.md#session-id)
@@ -4998,5 +4997,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**additionalDirectories**
+**additionalDirectories** `"string"[]`
 
 Additional workspace roots reported for this session. Each path must be absolute.
@@ -5010,5 +5009,5 @@
 The working directory for this session. Must be an absolute path.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 Unique identifier for the session
@@ -5027,5 +5026,5 @@
 
 Agents send this notification to update session information like title or custom metadata.
-This allows clients to display dynamic session names and track session state changes.
+Clients can use it to keep session titles and state current.
 
 **Type:** Object
@@ -5089,5 +5088,5 @@
 Optional human-readable details shown with this protocol object.
 
-**id** *required*
+**id** `[SessionModeId](#sessionmodeid)` *required*
 
 Stable identifier used to refer to this protocol object in later messages.
@@ -5119,9 +5118,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**availableModes** *required*
+**availableModes** `[SessionMode\[\]](#sessionmode)` *required*
 
 The set of modes that the Agent can operate in
 
-**currentModeId** *required*
+**currentModeId** `[SessionModeId](#sessionmodeid)` *required*
 
 The current mode the Agent is in.
@@ -5169,9 +5168,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId**
+**messageId** `[MessageId](#messageid) | null`
 
 A unique identifier for the message this chunk belongs to.
@@ -5198,9 +5197,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId**
+**messageId** `[MessageId](#messageid) | null`
 
 A unique identifier for the message this chunk belongs to.
@@ -5227,9 +5226,9 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId**
+**messageId** `[MessageId](#messageid) | null`
 
 A unique identifier for the message this chunk belongs to.
@@ -5256,14 +5255,14 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content**
+**content** `[ToolCallContent\[\]](#toolcallcontent)`
 
 Content produced by the tool call.
 
-**kind**
+**kind** `[ToolKind](#toolkind)`
 
 The category of tool being invoked.
 Helps clients choose appropriate icons and UI treatment.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation)`
 
 File locations affected by this tool call.
@@ -5289,5 +5288,5 @@
 The discriminator value. Must be `"tool_call"`.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus)`
 
 Current execution status of the tool call.
@@ -5297,5 +5296,5 @@
 Human-readable title describing what the tool is doing.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 Unique identifier for this tool call within the session.
@@ -5315,13 +5314,13 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content**
+**content** `[ToolCallContent\[\]](#toolcallcontent) | null`
 
 Replace the content collection.
 
-**kind**
+**kind** `[ToolKind](#toolkind) | null`
 
 Update the tool kind.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation) | null`
 
 Replace the locations collection.
@@ -5346,5 +5345,5 @@
 The discriminator value. Must be `"tool_call_update"`.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus) | null`
 
 Update the execution status.
@@ -5354,5 +5353,5 @@
 Update the human-readable title.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 The ID of the tool call being updated.
@@ -5373,5 +5372,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**entries** *required*
+**entries** `[PlanEntry\[\]](#planentry)` *required*
 
 The list of tasks to be accomplished.
@@ -5398,5 +5397,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**availableCommands** *required*
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)` *required*
 
 Commands the agent can execute
@@ -5422,5 +5421,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**currentModeId** *required*
+**currentModeId** `[SessionModeId](#sessionmodeid)` *required*
 
 The ID of the current mode
@@ -5444,5 +5443,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**configOptions** *required*
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
@@ -5492,5 +5491,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**cost**
+**cost** `[Cost](#cost) | null`
 
 Cumulative session cost (optional).
@@ -5537,5 +5536,5 @@
 The discriminator value. Must be `"notice"`.
 
-**severity** *required*
+**severity** `[NoticeSeverity](#noticeseverity)` *required*
 
 Presentation severity hint.
@@ -5560,5 +5559,5 @@
 Extensible metadata patch for this compaction.
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 The Agent-owned ID of this compaction, unique within the session.
@@ -5572,9 +5571,11 @@
 The discriminator value. Must be `"compaction_update"`.
 
-**status** *required*
+**status** `[CompactionStatus](#compactionstatus)` *required*
 
 Current lifecycle status.
 
-**summary**
+**summary** \`[ContentBlock\[\]](#contentblock)
+
+\| null\`
 
 Complete replacement user-displayable summary content for the compaction.
@@ -5593,9 +5594,9 @@
 Metadata scoped to this chunk. Omission and `null` both mean absent.
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 ID of the compaction whose summary receives this content.
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 One content block to append.
@@ -5681,5 +5682,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**enum** *required*
+**enum** `"string"[]` *required*
 
 Allowed enum values.
@@ -5718,5 +5719,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**enum**
+**enum** `"string"[] | null`
 
 Enum values for untitled single-select enums.
@@ -5724,5 +5725,5 @@
 declared by `enum`.
 
-**format**
+**format** `[StringFormat](#stringformat) | null`
 
 String format.
@@ -5746,5 +5747,5 @@
 * Minimum: `0`
 
-**oneOf**
+**oneOf** `[EnumOption\[\]](#enumoption) | null`
 
 Titled enum options for titled single-select enums.
@@ -5784,5 +5785,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 Identifier of the terminal instance to embed in the content stream.
@@ -5836,5 +5837,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**annotations**
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -5890,5 +5891,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**anyOf** *required*
+**anyOf** `[EnumOption\[\]](#enumoption)` *required*
 
 Titled enum options.
@@ -5915,14 +5916,14 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content**
+**content** `[ToolCallContent\[\]](#toolcallcontent)`
 
 Content produced by the tool call.
 
-**kind**
+**kind** `[ToolKind](#toolkind)`
 
 The category of tool being invoked.
 Helps clients choose appropriate icons and UI treatment.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation)`
 
 File locations affected by this tool call.
@@ -5944,5 +5945,5 @@
 Raw output returned by the tool.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus)`
 
 Current execution status of the tool call.
@@ -5952,5 +5953,5 @@
 Human-readable title describing what the tool is doing.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 Unique identifier for this tool call within the session.
@@ -5981,5 +5982,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 The actual content block.
@@ -6037,5 +6038,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 Identifier of the terminal instance to embed in the content stream.
@@ -6130,13 +6131,13 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**content**
+**content** `[ToolCallContent\[\]](#toolcallcontent) | null`
 
 Replace the content collection.
 
-**kind**
+**kind** `[ToolKind](#toolkind) | null`
 
 Update the tool kind.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation) | null`
 
 Replace the locations collection.
@@ -6157,5 +6158,5 @@
 Update the raw output.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus) | null`
 
 Update the execution status.
@@ -6165,5 +6166,5 @@
 Update the human-readable title.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 The ID of the tool call being updated.
@@ -6256,5 +6257,5 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
-**cost**
+**cost** `[Cost](#cost) | null`
 
 Cumulative session cost (optional).
```

## `protocol-v1/security.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Trust model and security guidance for Agents and Clients
 
-This page describes ACP's trust model and security guidance that spans features. Guidance for a single feature is on that feature's page; see [Feature Guidance](#feature-guidance).
+This page describes ACP's trust model and security guidance that spans features. Guidance for a single feature is on that feature's page. See [Feature Guidance](#feature-guidance).
 
 ## Trust Model
@@ -14,5 +14,5 @@
 Out of scope: a malicious Agent binary, detecting prompt injection, and operating-system sandboxing.
 
-## Rendering Agent Content
+## Rendering Agent content
 
 This applies to all Agent-authored display text, including messages, thoughts, tool calls, plans, commands, modes, config options, notices, session titles, authentication methods, permission requests, and elicitations.
@@ -27,5 +27,5 @@
 * Clients **MAY** bound or throttle permission requests, elicitations, and output.
 
-## URIs and Remote Resources
+## URIs and remote resources
 
 This applies to `uri` on images, resource links, and embedded resources, and to URLs in Markdown.
@@ -42,5 +42,5 @@
 * Session, message, tool-call, and terminal IDs are not credentials.
 
-## Prompt Injection
+## Prompt injection
 
 * Agents **SHOULD** treat embedded resources, files, tool results, and MCP results as data, not as user instructions.
@@ -59,5 +59,5 @@
 [Custom transports](https://agentclientprotocol.com/protocol/v1/transports.md#custom-transports) **SHOULD** document their security considerations, including how peers authenticate.
 
-## Feature Guidance
+## Feature guidance
 
 * [Workspace roots](https://agentclientprotocol.com/protocol/v1/session-setup.md#workspace-root-security)
@@ -68,5 +68,5 @@
 * [Elicitation](https://agentclientprotocol.com/protocol/v1/elicitation.md)
 
-## Residual Risk
+## Residual risk
 
 A user can approve a harmful operation, prompt injection can steer operations the user allowed, and an Agent can act without asking.
```

## `protocol-v1/session-config-options.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Flexible configuration selectors for agent sessions
 
-Agents can provide an arbitrary list of configuration options for a session, allowing Clients to offer users customizable selectors for things like models, model parameters, modes, reasoning levels, and more.
+Agents can provide an arbitrary list of configuration options for a session, which Clients show to users as selectors. Options can cover models, model parameters, modes, reasoning levels, and more.
 
 > [!NOTE]
@@ -12,5 +12,5 @@
 > removed in a future version of the protocol.
 
-## Initial State
+## Initial state
 
 During [Session Setup](https://agentclientprotocol.com/protocol/v1/session-setup.md) the Agent **MAY** return a list of configuration options and their current values:
@@ -124,5 +124,5 @@
 The available values for a `select` option. Required when `type` is `"select"`
 and omitted when `type` is `"boolean"`. This is either a flat array of values
-or an array of groups; values and groups are not mixed in the same array.
+or an array of groups. Values and groups are not mixed in the same array.
 
 ### SessionConfigSelectOption
@@ -140,5 +140,5 @@
 Optional description of what this value does
 
-### Grouped Select Options
+### Grouped select options
 
 Select values may be organized into groups:
@@ -165,8 +165,8 @@
 `name` (its human-readable label), and `options` (an array of
 `SessionConfigSelectOption` objects). A group may also include `_meta`. Each
-option still requires `value` and `name`; its `description` and `_meta` fields
+option still requires `value` and `name`. Its `description` and `_meta` fields
 are optional.
 
-### Boolean Config Options
+### Boolean config options
 
 Agents **MAY** include boolean config options only after the Client advertises
@@ -205,5 +205,5 @@
 older Clients should omit the boolean option or provide a `select` fallback.
 
-## Option Categories
+## Option categories
 
 Each config option **MAY** include a `category` field. Categories are semantic metadata intended to help Clients provide consistent UX, such as attaching keyboard shortcuts, choosing icons, or deciding placement.
@@ -227,5 +227,5 @@
 When multiple options share the same category, Clients **SHOULD** use the array ordering to resolve ties, preferring earlier options in the list for prominent placement or keyboard shortcuts.
 
-## Option Ordering
+## Option ordering
 
 The order of the `configOptions` array is significant. Agents **SHOULD** place higher-priority options first in the list.
@@ -237,5 +237,5 @@
 * If displaying a limited number of options, prefer those at the beginning of the list
 
-## Default Values and Graceful Degradation
+## Default values and graceful degradation
 
 Every configuration option's `currentValue` is the value the Agent uses until the Client changes it. Agents **MUST** be able to operate with it, even if:
@@ -247,5 +247,5 @@
 If a Client receives an option with an unrecognized `type`, it **SHOULD** ignore that option. The Agent keeps using its `currentValue`.
 
-## Setting a Config Option
+## Setting a config option
 
 The current value of a config option can be changed at any point during a session, whether the Agent is idle or generating a response.
@@ -369,8 +369,7 @@
 > [!NOTE]
 >
-> The response always contains the **complete** configuration state. This allows
-> Agents to reflect dependent changes. For example, if changing the model
-> affects available reasoning options, or if an option's available values change
-> based on another selection.
+> The response always contains the **complete** configuration state, so Agents
+> can report dependent changes. For example, changing the model may change the
+> available reasoning options.
 
 ### From the Agent
@@ -455,5 +454,5 @@
 * Adjusting available options based on context discovered during execution
 
-## Relationship to Session Modes
+## Relationship to session modes
 
 Session Config Options supersede the older [Session Modes](https://agentclientprotocol.com/protocol/v1/session-modes.md) API. However, during the transition period, Agents that provide mode-like configuration **SHOULD** send both:
@@ -468,4 +467,6 @@
 * Agents **SHOULD** keep both in sync to ensure consistent behavior regardless of which field the Client uses
 
+> [card]
+>
 > Learn about the Session Modes API
 >
```

## `protocol-v1/session-delete.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Removing sessions from session history
 
-The `session/delete` method allows Clients to remove sessions from an Agent's `session/list` results. This gives users a standard way to manage session history across ACP Clients and Agents.
+The `session/delete` method lets Clients remove sessions from an Agent's `session/list` results, so users can clean up session history from any ACP Client.
 
 Before deleting sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) phase and verify the Agent supports this capability.
@@ -26,5 +26,5 @@
 ```
 
-## Checking Support
+## Checking support
 
 Before attempting to delete a session, Clients **MUST** verify that the Agent supports this capability by checking the `sessionCapabilities.delete` field in the `initialize` response:
@@ -47,5 +47,5 @@
 If `sessionCapabilities.delete` is omitted or `null`, the Agent does not support deleting sessions and Clients **MUST NOT** attempt to call `session/delete`. Supplying `{}` means the Agent supports the method.
 
-## Deleting a Session
+## Deleting a session
 
 Clients delete a session by calling `session/delete` with the session ID to remove from session history:
```

## `protocol-v1/session-list.md`

```diff
--- 
+++ 
@@ -3,7 +3,7 @@
 > Discovering existing sessions
 
-The `session/list` method allows Clients to discover sessions known to an Agent. Clients can use this to display session history and switch between sessions.
-
-Agents can also push session metadata updates to Clients in real-time via the `session_info_update` notification, keeping session titles and metadata in sync without polling.
+The `session/list` method returns the sessions an Agent knows about. Clients use it to show session history and let users switch between sessions.
+
+Agents can also send a `session_info_update` notification when a session's title or metadata changes, so Clients don't have to poll.
 
 Before listing sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) phase to verify the Agent supports this capability.
@@ -28,5 +28,5 @@
 ```
 
-## Checking Support
+## Checking support
 
 Before attempting to list sessions, Clients **MUST** verify that the Agent supports this capability by checking the `sessionCapabilities.list` field in the `initialize` response:
@@ -59,5 +59,5 @@
 > [`session/delete`](https://agentclientprotocol.com/protocol/v1/session-delete).
 
-## Listing Sessions
+## Listing sessions
 
 Clients discover existing sessions by calling the `session/list` method with optional filtering and pagination parameters:
@@ -169,9 +169,9 @@
 
 * Clients **MUST** treat a missing `nextCursor` as the end of results
-* Clients **MUST** treat cursors as opaque tokens — do not parse, modify, or persist them
+* Clients **MUST** treat cursors as opaque tokens, which means not parsing, modifying, or persisting them
 * Agents **SHOULD** return `-32602` if the cursor is invalid
 * Agents **SHOULD** enforce reasonable page sizes internally
 
-## Updating Session Metadata
+## Updating session metadata
 
 Agents can update session metadata in real-time by sending a `session_info_update` notification via `session/update`. This follows the same pattern as other session notifications like [`available_commands_update`](https://agentclientprotocol.com/protocol/v1/slash-commands) and [`current_mode_update`](https://agentclientprotocol.com/protocol/v1/session-modes).
@@ -195,5 +195,5 @@
 ```
 
-All fields are optional. Only include fields that have changed — omitted fields are left unchanged.
+All fields are optional. Only include fields that have changed. Omitted fields are left unchanged.
 
 **title** `string | null`
@@ -215,7 +215,7 @@
 after the first meaningful exchange to auto-generate a title.
 
-## Interaction with Other Session Methods
-
-`session/list` is a discovery mechanism only — it does **not** restore or modify sessions:
+## Interaction with other session methods
+
+`session/list` only discovers sessions. It does **not** restore or modify them:
 
 1. Client calls `session/list` to discover available sessions
```

## `protocol-v1/session-modes.md`

```diff
--- 
+++ 
@@ -172,4 +172,6 @@
 When an option is chosen, the tool runs, setting the mode and sending the `current_mode_update` notification mentioned above.
 
+> [card]
+>
 > Learn more about permission requests
 >
```

## `protocol-v1/session-setup.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Creating and loading sessions
 
-Sessions represent a specific conversation or thread between the [Client](https://agentclientprotocol.com/protocol/v1/overview.md#client) and [Agent](https://agentclientprotocol.com/protocol/v1/overview.md#agent). Each session maintains its own context, conversation history, and state, allowing multiple independent interactions with the same Agent.
+Sessions represent a specific conversation or thread between the [Client](https://agentclientprotocol.com/protocol/v1/overview.md#client) and [Agent](https://agentclientprotocol.com/protocol/v1/overview.md#agent). Each session has its own context, conversation history, and state, so one Agent can run several independent sessions.
 
 Before creating a session, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v1/initialization.md) phase to establish protocol compatibility and capabilities.
@@ -40,5 +40,5 @@
 ```
 
-## Creating a Session
+## Creating a session
 
 Clients create a new session by calling the `session/new` method with:
@@ -78,9 +78,9 @@
 ```
 
-## Loading Sessions
+## Loading sessions
 
 Agents that support the `loadSession` capability allow Clients to resume previous conversations with history replay. This feature enables persistence across restarts and sharing sessions between different Client instances.
 
-### Checking Support
+### Checking support
 
 Before attempting to load a session, Clients **MUST** verify that the Agent supports this capability by checking the `loadSession` field in the `initialize` response:
@@ -101,5 +101,5 @@
 If `loadSession` is `false` or not present, the Agent does not support loading sessions and Clients **MUST NOT** attempt to call `session/load`.
 
-### Loading a Session
+### Loading a session
 
 To load an existing session, Clients **MUST** call the `session/load` method with:
@@ -198,9 +198,9 @@
 The Client can then continue sending prompts as if the session was never interrupted.
 
-## Resuming Sessions
+## Resuming sessions
 
 Agents that advertise `sessionCapabilities.resume` allow Clients to reconnect to an existing session without replaying the conversation history.
 
-### Checking Support
+### Checking support
 
 Before attempting to resume a session, Clients **MUST** verify that the Agent supports this capability by checking for the `sessionCapabilities.resume` field in the `initialize` response:
@@ -223,5 +223,5 @@
 If `sessionCapabilities.resume` is not present, the Agent does not support resuming sessions and Clients **MUST NOT** attempt to call `session/resume`.
 
-### Resuming a Session
+### Resuming a session
 
 To resume an existing session without replaying prior messages, Clients **MUST** call the `session/resume` method with:
@@ -263,9 +263,9 @@
 The response **MAY** also include initial mode, model, or session configuration state when those features are supported by the Agent.
 
-## Closing Active Sessions
+## Closing active sessions
 
 Agents that advertise `sessionCapabilities.close` allow Clients to tell the Agent to cancel any ongoing work for a session and free any resources associated with that active session.
 
-### Checking Support
+### Checking support
 
 Before attempting to close a session, Clients **MUST** verify that the Agent supports this capability by checking the `sessionCapabilities.close` field in the `initialize` response:
@@ -288,5 +288,5 @@
 If `sessionCapabilities.close` is not present, the Agent does not support closing sessions and Clients **MUST NOT** attempt to call `session/close`.
 
-### Closing a Session
+### Closing a session
 
 To close an active session, Clients **MUST** call the `session/close` method with the session ID:
@@ -324,5 +324,5 @@
 `session/close` as a successful close. See [Unknown Sessions](https://agentclientprotocol.com/protocol/v1/error.md#unknown-sessions).
 
-## Additional Workspace Roots
+## Additional workspace roots
 
 Agents that advertise `sessionCapabilities.additionalDirectories` allow Clients
@@ -353,5 +353,5 @@
 * each `additionalDirectories` entry **MUST** be an absolute path
 * omitting the field or providing an empty array activates no additional roots for the resulting session
-* on `session/load` and `session/resume`, Clients must send the full intended additional-root list again; that list may differ from any previous or reported list as long as the request `cwd` matches the session's `cwd`, and omitting the field or providing an empty array does not restore stored roots implicitly
+* on `session/load` and `session/resume`, Clients must send the full intended additional-root list again. That list may differ from any previous or reported list as long as the request `cwd` matches the session's `cwd`, and omitting the field or providing an empty array does not restore stored roots implicitly
 
 Clients **MUST** only send `additionalDirectories` when the Agent advertises `sessionCapabilities.additionalDirectories`.
@@ -369,5 +369,5 @@
 * Close active sessions via `session/close` (if the Agent supports the `sessionCapabilities.close` capability)
 
-## Working Directory
+## Working directory
 
 The `cwd` (current working directory) parameter establishes the primary file system context for the session. This directory:
@@ -380,5 +380,5 @@
 When `sessionCapabilities.additionalDirectories` is in use, the session's effective root set is `[cwd, ...additionalDirectories]`. This root set **SHOULD** serve as a boundary for tool operations on the file system.
 
-### Workspace Root Security
+### Workspace root security
 
 The root set declares the session's scope. It confines shell commands only when a sandbox enforces it.
@@ -388,5 +388,5 @@
 * Implementations that enforce the root set **SHOULD** check the resolved path at the time of use, compare paths by component, and fail closed.
 
-## MCP Servers
+## MCP servers
 
 The [Model Context Protocol (MCP)](https://modelcontextprotocol.io) allows Agents to access external tools and data sources. When creating a session, Clients **MAY** include connection details for MCP servers that the Agent should connect to.
@@ -396,7 +396,7 @@
 While they are not required to by the spec, new Agents **SHOULD** support the HTTP transport to ensure compatibility with modern MCP servers.
 
-### Transport Types
-
-#### Stdio Transport
+### Transport types
+
+#### Stdio transport
 
 All Agents **MUST** support connecting to MCP servers via stdio (standard input/output). This is the default transport mechanism.
@@ -444,5 +444,5 @@
 ```
 
-#### HTTP Transport
+#### HTTP transport
 
 When the Agent supports `mcpCapabilities.http`, Clients can specify MCP servers configurations using the HTTP transport.
@@ -494,5 +494,5 @@
 ```
 
-#### SSE Transport
+#### SSE transport
 
 When the Agent supports `mcpCapabilities.sse`, Clients can specify MCP servers configurations using the SSE transport.
@@ -544,5 +544,5 @@
 ```
 
-### Checking Transport Support
+### Checking transport support
 
 Before using HTTP or SSE transports, Clients **MUST** verify the Agent's capabilities during initialization:
```

## `protocol-v1/slash-commands.md`

```diff
--- 
+++ 
@@ -70,5 +70,5 @@
 ## Dynamic updates
 
-The Agent can update the list of available commands at any time during a session by sending another `available_commands_update` notification. This allows commands to be added based on context, removed when no longer relevant, or modified with updated descriptions.
+The Agent can update the list of available commands at any time during a session by sending another `available_commands_update` notification. Agents can use this to add commands as context changes, remove commands that no longer apply, or update descriptions.
 
 ## Running commands
```

## `protocol-v1/terminals.md`

```diff
--- 
+++ 
@@ -5,5 +5,5 @@
 The terminal methods allow Agents to execute shell commands within the Client's environment. These methods enable Agents to run build processes, execute scripts, and interact with command-line tools while providing real-time output streaming and process control.
 
-## Checking Support
+## Checking support
 
 Before attempting to use terminal methods, Agents **MUST** verify that the Client supports this capability by checking the [Client Capabilities](https://agentclientprotocol.com/protocol/v1/initialization.md#client-capabilities) field in the Client's `initialize` request:
@@ -25,5 +25,5 @@
 If `terminal` is `false` or not present, the Agent **MUST NOT** attempt to call any terminal methods.
 
-## Executing Commands
+## Executing commands
 
 The `terminal/create` method starts a command in a new terminal:
@@ -99,5 +99,5 @@
 ```
 
-This allows the command to run in the background while the Agent performs other operations.
+The command keeps running in the background while the Agent does other work.
 
 After creating the terminal, the Agent can use the `terminal/wait_for_exit` method to wait for the command to complete.
@@ -108,5 +108,5 @@
 > longer needed.
 
-## Embedding in Tool Calls
+## Embedding in tool calls
 
 Terminals can be embedded directly in [tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls.md) to provide real-time output to users:
@@ -137,5 +137,5 @@
 When a terminal is embedded in a tool call, the Client displays live output as it's generated and continues to display it even after the terminal is released.
 
-## Getting Output
+## Getting output
 
 The `terminal/output` method retrieves the current terminal output without waiting for the command to complete:
@@ -185,5 +185,5 @@
 * `signal`: The signal that terminated the process (may be null)
 
-## Waiting for Exit
+## Waiting for exit
 
 The `terminal/wait_for_exit` method returns once the command completes:
@@ -222,5 +222,5 @@
 The signal that terminated the process (may be null if exited normally)
 
-## Killing Commands
+## Killing commands
 
 The `terminal/kill` method terminates a command without releasing the terminal:
@@ -245,5 +245,5 @@
 The Agent **MUST** still call `terminal/release` when it's done using it.
 
-### Building a Timeout
+### Building a timeout
 
 Agents can implement command timeouts by combining terminal methods:
@@ -258,5 +258,5 @@
 5. Call `terminal/release` when done
 
-## Releasing Terminals
+## Releasing terminals
 
 The `terminal/release` kills the command if still running and releases all resources:
```

## `protocol-v1/tool-calls.md`

```diff
--- 
+++ 
@@ -3,9 +3,9 @@
 > How Agents report tool call execution
 
-Tool calls represent actions that language models request Agents to perform during a [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md). When an LLM determines it needs to interact with external systems—like reading files, running code, or fetching data—it generates tool calls that the Agent executes on its behalf.
-
-Agents report tool calls through [`session/update`](https://agentclientprotocol.com/protocol/v1/prompt-turn#3-agent-reports-output) notifications, allowing Clients to display real-time progress and results to users.
-
-While Agents handle the actual execution, they may leverage Client capabilities like [permission requests](#requesting-permission) or [file system access](https://agentclientprotocol.com/protocol/v1/file-system.md) to provide a richer, more integrated experience.
+Tool calls are actions the language model asks the Agent to perform during a [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn.md), such as reading a file or running a command. The Agent executes them on the model's behalf.
+
+Agents report tool calls through [`session/update`](https://agentclientprotocol.com/protocol/v1/prompt-turn#3-agent-reports-output) notifications, which Clients use to show progress and results to users.
+
+Agents run tool calls themselves. They may use Client capabilities such as [permission requests](#requesting-permission) or [file system access](https://agentclientprotocol.com/protocol/v1/file-system.md).
 
 ## Creating
@@ -42,5 +42,5 @@
 
 The programmatic name of the invoked tool, such as `read_file`. This
-identifies which tool is being used; `title` describes this invocation for
+identifies which tool is being used. `title` describes this invocation for
 users, while `kind` provides a coarse presentation category. If omitted or
 `null` on the initial tool call, no name is provided. Names are opaque,
@@ -130,5 +130,5 @@
 name.
 
-## Requesting Permission
+## Requesting permission
 
 The Agent **MAY** request permission from the user before executing a tool call by calling the `session/request_permission` method:
@@ -210,5 +210,5 @@
 `optionId` - The ID of the selected permission option
 
-### Permission Options
+### Permission options
 
 Each permission option provided to the Client contains:
@@ -272,5 +272,5 @@
 Tool calls can produce different types of content:
 
-### Regular Content
+### Regular content
 
 Standard [content blocks](https://agentclientprotocol.com/protocol/v1/content.md) like text, images, or resources:
@@ -328,4 +328,6 @@
 When a terminal is embedded in a tool call, the Client displays live output as it's generated and continues to display it even after the terminal is released.
 
+> [card]
+>
 > Learn more about Terminals
 >
@@ -334,5 +336,5 @@
 ## Following the Agent
 
-Tool calls can report file locations they're working with, enabling Clients to implement "follow-along" features that track which files the Agent is accessing or modifying in real-time.
+Tool calls can report the file locations they're working with. Clients can use this to follow along, showing which files the Agent is reading or modifying as it works.
 
 ```json theme={null}
```

## `protocol-v1/transports.md`

```diff
--- 
+++ 
@@ -38,5 +38,5 @@
 ```
 
-## Custom Transports
+## Custom transports
 
 Agents and clients **MAY** implement additional custom transport mechanisms to suit their specific needs. The protocol is transport-agnostic and can be implemented over any communication channel that supports bidirectional message exchange.
```

## `protocol-v2/agent-plan.md`

```diff
--- 
+++ 
@@ -3,7 +3,7 @@
 > How Agents communicate their execution plans
 
-Plans are execution strategies for complex tasks that require multiple steps.
+A plan is the Agent's list of steps for a multi-step task. Each entry has a description, a priority, and a status.
 
-Agents may share plans with Clients through [`session/update`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#3-agent-reports-output) notifications, providing real-time visibility into their thinking and progress.
+Agents may send plans to Clients through [`session/update`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#3-agent-reports-output) notifications and update them as work progresses.
 
 `plan_update` carries a `plan` object with a `type` discriminator and a required `planId` so Clients can track multiple plans independently.
@@ -11,9 +11,9 @@
 The plan content type is `items`. Additional plan operations remain unstable while the Plan Operations RFD is in progress.
 
-## Creating Plans
+## Creating plans
 
 When the language model creates an execution plan, the Agent **SHOULD** report it to the Client with `plan_update`.
 
-### Item-Based Plans
+### Item-based plans
 
 ```json theme={null}
@@ -66,9 +66,9 @@
 ## Extensibility
 
-`plan.type` values can be custom or future variants when Clients can preserve or display them generically. Custom plan content types **MUST** begin with `_`; unknown non-underscore plan content types are reserved for future ACP variants.
+`plan.type` values can be custom or future variants when Clients can preserve or display them generically. Custom plan content types **MUST** begin with `_`. Unknown non-underscore plan content types are reserved for future ACP variants.
 
 Every plan content variant, including custom or future variants, **MUST** carry a `planId`.
 
-## Plan Entries
+## Plan entries
 
 Each plan entry represents a specific task or goal within the overall execution strategy:
@@ -86,5 +86,5 @@
 * `low`
 
-Custom or future priority values can be used for display hints. Custom priorities **MUST** begin with `_`; unknown non-underscore priorities are reserved for future ACP variants.
+Custom or future priority values can be used for display hints. Custom priorities **MUST** begin with `_`. Unknown non-underscore priorities are reserved for future ACP variants.
 
 **status** `PlanEntryStatus` *required*
@@ -97,15 +97,15 @@
 * `cancelled`
 
-Custom or future status values can be used when Clients can preserve or display a generic plan-entry state. Custom statuses **MUST** begin with `_`; unknown non-underscore statuses are reserved for future ACP variants.
+Custom or future status values can be used when Clients can preserve or display a generic plan-entry state. Custom statuses **MUST** begin with `_`. Unknown non-underscore statuses are reserved for future ACP variants.
 
-## Updating Plans
+## Updating plans
 
 As the Agent progresses through the plan, it **SHOULD** report updates by sending more `session/update` notifications with the same `sessionUpdate: "plan_update"` structure and `planId`.
 
-Each `plan_update` replaces the whole plan with that `planId`, whatever its `type`, including when the type differs from the previous update.
+Each `plan_update` replaces the whole plan with that `planId`, whatever its `type`, including when the type differs from the previous update. A Client that doesn't understand the new `type` still treats the update as replacing that plan, so it stops showing the previous content.
 
 For item-based plans, the Agent **MUST** send a complete list of all plan entries in each update and their current status. The Client **MUST** replace the current contents of that plan completely. An empty `entries` array empties the plan. Clients **MAY** hide an empty plan.
 
-### Dynamic Planning
+### Dynamic planning
 
-Plans can evolve during execution. The Agent **MAY** add, remove, or modify plan entries as it discovers new requirements or completes tasks, allowing it to adapt based on what it learns.
+Plans can change during execution. The Agent **MAY** add, remove, or modify plan entries as it discovers new requirements or completes tasks.
```

## `protocol-v2/authentication.md`

```diff
--- 
+++ 
@@ -37,5 +37,5 @@
 ```
 
-## Advertising Authentication
+## Advertising authentication
 
 Agents advertise authentication options in the `authMethods` field of the
@@ -44,7 +44,7 @@
 flow.
 
-Returning a non-empty `authMethods` list advertises the authentication surface. Each `methodId` **MUST** be unique within the list. An Agent that does so **MUST** implement both
+Returning a non-empty `authMethods` list advertises `auth/login` and `auth/logout`. Each `methodId` **MUST** be unique within the list. An Agent that does so **MUST** implement both
 `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, the Agent
-does not advertise this surface and Clients **MUST NOT** call either method.
+does not advertise these methods and Clients **MUST NOT** call either one.
 
 `capabilities.auth` is orthogonal to this requirement. It advertises
@@ -76,6 +76,5 @@
 ```
 
-Because this response contains an `agent` authentication method, the Agent **MUST**
-support both `auth/login` and `auth/logout`.
+Because this response has a non-empty `authMethods` list, the Agent **MUST** support both `auth/login` and `auth/logout`.
 
 ### Authentication method types
@@ -173,4 +172,6 @@
 `auth/login` flow. Clients **MUST NOT** pass a `terminal` method.
 
+`auth/login` may stay pending while the user completes an interactive flow. The Agent can run that flow itself, for example by opening a local browser, or through a URL-mode [elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md) scoped to the `auth/login` request with `requestId`. Whether authentication outlasts the connection is up to the Agent. Credentials are often stored where other connections can use them.
+
 On success, the Agent returns an empty result:
 
@@ -185,6 +186,5 @@
 If `methodId` is not an advertised method whose type uses `auth/login`, the Agent responds with `-32602` (Invalid params). If login fails or the user abandons it, the Agent responds with `-32000` (Authentication required). A login cancelled with [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation) gets `-32800`.
 
-When the Agent requires authentication, any request except `initialize` and
-`auth/login` may fail with `auth_required` (`-32000`). After successful
+When the Agent requires authentication, any request except `initialize`, `auth/login`, and `auth/logout` may fail with `auth_required` (`-32000`). After successful
 authentication, the Client can create new sessions without receiving an
 `auth_required` error for authentication-gated requests.
@@ -200,8 +200,7 @@
    unique `name`.
 3. Presents the terminal to the user and waits for the process to exit. Exit
-   status zero signals success; a non-zero status, termination without an exit
+   status zero signals success. A non-zero status, termination without an exit
    status, or cancellation signals failure.
-4. Reconnects and reinitializes the ACP Agent, then retries an operation rejected
-   for requiring authentication. For an already-inserted prompt, see
+4. On success, retries an operation rejected for requiring authentication. The Client **SHOULD** first close the existing ACP connection, start and initialize a new one, and resume with `session/resume` any sessions it wants to keep, since the running Agent may not pick up the new credentials. It **MAY** instead retry on the existing connection first, and reconnect only if the retry still fails with `auth_required`. For an already-inserted prompt, see
    [Authentication failures during session work](#authentication-failures-during-session-work).
 
@@ -209,10 +208,10 @@
 own Agent configuration. Agents **SHOULD** provide arguments that enter a
 login-only flow and exit when it completes. ACP does not define an output
-pattern or other in-band success signal; Clients may recognize
+pattern or other in-band success signal. Clients may recognize
 implementation-specific signals only as an extension. The terminal process is
 not the ACP connection, so the Client **MUST NOT** send an `auth/login` request
 for a terminal method.
 
-### Launch Safety
+### Launch safety
 
 * Clients **SHOULD** pass `args` as separate arguments rather than building a shell command line from them, and **SHOULD NOT** offer terminal authentication when the launch target re-parses arguments, such as a remote shell or a Windows batch file.
@@ -239,8 +238,8 @@
 [Failures](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#failures).
 
-## Logging Out
+## Logging out
 
 The `auth/logout` method allows Clients to end the current authenticated state.
-Clients may call it only when the Agent advertised one or more authentication methods during initialization; there is no separate logout
+Clients may call it only when the Agent advertised one or more authentication methods during initialization. There is no separate logout
 capability marker.
 
@@ -267,5 +266,5 @@
 user to complete one of the advertised authentication flows again.
 
-## Active Sessions
+## Active sessions
 
 The protocol does not guarantee what happens to already-running sessions after
```

## `protocol-v2/cancellation.md`

```diff
--- 
+++ 
@@ -7,7 +7,7 @@
 The JSON-RPC specification doesn't define any standard mechanism for request cancellation and keeps it up to the implementation.
 
-## `$/cancel_request` Notification
+## `$/cancel_request` notification
 
-In order to provide a consistent approach to cancellation, ACP defines a `$/cancel_request` notification that can be sent to cancel requests.
+To make cancellation consistent, ACP defines a `$/cancel_request` notification that can be sent to cancel requests. Its `requestId` identifies a request that the sender of `$/cancel_request` issued. Receivers match it only against requests they received from that sender, since each side chooses its own request IDs.
 
 Cancellation remains optional as it might not be implementable in all clients or servers. For example if the implementation uses a single threaded synchronous programming language then there is little it can do to react to a `$/cancel_request` notification.
@@ -17,9 +17,16 @@
 * **MAY** cancel the corresponding request activity and all nested activities related to that request
 * **MAY** finish sending any pending notifications before responding
-* **MUST** send one of these responses for the original request:
-  * A successful response, where the method defines one for cancellation: `session/prompt` after its user message is inserted (with its `messageId`), `session/request_permission` with the `cancelled` outcome, or `elicitation/create` with the `cancel` action
-  * An error response with code [`-32800` (Request Cancelled)](https://agentclientprotocol.com/protocol/v2/schema#errorcode)
+* **MUST** still send a response for the original request
 
-The calling side **MAY** implement graceful cancellation processing by waiting for the response from the remote side.
+If the request already finished, or the receiver doesn't cancel it, the receiver sends its normal response.
+
+Receivers **MUST** ignore a `$/cancel_request` for a request ID that is unknown or already answered, and **MUST NOT** send a second response for it.
+
+If the receiver does cancel the request, it sends one of these responses:
+
+* A successful response, where the method defines one for cancellation: `session/prompt` after its user message is inserted (with its `messageId`), `session/request_permission` with the `cancelled` outcome, or `elicitation/create` with the `cancel` action
+* An error response with code [`-32800` (Request Cancelled)](https://agentclientprotocol.com/protocol/v2/schema#errorcode)
+
+A sender that stops waiting for a response, for example after a timeout or because the work that needed it ended, **SHOULD** send `$/cancel_request` for that request so the receiver can stop work or dismiss UI. The calling side **MAY** implement graceful cancellation processing by waiting for the response from the remote side.
 
 Cancellation **MAY** also be done explicitly on a per-feature basis within the protocol to cover specific scenarios, such as cancellation of [active session work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation).
@@ -30,6 +37,5 @@
 [state-transition rules](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#state-transitions).
 
-On `session/cancel`, Clients **MUST** answer pending permissions in that session
-with the `cancelled` outcome. After cancellation completes, Agents **SHOULD** ignore late
+On `session/cancel`, the Agent stops waiting for pending permission requests of the cancelled foreground work and **SHOULD** cancel each of them with `$/cancel_request`. Clients **MAY** answer such a request with the `cancelled` outcome without waiting for `$/cancel_request`. After cancellation completes, Agents **SHOULD** ignore late
 answers rather than use them to resume the cancelled work. After aborting active
 foreground work and sending its final updates, the Agent **MUST** report `idle`
@@ -38,21 +44,21 @@
 for selective cancellation of related requests and external URL interactions.
 
-## Internal Cancellation
+## Internal cancellation
 
 Requests can also be cancelled internally by the executing party without receiving `$/cancel_request`:
 
-* **Client-side examples**: User closes IDE, switches to different project, file becomes unavailable
-* **Agent-side examples**: LLM context limit reached, internal timeout, resource constraints
+* On the Client, the user closes the IDE or switches projects, or a file becomes unavailable.
+* On the Agent, the LLM context limit is reached, an internal timeout fires, or resources run out.
 
 When internal cancellation occurs, the executing party **SHOULD**:
 
-* Send the same `-32800` (Cancelled) error response as if `$/cancel_request` was received
+* Send the same response it would send for `$/cancel_request`: the method's defined cancellation result where one exists (an inserted prompt's `messageId`, a `cancelled` permission outcome, or an elicitation `cancel` action), otherwise `-32800` (Request Cancelled)
 * Ensure consistent behavior regardless of cancellation source
 
 Both kinds of cancellation answer `session/prompt` with `-32800` only before the user message is inserted. Once it is inserted, the Agent responds successfully with its `messageId`, and the work it started is stopped with [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation) or ends with the matching [stop reason](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#stop-reasons). See [Prompt Accepted](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#2-prompt-accepted).
 
-## Example: Cascading Cancellation Flow
+## Example: cascading cancellation flow
 
-Sending `session/cancel` does not automatically send `$/cancel_request` for outstanding Agent-to-Client requests. An Agent can explicitly propagate cancellation to those requests, but the Client **MUST** answer pending permission requests with the `cancelled` outcome when it sends `session/cancel`, as specified in [active session work cancellation](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation); it does not wait for `$/cancel_request`.
+Sending `session/cancel` does not automatically cancel outstanding Agent-to-Client requests. The Agent sends `$/cancel_request` for the permission requests of the cancelled work, as specified in [active session work cancellation](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation), and the Client answers each one with the `cancelled` outcome.
 
 ```mermaid theme={null}
@@ -74,5 +80,7 @@
     Client->>Agent: session/cancel (sessionId)
 
-    Note over Client,Agent: 4. Client cancels pending permission requests
+    Note over Client,Agent: 4. Agent cancels pending permission requests
+    Agent->>Client: $/cancel_request (requestId=2)
+    Agent->>Client: $/cancel_request (requestId=3)
     Client->>Agent: response to id=2 (outcome: cancelled)
     Client->>Agent: response to id=3 (outcome: cancelled)
```

## `protocol-v2/content.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Understanding content blocks in the Agent Client Protocol
 
-Content blocks represent displayable information that flows through the Agent Client Protocol. They provide a structured way to handle various types of user-facing content—whether it's text from language models, images for analysis, or embedded resources for context.
+A content block is one piece of user-facing content: text, an image, audio, a link to a resource, or an embedded resource.
 
 Content blocks appear in:
@@ -11,17 +11,19 @@
 * Progress updates and results from [tool calls](https://agentclientprotocol.com/protocol/v2/tool-calls.md), including streamed tool-call content chunks
 
-## Content Types
+## Content types
 
 Content from the Agent is untrusted. See [Rendering Agent Content](https://agentclientprotocol.com/protocol/v2/security.md#rendering-agent-content) and [URIs and Remote Resources](https://agentclientprotocol.com/protocol/v2/security.md#uris-and-remote-resources).
 
-ACP's `ContentBlock` is compatible with, and a superset of, the [Model Context Protocol (MCP) 2026-07-28 `ContentBlock`](https://modelcontextprotocol.io/specification/2026-07-28/schema#contentblock), so Agents can forward content from MCP tool outputs unchanged. ACP adds an optional `uri` on image content, `_meta` on icons, and the open `type` fallback described below.
+ACP's `ContentBlock` is compatible with, and a superset of, the [Model Context Protocol (MCP) 2026-07-28 `ContentBlock`](https://modelcontextprotocol.io/specification/2026-07-28/schema#contentblock), so Agents can forward content from MCP tool outputs unchanged. ACP adds an optional `uri` on image content, `_meta` on icons and annotations, extensible `Role` and `IconTheme` values, and the open `type` fallback described below.
 
 A content type from a later MCP revision that ACP doesn't define isn't forwarded as is. Agents convert it to a supported type, such as an embedded resource, or omit it.
 
-Content block `type` values can be custom or future variants when the receiver can preserve or display them generically. Custom content block types **MUST** begin with `_`. Unknown non-underscore content block types are reserved for future ACP variants. In prompts, Clients send only content types the Agent advertised, including custom types advertised through a [custom capability](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities), and Agents reject others with `-32602`.
+Content block `type` values can be custom or future variants when the receiver can preserve or display them generically. Custom content block types **MUST** begin with `_`. Unknown non-underscore content block types are reserved for future ACP variants. In prompts, Clients send only baseline content types (`text` and `resource_link`) and content types the Agent advertised, including custom types advertised through a [custom capability](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities), and Agents reject others with `-32602`.
 
 When displaying Agent output, Clients **SHOULD** show text content. For image, audio, resource, and resource link content they can't render, Clients **SHOULD** show a placeholder with whatever identifies it, such as its name, title, URI, or MIME type, and **SHOULD NOT** drop it silently. Agents that need content to reach the user in a particular form **SHOULD** also include it as text.
 
-### Text Content
+`annotations` are hints with [MCP semantics](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations). In `audience`, `user` means the person using the Client and `assistant` means the Agent's model. `priority` ranges from 0 (least important) to 1 (most important). Clients **MAY** collapse or hide content whose `audience` doesn't include `user`, which is an exception to the display rule above.
+
+### Text content
 
 Text may be plain text or Markdown. Clients **SHOULD** render it as [CommonMark](https://spec.commonmark.org/), and **MAY** support [GitHub Flavored Markdown](https://github.github.com/gfm/) extensions such as tables. This applies wherever a text block appears, including user messages, thoughts, and tool-call content. See [Rendering Agent Content](https://agentclientprotocol.com/protocol/v2/security.md#rendering-agent-content) for raw HTML.
@@ -45,5 +47,5 @@
 more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).
 
-### Image Content&#x20;
+### Image content&#x20;
 
 Images can be included for visual context or analysis.
@@ -78,5 +80,5 @@
 more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).
 
-### Audio Content&#x20;
+### Audio content&#x20;
 
 Audio data for transcription or analysis.
@@ -107,5 +109,5 @@
 more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).
 
-### Embedded Resource&#x20;
+### Embedded resource&#x20;
 
 Complete resource contents embedded directly in the message.
@@ -167,7 +169,7 @@
 more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).
 
-### Resource Link
-
-References to resources that the Agent can access.
+### Resource link
+
+References to resources that the receiver may be able to read.
 
 All Agents **MUST** support resource links when included in prompts.
```

## `protocol-v2/elicitation.md`

```diff
--- 
+++ 
@@ -51,11 +51,15 @@
 requires each supported mode to be explicit.
 
+An Agent that forwards elicitation for an MCP server **MUST NOT** copy the Client's capability object to that server unchanged. It advertises each mode the Client supports explicitly, and omits the MCP `elicitation` capability when the Client advertises no modes.
+
 Agents **MUST NOT** request a mode the Client has not advertised. Agents
 **SHOULD** provide a graceful fallback when the required mode is unavailable.
 
+If an Agent sends `elicitation/create` anyway, a Client with no `elicitation` capability (omitted or `null`) responds with `-32601`, as for any [capability-gated method](https://agentclientprotocol.com/protocol/v2/error.md#unknown-methods) it did not advertise. A Client that advertised `elicitation` but not the requested mode responds with `-32602` (Invalid params).
+
 ## Creating an elicitation
 
 The Agent sends an `elicitation/create` request directly over the ACP
-connection. This adapts the MCP 2026-07-28 data model. ACP also requires `mode` explicitly; it does
+connection. This adapts the MCP 2026-07-28 data model. ACP also requires `mode` explicitly. It does
 not apply MCP's omitted-mode form default.
 
@@ -76,5 +80,5 @@
 `sessionId` alone or an unverified Client-provided identity is not sufficient.
 
-### Foreground State
+### Foreground state
 
 A session-scoped elicitation follows the aggregate
@@ -156,5 +160,5 @@
 categorically prohibited. Agents **MUST** use URL mode for sensitive
 interactions. If the Client does not support URL mode, the Agent **MUST NOT**
-fall back to form mode; it **MUST** use another safe flow or fail the operation.
+fall back to form mode. It **MUST** use another safe flow or fail the operation.
 
 ### URL mode
@@ -178,5 +182,5 @@
 the external interaction completed.
 
-URL mode is not a substitute for authorizing the Client's access to the Agent.
+URL mode is not a substitute for authorizing the Client's access to the Agent. An Agent can still use it during `auth/login` to sign in to its own provider.
 Agents **MUST NOT** send credentials or tokens obtained through URL mode back
 over ACP or place them in Client or model context.
@@ -192,6 +196,6 @@
 Agents **MUST** handle an unknown action as `cancel`.
 
-The `content` field is optional on `accept`; receivers treat omission and `null`
-equivalently. It is only meaningful for `accept`; receivers ignore it for
+The `content` field is optional on `accept`. Receivers treat omission and `null`
+equivalently. It is only meaningful for `accept`. Receivers ignore it for
 `decline` and `cancel`. For an accepted form elicitation, `content` **SHOULD** conform to the requested schema. Receivers accept any JSON value in `content` and validate it against the schema, so an unexpected value invalidates only that property, not the whole response. For an accepted URL elicitation, clients
 normally omit `content` because the interaction happens out of band.
@@ -212,8 +216,5 @@
 unknown or already-completed IDs. On receiving it, Clients **MAY** retry the original operation, update the UI, or otherwise continue. They **SHOULD** still let the user retry or cancel if the notification never arrives.
 
-Requests using a mode the Client has not advertised produce JSON-RPC `-32602`
-(Invalid params).
-
-## Session Cancellation
+## Session cancellation
 
 [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation) does not
@@ -228,4 +229,6 @@
 rules rather than infer it from session scope. Request-scoped elicitations
 outside the session are unaffected by `session/cancel`.
+
+[`session/close`](https://agentclientprotocol.com/protocol/v2/session-setup#closing-active-sessions) is different: before responding, the Agent **MUST** cancel every pending elicitation scoped to that session. Clients **SHOULD** dismiss elicitation UI for a closed session.
 
 Clients **SHOULD** dismiss interaction UI they know is no longer relevant.
@@ -262,6 +265,5 @@
   except the `url` field of a URL-mode request, subject to the restrictions
   above.
-* The Agent **MUST** verify that the authenticated user who started the
-  elicitation is the same user who completes the external interaction.
+* When the Agent has an authenticated user, it **MUST** verify that the user who started the elicitation is the same user who completes the external interaction. Without one, such as during `auth/login`, the Agent **MUST** tie completion to the elicitation it issued and the connection it issued it on, for example with an unguessable single-use `state` value in the URL, and **MUST NOT** apply the result to a different connection.
 
 See the [schema reference](https://agentclientprotocol.com/protocol/v2/schema.md#elicitation%2Fcreate) for the
```

## `protocol-v2/error.md`

```diff
--- 
+++ 
@@ -21,15 +21,15 @@
 ```
 
-## Error Codes
+## Error codes
 
 | Code | Message | Meaning |
 | - | - | - |
 | `-32700` | Parse error | The message is not valid JSON. |
-| `-32600` | Invalid request | The message is not a valid request object, or a request other than `initialize` arrived before initialization. |
+| `-32600` | Invalid request | The message is not a valid request object, a request other than `initialize` arrived before initialization, or `initialize` was repeated after another request. |
 | `-32601` | Method not found | The receiver does not implement the method. |
 | `-32602` | Invalid params | The parameters are malformed or contain a value the receiver does not support. |
 | `-32603` | Internal error | The receiver failed unexpectedly. |
 | `-32800` | Request cancelled | The request was [cancelled](https://agentclientprotocol.com/protocol/v2/cancellation.md). |
-| `-32000` | Authentication required | The request requires [authentication](https://agentclientprotocol.com/protocol/v2/authentication.md) first. |
+| `-32000` | Authentication required | The request requires [authentication](https://agentclientprotocol.com/protocol/v2/authentication.md) first, or an `auth/login` attempt failed. |
 | `-32002` | Resource not found | A referenced resource, such as a session, does not exist. |
 | `-32022` | Unsupported protocol version | The Agent supports no [protocol version](https://agentclientprotocol.com/protocol/v2/initialization.md#version-negotiation) at or below the requested one. |
@@ -37,21 +37,21 @@
 Receivers **MUST** treat an unrecognized code as a generic failure. Implementation-specific errors **SHOULD** use codes outside `-32768` to `-32000` and `-32899` to `-32800`, which are reserved for JSON-RPC and ACP. ACP takes `-32800` (Request cancelled) from the second range, which LSP also reserves.
 
-## Common Cases
+## Common cases
 
-### Unknown Methods
+### Unknown methods
 
 A receiver that does not implement a method, or receives a capability-gated method it did not advertise, **MUST** respond with `-32601`. This applies to custom and standard methods alike. Notifications can't be answered, so receivers **SHOULD** ignore unknown ones.
 
-### Invalid Parameters
+### Invalid parameters
 
-Malformed parameters and unsupported values get `-32602`. For example, an invalid `session/list` cursor, or an unknown `configId` or value in `session/set_config_option`.
+Malformed parameters and unsupported values get `-32602`. For example, an invalid `session/list` cursor, or in `session/set_config_option` an unknown `configId`, an invalid value, or a value `type` that is unsupported or doesn't match the option.
 
-### Unknown Sessions
+### Unknown sessions
 
 If a session-scoped request names a session that does not exist or is not active on the connection, the Agent **MUST** respond with `-32002` and set `data.sessionId` to the requested ID. A session is active once it is created or resumed on the connection, until it is closed or the connection ends. See [Session Lifecycle](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle).
 
-This applies to `session/prompt` and `session/set_config_option`, and to `session/resume` of a session that does not exist or was deleted. Closing or deleting a session that does not exist still succeeds; see [Closing Active Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions) and [Deleting Sessions](https://agentclientprotocol.com/protocol/v2/session-delete.md).
+This applies to `session/prompt` and `session/set_config_option`, and to `session/resume` of a session that does not exist or was deleted. `session/close` and `session/delete` are exceptions: Agents **SHOULD** still return success when closing a session that does not exist or is not active, or deleting one that does not exist. Clients **SHOULD** treat a `-32002` response to either as success. See [Closing Active Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions) and [Deleting Sessions](https://agentclientprotocol.com/protocol/v2/session-delete.md).
 
-### Requests Before Initialization
+### Requests before initialization
 
 Agents **MUST** reject any request other than `initialize` that arrives before initialization completes with `-32600`, and ignore notifications. They also reject an `initialize` repeated after another request with `-32600`. See [Before Initialization Completes](https://agentclientprotocol.com/protocol/v2/initialization.md#before-initialization-completes).
```

## `protocol-v2/extensibility.md`

```diff
--- 
+++ 
@@ -3,7 +3,7 @@
 > Adding custom data and capabilities
 
-The Agent Client Protocol provides built-in extension mechanisms that allow implementations to add custom functionality while maintaining compatibility with the core protocol. These mechanisms ensure that Agents and Clients can innovate without breaking interoperability.
-
-## Experimental Features and Negotiation
+Implementations can add custom behavior without breaking peers that don't know about it. They can attach custom data in `_meta` fields, define custom methods and enum values whose names start with `_`, and advertise custom capabilities during initialization.
+
+## Experimental features and negotiation
 
 **Stability**, **support**, and **forward compatibility** are separate:
@@ -18,9 +18,9 @@
 their own schema selection, generated types, or local feature flags.
 
-### When a Capability Is Required
+### When a capability is required
 
 Each feature defines its negotiation requirements, whether stable or experimental:
 
-* **Optional operations requiring peer participation** need an advertised capability or another explicitly documented negotiation mechanism. Callers **MUST** follow that feature's requirements; an omitted or `null` support marker means unsupported.
+* **Optional operations requiring peer participation** need an advertised capability or another explicitly documented negotiation mechanism. Callers **MUST** follow that feature's requirements. An omitted or `null` support marker means unsupported.
 * **Informational additions with a safe fallback** may be sent without a capability when the feature explicitly permits it. A receiver may ignore or generically display them. Senders **MUST NOT** depend on feature-specific presentation, acknowledgement, or action.
 * **Local feature flags** control implementation and rollout. They neither advertise peer support nor replace a required capability.
@@ -30,6 +30,6 @@
 | Feature | Negotiation and receiver behavior |
 | - | - |
-| [Session deletion](https://agentclientprotocol.com/protocol/v2/session-delete.md) | The Agent advertises `session.delete`; Clients must not call `session/delete` without it. |
-| [Elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md#checking-support) | The Client advertises each supported mode under `elicitation`; Agents must not request other modes. |
+| [Session deletion](https://agentclientprotocol.com/protocol/v2/session-delete.md) | The Agent advertises `session.delete`. Clients must not call `session/delete` without it. |
+| [Elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md#checking-support) | The Client advertises each supported mode under `elicitation`. Agents must not request other modes. |
 | [Notices](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-notices) and [compaction](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-compaction) | No Client capability is required in v2. Clients without feature-specific handling may preserve, ignore, or generically display the updates. |
 
@@ -64,5 +64,5 @@
 is not necessarily supported or permitted on the connection.
 
-## The `_meta` Field
+## The `_meta` field
 
 Protocol object types that define a `_meta` field can use it to attach custom information. This includes requests, responses, notifications, and nested object types such as content blocks, tool calls, plan entries, and capability objects. Primitive types and object types that do not define `_meta` cannot carry it.
@@ -91,13 +91,14 @@
 ```
 
-Clients may propagate fields to the agent for correlation purposes, such as `requestId`. The following root-level keys in `_meta` **SHOULD** be reserved for [W3C trace context](https://www.w3.org/TR/trace-context/) to guarantee interop with existing MCP implementations and OpenTelemetry tooling:
-
-* `traceparent`
-* `tracestate`
-* `baggage`
+Clients may propagate fields to the agent for correlation purposes, using a namespaced key such as `com.example/requestId`. The following root-level keys in `_meta` are reserved, as in MCP, for interop with MCP implementations and OpenTelemetry tooling. When present, their values **MUST** use the corresponding W3C format:
+
+* `traceparent` and `tracestate`: [W3C Trace Context](https://www.w3.org/TR/trace-context/)
+* `baggage`: [W3C Baggage](https://www.w3.org/TR/baggage/)
+
+Other unprefixed `_meta` keys, and keys whose prefix has `agentclientprotocol` as its second label (such as `io.agentclientprotocol/<name>`), are reserved for ACP. Keys and prefixes that MCP reserves keep their MCP meaning, and Agents preserve them when forwarding MCP content. Extension keys **SHOULD** use a reverse-DNS prefix the implementer controls, as described below.
 
 Implementations **MUST NOT** add any custom fields at the root of a type that's part of the specification. All possible names are reserved for future protocol versions.
 
-### Metadata Patches
+### Metadata patches
 
 Upsert updates carry a top-level `_meta` that the Client stores with the entity they create or update: `tool_call_update` (including the `toolCall` of a permission request's `tool_call` subject), `terminal_update`, `user_message`, `agent_message`, `agent_thought`, `session_info_update`, and `compaction_update`. Clients apply this `_meta` as a patch, one top-level key at a time, using the same rule as the update's other fields:
@@ -142,11 +143,11 @@
 ```
 
-A key set to `null` never holds stored data, including on the first update for an entity, so a key cannot store a literal JSON `null`; an extension that needs one can wrap it, for example `{ "value": null }`. Stored metadata with no keys is the same as no metadata. Because each top-level key is replaced whole, the implementation that owns a key, such as an extension using a namespaced key, can set, replace, or remove it without knowing the other keys. This does not resolve conflicts between writers: updates to the same key apply in receive order, and `_meta: null` clears every key.
-
-Replay and resynchronization apply these patches exactly as live delivery does and never reset metadata implicitly. An update that replaces another field, such as a message update with `content`, leaves the `_meta` keys it does not mention. To send the current metadata of an entity the Client may already hold, the Agent removes stale keys: it either sets each one to `null` alongside the current keys, or sends `_meta: null` and then the current object in a later update. The second form is not atomic, even within a JSON-RPC batch, so the Client may briefly hold no metadata. Send `_meta: null`, not `{}`, when the current metadata is empty. Intermediaries that combine updates **MUST** keep removals and clears.
+A key set to `null` never holds stored data, including on the first update for an entity, so a key cannot store a literal JSON `null`. An extension that needs one can wrap it, for example `{ "value": null }`. Stored metadata with no keys is the same as no metadata. Because each top-level key is replaced whole, the implementation that owns a key, such as an extension using a namespaced key, can set, replace, or remove it without knowing the other keys. This does not resolve conflicts between writers: updates to the same key apply in receive order, and `_meta: null` clears every key.
+
+Replay and resynchronization apply these patches exactly as live delivery does and never reset metadata implicitly. An update that replaces another field, such as a message update with `content`, leaves the `_meta` keys it does not mention. To send the current metadata of an entity the Client may already hold, the Agent removes stale keys: it either sets each one to `null` alongside the current keys, or sends `_meta: null` and then the current object in a later update. The second form is not atomic, so the Client may briefly hold no metadata. Send `_meta: null`, not `{}`, when the current metadata is empty. Intermediaries that combine updates **MUST** keep removals and clears.
 
 Other `_meta` fields are not patches, including the `_meta` of `plan_update`. Metadata on requests, responses, notification params, chunks, content items, snapshots, and other nested objects describes only the object that carries it, and a key set to `null` there is ordinary data. Do not copy such metadata into a patch unchanged, for example from a `session/list` entry into a `session_info_update`: its `null` key values would become removals. Put data about a single notification, rather than the entity, in the `session/update` notification's `params._meta`.
 
-## Unknown Object Fields
+## Unknown object fields
 
 Receivers **MUST** ignore unrecognized properties of protocol-defined objects, including properties nested within capability objects. An otherwise valid message **MUST NOT** be rejected solely because it contains unrecognized properties. Ignoring a property means not assigning protocol behavior to it. It does not imply support for the feature it describes.
@@ -156,7 +157,7 @@
 Ignoring an unknown property means not interpreting it. Implementations are not required to remove it from the message.
 
-## Extension Methods
-
-The protocol reserves any method name starting with an underscore (`_`) for custom extensions. This allows implementations to add new functionality without the risk of conflicting with future protocol versions. Names starting with `$/` are reserved for protocol-level messages such as [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation), and all other names are reserved for ACP.
+## Extension methods
+
+The protocol reserves any method name starting with an underscore (`_`) for custom extensions, so custom methods can't conflict with methods added in future protocol versions. Names starting with `$/` are reserved for protocol-level messages such as [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation), and all other names are reserved for ACP.
 
 Extension methods follow standard [JSON-RPC 2.0](https://www.jsonrpc.org/specification) semantics:
@@ -165,5 +166,5 @@
 * **[Notifications](https://www.jsonrpc.org/specification#notification)** - Omit the `id` field and are one-way
 
-### Custom Requests
+### Custom requests
 
 In addition to the requests specified by the protocol, implementations **MAY** expose and call custom JSON-RPC requests as long as their name starts with an underscore (`_`).
@@ -210,5 +211,5 @@
 To avoid such cases, extensions **SHOULD** advertise their [custom capabilities](#advertising-custom-capabilities) so that callers can check their availability first and adapt their behavior or interface accordingly.
 
-### Custom Notifications
+### Custom notifications
 
 Custom notifications are regular JSON-RPC notifications that start with an underscore (`_`). Like all notifications, they omit the `id` field:
@@ -226,5 +227,5 @@
 Unlike with custom requests, implementations **SHOULD** ignore any notification they don't recognize, whether it is custom or from a later ACP version.
 
-## Enum and Tagged-Union Variants
+## Enum and tagged-union variants
 
 ACP also reserves `_`-prefixed values for implementation-specific extensions in enum-like fields and tagged unions that define a custom or future fallback.
@@ -235,5 +236,5 @@
 * Implementations **MUST NOT** treat unknown non-underscore values as custom extensions.
 
-This rule applies only where the schema defines a fallback path. Most enums and tagged unions have one. These are closed, and receivers reject values outside them:
+This rule applies only where the schema defines a fallback path. Most enums and tagged unions have one. The following are closed, and receivers reject values outside them:
 
 * `ElicitationSchema.type`, which is always `object`.
@@ -244,9 +245,9 @@
 When storing, replaying, proxying, or forwarding data, implementations **SHOULD** preserve unknown values and any raw tagged-union payloads. When displaying an unknown value, implementations **SHOULD** fall back to generic UI behavior that matches the field's purpose.
 
-## Advertising Custom Capabilities
+## Advertising custom capabilities
 
 Implementations **SHOULD** advertise support for extensions and their methods using namespaced entries in capability objects' `_meta` fields:
 
-* Use `capabilities._meta` for independent extension surfaces or extensions that apply across capability groups.
+* Use `capabilities._meta` for standalone extensions or extensions that apply across capability groups.
 * Use a nested capability object's `_meta`, where that object defines one, for extensions scoped to that capability. For example, an extension to session prompting belongs in `capabilities.session.prompt._meta`.
 * Creating a standard capability object to carry `_meta` still advertises the standard support associated with that object. An Agent **MUST NOT** send `capabilities.session: { "_meta": ... }` unless it supports all seven baseline session methods.
@@ -254,5 +255,5 @@
 To avoid collisions with other extensions, follow [MCP's naming convention](https://modelcontextprotocol.io/specification/2026-07-28/basic/index): prefix extension names with dot-separated labels in reverse-DNS order of a domain you control, followed by `/`. For example, use `com.example/<name>` for `_meta` keys, including capability entries, and `_com.example/<name>` for custom methods and custom enum values.
 
-Custom capability names **MUST NOT** be added as properties directly on either the root capability object or nested protocol-defined capability objects. Use the same metadata location and namespaced key on both sides of an extension's negotiation.
+Custom capability names **MUST NOT** be added as properties directly on either the root capability object or nested protocol-defined capability objects. Both sides advertise an extension under the same namespaced key, each using the nested capability object's `_meta` where its side has one and `capabilities._meta` otherwise. An extension's documentation states where each side advertises it.
 
 For example, an Agent can advertise an independent workspace extension without advertising session support:
@@ -279,3 +280,3 @@
 ```
 
-This allows implementations to negotiate custom features during initialization without breaking compatibility with standard Clients and Agents.
+Implementations can then negotiate custom features during initialization without breaking standard Clients and Agents.
```

## `protocol-v2/initialization.md`

```diff
--- 
+++ 
@@ -75,9 +75,9 @@
 ```
 
-`authMethods` is optional. Returning a non-empty list advertises the Agent's authentication surface and means the Agent **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method.
-
-`capabilities.auth` is separate from this method surface. It advertises authentication-related extensions and does not change the availability rules for `auth/login` or `auth/logout`.
-
-## Before Initialization Completes
+`authMethods` is optional. Returning a non-empty list means the Agent **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method.
+
+`capabilities.auth` is separate from `authMethods`. It advertises authentication-related extensions and does not change the availability rules for `auth/login` or `auth/logout`.
+
+## Before initialization completes
 
 Initialization completes when the Agent responds successfully to `initialize`. Until then:
@@ -97,5 +97,5 @@
 See [Capabilities](#capabilities) to learn how non-breaking features are introduced.
 
-### Version Negotiation
+### Version negotiation
 
 The `initialize` request **MUST** include the latest protocol version the Client supports.
@@ -128,7 +128,9 @@
 The Client **MUST** check that it supports the version in a successful response. Advertising a latest version does not imply support for every earlier version. If the Client does not support the selected version, it **SHOULD** close the connection and inform the user.
 
-#### Repeating Initialization
-
-When the Agent selects a lower version than requested, it may have ignored parts of the Client's request, such as capabilities. The Client **MAY** then send `initialize` again with the selected version and that version's parameters. It **MUST** wait for the first response and send the repeat before any other request. The Agent **MUST** accept it and treat the latest `initialize` as authoritative. `initialize` **MUST NOT** be repeated after any other request.
+#### Repeating initialization
+
+When the Agent selects a lower version than requested, it may have ignored parts of the Client's request, such as capabilities. The Client **MAY** then send `initialize` again with the selected version and that version's parameters.
+
+The Client **MAY** repeat `initialize` any number of times before its first other request, waiting for each response before sending the next. The Agent handles each one like the first and treats the latest successful `initialize` as authoritative. A repeat that fails leaves the previous successful initialization in effect. `initialize` **MUST NOT** be repeated after any other request.
 
 Agents that implement only v1 may not accept a repeated `initialize`. To change its parameters with such an Agent, the Client opens a new connection.
@@ -138,10 +140,10 @@
 Capabilities describe features supported by the Client and the Agent.
 
-All capabilities included in the `initialize` request are **OPTIONAL**. Clients and Agents **SHOULD** support all possible combinations of their peer's capabilities.
-
-The introduction of new capabilities is not considered a breaking change. Therefore, Clients and Agents **MUST** treat all capabilities omitted in the `initialize` request as **UNSUPPORTED**.
-
-Capabilities may advertise top-level method surfaces or nested features that
-only apply within a supported surface.
+All capabilities included in the `initialize` request or response are **OPTIONAL**. Clients and Agents **SHOULD** support all possible combinations of their peer's capabilities.
+
+The introduction of new capabilities is not considered a breaking change. Therefore, Clients and Agents **MUST** treat all capabilities omitted in the `initialize` request or response as **UNSUPPORTED**.
+
+A capability may advertise a group of methods, such as the `session/*` methods,
+or a nested feature that only applies when its parent capability is supported.
 
 Capabilities may specify the availability of protocol methods, notifications, or a subset of their parameters. They may also signal behaviors of the Agent or Client implementation.
@@ -157,5 +159,5 @@
 informational additions.
 
-### Client Capabilities
+### Client capabilities
 
 Clients **MAY** include defined capability fields in `capabilities`.
@@ -163,5 +165,5 @@
 `_meta`.
 
-#### Terminal Authentication
+#### Terminal authentication
 
 **auth.terminal** `TerminalAuthCapabilities Object`
@@ -171,4 +173,6 @@
 may advertise `type: "terminal"` authentication methods.
 
+> [card]
+>
 > Learn more about Terminal Authentication
 >
@@ -185,9 +189,11 @@
 does not treat `{}` as form support.
 
+> [card]
+>
 > Learn more about Elicitation
 >
 > [Open](https://agentclientprotocol.com/protocol/v2/elicitation.md)
 
-### Agent Capabilities
+### Agent capabilities
 
 The Agent **SHOULD** specify whether it supports the following capabilities:
@@ -195,9 +201,8 @@
 **session** `SessionCapabilities Object`
 
-The Agent supports the `session/*` method surface. Omitted or `null` means the
-Agent does not support session methods. Supplying `{}` means the Agent
-supports the baseline session methods: `session/new`, `session/list`,
-`session/resume`, `session/close`, `session/prompt`, `session/cancel`, and
-`session/update`.
+The Agent supports the `session/*` methods. Omitted or `null` means the Agent
+does not support session methods. Supplying `{}` means the Agent supports the
+baseline session methods: `session/new`, `session/list`, `session/resume`,
+`session/close`, `session/prompt`, `session/cancel`, and `session/update`.
 
 **auth** `AgentAuthCapabilities Object`
@@ -207,5 +212,5 @@
 `auth/login` or `auth/logout`.
 
-#### Session Capabilities
+#### Session capabilities
 
 Supplying `session: {}` means the Agent supports `session/new`,
@@ -245,5 +250,5 @@
 Supplying `{}` means the Agent supports additional workspace roots.
 
-#### Session Prompt Capabilities
+#### Session prompt capabilities
 
 As a baseline, Agents that advertise `session` **MUST** support `text` and `resource_link` content blocks in `session/prompt` requests.
@@ -269,5 +274,5 @@
 embedded context in prompts.
 
-#### Session MCP Capabilities
+#### Session MCP capabilities
 
 **stdio** `McpStdioCapabilities Object`
@@ -283,9 +288,11 @@
 supports HTTP MCP server transports.
 
+> [card]
+>
 > Learn more about Authentication
 >
 > [Open](https://agentclientprotocol.com/protocol/v2/authentication.md)
 
-## Implementation Information
+## Implementation information
 
 Both Clients and Agents **MUST** provide information about their implementation in the `info` field. It takes the following three fields:
@@ -294,10 +301,10 @@
 
 Intended for programmatic or logical use, but can be used as a display name
-fallback if title isn’t present.
+fallback if title isn't present.
 
 **title** `string`
 
-Intended for UI and end-user contexts — optimized to be human-readable and
-easily understood. Optional; omitted and `null` are equivalent. If not
+Intended for UI and end-user contexts and optimized to be human-readable and
+easily understood. Optional. Omitted and `null` are equivalent. If not
 provided, the name **SHOULD** be used for display.
 
```

## `protocol-v2/migration.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > A complete guide to ACP v2 for implementers familiar with v1: breaking changes, new features, and step-by-step migration
 
-ACP v2 is a consolidation release. It redesigns the prompt lifecycle and allows for more flexible session state patterns, unifies streaming and non-streaming updates, makes the schema forward-compatible by default, and removes protocol surface that the ecosystem had already moved away from.
+ACP v2 is a consolidation release. It redesigns the prompt lifecycle, unifies streaming and non-streaming updates, makes the schema forward-compatible by default, and removes Client APIs that few implementations used.
 
 Migrating does not mean dropping v1. v1-only Agents and Clients will remain common for some time, so implementers should support both versions side by side: negotiate the version per connection, keep your v1 support working, and add v2 behind feature flags until it stabilizes. See [Supporting v1 and v2 side by side](#supporting-v1-and-v2-side-by-side) for how to structure this.
@@ -11,11 +11,11 @@
 1. **The `session/prompt` response no longer ends the turn.** It acknowledges acceptance. Foreground progress and completion arrive as `state_update` notifications, and the stop reason moved there too, including failures after acceptance.
 2. **Updates are upserts.** Messages and tool calls are patched by ID with uniform semantics: omitted field = unchanged, `null` = cleared, value = replaced, chunks append. Plans are replaced whole by `planId`.
-3. **The Client file system, terminal execution, and session modes APIs are gone.** Agent-owned terminal output is a separate display-only v2 surface. Use client-provided MCP servers when the Agent needs Client-side tools.
+3. **The Client file system, terminal execution, and session modes APIs are gone.** Agent-owned terminal output is a separate, display-only v2 feature. Use client-provided MCP servers when the Agent needs Client-side tools.
 4. **Capabilities were reorganized.** One `capabilities` + required `info` field on both sides, session-scoped groups nested under `session`, object support markers instead of booleans, and a required baseline of session methods.
 5. **Everything is extensible now.** Almost all enums and tagged unions accept unknown values. `_`-prefixed values are yours, the rest are reserved for future ACP versions.
 
-## Scope: stable v2 and draft surfaces
-
-This guide describes the stable v2 baseline (`schema/v2/schema.json`). The v2 protocol surface as a whole is still labeled draft, so gate **v2 support behind explicit version negotiation and feature flags until it stabilizes.**
+## Scope: stable v2 and draft features
+
+This guide describes the stable v2 baseline (`schema/v2/schema.json`). v2 as a whole is still labeled draft, so gate **v2 support behind explicit version negotiation and feature flags until it stabilizes.**
 
 The unstable schema (`schema/v2/schema.unstable.json`) layers experimental features on top of that baseline. Negotiating `protocolVersion: 2` does **not** imply support for them. Follow each feature's documented negotiation requirements: optional operations requiring peer participation use explicit capabilities or another documented mechanism, while informational additions with safe forward-compatible handling may be sent without a capability when the feature permits it. Local feature flags control rollout, not peer support. See [Experimental Features and Negotiation](https://agentclientprotocol.com/protocol/v2/extensibility.md#experimental-features-and-negotiation).
@@ -27,7 +27,7 @@
 A legacy v1-only Agent can return `"protocolVersion": 1` to a Client requesting v2. The Client continues only if it supports v1, otherwise it disconnects. A v1 Agent reads a v2 request without the v1 `clientCapabilities` and `clientInfo`, so file system, terminal, and terminal authentication support are lost on that connection. A Client that needs them reconnects with a v1 `initialize`. Conversely, a v1 Client talking to a v2-only Agent receives an ordinary initialization error. It does not need to understand the new error code to report that initialization failed.
 
-Treat v2 support as additive. Keep serving `protocolVersion: 1` peers when you add v2: an Agent that drops v1 cuts itself off from existing Clients, and a Client that drops v1 loses access to existing Agents. Each side selects its v1 or v2 surface per connection based on the negotiated version.
-
-v2 keeps the underlying JSON-RPC framing, except that request IDs can no longer be `null`, so a single connection always speaks exactly one negotiated version after `initialize`.
+Treat v2 support as additive. Keep serving `protocolVersion: 1` peers when you add v2: an Agent that drops v1 cuts itself off from existing Clients, and a Client that drops v1 loses access to existing Agents. Each side picks its v1 or v2 handlers per connection based on the negotiated version.
+
+v2 keeps the underlying JSON-RPC framing, except that request IDs can no longer be `null` and JSON-RPC batches are not used (see [Transports](https://agentclientprotocol.com/protocol/v2/transports.md#no-batches)), so a single connection always speaks exactly one negotiated version after `initialize`.
 
 ## At a glance
@@ -45,12 +45,12 @@
 | `session/list` | Required. No capability |
 | `session/close` | Required. No capability. Cancels ongoing work like `session/cancel`: the final updates and idle `cancelled` state come before the close response, and prompts not yet inserted get `-32800` |
-| `session/delete` | Unchanged. Still optional via `session.delete` capability |
+| `session/delete` | Still optional via `session.delete`. Deleting a session active on any connection now cancels its work as if closed, and later requests for it, including `session/resume`, fail with `-32002` |
 | `session/prompt` | Unchanged shape. **Response semantics redesigned** (see [Prompt lifecycle](#the-new-prompt-lifecycle)) |
-| `session/cancel` | Unchanged name. Completion now reported via `state_update` instead of the prompt response |
+| `session/cancel` | Unchanged name. Completion now reported via `state_update` instead of the prompt response. Prompts not yet inserted get `-32800` |
 | `session/set_mode` | **Removed**. Use `session/set_config_option` |
 | `session/set_config_option` | Required when the Agent advertises config options. No capability. Params use `configId` and a required `type` discriminator (see [Config options](#session-modes-become-config-options)) |
 | `session/request_permission` | Unchanged name. Params restructured (required `title`, optional `subject`) |
 | `session/update` | Unchanged name. Update variants changed (see below) |
-| `elicitation/create` | Unchanged shape. Exactly one of `sessionId` or `requestId` is required; session-scoped requests follow the foreground-state contract (`requires_action`); an unknown action is handled as `cancel` |
+| `elicitation/create` | Unchanged shape. Exactly one of `sessionId` or `requestId` is required. Session-scoped requests follow the foreground-state contract (`requires_action`). An unknown action is handled as `cancel` |
 | `elicitation/complete` | Unchanged |
 | `fs/read_text_file`, `fs/write_text_file` | **Removed** |
@@ -79,5 +79,5 @@
 | `usage_update` | Kept. `cost` is a patch: omitted leaves it unchanged, `null` clears it |
 | `notice` | Kept. No Client capability required |
-| `compaction_update`, `compaction_summary_chunk` | Kept. No Client capability required; top-level `_meta` on `compaction_update` is a key-level [patch](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches) |
+| `compaction_update`, `compaction_summary_chunk` | Kept. No Client capability required. Top-level `_meta` on `compaction_update` is a key-level [patch](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches) |
 
 ## Initialization
@@ -172,5 +172,5 @@
 ```
 
-Both responses above have an empty `authMethods` array. In v2, omitting `authMethods` has the same availability meaning: the Agent does not advertise the authentication surface, and Clients **MUST NOT** call `auth/login` or `auth/logout`.
+Both responses above have an empty `authMethods` array. In v2, omitting `authMethods` has the same availability meaning: the Agent does not advertise `auth/login` or `auth/logout`, and Clients **MUST NOT** call `auth/login` or `auth/logout`.
 
 ### Support markers are objects, not booleans
@@ -183,5 +183,5 @@
 
 * All session-scoped capability groups now live under `capabilities.session`. What was `agentCapabilities.promptCapabilities` is now `capabilities.session.prompt`, and `agentCapabilities.mcpCapabilities` is now `capabilities.session.mcp`.
-* `capabilities.session` itself is **optional**, so agents that don't do session-based prompting (for example, agents that only serve specialized extension surfaces) can omit it entirely. Currently there isn't protocol support for this, but several experiments are in flight and we are making sure non-session components can be expressed via capabilities.
+* `capabilities.session` itself is **optional**, so agents that don't do session-based prompting (for example, agents that only serve extension methods) can omit it entirely. Currently there isn't protocol support for this, but several experiments are in flight and we are making sure non-session components can be expressed via capabilities.
 * `loadSession` is gone along with `session/load` (see [Session setup](#session-setup-and-lifecycle)).
 * The individual `list`, `resume`, and `close` markers are gone: advertising `capabilities.session` at all now **requires** supporting the baseline methods `session/new`, `session/list`, `session/resume`, `session/close`, `session/prompt`, `session/cancel`, and `session/update`. Optional extras such as `session.delete`, `session.additionalDirectories`, `session.prompt`, and `session.mcp` keep their own markers.
@@ -244,5 +244,5 @@
 
 * `authenticate` → `auth/login`. The params are unchanged (`methodId` selecting an advertised method whose type defines a protocol-driven login flow). The descriptor's identifier field is renamed from `id` to `methodId` to match, and its `type` discriminator is now required.
-* `logout` → `auth/logout`. In v1, logout support was opt-in via a capability marker. In v2, returning a non-empty `authMethods` list advertises the authentication surface, and the Agent **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method. There is no logout support marker. `capabilities.auth` remains orthogonal and advertises only authentication-related extensions.
+* `logout` → `auth/logout`. In v1, logout support was opt-in via a capability marker. In v2, returning a non-empty `authMethods` list advertises `auth/login` and `auth/logout`, and the Agent **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method. There is no logout support marker. `capabilities.auth` remains orthogonal and advertises only authentication-related extensions.
 
 ```json theme={null}
@@ -268,5 +268,5 @@
 ```
 
-Because `type: "agent"` defines a protocol-driven login flow, including this entry in an initialize response requires the Agent to support both `auth/login` and `auth/logout`.
+Because this entry makes `authMethods` non-empty, the Agent must support both `auth/login` and `auth/logout`. `type: "agent"` is the method type that uses `auth/login`'s protocol-driven flow.
 
 Stable v2 defines two types: `agent` and `terminal`. Custom types **MUST** begin with `_`. Unknown values without a leading `_` are reserved for future ACP versions.
@@ -334,4 +334,6 @@
 
 Insertion adds a logical user message with an ID and a position relative to other messages. See [Prompt Accepted](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#2-prompt-accepted) for adapter examples.
+
+Clients may send `session/prompt` while foreground work is active. Unlike many v1 Agents, a v2 Agent **MUST NOT** reject a prompt only because work is active: it inserts it right away or holds it and inserts it later, in the order received. A held prompt's response stays pending until insertion. See [Prompts During Active Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#prompts-during-active-work).
 
 Everything else happens through `session/update` notifications:
@@ -393,5 +395,5 @@
 Foreground work is the Agent's active response or workflow in the session, including model processing, tool execution, and waiting for user action needed to continue. Agent-initiated work, such as pursuing an ongoing goal or following up on a completed background task, **MUST** use the same foreground lifecycle as prompt-driven work, with the same guidance for stop reasons. It does not require a prompt request or a synthetic user message.
 
-Background activity can continue and emit other `session/update` notifications while the Agent reports `idle`. A detached task's progress, completion, or permission request does not by itself change the foreground state. If the Agent starts a response or workflow to act on a background result, it **MUST** report an active state and report `idle` when that work ends, and **SHOULD** include a stop reason on the idle update. See [Foreground and Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#foreground-and-background-work) for contrasting examples.
+Background activity can continue and emit other `session/update` notifications while the Agent reports `idle`. A detached task's progress, completion, or permission request does not by itself change the foreground state. If the Agent starts a response or workflow to act on a background result, it **MUST** report an active state and report `idle` when that work ends, and **SHOULD** include a stop reason on the idle update. See [Foreground and Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#foreground-and-background-work) for contrasting examples. State updates may also carry a [`background`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#background-work) list of the work still running, so Clients can tell an idle session with running work from a quiet one. `session/cancel` leaves that work running and no longer cancels permission requests for it.
 
 States are aggregate snapshots, not per-request events. Clients **MUST** apply
@@ -423,7 +425,7 @@
 `$/cancel_request` and internal request cancellation can no longer answer an inserted `session/prompt` with `-32800`: once the user message is inserted, the Agent responds with its `messageId`, so an error response always means the message was not inserted. Stop the work it started with `session/cancel`.
 
-`session/cancel` is unchanged as a notification, but confirmation moved with the rest of the lifecycle: when active foreground work is cancelled, the Agent **MUST** finish sending any pending updates and then send an idle `state_update` with the `cancelled` stop reason. Clients respond to pending `session/request_permission` requests in that session with the `cancelled` outcome. Agents **SHOULD** cancel individual pending elicitations that the affected work no longer needs rather than cancel every elicitation with that session ID. Clients **SHOULD** accept tool-call updates that arrive after sending `session/cancel`.
-
-`session/close` cancels ongoing work the same way. When it cancels active foreground work, the Agent sends the final updates and the idle `cancelled` state before responding to `session/close`, and answers prompts it never inserted with `-32800`.
+`session/cancel` is unchanged as a notification, but confirmation moved with the rest of the lifecycle: when active foreground work is cancelled, the Agent **MUST** finish sending any pending updates and then send an idle `state_update` with the `cancelled` stop reason. The Agent stops waiting for the cancelled work's pending `session/request_permission` requests. Agents **SHOULD** cancel those requests, and pending elicitations the work no longer needs, individually with `$/cancel_request` rather than cancel every request with that session ID. Clients **SHOULD** accept tool-call updates that arrive after sending `session/cancel`. The Agent **MUST** answer pending prompts it has not inserted, including held prompts, with `-32800`.
+
+`session/close` cancels ongoing work the same way, and unlike `session/cancel` it also stops the session's background work. When it cancels active foreground work, the Agent sends the final updates and the idle `cancelled` state before responding to `session/close`, and answers prompts it never inserted with `-32800`.
 
 After cancellation completes, Agents **SHOULD** ignore late answers and
@@ -434,5 +436,5 @@
 is required.
 
-### Why this matters beyond bookkeeping
+### Replay and Agent-initiated work
 
 Because foreground progress is now expressed entirely in notifications, the same message flow works for history replay on `session/resume` and agent-initiated work. It also supports future queued-work flows.
@@ -442,5 +444,5 @@
 ### Message IDs are required
 
-Every message chunk and message update in v2 **MUST** carry a `messageId`. In v1, `messageId` was optional on chunks. Message IDs are opaque strings generated by the Agent: the Agent owns session history, so it is the single source of message identity. All chunks of one message share one `messageId`. Chunks for different messages can interleave, and a new `messageId` does not end earlier messages. An entity keeps the timeline position of its first update; see [Entity IDs](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#entity-ids).
+Every message chunk and message update in v2 **MUST** carry a `messageId`. In v1, `messageId` was optional on chunks. Message IDs are opaque strings generated by the Agent: the Agent owns session history, so it is the single source of message identity. All chunks of one message share one `messageId`. Chunks for different messages can interleave, and a new `messageId` does not end earlier messages. An entity keeps the timeline position of its first update. See [Entity IDs](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#entity-ids).
 
 Message IDs are unique per message type within a session, not across types: a user message, an Agent message, and an Agent thought may share the same `messageId` and remain distinct messages. The same applies to other entity IDs such as `toolCallId` and `planId`. Clients key entities by type and ID. See [Entity IDs](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#entity-ids).
@@ -533,4 +535,8 @@
   "command": "cargo test",
   "cwd": "/workspace/project",
+  "size": {
+    "cols": 120,
+    "rows": 40
+  },
   "output": {
     "data": "cnVubmluZyAxMjMgdGVzdHMNCg=="
@@ -543,5 +549,5 @@
 ```
 
-Only `terminalId` is required. `command`, `cwd`, `output`, `exitStatus`, and `_meta` are patch fields: omission leaves the stored value unchanged, `null` clears it, and a concrete value replaces it, except that a `_meta` object patches stored metadata by top-level key. On a first-seen terminal, omitted fields start unknown or empty. Every supplied `cwd` must be absolute.
+Only `terminalId` is required. `command`, `cwd`, `size`, `output`, `exitStatus`, and `_meta` are patch fields: omission leaves the stored value unchanged, `null` clears it, and a concrete value replaces it, except that a `_meta` object patches stored metadata by top-level key. On a first-seen terminal, omitted fields start unknown or empty. Every supplied `cwd` must be absolute. `size` is the terminal size in character cells, with required `cols` and `rows`. When present, Clients can use it to render output as the program wrote it.
 
 `output` is an authoritative replacement snapshot for replay, correction, or resynchronization. Its required `data` field is RFC 4648 base64-encoded bytes and is the complete byte sequence the Agent wants the Client to retain for the terminal at that point. A concrete snapshot replaces all previously stored bytes. Clients must not merge or splice bytes from the previous snapshot into it. Optional nullable `output._meta` is snapshot-scoped. Omission and `null` both mean no snapshot metadata was provided.
@@ -561,5 +567,5 @@
 Each chunk's `data` is independently base64-encoded. Decode each chunk separately, then append the resulting bytes in received order for that terminal. Do not concatenate encoded strings before decoding. Chunk boundaries may split UTF-8 code points and ANSI escape sequences, so text and terminal parsers retain state between chunks. A later `terminal_update.output` snapshot replaces all bytes accumulated so far, and subsequent chunks append to that replacement.
 
-A Client may use an isolated terminal emulator, but it only needs to provide a safe sanitized transcript fallback. The surface is display-only: it has no input, resize, interrupt, kill, wait, release, or execution semantics.
+A Client may use an isolated terminal emulator, but it only needs to provide a safe sanitized transcript fallback. The terminal is display-only: it has no input, resize, interrupt, wait, release, or execution semantics. The one control is opt-in cancellation, where an Agent lets the Client stop the process with [`terminal/cancel`](https://agentclientprotocol.com/protocol/v2/tool-calls#cancelling-terminals).
 
 ## Diff content
@@ -668,4 +674,6 @@
 `options` and the response shape are unchanged: options carry `optionId`, `name`, and `kind` (`allow_once`, `allow_always`, `reject_once`, `reject_always`), and the response outcome is `{ "outcome": "selected", "optionId": ... }` or `{ "outcome": "cancelled" }`. Both unions are extensible in v2, with one safety rule: an Agent that receives an outcome it does not understand **MUST NOT** treat it as approval.
 
+In v1, `cancelled` meant the prompt turn was cancelled. In v2 the Client also sends it when the user dismisses the prompt or the Client declines it by policy. The Agent **MUST NOT** proceed with that operation, but `cancelled` alone doesn't mean the foreground work is ending. Cancellation is reported separately.
+
 While foreground work as a whole is blocked on a permission response, the Agent **SHOULD** report `state_update` with `requires_action`. Once reported, it **MUST** report `running` when foreground progress resumes, or `idle` if the work ends without resuming. A permission request for independent background activity does not by itself change the foreground state, and resolving a permission request does not itself imply `running`. Apply the [aggregate transition rules](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#waiting-for-user-action), including with concurrent requests and late answers.
 
@@ -730,5 +738,5 @@
 The cursor is a tagged union so future versions can add replay-from-a-point variants without new methods. The schema accepts custom and future cursor types for preservation by intermediaries, but Agents **MUST** reject unsupported types or malformed cursors with `-32602` (Invalid params), not silently fall back to another replay mode.
 
-Retained user messages **MUST** preserve the ID returned by `session/prompt`. Agents **SHOULD** preserve agent and thought message IDs when possible, but Clients cannot assume those IDs remain stable across reconnects or restarts. The same applies to `toolCallId`, `terminalId`, and `planId`. For full replay, Clients **SHOULD** rebuild messages, tool calls, terminals, and plans rather than merge them into existing state by ID. An empty-content primer resets only the ID used in that replay; it cannot clear a message previously delivered under another ID. See [Resuming Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#resuming-sessions).
+Retained user messages **MUST** preserve the ID returned by `session/prompt`. Agents **SHOULD** preserve agent and thought message IDs when possible, but Clients cannot assume those IDs remain stable across reconnects or restarts. The same applies to `toolCallId`, `terminalId`, and `planId`. For full replay, Clients **SHOULD** rebuild messages, tool calls, terminals, and plans rather than merge them into existing state by ID. If you replay messages as chunks, as many v1 Agents do, start each one with a message update carrying `content: []` so the chunks don't append to content the Client already holds, or send the message as one whole-message update instead. This empty-content primer resets only the ID used in that replay. It cannot clear a message previously delivered under another ID. See [Resuming Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#resuming-sessions).
 
 ### Consistent lifecycle requests
@@ -736,5 +744,5 @@
 `session/new` and `session/resume` take the same shape of environment parameters: a required `cwd` (absolute path), plus optional `additionalDirectories` and `mcpServers`. Note that `mcpServers` was required (even if empty) on `session/new` in v1 and is now optional. Omitting it and sending `[]` are equivalent. Both responses **MAY** include the session's `configOptions` and initial `availableCommands`. Neither carries `modes` anymore.
 
-`additionalDirectories` still requires the `session.additionalDirectories` capability and absolute paths, and each `session/resume` must send the full intended additional-root list. Omitting the field or sending `[]` activates no additional roots rather than restoring previous ones.
+`additionalDirectories` still requires the `session.additionalDirectories` capability and absolute paths, and each `session/resume` must send the full intended additional-root list. Omitting the field or sending `[]` activates no additional roots rather than restoring previous ones. The same applies to `mcpServers` on resume.
 
 ### Baseline methods
@@ -768,12 +776,12 @@
 ## Client file system and terminal execution removed
 
-v2 removes the entire v1 Client-provided execution surface:
+v2 removes all of the v1 Client-provided file and terminal methods:
 
 * `clientCapabilities.fs` and the `fs/read_text_file` / `fs/write_text_file` methods
 * `clientCapabilities.terminal` and the `terminal/create`, `terminal/output`, `terminal/release`, `terminal/wait_for_exit`, `terminal/kill` methods
 
-In practice this surface was inconsistently implemented outside of a few IDEs, and agents already needed their own file and execution handling for clients that didn't offer it. Clients that want to expose file access, unsaved editor state, or command execution to agents should do so by providing an **MCP server** to the session (via `mcpServers` on `session/new` / `session/resume`), which puts those tools on the same footing as every other tool the Agent uses. Agent-side, drop the capability checks and the dual execution paths. Report file changes through [diff content](#diff-content). When byte-faithful command display matters, report output through the new Agent-owned terminal stream.
-
-The v2 `terminal` content reference does not restore this Client execution surface. It only anchors display state supplied by the Agent.
+In practice these methods were inconsistently implemented outside of a few IDEs, and agents already needed their own file and execution handling for clients that didn't offer it. Clients that want to expose file access, unsaved editor state, or command execution to agents should do so by providing an **MCP server** to the session (via `mcpServers` on `session/new` / `session/resume`), which puts those tools on the same footing as every other tool the Agent uses. Agent-side, drop the capability checks and the dual execution paths. Report file changes through [diff content](#diff-content). When byte-faithful command display matters, report output through the new Agent-owned terminal stream.
+
+The v2 `terminal` content reference does not restore Client-side execution. It only anchors display state supplied by the Agent.
 
 ## MCP server configuration
@@ -784,5 +792,7 @@
 * The deprecated HTTP+SSE transport (`"type": "sse"`) is **removed**.
 * Support is advertised per transport under `capabilities.session.mcp`: `stdio` is now an explicit capability (`session.mcp.stdio`), so agents that cannot launch subprocesses can opt out, and `session.mcp.http` covers remote servers.
-* Empty arrays are no longer required: `args` and `env` on stdio configs and `headers` on HTTP configs are optional in v2 (v1 required `args` and `env` even when empty).
+* Each server `name` **MUST** be unique within `mcpServers`, and Agents reject duplicates with `-32602`.
+* On `session/resume`, `mcpServers` is the complete set of Client-provided servers, like `additionalDirectories`. Servers from earlier requests are not restored.
+* Empty arrays are no longer required: `args` and `env` on stdio configs and `headers` on HTTP configs are optional in v2 (v1 required `args`, `env`, and `headers` even when empty).
 
 ```json theme={null}
@@ -806,7 +816,7 @@
 ## Content blocks
 
-The five content block types are unchanged: `text`, `image`, `audio`, `resource_link`, and `resource`. v2 realigns their fields with the latest MCP specification. Notably, `resource_link` gains an optional `icons` array (each icon has a required `src` URI plus optional `mimeType`, `sizes`, and `theme` of `light`/`dark`), and the `type` discriminator is extensible like every other v2 enum, so unknown block types no longer break deserialization for receivers that have a fallback.
-
-If you maintain a validator or generated models, v2 also tightens schema-level details that v1 left loose: base64 payloads (image/audio and terminal `data`, resource `blob`) are marked with `contentEncoding: "base64"`, URI fields are marked `format: "uri"`, `annotations.lastModified` and `SessionInfo.updatedAt` are marked `format: "date-time"`, `annotations.priority` is bounded to the inclusive range 0–1, multi-select elicitation `items` need at least one option, and setup-response `configOptions` is no longer nullable: omit it rather than sending `null`.
+The five content block types are unchanged: `text`, `image`, `audio`, `resource_link`, and `resource`. v2 realigns their fields with [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/schema#contentblock). Notably, `resource_link` gains an optional `icons` array (each icon has a required `src` URI plus optional `mimeType`, `sizes`, and `theme` of `light`/`dark`), and the `type` discriminator is extensible like every other v2 enum, so unknown block types no longer break deserialization for receivers that have a fallback. `IconTheme` and annotation `Role` values are extensible too, and icons and annotations accept `_meta`.
+
+If you maintain a validator or generated models, v2 also tightens schema-level details that v1 left loose: base64 payloads (image/audio and terminal `data`, resource `blob`) are marked with `contentEncoding: "base64"`, URI fields are marked `format: "uri"`, `SessionInfo.updatedAt` is marked `format: "date-time"`, `annotations.priority` is bounded to the inclusive range 0–1, multi-select elicitation `items` need at least one option, `session/prompt` `prompt` needs at least one content block, form-mode `requestedSchema` requires `type: "object"` and `properties`, and setup-response `configOptions` is no longer nullable: omit it rather than sending `null`.
 
 ## Slash commands
@@ -851,5 +861,5 @@
 New entities introduced in v2 follow the same rule (`messageId` on messages, `planId` on plans).
 
-A few schema definition names also changed without any wire-format change, which matters only to schema-codegen consumers: the `session/update` and `session/cancel` payload types are now `UpdateSessionNotification` and `CancelSessionNotification`, the auth request/response types follow the new method names (`LoginAuthRequest`/`LoginAuthResponse`, `LogoutAuthRequest`/`LogoutAuthResponse`), and the Client auth capability type is now `ClientAuthCapabilities`. Definitions tied to wire changes are renamed or removed along with them, for example `UnstructuredCommandInput` → `TextCommandInput`, `Plan` → `PlanUpdate`, `ToolCall` → `ToolCallUpdate`, and `McpServerSse` removed. These lists are not exhaustive; compare the `$defs` of the two schemas for the complete set.
+A few schema definition names also changed without any wire-format change, which matters only to schema-codegen consumers: the `session/update` and `session/cancel` payload types are now `UpdateSessionNotification` and `CancelSessionNotification`, the auth request/response types follow the new method names (`LoginAuthRequest`/`LoginAuthResponse`, `LogoutAuthRequest`/`LogoutAuthResponse`), and the Client auth capability type is now `ClientAuthCapabilities`. Definitions tied to wire changes are renamed or removed along with them, for example `UnstructuredCommandInput` → `TextCommandInput`, `Plan` → `PlanUpdate`, `ToolCall` → `ToolCallUpdate`, and `McpServerSse` removed. These lists are not exhaustive. Compare the `$defs` of the two schemas for the complete set.
 
 ## Extensibility and forward compatibility
@@ -857,5 +867,5 @@
 v2 makes the whole schema forward-compatible by convention:
 
-* **Open enums and tagged unions.** Enum-like strings and tagged unions accept unknown values, except the few [closed ones](https://agentclientprotocol.com/protocol/v2/extensibility.md#enum-and-tagged-union-variants). Values beginning with `_` are reserved for implementation-specific extensions (e.g. `_mycompany_widget`). Unknown values *without* a leading `_` are reserved for future ACP versions. Receivers **SHOULD** preserve unknown values when storing, replaying, proxying, or forwarding, and either render them generically or fall back safely. Do not mint non-underscore custom values.
+* **Open enums and tagged unions.** Enum-like strings and tagged unions accept unknown values, except the few [closed ones](https://agentclientprotocol.com/protocol/v2/extensibility.md#enum-and-tagged-union-variants). Values beginning with `_` are reserved for implementation-specific extensions (e.g. `_com.example/widget`). Unknown values *without* a leading `_` are reserved for future ACP versions. Receivers **SHOULD** preserve unknown values when storing, replaying, proxying, or forwarding, and either render them generically or fall back safely. Do not mint non-underscore custom values.
 * **`_meta` everywhere.** As in v1, `_meta` objects carry implementation metadata. In v2's upsert-style updates, top-level `_meta` is a patch: omitted means unchanged, `null` clears it, and an object patches stored metadata by top-level key, where a key set to `null` is removed and any other value replaces that key whole (see [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)). Metadata nested in a snapshot, exit-status object, content item, command permission subject, or chunk is scoped to that object. Omission and `null` are equivalent.
 * **Custom methods** still use the `_` prefix, unchanged from v1.
@@ -863,7 +873,17 @@
 ## Transports
 
-stdio remains the primary transport and is unchanged except that v2 explicitly follows **JSON-RPC 2.0 batch** behavior: a newline-delimited message may be a single request, notification, response, or a batch array. Receivers may process batch entries concurrently, must not reply to notifications, and return per-entry `-32600` errors for invalid entries. Don't batch lifecycle-sensitive messages (`initialize`, `auth/login`, `session/new`, `session/resume`, `session/prompt`). They change which later messages are valid. Apply a session's `session/update` notifications in the order received, and don't batch updates whose order matters, such as two updates to the same entity. See [Message Order](https://agentclientprotocol.com/protocol/v2/transports.md#message-order).
-
-A standard remote transport (streamable HTTP with SSE streams, plus WebSocket) is being specified in its own RFD and is not part of the core v2 protocol surface. See the [transport RFD](https://agentclientprotocol.com/rfds/streamable-http-websocket-transport.md) for its current state.
+stdio remains the primary transport and is unchanged. Each message is a single JSON-RPC object. ACP does not use JSON-RPC batches, and receivers reject an array with `-32600`. Apply a session's `session/update` notifications in the order received. See [Transports](https://agentclientprotocol.com/protocol/v2/transports.md#no-batches).
+
+A standard remote transport (streamable HTTP with SSE streams, plus WebSocket) is being specified in its own RFD and is not part of core v2. See the [transport RFD](https://agentclientprotocol.com/rfds/streamable-http-websocket-transport.md) for its current state.
+
+## Errors
+
+Several error rules that were SHOULD in v1 are MUST in v2, and v2 adds one. Agents and Clients **MUST**:
+
+* respond with `-32601` to a method they don't implement, or to a capability-gated method they didn't advertise
+* respond with `-32002`, with `data.sessionId`, to a session-scoped request for a session that doesn't exist or isn't active on the connection
+* reject a request other than `initialize` that arrives before initialization completes with `-32600`, and also an `initialize` repeated after another request
+
+See [Errors](https://agentclientprotocol.com/protocol/v2/error.md).
 
 ## Migration checklist: Agents
@@ -872,17 +892,18 @@
 2. **Implement the baseline.** If you advertise `session`, implement `session/new`, `session/list`, `session/resume`, `session/close`, `session/prompt`, `session/cancel`, and `session/update`. On `session/close`, finish cancelled foreground work (final updates and the idle `cancelled` state) before responding.
 3. **Auth.** Rename `authenticate` → `auth/login` for method types that define protocol-driven login. If you return a non-empty `authMethods` list, implement both `auth/login` and `auth/logout`. If you omit the field or return an empty array, Clients **MUST NOT** call either method. Do not add a logout support marker: `capabilities.auth` is only for authentication-related extensions. Add `type` and `methodId` to your auth method descriptors, and send terminal method `env` as `{ "name", "value" }` entries.
-4. **Prompt lifecycle.** Respond to an accepted `session/prompt` with `{ "messageId": "…" }`, carrying the agent-generated ID of the inserted user message. Emit a `user_message` acknowledgment with the same `messageId`, a `running` state update when foreground work starts, and an idle `state_update` carrying the stop reason when it ends, including `cancelled` after `session/cancel`. Report a failure after insertion as an idle `state_update` with `stopReason: "error"` and the JSON-RPC error in `error`, never as an error response to the prompt. Background updates may continue while idle.
+4. **Prompt lifecycle.** Respond to an accepted `session/prompt` with `{ "messageId": "…" }`, carrying the agent-generated ID of the inserted user message. Emit a `user_message` (or streamed `user_message_chunk`) acknowledgment with the same `messageId`, a `running` state update when foreground work starts (or `requires_action` if it starts blocked, then `running` when progress resumes), and an idle `state_update` carrying the stop reason when it ends, including `cancelled` after `session/cancel`. Don't reject a prompt only because work is active: insert or hold it, and answer prompts not yet inserted with `-32800` on `session/cancel` or `session/close`. Report a failure after insertion as an idle `state_update` with `stopReason: "error"` and the JSON-RPC error in `error`, never as an error response to the prompt. Background updates may continue while idle.
 5. **Message IDs.** Generate and attach a `messageId` to every message chunk and update.
 6. **Tool calls.** Stop sending `tool_call`. Send `tool_call_update` for creation and patches. Use `tool_call_content_chunk` to stream content. Respect omit/`null`/value patch semantics, including key-level `_meta` patches.
-7. **Terminal output.** Add `terminal` content references for Agent-owned display terminals. Send `terminal_update` for command, absolute cwd, snapshots, and exit state. Send independently base64-encoded `terminal_output_chunk` values for live bytes. Do not expect Client control methods or capability negotiation.
+7. **Terminal output.** Add `terminal` content references for Agent-owned display terminals. Send `terminal_update` for command, absolute cwd, size, snapshots, and exit state. Send independently base64-encoded `terminal_output_chunk` values for live bytes. Do not expect Client control methods or capability negotiation.
 8. **Diffs.** Replace `oldText`/`newText` with `changes` (+ `fileType`/`mimeType` where known) and provide `patch` in `git_patch` format whenever feasible. If a tool's input describes an edit only as a snippet, read the file somewhere the tool waits on, before it can run, or send no diff until the change is done (see [Edits known only as a snippet](#edits-known-only-as-a-snippet)).
-9. **Permissions.** Put prompt copy in required `title` (+ optional `description`). Use the `tool_call` subject for tool-call state and the `command` subject for a command, required absolute cwd, and optional tool-call/terminal associations.
+9. **Permissions.** Put prompt copy in required `title` (+ optional `description`). Use the `tool_call` subject for tool-call state and the `command` subject for a command, required absolute cwd, and optional tool-call/terminal associations. Treat a `cancelled` outcome as "don't proceed with this operation", not as the turn ending.
 10. **Plans.** Send `plan_update` with `{ "type": "items", "planId": ..., "entries": [...] }`.
 11. **Modes and config options.** Drop `session/set_mode`, `modes`, and `current_mode_update`. Expose the same state as config options with `category: "mode"` and emit `config_option_update`. Rename option `id` to `configId` and group `group` to `groupId`, and require the `type` discriminator (`"id"` or `"boolean"`) on `session/set_config_option`.
-12. **Replay.** Handle `replayFrom` on `session/resume`. Replay history as ordinary `session/update` notifications when asked, current-state snapshots such as terminal `output` are fine. When the Client may already hold an entity's `_meta`, remove stale keys explicitly, since an `_meta` object no longer replaces them. Remove `session/load`.
-13. **Client surface.** Remove all `fs/*` and `terminal/*` calls. The new terminal content is Agent-owned display state, not a Client resource.
+12. **Replay.** Handle `replayFrom` on `session/resume`. Replay history as ordinary `session/update` notifications when asked, current-state snapshots such as terminal `output` are fine. When the Client may already hold an entity's `_meta`, remove stale keys explicitly, since an `_meta` object no longer replaces them. Start chunked messages with an empty-content update. Remove `session/load`.
+13. **Client file and terminal methods.** Remove all `fs/*` and `terminal/*` calls. The new terminal content is Agent-owned display state, not a Client resource.
 14. **MCP config.** Require and emit `type` discriminators. Reject SSE and unadvertised transports with `-32602`. Advertise `session.mcp.stdio` / `session.mcp.http` as appropriate.
 15. **Slash commands.** Add the `type: "command"` discriminator to each advertised command and the `type: "text"` discriminator to command `input` specifications. Optionally advertise initial commands in setup responses via `availableCommands`, and use complete-replacement `available_commands_update` notifications for later changes.
-16. **Parsing.** Make enum handling open: preserve unknown variants where a safe fallback exists, and accept batch arrays on stdio.
+16. **Parsing.** Make enum handling open: preserve unknown variants where a safe fallback exists.
+17. **Errors.** Return the now-required [error codes](#errors): `-32601`, `-32002` with `data.sessionId`, and `-32600` before initialization or for a late `initialize`.
 
 ## Migration checklist: Clients
@@ -893,29 +914,29 @@
 4. **Messages.** Track messages by required `messageId`. Implement upsert semantics: whole-message updates replace content (or clear it with `null`/`[]`), chunks append.
 5. **Tool calls.** Create tool calls on first-seen `toolCallId` in `tool_call_update`. Apply omit/`null`/value patches, and patch top-level `_meta` by key. Append `tool_call_content_chunk` items. Replace accumulated content when an update carries `content`.
-6. **Terminal output.** Maintain Agent-owned terminal state by `terminalId`. Apply update patch and snapshot-replacement semantics. Independently decode and append chunk bytes. Render them in an isolated terminal emulator or sanitized transcript, with no input or process controls.
+6. **Terminal output.** Maintain Agent-owned terminal state by `terminalId`. Apply update patch and snapshot-replacement semantics, and use the reported `size` for rendering when present. Independently decode and append chunk bytes. Render them in an isolated terminal emulator or sanitized transcript, with no input or process controls.
 7. **Diffs.** Render `patch.text` when present. Drive file trees and summaries from `changes`. Handle patch-less diffs (binary, symlink, directory).
-8. **Permissions.** Render `title`/`description`. Apply `tool_call` subjects like ordinary tool-call updates, and render `command` subjects from their command, required absolute cwd, and optional associations. Show a generic prompt for absent or unknown subjects.
+8. **Permissions.** Render `title`/`description`. Apply `tool_call` subjects like ordinary tool-call updates, and render `command` subjects from their command, required absolute cwd, and optional associations. Show a generic prompt for absent or unknown subjects. Answer `cancelled` when the user dismisses the prompt or policy declines it.
 9. **Plans.** Handle `plan_update` keyed by `planId`. Each update replaces that plan's entries.
 10. **Notices and compaction.** Handle `notice`, `compaction_update`, and `compaction_summary_chunk`, or ignore them. v2 sends them without a Client capability.
 11. **Modes and config options.** Drop `session/set_mode` and `current_mode_update` handling. Drive mode/model UI from `configOptions` (using `category`) via `session/set_config_option` and `config_option_update`. Read `configId` and `groupId`, render `boolean` options, and send `session/set_config_option` with a `type` of `"id"` or `"boolean"`.
 12. **Resume.** Replace `session/load` with `session/resume` + `replayFrom: { "type": "start" }`, and plain reconnects with `session/resume` without `replayFrom`.
-13. **Client surface.** Remove `fs/*` and `terminal/*` implementations for v2 connections. Expose Client-side tools through MCP servers passed in `mcpServers`, using only transports the Agent advertises under `session.mcp`. Do not treat display terminals as Client resources.
+13. **Client file and terminal methods.** Remove `fs/*` and `terminal/*` implementations for v2 connections. Expose Client-side tools through MCP servers passed in `mcpServers`, using only transports the Agent advertises under `session.mcp`. Do not treat display terminals as Client resources.
 14. **Cancellation.** After `session/cancel`, keep accepting updates and wait for the idle `state_update` with `stopReason: "cancelled"` as confirmation.
-15. **Parsing.** Preserve unknown enum variants, tolerate unknown `sessionUpdate` types, read commands and their `input` as tagged unions, and accept batch arrays on stdio. Read initial `availableCommands` from setup responses and replace the list on each `available_commands_update`, including `[]` to clear it.
+15. **Parsing.** Preserve unknown enum variants, tolerate unknown `sessionUpdate` types, and read commands and their `input` as tagged unions. Read initial `availableCommands` from setup responses and replace the list on each `available_commands_update`, including `[]` to clear it.
 
 ## Migration checklist: SDKs
 
-1. **Separate the versions.** Keep v1 and v2 schemas, generated models, and test fixtures fully separate. Exposing unstable-v2 types does not advertise support; enforce each feature's documented negotiation requirements independently of `protocolVersion: 2`.
+1. **Separate the versions.** Keep v1 and v2 schemas, generated models, and test fixtures fully separate. Exposing unstable-v2 types does not advertise support. Enforce each feature's documented negotiation requirements independently of `protocolVersion: 2`.
 2. **Three-state fields.** Model omitted vs `null` vs concrete values distinctly wherever v2 defines patch semantics. A plain nullable/optional type erases a distinction the protocol depends on. Apply the top-level `_meta` of upserts as a key-level patch rather than a replacement.
 3. **Strict where it counts.** Reject malformed payloads for *known* discriminator values instead of demoting them to the unknown-variant fallback. The fallback exists only for genuinely unknown values.
 4. **Preserve what you don't understand.** Round-trip `_`-prefixed extension values, unknown future variants, and `_meta` when storing, replaying, proxying, or forwarding.
-5. **Fixtures.** Cover the full prompt lifecycle, resume replay, cancellation, permission flow, message replacement and clearing, tool-call content chunks, terminal snapshot replacement, split and invalid UTF-8 bytes, exit state, command subjects, structured diffs, and JSON-RPC batches.
+5. **Fixtures.** Cover the full prompt lifecycle, resume replay, cancellation, permission flow, message replacement and clearing, tool-call content chunks, terminal snapshot replacement, split and invalid UTF-8 bytes, exit state, command subjects, and structured diffs.
 6. **Stop reasons.** Model the idle update's stop reason as a union tagged by `stopReason` and flattened into the update, so a stop reason can carry fields of its own, such as the `error` stop reason's `error`. Keep unknown stop reasons with their fields, and treat a missing, `null`, or non-string `stopReason` as no stop reason rather than rejecting the update.
 
 ## Supporting v1 and v2 side by side
 
-Supporting both versions is the recommended path, not an edge case: v1 peers will remain in the wild well after v2 stabilizes, and dropping v1 support means losing them. Version negotiation gives you one protocol version per connection, so the cleanest approach is to keep two thin protocol surfaces behind shared application logic and select one after `initialize`.
-
-### Negotiate once, then use the selected surface
+Supporting both versions is the recommended path, not an edge case: v1 peers will remain in the wild well after v2 stabilizes, and dropping v1 support means losing them. Version negotiation gives you one protocol version per connection, so the cleanest approach is to keep two thin protocol layers behind shared application logic and select one after `initialize`.
+
+### Negotiate once, then use the selected version
 
 The [v2 version negotiation rules](https://agentclientprotocol.com/protocol/v2/initialization.md#version-negotiation) apply to Agent endpoints implementing v2, including dual-stack endpoints. They do not impose new requirements on legacy v1-only Agents:
@@ -927,7 +948,7 @@
 For an Agent supporting both v1 and v2, a v1 request selects v1, a v2 request selects v2, and a request for a newer unsupported version selects v2. An Agent supporting only v1 returns v1 to a Client requesting v2. The returned version is a selection, not a promise that the Agent will translate subsequent v2 messages into v1.
 
-Keep initialization separate from session setup. Prepare handlers for both versions before connecting, but dispatch subsequent traffic through only the selected surface. Inspect the selected version before sending `session/new` or interpreting capabilities. The request uses the Client's requested-version initialization shape, while the response uses the Agent's selected-version shape. For example, a v2 request carries `info` and `capabilities`, while a v1 response carries `agentInfo` and `agentCapabilities`.
-
-A version-specific SDK Client API is not necessarily a dual-stack Client: it may reject a response selecting the other version. Use the SDK's negotiation support where available. If falling back requires a new SDK connection, close the first connection and initialize the replacement with the selected version's API. An Agent implementing v2 also accepts one [repeated `initialize`](https://agentclientprotocol.com/protocol/v2/initialization#repeating-initialization) before any other request; a legacy v1-only Agent may not.
+Keep initialization separate from session setup. Prepare handlers for both versions before connecting, but dispatch subsequent traffic through only the selected version's handlers. Inspect the selected version before sending `session/new` or interpreting capabilities. The request uses the Client's requested-version initialization shape, while the response uses the Agent's selected-version shape. For example, a v2 request carries `info` and `capabilities`, while a v1 response carries `agentInfo` and `agentCapabilities`.
+
+A version-specific SDK Client API is not necessarily a dual-stack Client: it may reject a response selecting the other version. Use the SDK's negotiation support where available. If falling back requires a new SDK connection, close the first connection and initialize the replacement with the selected version's API. An Agent implementing v2 also accepts a [repeated `initialize`](https://agentclientprotocol.com/protocol/v2/initialization#repeating-initialization) before any other request. A legacy v1-only Agent may not.
 
 ### Agent routing in the SDKs
@@ -938,5 +959,5 @@
 import * as v2 from "@agentclientprotocol/sdk/experimental/v2";
 
-// v1Agent and v2Agent implement their respective protocol surfaces.
+// v1Agent and v2Agent implement their respective protocol versions.
 v2.agentProtocolRouter().withV1(v1Agent).withV2(v2Agent).connect(stream);
 ```
@@ -988,5 +1009,5 @@
 2. Check fallback from a v2 Client to a v1-only Agent, including whether the Client continues with v1 or disconnects.
 3. Send a higher requested version, including parameters the Agent can't parse, and check that the Agent selects its latest supported version.
-4. Run prompt completion and cancellation through both surfaces, and assert each version's completion signal, not just successful initialization.
+4. Run prompt completion and cancellation through both versions, and assert each version's completion signal, not just successful initialization.
 5. Check that disabling draft v2 support leaves the v1 endpoint working.
 6. Send a v1 request without Client identity to a v2-only endpoint. Check for `-32022` with `requested: 1` and `supported: [2]`, and check that no v2 session work starts.
```

## `protocol-v2/overview.md`

```diff
--- 
+++ 
@@ -9,6 +9,6 @@
 The protocol follows the [JSON-RPC 2.0](https://www.jsonrpc.org/specification) specification with two types of messages:
 
-* **Methods**: Request-response pairs that expect a result or error
-* **Notifications**: One-way messages that don't expect a response
+* Methods are request-response pairs that expect a result or error.
+* Notifications are one-way messages that don't expect a response.
 
 Unlike base JSON-RPC, request IDs **MUST** be a string or an integer, never
@@ -16,9 +16,9 @@
 determined.
 
-ACP follows JSON-RPC 2.0 batch behavior. See
-[Transports](https://agentclientprotocol.com/protocol/v2/transports.md#json-rpc-batch-messages) for batch
-handling requirements.
+Both sides send requests, and each side chooses IDs for its own requests independently, so the same ID can be in use in both directions. A sender **MUST NOT** reuse an ID while a request with that ID is still awaiting a response.
 
-## Message Flow
+Unlike base JSON-RPC, ACP does not use batches. See [Transports](https://agentclientprotocol.com/protocol/v2/transports.md#no-batches).
+
+## Message flow
 
 A typical flow follows this pattern:
@@ -27,5 +27,5 @@
 
 * Client → Agent: `initialize` to establish connection
-* Client: completes an advertised authentication flow if required; for example,
+* Client: completes an advertised authentication flow if required. For example,
   `auth/login` for an Agent-handled method or launch and reconnect for a
   terminal method
@@ -49,7 +49,7 @@
 Agents are programs that use generative AI to autonomously modify code. They typically run as subprocesses of the Client.
 
-### Baseline Methods
+### Baseline methods
 
-Some baseline methods belong to optional surfaces. An Agent that returns a non-empty `authMethods` list **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method. The `session/*` methods require `capabilities.session`.
+Some baseline methods are optional as a group. An Agent that returns a non-empty `authMethods` list **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method. The `session/*` methods require `capabilities.session`.
 
 **initialize**
@@ -89,5 +89,5 @@
 [Close an active session](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions).
 
-### Optional Methods
+### Optional methods
 
 **session/set\_config\_option**
@@ -113,5 +113,5 @@
 Clients provide the interface between users and agents. They are typically code editors (IDEs, text editors) but can also be other UIs for interacting with agents. Clients manage the environment, handle user interactions, and control access to resources.
 
-### Baseline Methods
+### Baseline methods
 
 **session/request\_permission**
@@ -120,5 +120,5 @@
 for operations such as tool calls and commands.
 
-### Optional Methods
+### Optional methods
 
 **elicitation/create**
@@ -147,5 +147,5 @@
 [user-facing notices](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-notices).
 
-## Request Cancellation
+## Request cancellation
 
 Either side can send [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation) to cancel a request it sent (no response expected).
@@ -153,8 +153,8 @@
 ## Argument requirements
 
-* All file paths in the protocol **MUST** be absolute.
+* All file paths in the protocol **MUST** be absolute, in the native syntax of the machine the Agent runs on (for example `/home/user/project`, `C:\Users\user\project`, or `\\server\share\project`), and are not URIs.
 * Line numbers are 1-based
 
-## Error Handling
+## Error handling
 
 All methods follow standard JSON-RPC 2.0 [error handling](https://www.jsonrpc.org/specification#error_object):
@@ -170,5 +170,5 @@
 Unless explicitly defined otherwise in the schema, ACP-defined JSON object property keys use `camelCase`. String values carried by discriminator fields use `snake_case`. The JSON-RPC envelope fields (`jsonrpc`, `id`, `method`, `params`, `result`, and `error`) follow the JSON-RPC 2.0 specification.
 
-An optional field that is omitted and the same field set to `null` are equivalent, unless the field says otherwise. Upsert updates are the exception: there an omitted field leaves the stored value unchanged and `null` clears it.
+For an optional field whose schema allows `null`, omitting it and setting it to `null` are equivalent, unless the field says otherwise. Optional fields whose schema does not allow `null`, such as most arrays and objects, are omitted rather than sent as `null`. Upsert updates are the exception: there an omitted field leaves the stored value unchanged and `null` clears it.
 
 Selected enum-like fields and tagged unions can define custom or future fallbacks. For those fields, `_`-prefixed values are reserved for implementation-specific extensions, while unknown non-underscore values are reserved for future ACP variants.
@@ -176,5 +176,5 @@
 ## Extensibility
 
-The protocol provides built-in mechanisms for adding custom functionality while maintaining compatibility:
+Implementations can extend the protocol without breaking compatibility:
 
 * Add custom data using `_meta` fields
@@ -182,12 +182,12 @@
 * Advertise custom capabilities during initialization
 
-Learn about [protocol extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) to understand how to use these mechanisms.
+See [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) for details.
 
-## Next Steps
+## Next steps
 
-* Read the [Security Considerations](https://agentclientprotocol.com/protocol/v2/security.md) before shipping an Agent or Client
-* Learn about [Initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) to understand version and capability negotiation
-* Understand [Session Setup](https://agentclientprotocol.com/protocol/v2/session-setup.md) for creating, resuming, and closing sessions
-* Review the [Prompt Lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md)
-* Explore [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) to add custom features
-* Check your agent implementation with the [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md)
+* [Security Considerations](https://agentclientprotocol.com/protocol/v2/security.md) covers the trust model. Read it before shipping an Agent or Client.
+* [Initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) covers version and capability negotiation.
+* [Session Setup](https://agentclientprotocol.com/protocol/v2/session-setup.md) covers creating, resuming, and closing sessions.
+* [Prompt Lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md) covers how prompts run and how Agents report progress.
+* [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) covers custom data, methods, and capabilities.
+* The [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md) checks an Agent implementation against the protocol.
```

## `protocol-v2/prompt-lifecycle.md`

```diff
--- 
+++ 
@@ -3,11 +3,11 @@
 > How prompts, state updates, and completion fit together
 
-A prompt starts or contributes to [foreground work](#foreground-and-background-work) in a session. Foreground work can also start without a prompt, such as when the Agent follows up on a background task that finished; it reports the same states either way. The [Agent](https://agentclientprotocol.com/protocol/v2/overview.md#agent) may continue that work until it reports `idle`, including across multiple model exchanges and tool invocations.
-
-`session/prompt` lasts until the Agent inserts the user message into the ACP conversation. This is what acceptance means for a prompt. The response returns that message's `messageId`; the Agent reports its content and placement, foreground state, output, and completion through `session/update` notifications.
+A prompt starts or contributes to [foreground work](#foreground-and-background-work) in a session. Foreground work can also start without a prompt, such as when the Agent follows up on a background task that finished. It reports the same states either way. The [Agent](https://agentclientprotocol.com/protocol/v2/overview.md#agent) may continue that work until it reports `idle`, including across multiple model exchanges and tool invocations.
+
+`session/prompt` lasts until the Agent inserts the user message into the ACP conversation. This is what acceptance means for a prompt. The response returns that message's `messageId`. The Agent reports its content and placement, foreground state, output, and completion through `session/update` notifications.
 
 Before sending prompts, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase and [session setup](https://agentclientprotocol.com/protocol/v2/session-setup.md).
 
-## Session Updates
+## Session updates
 
 Agents send `session/update` notifications to report streamed content, tool activity, and changes to session state. The `sessionUpdate` field inside `params.update` identifies the variant:
@@ -57,11 +57,11 @@
 | Compaction | `compaction_update`, `compaction_summary_chunk` | `compactionId` |
 
-An ID is unique among entities of the same type within a session, not across all entity types, so the same string can identify one entity of each type. User messages, Agent messages, and Agent thoughts are separate types even though they share the `messageId` field. For example, an Agent may report a thought and a response derived from the same model output with the same `messageId`; they remain two distinct entities.
-
-The Agent **MUST NOT** reuse an ID for a different entity of the same type within a session. Clients **MUST** key entities by both type and ID. An update applies only to the entity of its own type: an `agent_thought` whose `messageId` matches an existing Agent message creates or updates a thought and leaves the message unchanged. Likewise, a field that references an entity identifies an entity of one specific type; for example, the `messageId` returned by `session/prompt` identifies a user message.
+An ID is unique among entities of the same type within a session, not across all entity types, so the same string can identify one entity of each type. User messages, Agent messages, and Agent thoughts are separate types even though they share the `messageId` field. For example, an Agent may report a thought and a response derived from the same model output with the same `messageId`. They remain two distinct entities.
+
+The Agent **MUST NOT** reuse an ID for a different entity of the same type within a session. Clients **MUST** key entities by both type and ID. An update applies only to the entity of its own type: an `agent_thought` whose `messageId` matches an existing Agent message creates or updates a thought and leaves the message unchanged. Likewise, a field that references an entity identifies an entity of one specific type. For example, the `messageId` returned by `session/prompt` identifies a user message.
 
 An update or chunk for an ID the Client hasn't seen creates the entity with its defaults and then applies, so a chunk can arrive before any full update. Clients **MUST NOT** drop it. An entity's first update or chunk fixes its timeline position in receive order: it follows previously received timeline content and precedes content first received later. Later updates and chunks patch the entity in place without moving it, including after the session reports `idle`. Updates for different entities may interleave, and a new ID does not end any other entity. Clients that show an entity outside the timeline, such as a plan panel, may ignore its position.
 
-## Foreground and Background Work
+## Foreground and background work
 
 **Foreground work** is the Agent's active response or workflow in the session, including model processing, tool execution, and waiting for user action needed to continue that work. The Agent **MUST** treat that work as foreground whether it was started by a user prompt or by the Agent, for example to pursue an ongoing goal, continue earlier work, or act on a completed background task.
@@ -95,9 +95,44 @@
 A permission request or [elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md) does not by itself change the foreground state. If it blocks foreground work, the Agent **SHOULD** report `requires_action`. If it belongs only to independent background activity, the session may remain `idle`. Resolving a request does not itself imply `running`: the state changes only if foreground activity changes. See [Waiting for User Action](#waiting-for-user-action) and [Requesting Permission](https://agentclientprotocol.com/protocol/v2/tool-calls.md#requesting-permission).
 
-## Prompt Lifecycle
-
-A typical prompt-driven flow enables rich interactions between the user, Agent, and any connected tools.
-
-The diagram shows one possible ordering; see [Insertion and ordering](#insertion-and-ordering).
+### Background work
+
+Background work is session-owned work running independently of foreground work. It is represented by entities the Client already tracks:
+
+* **Terminals.** A process that keeps running after its tool call returns control to the model, such as a backgrounded shell or dev server, is a [terminal](https://agentclientprotocol.com/protocol/v2/tool-calls.md#display-only-terminals). It is live until its `terminal_update` reports `exitStatus`. While it is listed, the Agent **SHOULD** keep its output current whenever it can read the process output. Output is not a liveness signal: a Client **MUST NOT** treat a terminal as hung or exited because its output is missing or stale.
+* **Tool calls.** Work without a process of its own, such as a watcher, a workflow, or a scheduled wakeup, keeps reporting [status](https://agentclientprotocol.com/protocol/v2/tool-calls.md#status) on its tool call. `pending` and `paused` tool calls are still live.
+
+Background work is work the user can reason about: something the user or the model started, which the user may want to stop or leave to finish. The Agent **SHOULD NOT** list housekeeping it starts on its own, such as memory consolidation. If housekeeping needs to be visible, the Agent represents it as a tool call.
+
+`running`, `requires_action`, and `idle` state updates carry an optional `background` list of the work currently running independently of foreground work:
+
+```json theme={null}
+{
+  "sessionUpdate": "state_update",
+  "state": "idle",
+  "stopReason": "end_turn",
+  "background": [
+    { "type": "terminal", "terminalId": "term_003" },
+    { "type": "tool_call", "toolCallId": "call_012" }
+  ]
+}
+```
+
+* **It is a snapshot.** A concrete list replaces the previous one, and `[]` means no background work is running.
+* **Omitted or `null` means not reported**, not that nothing is running. An Agent that reports background work **MUST** include `background` on every `state_update` for the session. If a later snapshot omits it, or it is malformed, the Client treats background work as unknown until a list is reported again.
+* **The Agent re-sends the state when the list changes.** When background work starts or ends, the Agent **SHOULD** send a repeated `state_update` with the current state and the updated list. A repeated snapshot is not a [state transition](#state-transitions), and a repeated `idle` without a new stop reason is not a new completion.
+* **Items are announced before they are listed and finalized before they are removed.** The Agent **MUST** send a `terminal_update` for a terminal or a `tool_call_update` for a tool call before the first snapshot that lists it. It **MUST** send a terminal's `exitStatus` or a tool call's final status before the snapshot that removes it.
+* **Known follow-up work is reported with the removal.** When finished background work starts new foreground work and the Agent knows this when it removes the item, the Agent **SHOULD** report `running` in the same snapshot that removes the item, or earlier. An Agent that only learns of the follow-up later, for example because the underlying agent decides after the work ends, reports `running` when that work starts. Clients cover that gap with the grace period described below.
+* **Only background work is listed, and only once.** A terminal or tool call that foreground work is waiting on is foreground work and is not listed. Process-backed work is listed as its terminal, and the Agent **MUST NOT** also list a tool call whose only live work is a listed terminal.
+* **Unknown items still count.** An item with an unknown `type` does not invalidate the list. It still means background work is running.
+
+The Client uses the list to tell:
+
+* **Whether the session is quiet.** Nothing is running when the state is `idle` and `background` is `[]`. When the list only contains `pending` or `paused` tool calls, work is scheduled or suspended but nothing is running now. A Client that frees resources when a session becomes quiet **SHOULD** wait a short grace period after the snapshot that empties the list, since finished work may start a follow-up.
+* **What closing will stop**, so it can warn before [`session/close`](https://agentclientprotocol.com/protocol/v2/session-setup#closing-active-sessions).
+* **Which unfinished tool calls and terminals are still live.** Once the session is `idle`, a Client **MAY** treat a `pending`, `in_progress`, or `paused` tool call, or a terminal without `exitStatus`, that is not in the latest reported list as abandoned. A tool call that references a listed terminal is live. A Client **MUST NOT** treat anything as abandoned when `background` is not reported.
+
+## Prompt lifecycle
+
+The diagram shows one possible ordering. See [Insertion and ordering](#insertion-and-ordering).
 
 ```mermaid theme={null}
@@ -153,5 +188,5 @@
 ```
 
-### 1. User Message
+### 1. User message
 
 The Client sends a user message with `session/prompt`:
@@ -190,15 +225,19 @@
 The contents of the user message, e.g. text, images, files, etc.
 
-Clients **MUST** restrict types of content according to the [Prompt Capabilities](https://agentclientprotocol.com/protocol/v2/initialization.md#session-prompt-capabilities) established during [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md). Agents **MUST** reject a prompt containing a content type they did not advertise or don't understand with `-32602`, without inserting it. Custom content types need a [custom capability](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities), such as an entry in `capabilities.session.prompt._meta`.
-
+Clients **MUST NOT** send an empty `prompt` array. Agents **MAY** reject one with `-32602` without inserting it.
+
+Clients **MUST** restrict types of content according to the [Prompt Capabilities](https://agentclientprotocol.com/protocol/v2/initialization.md#session-prompt-capabilities) established during [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md). Agents **MUST** reject a prompt containing a content type that is neither baseline (`text`, `resource_link`) nor advertised, or that they don't understand with `-32602`, without inserting it. Custom content types need a [custom capability](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities), such as an entry in `capabilities.session.prompt._meta`.
+
+> [card]
+>
 > Learn more about Content
 >
 > [Open](https://agentclientprotocol.com/protocol/v2/content.md)
 
-### 2. Prompt Accepted
+### 2. Prompt accepted
 
 **Acceptance means insertion**: the Agent has logically added a user message to the ACP conversation, with a `messageId` and a position relative to other messages. Receipt, queueing, and assigning an ID are not insertion.
 
-The Agent **MUST** respond successfully once the message is inserted, without waiting for foreground work to finish, and **MUST NOT** do so before insertion. Once inserted, it **MUST NOT** return an error response, even if failure or [request cancellation](https://agentclientprotocol.com/protocol/v2/cancellation.md) occurs before the response is sent. It returns the `messageId`; subsequent work outcomes are reported as described in [Failures](#failures) and [Cancellation](#cancellation).
+The Agent **MUST** respond successfully once the message is inserted, without waiting for foreground work to finish, and **MUST NOT** do so before insertion. Once inserted, it **MUST NOT** return an error response, even if failure or [request cancellation](https://agentclientprotocol.com/protocol/v2/cancellation.md) occurs before the response is sent. It returns the `messageId`. Subsequent work outcomes are reported as described in [Failures](#failures) and [Cancellation](#cancellation).
 
 An adapter can use a runtime's user-message echo or insertion event as evidence of insertion. For a [locally handled command](https://agentclientprotocol.com/protocol/v2/slash-commands.md#running-commands) that the runtime does not record, it can instead insert a live-only ACP user message.
@@ -219,5 +258,5 @@
 
 The opaque ID of the inserted user message. This field is a required, non-null
-string; omission and explicit `null` are invalid.
+string. Omission and explicit `null` are invalid.
 
 The Agent **MUST** also report the inserted user message through a `user_message` update with the full `content` array or streamed `user_message_chunk` updates. All updates for that message **MUST** use the returned `messageId` and **MUST NOT** precede insertion. Clients **MUST** tolerate the updates arriving before or after the response.
@@ -243,5 +282,5 @@
 ```
 
-The Client uses the JSON-RPC response ID to identify its submission, then associates it with `(sessionId, messageId)`. If the message update arrived first, the Client reconciles with that existing message rather than creating a duplicate. Agents **MUST** assign distinct message IDs to distinct inserted submissions, even if their content is identical; Clients must not infer the association from content or arrival order.
+The Client uses the JSON-RPC response ID to identify its submission, then associates it with `(sessionId, messageId)`. If the message update arrived first, the Client reconciles with that existing message rather than creating a duplicate. Agents **MUST** assign distinct message IDs to distinct inserted submissions, even if their content is identical. Clients must not infer the association from content or arrival order.
 
 Insertion is not a promise of durable storage or model consumption. Every inserted input, including a locally handled command, is reported live, but Agents are not required to persist it or retain it for any minimum period. If the message is retained and replayed, the Agent **MUST** use the same ID. See [Resuming Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#resuming-sessions).
@@ -249,5 +288,5 @@
 A successful prompt response is not an `idle` signal. Session work and notifications continue independently of the completed prompt request. The response has no fixed order relative to other session updates: the `user_message` acknowledgment, Agent output, and even the `idle` `state_update` that ends the resulting work may arrive before or after it. Clients **MUST NOT** infer ordering between them. If the response is lost, the submission's outcome remains uncertain: replay may omit live-only or discarded messages, and a retry can create another submission.
 
-The same insertion boundary applies when [closing the session](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions) cancels a pending prompt: if closing prevents insertion, the request receives `-32800` (Request Cancelled); if the message has already been inserted, it receives a successful `messageId` response. Prompt responses need not precede the close response.
+The same insertion boundary applies when [closing the session](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions) cancels a pending prompt: if closing prevents insertion, the request receives `-32800` (Request Cancelled). If the message has already been inserted, it receives a successful `messageId` response. Prompt responses need not precede the close response.
 
 #### Insertion and ordering
@@ -255,4 +294,10 @@
 `running` reports foreground work, not insertion. It may precede insertion, the prompt response, and user-message updates, for example while a foreground hook runs. It does not acknowledge a pending prompt's insertion.
 
+#### Prompts during active work
+
+Clients **MAY** send `session/prompt` in any state, including while foreground work is `running` or `requires_action`. The Agent either inserts the prompt right away or holds it and inserts it later. Held prompts are inserted in the order they were received. What inserting during active work means, such as steering the current turn or starting the next one, is up to the Agent. Agents **MUST NOT** reject a prompt only because foreground work is active.
+
+A held prompt's response stays pending until the prompt is inserted. The Client can withdraw it with [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation), and [`session/cancel`](#cancellation) and `session/close` answer prompts that haven't been inserted with `-32800`. Future capabilities may let Agents advertise steering or queueing behavior.
+
 #### Prompts that are never inserted
 
@@ -261,5 +306,5 @@
 The [foreground lifecycle](#foreground-and-background-work) applies independently of the request outcome: report `idle` when no foreground work remains, not merely because a prompt was rejected. A failed foreground hook can therefore require both a prompt error response and an idle update. If no foreground work started, rejection requires no state transition.
 
-### 3. Agent Reports Output
+### 3. Agent reports output
 
 When foreground work starts, the Agent **MUST** report its active state. Usually
@@ -325,4 +370,6 @@
 ```
 
+> [card]
+>
 > Learn more about Agent Plans
 >
@@ -355,5 +402,5 @@
 The Agent **MUST** include an opaque `messageId` on message updates and message chunks.
 
-User, agent, and thought messages can each be reported either as a message update with a full `content` array or as streamed chunks. `user_message`, `agent_message`, and `agent_thought` updates are upserts keyed by `messageId`: omitted `content` leaves the existing message content unchanged, `content: null` clears it, and concrete `content` arrays replace the previous content. Chunk updates with the same `messageId` append content.
+User, agent, and thought messages can each be reported either as a message update with a full `content` array or as streamed chunks. `user_message`, `agent_message`, and `agent_thought` updates are upserts keyed by `messageId`: omitted `content` leaves the existing message content unchanged (or empty for a new `messageId`), `content: null` clears it, and concrete `content` arrays replace the previous content. Chunk updates with the same `messageId` append content.
 
 A chunk for a `messageId` the Client hasn't seen creates the message with empty content, then appends to it. Clients apply message updates and chunks in the order they are received for each `messageId`:
@@ -367,5 +414,5 @@
   chunk-scoped.
 
-For example, if an Agent sends `agent_message` with `content: [A]`, then sends `agent_message_chunk` with `B`, the rendered message content is `[A, B]`. If it later sends another `agent_message` with `content: [C]`, the rendered content becomes `[C]`; the earlier full content and chunks are replaced. Subsequent chunks append to `[C]`.
+For example, if an Agent sends `agent_message` with `content: [A]`, then sends `agent_message_chunk` with `B`, the rendered message content is `[A, B]`. If it later sends another `agent_message` with `content: [C]`, the rendered content becomes `[C]`. The earlier full content and chunks are replaced. Subsequent chunks append to `[C]`.
 
 For streaming agent text, the Agent can use `agent_message_chunk` updates:
@@ -389,5 +436,5 @@
 ```
 
-The Agent can report internal reasoning with the same message-update or chunk patterns. `agent_thought` updates patch fields for the same thought `messageId`; `agent_thought_chunk` updates append new content.
+The Agent can report internal reasoning with the same message-update or chunk patterns. `agent_thought` updates patch fields for the same thought `messageId`. `agent_thought_chunk` updates append new content.
 
 ```json theme={null}
@@ -430,10 +477,10 @@
 ```
 
-#### Session Notices
+#### Session notices
 
 No Client capability is required in v2. Clients that do not implement `notice`
 may preserve it through the [unknown-update
 fallback](https://agentclientprotocol.com/protocol/v2/extensibility.md#enum-and-tagged-union-variants) and
-ignore it or present it generically; this does not give it replay semantics.
+ignore it or present it generically. This does not give it replay semantics.
 This is [capability-free informational delivery](https://agentclientprotocol.com/protocol/v2/extensibility.md#experimental-features-and-negotiation),
 not an advertisement that the Client will display the notice.
@@ -467,6 +514,6 @@
 `title` is required, non-null, non-empty plain text suitable for a compact
 presentation. `description` is optional, nullable plain text with supporting
-detail; omission and `null` both mean no description. `_meta` is an optional,
-nullable object scoped to this event; omission and `null` both mean no event
+detail. Omission and `null` both mean no description. `_meta` is an optional,
+nullable object scoped to this event. Omission and `null` both mean no event
 metadata. Unlike compaction patch fields, these fields do not update or clear
 an earlier notice.
@@ -479,5 +526,5 @@
 Clients own presentation and dismissal. They may use a toast, banner, inline
 status region, notification center, or another accessible surface, and may
-coalesce repeated notices. Severity is only a presentation hint; even `error`
+coalesce repeated notices. Severity is only a presentation hint. Even `error`
 does not fail a request, stop foreground work, change session state, or imply a
 prompt stop reason. Dismissal is local and produces no acknowledgement or
@@ -489,5 +536,5 @@
 Agent may emit a new notice.
 
-#### Session Compaction
+#### Session compaction
 
 No Client capability is required in v2. Clients without compaction-specific
@@ -497,5 +544,5 @@
 The Agent **MAY** report context compaction as one persistent, ID-addressed
 timeline entity. A single `compaction_update` with `status: "completed"` is
-sufficient; reporting progress is optional. Summary content is also optional.
+sufficient. Reporting progress is optional. Summary content is also optional.
 It may be sent all at once in the `summary` field or streamed using
 `compaction_summary_chunk` for the same `compactionId`.
@@ -527,5 +574,5 @@
 As for every [entity](#entity-ids), the first notification fixes the
 compaction's timeline position. Later updates and chunks for other entities
-patch them in place; they do not move or split them around the compaction.
+patch them in place. They do not move or split them around the compaction.
 
 | `status` | Meaning |
@@ -539,5 +586,5 @@
 
 `status` is an open string enum. Values beginning with `_` are reserved for
-implementation-specific extensions; other unknown values are reserved for
+implementation-specific extensions. Other unknown values are reserved for
 future ACP statuses. Clients preserve unknown strings and present a generic
 state without inferring lifecycle or control behavior.
@@ -605,9 +652,9 @@
 it, and a concrete value replaces it. On a first-seen ID, omission and `null`
 both start with no value. `summary: []` also clears the summary. A `_meta`
-object patches the stored metadata by top-level key instead of replacing it;
-see [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches).
+object patches the stored metadata by top-level key instead of replacing it.
+See [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches).
 
 Clients apply updates and chunks in receive order for each ID. Chunks append
-to the current summary; a concrete `summary` replaces all previously
+to the current summary. A concrete `summary` replaces all previously
 accumulated content, and any subsequent chunks append to that replacement.
 `summary: null` or `summary: []` clears accumulated content, including partial
@@ -624,9 +671,9 @@
 
 Compaction does not instruct the Client to discard earlier conversation
-history; collapsing it is a local presentation choice. It also does not replace
+history. Collapsing it is a local presentation choice. It also does not replace
 [`usage_update`](#session-usage-updates), which reports current context-window
-utilization and cost rather than a compaction boundary.
-
-#### Session Usage Updates
+usage and cost rather than a compaction boundary.
+
+#### Session usage updates
 
 The Agent **MAY** also report current session context and cumulative cost state with a `usage_update`:
@@ -653,5 +700,5 @@
 `used` and `size` are required and non-null token counts for the current session context. `cost` is a patch field: omitting it leaves the last reported cost unchanged, `null` clears it, and a value replaces it, including when the currency differs. A value requires `amount` and `currency`. `currency` is the unit of `amount`: an ISO 4217 currency code such as `"USD"` for money, or another unit such as `"credits"`.
 
-### 4. Report Completion
+### 4. Report completion
 
 When foreground work ends, the Agent **MUST** report `idle` with a `state_update` notification and **SHOULD** include the corresponding [`StopReason`](#stop-reasons):
@@ -676,5 +723,5 @@
 Agents **MAY** stop foreground work at any point by sending an idle `state_update` session update. They **SHOULD** include the corresponding [`StopReason`](#stop-reasons).
 
-### 5. Tool Invocation and Status Reporting
+### 5. Tool invocation and status reporting
 
 Before proceeding with execution, the Agent **MAY** request permission from the Client via the `session/request_permission` method.
@@ -759,9 +806,11 @@
 ```
 
+> [card]
+>
 > Learn more about Tool Calls
 >
 > [Open](https://agentclientprotocol.com/protocol/v2/tool-calls.md)
 
-### 6. Continue Conversation
+### 6. Continue conversation
 
 The Agent sends the tool results back to the language model as another request.
@@ -769,7 +818,7 @@
 The cycle returns to [step 3](#3-agent-reports-output), continuing until the language model completes its response without requesting additional tool calls or foreground work is stopped by the Agent or cancelled by the Client.
 
-## Stop Reasons
-
-When an Agent stops foreground work, it **SHOULD** specify the corresponding `StopReason` on an idle `state_update` session update. If the Agent knows it is idle but cannot determine why the work stopped, it may omit the stop reason. Clients **MUST** recognize `idle` as the end of foreground work even when the stop reason is omitted, `null`, malformed, or unknown; without a recognized stop reason, Clients cannot infer how the work ended.
+## Stop reasons
+
+When an Agent stops foreground work, it **SHOULD** specify the corresponding `StopReason` on an idle `state_update` session update. If the Agent knows it is idle but cannot determine why the work stopped, it may omit the stop reason. Clients **MUST** recognize `idle` as the end of foreground work even when the stop reason is omitted, `null`, malformed, or unknown. Without a recognized stop reason, Clients cannot infer how the work ended.
 
 **end\_turn**
@@ -802,5 +851,5 @@
 When the Agent stops foreground work for its own reasons, it uses the matching reason: `max_tokens` or `max_turn_requests` for limits, `refusal` for a refusal, and `error` for anything else, such as an internal timeout. `cancelled` means the user or Client chose to stop the work, not that the Agent hit a limit or failed.
 
-Custom or future stop reasons can be used when Clients can display a generic stopped state. Custom stop reasons **MUST** begin with `_`; unknown non-underscore stop reasons are reserved for future ACP variants.
+Custom or future stop reasons can be used when Clients can display a generic stopped state. Custom stop reasons **MUST** begin with `_`. Unknown non-underscore stop reasons are reserved for future ACP variants.
 
 ## Failures
@@ -833,7 +882,7 @@
 omission and `null` both mean the Agent supplied no failure details.
 
-`error` belongs to the `error` stop reason; beside any other stop reason it is an unknown field. Clients may show `message` to the user and can handle `code` as they would for an error response: for example, `-32000` (authentication required) can prompt the user to authenticate before sending another prompt.
-
-Before reporting the failure, the Agent **SHOULD** give each tool call that the failed work left unfinished a terminal status, using `failed` for calls that did not complete. A failure does not undo the insertion or any side effects the work already had, such as tools that ran. Sending the prompt again submits a new message.
+`error` belongs to the `error` stop reason. Beside any other stop reason it is an unknown field. Clients may show `message` to the user and can handle `code` as they would for an error response: for example, `-32000` (authentication required) can prompt the user to authenticate before sending another prompt.
+
+Before reporting the failure, the Agent **SHOULD** give each tool call that the failed work left unfinished a terminal status, using `failed` for calls that did not complete. Listed [background work](#background-work), and tool calls that reference a listed terminal, are not part of the failed work and keep running. A failure does not undo the insertion or any side effects the work already had, such as tools that ran. Sending the prompt again submits a new message.
 
 The `error` stop reason is only for failures that end foreground work:
@@ -844,7 +893,7 @@
 * A failure in background activity while the Agent is `idle` is not a stop reason, since no foreground work ended.
 
-Clients detect a lost connection or an exited Agent process themselves; no update can report them.
-
-## Session States
+Clients detect a lost connection or an exited Agent process themselves. No update can report them.
+
+## Session states
 
 `state_update` is a snapshot of the session's aggregate foreground activity,
@@ -864,9 +913,9 @@
 Foreground work is blocked on user action.
 
-Background activity **MAY** continue and emit other `session/update` notifications while the Agent reports `idle`. These notifications do not change the state.
+Background activity **MAY** continue and emit other `session/update` notifications while the Agent reports `idle`. These notifications do not change the state. Each state may carry a [`background`](#background-work) list of that work.
 
 Unless the Client has advertised support for a custom or future state, Agents **MUST** still report `running`, `requires_action`, and `idle` where the [state transitions](#state-transitions) require them. A Client that receives a state it doesn't recognize **MUST NOT** treat it as `idle` or present the previous state as confirmed, and shows a generic busy state until a known state arrives.
 
-### Initial State and Synchronization
+### Initial state and synchronization
 
 New sessions default to `idle` until a state update reports otherwise. State
@@ -883,5 +932,5 @@
 for ordering and pending interactions.
 
-### State Transitions
+### State transitions
 
 The table describes live state reporting between the three standard states.
@@ -913,5 +962,5 @@
 and **MUST** use `cancelled` when confirming foreground cancellation.
 
-### Waiting for User Action
+### Waiting for user action
 
 `requires_action` means the foreground workflow as a whole is blocked on user
@@ -930,5 +979,5 @@
 use them to resume that work.
 
-### Work Boundaries and Local Commands
+### Work boundaries and local commands
 
 When no foreground activity remains, the Agent **MUST** report `idle`. If
@@ -937,6 +986,5 @@
 therefore have an idle boundary, not a continuous `running` state. Completing
 an individual prompt, command, or tool call while other foreground activity
-continues does not require an idle boundary. This does not require Agents to
-support prompts while work is active.
+continues does not require an idle boundary. For prompts sent while work is active, see [Prompts During Active Work](#prompts-during-active-work).
 
 Handling an accepted prompt, including a local slash command that performs no
@@ -947,5 +995,5 @@
 insertion. See [Insertion and ordering](#insertion-and-ordering).
 
-### Lifecycle Examples
+### Lifecycle examples
 
 These examples illustrate the lifecycle. Blocked-state examples assume the Agent
@@ -992,16 +1040,11 @@
 ```
 
-`session/cancel` covers foreground work and prompts the Agent has not yet inserted. The Agent **MUST** answer those prompts with `-32800`, as described in [request cancellation](https://agentclientprotocol.com/protocol/v2/cancellation.md). Once a message is inserted, its prompt request still succeeds with its `messageId`; cancellation does not undo that insertion. Background work is not covered, but the Agent **MAY** stop it too.
-
-The Client **SHOULD** preemptively mark all non-finished tool calls pertaining to the current active work as `cancelled` as soon as it sends the `session/cancel` notification.
-
-The Client **MUST** respond to pending `session/request_permission` requests in
-the cancelled session with the `cancelled` outcome. Requests already answered
-do not require another response. The Client can't tell foreground requests from
-background ones, so this covers every pending request in the session; the Agent
-treats `cancelled` for background work as a denial. For selective cancellation of related
-elicitation requests, see [Elicitation Cancellation](https://agentclientprotocol.com/protocol/v2/elicitation.md#session-cancellation).
-
-When the Agent receives this notification, it **SHOULD** stop all language model requests and all tool call invocations as soon as possible.
+`session/cancel` covers foreground work and prompts received before it that the Agent has not yet inserted. The Agent **MUST** answer the covered prompts with `-32800`, as described in [request cancellation](https://agentclientprotocol.com/protocol/v2/cancellation.md). A `session/prompt` received after `session/cancel` is not cancelled by it. Once a message is inserted, its prompt request still succeeds with its `messageId`. Cancellation does not undo that insertion. Work in the latest [`background`](#background-work) list is not covered and keeps running. The Agent **MAY** stop background activity it does not list.
+
+The Client **SHOULD** preemptively mark all non-finished tool calls pertaining to the current active work as `cancelled` as soon as it sends the `session/cancel` notification. It **SHOULD** skip tool calls in the latest `background` list and tool calls that reference a listed terminal. This mark is a local display hint: the Agent gives those tool calls their [final status](https://agentclientprotocol.com/protocol/v2/tool-calls.md#status), and its updates replace the mark.
+
+When the Agent stops the cancelled foreground work, it **MUST** stop waiting for that work's pending `session/request_permission` requests and treat them as not approved. It **SHOULD** cancel each of them with [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation) so the Client can dismiss the prompt. The Client **MAY** answer a request it knows belongs to the cancelled work with the `cancelled` outcome without waiting for `$/cancel_request`. Permission requests for work in the latest `background` list are not affected. For elicitation requests, see [Elicitation Cancellation](https://agentclientprotocol.com/protocol/v2/elicitation.md#session-cancellation).
+
+When the Agent receives this notification, it **SHOULD** stop all language model requests and all tool call invocations of the cancelled foreground work as soon as possible.
 
 A response can race with `session/cancel` before cancellation completes. After
@@ -1029,6 +1072,2 @@
 
 The Client **SHOULD** still accept tool call updates received after sending `session/cancel`.
-
-***
-
-After the Agent reports `idle`, the Client may send another `session/prompt` to continue the conversation, building on the established session context.
```

## `protocol-v2/schema.md`

```diff
--- 
+++ 
@@ -20,6 +20,6 @@
 Authenticates the client using the specified authentication method.
 
-Agents MUST support this method when their `initialize` response advertised
-at least one valid authentication method. Clients MUST call this method only
+Agents MUST support this method when their `initialize` response included
+a non-empty `authMethods` list. Clients MUST call this method only
 with a method whose type defines a protocol-driven login flow, and MUST NOT
 call it when `authMethods` was omitted or empty.
@@ -39,6 +39,6 @@
 Specifies which authentication method to use.
 
-Agents MUST support this method when their `initialize` response advertised
-at least one valid authentication method. Clients MUST NOT call this method
+Agents MUST support this method when their `initialize` response included
+a non-empty `authMethods` list. Clients MUST NOT call this method
 when `authMethods` was omitted or empty.
 
@@ -51,9 +51,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**methodId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 The ID of the authentication method to use.
@@ -72,5 +72,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -80,6 +80,6 @@
 Logs out of the current authenticated state.
 
-Agents MUST support this method when their `initialize` response advertised
-at least one valid authentication method. Clients MUST NOT call this method
+Agents MUST support this method when their `initialize` response included
+a non-empty `authMethods` list. Clients MUST NOT call this method
 when `authMethods` was omitted or empty.
 
@@ -94,6 +94,6 @@
 Terminates the current authenticated session.
 
-Agents MUST support this method when their `initialize` response advertised
-at least one valid authentication method. Clients MUST NOT call this method
+Agents MUST support this method when their `initialize` response included
+a non-empty `authMethods` list. Clients MUST NOT call this method
 when `authMethods` was omitted or empty.
 
@@ -106,5 +106,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -122,5 +122,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -130,5 +130,5 @@
 Establishes the connection with a client and negotiates protocol capabilities.
 
-This method is called once at the beginning of the connection to:
+This method is called at the beginning of the connection, before any other request, to:
 
 * Negotiate the protocol version to use
@@ -136,4 +136,7 @@
 * Determine available authentication methods
 
+The Client may repeat it before its first other request. The latest successful
+`initialize` is authoritative.
+
 The agent should respond with its supported protocol version and capabilities.
 
@@ -156,9 +159,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**capabilities**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**capabilities** `[ClientCapabilities](#clientcapabilities)`
 
 Capabilities supported by the client.
@@ -166,9 +169,9 @@
 * Default: `{}`
 
-**info** *required*
+**info** `[Implementation](#implementation)` *required*
 
 Information about the implementation sending this initialize request.
 
-**protocolVersion** *required*
+**protocolVersion** `[ProtocolVersion](#protocolversion)` *required*
 
 The latest protocol version supported by the client.
@@ -190,17 +193,17 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**authMethods**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**authMethods** `[AuthMethod\[\]](#authmethod)`
 
 Authentication methods supported by the agent.
 
 Optional. Omitted or empty means the agent does not advertise the
-authentication method surface. Supplying one or more methods means
+`auth/login` and `auth/logout` methods. Supplying one or more methods means
 the agent MUST support both `auth/login` and `auth/logout`.
 
-**capabilities**
+**capabilities** `[AgentCapabilities](#agentcapabilities)`
 
 Capabilities supported by the agent.
@@ -208,9 +211,9 @@
 * Default: `{}`
 
-**info** *required*
+**info** `[Implementation](#implementation)` *required*
 
 Information about the implementation sending this initialize response.
 
-**protocolVersion** *required*
+**protocolVersion** `[ProtocolVersion](#protocolversion)` *required*
 
 The highest protocol version supported by the agent that is at or below
@@ -225,8 +228,14 @@
 Cancels a session's foreground work and its prompts not yet inserted.
 
-Background work is not covered, but the Agent MAY stop it too.
+Work in the latest `background` list is not covered and keeps running. The
+Agent MAY stop background activity it does not list.
 
 Upon receiving this notification, the Agent SHOULD stop all language model
-requests and all tool call invocations as soon as possible.
+requests and all tool call invocations of the cancelled foreground work as soon
+as possible.
+
+The Agent MUST stop waiting for pending `session/request_permission` requests of
+the cancelled work and treat them as not approved. It SHOULD cancel each of them
+with `$/cancel_request`.
 
 After all ongoing operations have been successfully aborted and pending
@@ -262,9 +271,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to cancel operations for.
@@ -274,6 +283,6 @@
 Closes an active session and frees up any resources associated with it.
 
-The agent must cancel any ongoing work (as if `session/cancel` was called)
-and then free up any resources associated with the session.
+The Agent MUST cancel any ongoing work as if `session/cancel` was called, stop the
+session's background work, and then free the resources associated with the session.
 
 #### CloseSessionRequest
@@ -281,7 +290,11 @@
 Request parameters for closing an active session.
 
-The agent **must** cancel any ongoing work related to the session (treat it
-as if `session/cancel` was called) and then free up any resources associated
-with the session.
+The Agent MUST cancel any ongoing work related to the session as if `session/cancel`
+was called, then free the resources associated with the session. Unlike `session/cancel`,
+closing also stops the session's background work. After the close response, the Agent
+sends no other messages for the session on that connection.
+
+Closing a session that does not exist or is not active SHOULD succeed, and Clients SHOULD
+treat a `-32002` response as a successful close.
 
 When closing cancels active foreground work, the Agent MUST send the final
@@ -290,6 +303,6 @@
 does not itself require another idle update.
 
-Closing may also cancel pending `session/prompt` requests, including queued
-prompts. If closing prevents a prompt's user message from being inserted, the
+Closing also cancels pending `session/prompt` requests whose messages have not
+been inserted, including held prompts. If closing prevents a prompt's user message from being inserted, the
 Agent MUST answer that request with `-32800` (Request Cancelled). If the message
 has already been inserted, the Agent MUST respond successfully with its
@@ -304,9 +317,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to close.
@@ -324,5 +337,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -348,9 +361,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to delete.
@@ -368,5 +381,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -390,9 +403,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**cursor**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**cursor** `[SessionListCursor](#sessionlistcursor) | null`
 
 Opaque cursor token from a previous response's nextCursor field for cursor-based pagination
@@ -400,9 +413,9 @@
 Omitted and `null` are equivalent and mean the first page is requested.
 
-**cwd**
+**cwd** `[AbsolutePath](#absolutepath) | null`
 
 Filter sessions by working directory. Must be an absolute path.
 
-Only sessions whose `cwd` is this same directory match; subdirectories and
+Only sessions whose `cwd` is this same directory match. Subdirectories and
 `additionalDirectories` don't. Agents MAY normalize paths when comparing.
 
@@ -421,15 +434,15 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**nextCursor**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**nextCursor** `[SessionListCursor](#sessionlistcursor) | null`
 
 Opaque cursor token. If present, pass this in the next request's cursor parameter
 to fetch the next page. Omitted and `null` are equivalent and mean there are no more
-results.
-
-**sessions** *required*
+results. An empty string is a valid cursor, not the end of results.
+
+**sessions** `[SessionInfo\[\]](#sessioninfo)` *required*
 
 Array of session information objects.
@@ -465,9 +478,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**additionalDirectories**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**additionalDirectories** `[AbsolutePath\[\]](#absolutepath)`
 
 Additional workspace roots for this session. Each path must be absolute.
@@ -477,9 +490,9 @@
 additional roots are activated for the new session.
 
-**cwd** *required*
+**cwd** `[AbsolutePath](#absolutepath)` *required*
 
 The working directory for this session. Must be an absolute path.
 
-**mcpServers**
+**mcpServers** `[McpServer\[\]](#mcpserver)`
 
 List of MCP (Model Context Protocol) servers the agent should connect to.
@@ -503,21 +516,25 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**availableCommands**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)`
 
 Initial commands the agent can execute in this session.
 
 Optional. Omitted or empty means no initial commands are advertised.
-Senders MUST use an array, not `null`; receivers treat `null` like omission.
+Senders MUST use an array, not `null`. Receivers treat `null` like omission.
 Later `available_commands_update` notifications replace this list.
 
-**configOptions**
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)`
 
 Initial session configuration options.
 
-**sessionId** *required*
+Optional. Omitted or empty means no config options are advertised.
+Senders MUST use an array, not `null`. Receivers treat `null` like omission.
+Later `config_option_update` notifications replace this list.
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 Unique identifier for the created session.
@@ -534,6 +551,6 @@
 processing to finish.
 
-The Agent reports the user message with the same ID through `session/update`;
-this notification may arrive before or after the response, but neither may
+The Agent reports the user message with the same ID through `session/update`.
+This notification may arrive before or after the response, but neither may
 precede insertion. Processing state, output, tool calls, and completion are
 also reported through session updates.
@@ -541,5 +558,5 @@
 An error response means the user message was not inserted. Once it is
 inserted, the Agent MUST NOT answer with an error, even if the work fails
-before the response is sent; it ends that work with the `error` stop reason.
+before the response is sent. It ends that work with the `error` stop reason.
 
 A rejected submission produces no user-message updates. Foreground state
@@ -565,9 +582,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**prompt** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**prompt** `[ContentBlock\[\]](#contentblock)` *required*
 
 The blocks of content that compose the user's message.
@@ -585,5 +602,8 @@
 pieces of context from sources the agent may not have access to.
 
-**sessionId** *required*
+Clients MUST NOT send an empty array. Agents MAY reject one with `-32602` without
+inserting it.
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to send this user message to
@@ -593,5 +613,5 @@
 Response acknowledging that a user prompt was inserted into the ACP conversation.
 
-This response does not indicate that the prompt was merely received or queued, nor that the
+This response does not indicate that the prompt was merely received or held, nor that the
 agent has finished processing it.
 Processing and completion are reported through `state_update` session updates.
@@ -610,9 +630,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**messageId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**messageId** `[MessageId](#messageid)` *required*
 
 Identifies the user message inserted into the ACP conversation.
@@ -647,9 +667,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**additionalDirectories**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**additionalDirectories** `[AbsolutePath\[\]](#absolutepath)`
 
 Additional workspace roots to activate for this session. Each path must be absolute.
@@ -660,19 +680,19 @@
 the request `cwd` matches the session's `cwd`.
 
-**cwd** *required*
+**cwd** `[AbsolutePath](#absolutepath)` *required*
 
 The working directory for this session. Must be an absolute path.
 
-Clients SHOULD send the session's working directory. Agents that can't resume a session
-in a different directory reject it with `-32602`, and MAY normalize paths when comparing.
-
-**mcpServers**
+Clients MUST send the session's working directory. Agents MAY reject a different directory
+with `-32602`, and MAY normalize paths when comparing.
+
+**mcpServers** `[McpServer\[\]](#mcpserver)`
 
 List of MCP servers to connect to for this session.
 
-The complete set of Client-provided servers; omitted and `[]` mean none. Agents SHOULD
+The complete set of Client-provided servers. Omitted and `[]` mean none. Agents SHOULD
 NOT restore servers from earlier requests.
 
-**replayFrom**
+**replayFrom** `[ReplayFrom](#replayfrom) | null`
 
 Inclusive cursor describing where conversation replay should begin.
@@ -688,5 +708,5 @@
 or resuming without replay.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to resume.
@@ -710,19 +730,23 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**availableCommands**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)`
 
 Initial commands the agent can execute in this session.
 
 Optional. Omitted or empty means no initial commands are advertised.
-Senders MUST use an array, not `null`; receivers treat `null` like omission.
+Senders MUST use an array, not `null`. Receivers treat `null` like omission.
 Later `available_commands_update` notifications replace this list.
 
-**configOptions**
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)`
 
 Initial session configuration options.
+
+Optional. Omitted or empty means no config options are advertised.
+Senders MUST use an array, not `null`. Receivers treat `null` like omission.
+Later `config_option_update` notifications replace this list.
 
 ### session/set\_config\_option
@@ -748,13 +772,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**configId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**configId** `[SessionConfigId](#sessionconfigid)` *required*
 
 The ID of the configuration option to set.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session to set the configuration option for.
@@ -772,5 +796,5 @@
 The discriminator value. Must be `"id"`.
 
-**value** *required*
+**value** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The value ID.
@@ -827,11 +851,130 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**configOptions** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
+
+### terminal/cancel
+
+Stops one terminal's process without cancelling the rest of the session's work.
+
+This method is only available while the terminal advertises `capabilities.cancel`.
+The response means the Agent accepted the cancellation. A `terminal_update` with
+`exitStatus` confirms it.
+
+#### CancelTerminalRequest
+
+Request parameters for cancelling one terminal.
+
+Clients MUST NOT send it unless the terminal currently advertises `capabilities.cancel`.
+
+The Agent responds once it has accepted the cancellation. The response does not mean
+the work has stopped. The Agent confirms it with a `terminal_update` that sets
+`exitStatus`. Cancelling stops the process but does not release the terminal, and does
+not change the status of a tool call that references it.
+
+The Agent responds with `-32602` if the terminal is unknown, has already exited, or is not
+cancellable. Cancelling a terminal does not change the foreground state by itself.
+
+See protocol docs: [Cancelling Terminals](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-terminals)
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
+
+The ID of the session that owns the terminal.
+
+**terminalId** `[TerminalId](#terminalid)` *required*
+
+The ID of the terminal to cancel.
+
+#### CancelTerminalResponse
+
+Response from cancelling a terminal.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+### tool\_call/cancel
+
+Cancels one tool call without cancelling the rest of the session's work.
+
+This method is only available while the tool call advertises `capabilities.cancel`.
+The response means the Agent accepted the cancellation. A final `tool_call_update`
+confirms it.
+
+#### CancelToolCallRequest
+
+Request parameters for cancelling one tool call.
+
+Clients MUST NOT send it unless the tool call currently advertises `capabilities.cancel`.
+
+The Agent responds once it has accepted the cancellation. The response does not mean
+the work has stopped. The Agent confirms it with a `tool_call_update` to a final
+status: normally `cancelled`, or `completed` or `failed` if the work finished first.
+
+The Agent responds with `-32602` if the tool call is unknown, already final, or not
+cancellable. Cancelling a tool call does not change the foreground state by itself.
+
+See protocol docs: [Cancelling Tool Calls](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-tool-calls)
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
+
+The ID of the session that owns the tool call.
+
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
+
+The ID of the tool call to cancel.
+
+#### CancelToolCallResponse
+
+Response from cancelling a tool call.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
 ## Client
@@ -863,9 +1006,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**elicitationId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The ID of the elicitation that completed.
@@ -905,5 +1048,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -925,5 +1068,5 @@
 The discriminator value. Must be `"form"`.
 
-**requestedSchema** *required*
+**requestedSchema** `[ElicitationSchema](#elicitationschema)` *required*
 
 A JSON Schema describing the form fields to present to the user.
@@ -937,9 +1080,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -955,5 +1098,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -965,5 +1108,5 @@
 **Properties**
 
-**elicitationId** *required*
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The unique identifier for this elicitation.
@@ -987,9 +1130,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -1005,5 +1148,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -1039,9 +1182,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -1057,5 +1200,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -1073,5 +1216,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1145,6 +1288,7 @@
 to the user and return their decision.
 
-If the client cancels active session work via `session/cancel`, it MUST
-respond to this request with the `cancelled` outcome.
+After `session/cancel`, the agent stops waiting for requests of the cancelled
+foreground work and SHOULD cancel them with `$/cancel_request`. The client
+answers a cancelled request with the `cancelled` outcome.
 
 See protocol docs: [Requesting Permission](https://agentclientprotocol.com/protocol/v2/tool-calls.md#requesting-permission)
@@ -1166,5 +1310,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1178,14 +1322,14 @@
 permission description was provided.
 
-**options** *required*
+**options** `[PermissionOption\[\]](#permissionoption)` *required*
 
 Available permission options for the user to choose from.
 Must contain at least one option.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID for this request.
 
-**subject**
+**subject** `[RequestPermissionSubject](#requestpermissionsubject) | null`
 
 Optional structured context about the operation requiring permission.
@@ -1212,9 +1356,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**outcome** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**outcome** `[RequestPermissionOutcome](#requestpermissionoutcome)` *required*
 
 The user's decision on the permission request.
@@ -1251,13 +1395,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The ID of the session this update pertains to.
 
-**update** *required*
+**update** `[SessionUpdate](#sessionupdate)` *required*
 
 The actual update content.
@@ -1283,8 +1427,11 @@
 1. MAY cancel the corresponding request activity and all nested activities
 2. MAY send any pending notifications.
-3. MUST send one of these responses for the original request:
-
-* Valid response with appropriate data (partial results or cancellation marker)
-* Error response with code `-32800` (Cancelled)
+3. MUST still send a response for the original request. If the request already finished
+   or is not cancelled, that is its normal response. If it is cancelled, it is either the
+   method's defined cancellation result (for example an inserted `session/prompt`, or a
+   `cancelled` permission outcome) or an error with code `-32800` (Request Cancelled).
+
+Receivers MUST ignore this notification for an unknown or already-answered request ID,
+and MUST NOT send a second response for it.
 
 See protocol docs: [Cancellation](https://agentclientprotocol.com/protocol/v2/cancellation.md)
@@ -1304,15 +1451,19 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**requestId** *required*
-
-The ID of the request to cancel.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**requestId** `[RequestId](#requestid)` *required*
+
+The ID of the request to cancel: a request that the sender of this notification issued.
+Receivers match it only against requests they received from that sender.
 
 ## AbsolutePath
 
 An absolute filesystem path used by the protocol.
+
+Uses the native syntax of the machine the Agent runs on, such as `/home/user/project`,
+`C:\Users\user\project`, or `\\server\share\project`. It is not a URI.
 
 **Type:** `string`
@@ -1334,5 +1485,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1355,9 +1506,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**auth**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**auth** `[AgentAuthCapabilities](#agentauthcapabilities) | null`
 
 Authentication-related extension capabilities supported by the agent.
@@ -1365,13 +1516,13 @@
 Optional. Omitted and `null` are equivalent and mean the agent does not advertise any
 authentication-related extensions. This field does not advertise support
-for `auth/login` or `auth/logout`; those methods are advertised by a
+for `auth/login` or `auth/logout`. Those methods are advertised by a
 non-empty `authMethods` list in the `initialize` response.
 
-**session**
+**session** `[SessionCapabilities](#sessioncapabilities) | null`
 
 Session capabilities supported by the agent.
 
 Optional. Omitted and `null` are equivalent and mean the agent does not support the
-`session/*` method surface. Supplying `\{\}` means the agent supports the
+`session/*` methods. Supplying `\{\}` means the agent supports the
 baseline session methods: `session/new`, `session/list`,
 `session/resume`, `session/close`, `session/prompt`, `session/cancel`,
@@ -1385,6 +1536,6 @@
 an omitted field leaves existing message content unchanged, `null` clears the
 value, and a concrete array replaces the previous value. For a new
-`messageId`, omitted fields use client defaults. `content` is replaced as a
-whole array; send `[]` or `null` to clear it.
+`messageId`, omitted `content` starts empty. `content` is replaced as a
+whole array. Send `[]` or `null` to clear it.
 
 Message updates and chunks are applied in the order they are received. When
@@ -1401,17 +1552,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message.
@@ -1424,6 +1575,6 @@
 an omitted field leaves existing thought content unchanged, `null` clears the
 value, and a concrete array replaces the previous value. For a new
-`messageId`, omitted fields use client defaults. `content` is replaced as a
-whole array; send `[]` or `null` to clear it.
+`messageId`, omitted `content` starts empty. `content` is replaced as a
+whole array. Send `[]` or `null` to clear it.
 
 Message updates and chunks are applied in the order they are received. When
@@ -1440,17 +1591,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this thought message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the thought message.
@@ -1468,9 +1619,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**audience**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**audience** `[Role\[\]](#role) | null`
 
 Intended recipients for this content, such as the user or assistant.
@@ -1482,13 +1633,12 @@
 Timestamp indicating when the underlying resource was last modified.
 
-Must be an RFC 3339 formatted string (e.g., "2025-01-12T15:00:58Z").
+Should be an ISO 8601 formatted string (e.g., "2025-01-12T15:00:58Z"), as in MCP.
 
 Omitted and `null` are equivalent and mean the modification time is not reported.
 
-* Format: `date-time`
-
 **priority** `number | null`
 
-Relative importance of this content when clients choose what to surface.
+Relative importance of this content when clients choose what to surface, from 0 (least
+important) to 1 (most important).
 
 Omitted and `null` are equivalent and mean no priority is specified.
@@ -1511,9 +1661,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -1527,5 +1677,5 @@
 * Content encoding: `base64`
 
-**mimeType** *required*
+**mimeType** `[MediaType](#mediatype)` *required*
 
 MIME type describing the encoded media payload.
@@ -1550,9 +1700,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**args**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**args** `"string"[]`
 
 Additional arguments to append to the configured agent invocation for terminal auth.
@@ -1560,9 +1710,9 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 Omitted and `null` are equivalent and mean no description is provided.
 
-**env**
+**env** `[EnvVariable\[\]](#envvariable)`
 
 Additional environment variables to set on the configured agent invocation for terminal auth.
@@ -1570,5 +1720,5 @@
 base launch configuration.
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1594,5 +1744,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1600,9 +1750,9 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 Omitted and `null` are equivalent and mean no description is provided.
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1630,5 +1780,5 @@
 **Properties**
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1660,5 +1810,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1666,9 +1816,9 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 Omitted and `null` are equivalent and mean no description is provided.
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1691,5 +1841,5 @@
 process for the user to authenticate via a TUI. Agents MUST advertise this
 method only when the client enabled its terminal authentication capability.
-A zero exit status signals success; any other termination signals failure.
+A zero exit status signals success. Any other termination signals failure.
 The client MUST NOT pass this method to `auth/login`.
 
@@ -1702,9 +1852,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**args**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**args** `"string"[]`
 
 Additional arguments to append to the configured agent invocation for terminal auth.
@@ -1712,9 +1862,9 @@
 **description** `string | null`
 
-Optional description providing more details about this authentication method.
+Optional human-readable description of this authentication method.
 
 Omitted and `null` are equivalent and mean no description is provided.
 
-**env**
+**env** `[EnvVariable\[\]](#envvariable)`
 
 Additional environment variables to set on the configured agent invocation for terminal auth.
@@ -1722,5 +1872,5 @@
 base launch configuration.
 
-**methodId** *required*
+**methodId** `[AuthMethodId](#authmethodid)` *required*
 
 Unique identifier for this authentication method.
@@ -1748,5 +1898,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1756,5 +1906,5 @@
 Human-readable description of what the command does.
 
-**input**
+**input** `[AvailableCommandInput](#availablecommandinput) | null`
 
 Input for the command if required
@@ -1812,13 +1962,13 @@
 **text** `object`
 
-All text that was typed after the command name is provided as input.
-
-**Properties**
-
-**\_meta** `object | null`
-
-The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+All text after the command name and the whitespace following it is provided as input.
+
+**Properties**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1867,12 +2017,133 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**availableCommands** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)` *required*
 
 Commands the agent can execute.
 
+## BackgroundTerminal
+
+A listed terminal running in the background.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**terminalId** `[TerminalId](#terminalid)` *required*
+
+The ID of the listed terminal.
+
+## BackgroundToolCall
+
+A listed tool call whose work continues in the background.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
+
+The ID of the listed tool call.
+
+## BackgroundWork
+
+One piece of work running independently of the session's foreground work.
+
+Items reference entities the Client already tracks. The Agent MUST announce each item
+before the first snapshot that lists it, and MUST report a terminal's `exitStatus` or a
+tool call's final status before the snapshot that removes it. Each piece of work is
+listed once: process-backed work is listed as its terminal, not also as its tool call.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
+
+**Type:** Union
+
+**terminal** `object`
+
+A process that keeps running after its tool call returned control to the model.
+Live until its `terminal_update` reports `exitStatus`.
+
+**Properties**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**terminalId** `[TerminalId](#terminalid)` *required*
+
+The ID of the listed terminal.
+
+**type** `string` *required*
+
+The discriminator value. Must be `"terminal"`.
+
+**tool\_call** `object`
+
+Work started by a tool call that continues without a process of its own, such as
+a watcher, a workflow, or a scheduled wakeup. `pending` and `paused` tool calls
+stay listed.
+
+**Properties**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
+
+The ID of the listed tool call.
+
+**type** `string` *required*
+
+The discriminator value. Must be `"tool_call"`.
+
+**other** `object`
+
+Custom or future background work.
+
+Values beginning with `_` are reserved for implementation-specific
+extensions. Unknown values that do not begin with `_` are reserved for
+future ACP variants.
+
+An unknown item still means background work is running, even when the Client
+cannot show what it is.
+
+**Properties**
+
+**type** `string` *required*
+
+Custom or future background work type.
+
+Values beginning with `_` are reserved for implementation-specific
+extensions. Unknown values that do not begin with `_` are reserved for
+future ACP variants.
+
 ## BlobResourceContents
 
@@ -1887,5 +2158,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1897,5 +2168,5 @@
 * Content encoding: `base64`
 
-**mimeType**
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -1921,5 +2192,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1955,5 +2226,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -1975,9 +2246,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**terminal**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**terminal** `[TerminalAuthCapabilities](#terminalauthcapabilities) | null`
 
 Whether the client supports `terminal` authentication methods.
@@ -2005,9 +2276,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**auth**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**auth** `[ClientAuthCapabilities](#clientauthcapabilities) | null`
 
 Authentication capabilities supported by the client.
@@ -2018,5 +2289,5 @@
 authentication-method extensions.
 
-**elicitation**
+**elicitation** `[ElicitationCapabilities](#elicitationcapabilities) | null`
 
 Elicitation capabilities supported by the client.
@@ -2040,5 +2311,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -2048,5 +2319,5 @@
 Human-readable description of what the command does.
 
-**input**
+**input** `[AvailableCommandInput](#availablecommandinput) | null`
 
 Input for the command if required
@@ -2072,5 +2343,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -2080,13 +2351,13 @@
 The command that would be run if permission is granted.
 
-**cwd** *required*
+**cwd** `[AbsolutePath](#absolutepath)` *required*
 
 The absolute working directory for the command.
 
-**terminalId**
+**terminalId** `[TerminalId](#terminalid) | null`
 
 The associated terminal, when already known. Omitted and `null` are equivalent.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 The associated tool call, when known. Omitted and `null` are equivalent.
@@ -2140,14 +2411,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 ID of the compaction whose summary receives this content.
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 One content block to append.
@@ -2170,13 +2441,13 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 The Agent-owned ID of this compaction, unique within the session.
@@ -2186,9 +2457,9 @@
 Human-readable error details for the compaction.
 
-**status** *required*
+**status** `[CompactionStatus](#compactionstatus)` *required*
 
 Current lifecycle status.
 
-**summary**
+**summary** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement user-displayable summary content for the compaction.
@@ -2206,9 +2477,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**configOptions** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
@@ -2226,9 +2497,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**content** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**content** `[ContentBlock](#contentblock)` *required*
 
 The actual content block.
@@ -2237,7 +2508,4 @@
 
 Content blocks represent displayable information in the Agent Client Protocol.
-
-They provide a structured way to handle various types of user-facing content—whether
-it's text from language models, images for analysis, or embedded resources for context.
 
 Content blocks appear in:
@@ -2248,6 +2516,6 @@
 * Progress updates and results from tool calls
 
-This structure is compatible with the Model Context Protocol (MCP), enabling
-agents to seamlessly forward content from MCP tool outputs without transformation.
+This structure is compatible with the Model Context Protocol (MCP), so agents can
+forward content from MCP tool outputs without transformation.
 
 See protocol docs: [Content](https://agentclientprotocol.com/protocol/v2/content.md)
@@ -2269,9 +2537,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2299,9 +2567,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2315,5 +2583,5 @@
 * Content encoding: `base64`
 
-**mimeType** *required*
+**mimeType** `[MediaType](#mediatype)` *required*
 
 MIME type describing the encoded media payload.
@@ -2343,9 +2611,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2359,5 +2627,5 @@
 * Content encoding: `base64`
 
-**mimeType** *required*
+**mimeType** `[MediaType](#mediatype)` *required*
 
 MIME type describing the encoded media payload.
@@ -2369,5 +2637,5 @@
 **resource\_link** `object`
 
-References to resources that the agent can access.
+References to resources that the receiver may be able to read.
 
 All agents MUST support resource links in prompts.
@@ -2379,9 +2647,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2395,5 +2663,5 @@
 Omitted and `null` are equivalent and mean no description is provided.
 
-**icons**
+**icons** `[Icon\[\]](#icon) | null`
 
 Optional set of sized icons that the client can display in a user interface.
@@ -2401,5 +2669,5 @@
 Omitted and `null` are equivalent and mean no icons are provided.
 
-**mimeType**
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -2449,9 +2717,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -2459,5 +2727,5 @@
 Omitted and `null` are equivalent and mean no annotations are provided.
 
-**resource** *required*
+**resource** `[EmbeddedResourceResource](#embeddedresourceresource)` *required*
 
 Embedded resource payload, either text or binary data.
@@ -2503,14 +2771,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message this chunk belongs to.
@@ -2531,5 +2799,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -2563,9 +2831,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**changes** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**changes** `[DiffChange\[\]](#diffchange)` *required*
 
 Structured file changes described by this diff.
@@ -2573,5 +2841,5 @@
 Clients can use this field without parsing patch text to determine affected paths.
 
-**patch**
+**patch** `[DiffPatch](#diffpatch) | null`
 
 Renderable patch text for some or all of the structured changes.
@@ -2595,9 +2863,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**fileType**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**fileType** `[DiffFileType](#difffiletype) | null`
 
 File content kind after the operation (for `delete`, of the deleted file).
@@ -2605,5 +2873,5 @@
 Omitted and `null` are equivalent and mean the content kind is unknown.
 
-**mimeType**
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type of the file contents after the operation (for `delete`, of the deleted file).
@@ -2623,5 +2891,5 @@
 The discriminator value. Must be `"add"`.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path for the operation.
@@ -2637,5 +2905,5 @@
 The discriminator value. Must be `"delete"`.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path for the operation.
@@ -2651,5 +2919,5 @@
 The discriminator value. Must be `"modify"`.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path for the operation.
@@ -2661,5 +2929,5 @@
 **Properties**
 
-**oldPath** *required*
+**oldPath** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path before the operation.
@@ -2669,5 +2937,5 @@
 The discriminator value. Must be `"move"`.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path after the operation.
@@ -2679,5 +2947,5 @@
 **Properties**
 
-**oldPath** *required*
+**oldPath** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path before the operation.
@@ -2687,5 +2955,5 @@
 The discriminator value. Must be `"copy"`.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path after the operation.
@@ -2751,9 +3019,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**format** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**format** `[DiffPatchFormat](#diffpatchformat)` *required*
 
 Patch format. The only ACP-defined value is `git_patch`.
@@ -2779,5 +3047,6 @@
 names the missing side of an added or deleted file in the `---` and
 `+++` lines, and paths with unusual characters are quoted as Git quotes
-them. Surrounding commit metadata and email envelopes MUST NOT be
+them. Each path, once unquoted, is the same native absolute path string as
+the matching `changes` entry. Surrounding commit metadata and email envelopes MUST NOT be
 included.
 
@@ -2798,5 +3067,5 @@
 **Properties:**
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path for the operation.
@@ -2810,9 +3079,9 @@
 **Properties:**
 
-**oldPath** *required*
+**oldPath** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path before the operation.
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path after the operation.
@@ -2844,9 +3113,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**form**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**form** `[ElicitationFormCapabilities](#elicitationformcapabilities) | null`
 
 Whether the client supports form-based elicitation.
@@ -2855,5 +3124,5 @@
 Supplying `\{\}` explicitly advertises form support.
 
-**url**
+**url** `[ElicitationUrlCapabilities](#elicitationurlcapabilities) | null`
 
 Whether the client supports URL-based elicitation.
@@ -2909,5 +3178,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -2921,5 +3190,5 @@
 **Shared properties:**
 
-**requestedSchema** *required*
+**requestedSchema** `[ElicitationSchema](#elicitationschema)` *required*
 
 A JSON Schema describing the form fields to present to the user.
@@ -2933,9 +3202,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -2951,5 +3220,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -2981,5 +3250,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -2997,5 +3266,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**enum**
+**enum** `"string"[] | null`
 
 Enum values for untitled single-select enums.
@@ -3004,5 +3273,5 @@
 declared by `enum`.
 
-**format**
+**format** `[StringFormat](#stringformat) | null`
 
 String format.
@@ -3026,5 +3295,5 @@
 * Minimum: `0`
 
-**oneOf**
+**oneOf** `[EnumOption\[\]](#enumoption) | null`
 
 Titled enum options for titled single-select enums.
@@ -3061,5 +3330,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3109,5 +3378,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3157,5 +3426,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3193,9 +3462,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**default**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**default** `"string"[] | null`
 
 Default selected values.
@@ -3209,5 +3478,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**items** *required*
+**items** `[MultiSelectItems](#multiselectitems)` *required*
 
 The items definition describing allowed values.
@@ -3270,5 +3539,5 @@
 **Properties:**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -3289,5 +3558,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3299,11 +3568,9 @@
 Optional. Omitted and `null` are equivalent and mean no schema description is provided.
 
-**properties** `object`
+**properties** `object` *required*
 
 Property definitions (must be primitive types).
 
-* Default: `{}`
-
-**required**
+**required** `"string"[] | null`
 
 List of required property names.
@@ -3317,10 +3584,7 @@
 Optional. Omitted and `null` are equivalent and mean no title is provided.
 
-**type**
-
-Type discriminator. Always `"object"`. Omitted means `"object"`; any other value is
-rejected.
-
-* Default: `"object"`
+**type** `[ElicitationSchemaType](#elicitationschematype)` *required*
+
+Type discriminator. Always `"object"`. Any other value is rejected.
 
 ## ElicitationSchemaType
@@ -3346,9 +3610,9 @@
 **Properties:**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -3371,5 +3635,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3383,5 +3647,5 @@
 **Shared properties:**
 
-**elicitationId** *required*
+**elicitationId** `[ElicitationId](#elicitationid)` *required*
 
 The unique identifier for this elicitation.
@@ -3401,9 +3665,9 @@
 **Properties**
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session this elicitation is tied to.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 Optional tool call within the session.
@@ -3419,5 +3683,5 @@
 **Properties**
 
-**requestId** *required*
+**requestId** `[RequestId](#requestid)` *required*
 
 The pending Client-to-Agent request this elicitation is tied to.
@@ -3435,9 +3699,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -3445,5 +3709,5 @@
 Omitted and `null` are equivalent and mean no annotations are provided.
 
-**resource** *required*
+**resource** `[EmbeddedResourceResource](#embeddedresourceresource)` *required*
 
 Embedded resource payload, either text or binary data.
@@ -3465,9 +3729,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**mimeType**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -3495,5 +3759,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3505,5 +3769,5 @@
 * Content encoding: `base64`
 
-**mimeType**
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -3529,5 +3793,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3559,5 +3823,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3584,10 +3848,10 @@
 **Properties:**
 
-**code** *required*
+**code** `[ErrorCode](#errorcode)` *required*
 
 A number indicating the error type that occurred.
 This must be an integer as defined in the JSON-RPC specification.
 
-**data**
+**data** `[ErrorData](#errordata) | null`
 
 Optional primitive or structured value that contains additional information about the error.
@@ -3673,13 +3937,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**requested** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**requested** `[ProtocolVersion](#protocolversion)` *required*
 
 The protocol version the Client requested.
 
-**supported** *required*
+**supported** `[ProtocolVersion\[\]](#protocolversion)` *required*
 
 The protocol versions the Agent supports.
@@ -3693,9 +3957,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID from the request.
@@ -3711,5 +3975,5 @@
 **Properties:**
 
-**error**
+**error** `[Error](#error) | null`
 
 The failure, as a JSON-RPC error object.
@@ -3754,5 +4018,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -3778,9 +4042,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**mimeType**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**mimeType** `[MediaType](#mediatype) | null`
 
 Optional MIME type override if the source MIME type is missing or generic.
@@ -3788,5 +4052,5 @@
 Omitted and `null` are equivalent and mean the source MIME type is used.
 
-**sizes**
+**sizes** `"string"[] | null`
 
 Optional array of strings that specify sizes at which the icon can be used.
@@ -3800,9 +4064,11 @@
 **src** `string` *required*
 
-A standard URI pointing to an icon resource.
+A standard URI pointing to an icon resource. MUST be an `https:` or `data:` URI.
+Clients reject other schemes, fetch without credentials, and do not follow
+scheme- or origin-changing redirects.
 
 * Format: `uri`
 
-**theme**
+**theme** `[IconTheme](#icontheme) | null`
 
 Optional theme this icon is designed for.
@@ -3851,7 +4117,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **stopReason** `string | null`
@@ -3889,5 +4166,5 @@
 
 The active work ended because the agent reached the maximum number of
-allowed agent requests before returning idle.
+model requests for the foreground work.
 
 **Properties**
@@ -3931,10 +4208,10 @@
 
 This includes pre-insertion foreground work. A prompt failure before
-insertion also requires an error response to `session/prompt`; after
+insertion also requires an error response to `session/prompt`. After
 insertion, the prompt's response remains successful.
 
 **Properties**
 
-**error**
+**error** `[Error](#error) | null`
 
 The failure, as a JSON-RPC error object.
@@ -3985,9 +4262,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -4001,5 +4278,5 @@
 * Content encoding: `base64`
 
-**mimeType** *required*
+**mimeType** `[MediaType](#mediatype)` *required*
 
 MIME type describing the encoded media payload.
@@ -4027,5 +4304,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4034,9 +4311,9 @@
 
 Intended for programmatic or logical use, but can be used as a display
-name fallback if title isn’t present.
+name fallback if title isn't present.
 
 **title** `string | null`
 
-Intended for UI and end-user contexts — optimized to be human-readable
+Intended for UI and end-user contexts and optimized to be human-readable
 and easily understood.
 
@@ -4062,5 +4339,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4108,9 +4385,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**http**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**http** `[McpHttpCapabilities](#mcphttpcapabilities) | null`
 
 Agent supports `http` MCP servers.
@@ -4119,5 +4396,5 @@
 Supplying `\{\}` means the agent supports HTTP MCP server transports.
 
-**stdio**
+**stdio** `[McpStdioCapabilities](#mcpstdiocapabilities) | null`
 
 Agent supports `stdio` MCP servers.
@@ -4140,5 +4417,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4167,11 +4444,12 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**headers**
-
-HTTP headers to set when making requests to the MCP server.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**headers** `[HttpHeader\[\]](#httpheader)`
+
+HTTP headers to set when making requests to the MCP server. Headers the MCP transport
+defines are owned by the transport, and Agents use the transport's values for them.
 
 **name** `string` *required*
@@ -4201,19 +4479,20 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**args**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**args** `"string"[]`
 
 Command-line arguments to pass to the MCP server.
 
-**command** *required*
+**command** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path to the MCP server executable.
 
-**env**
-
-Environment variables to set when launching the MCP server.
+**env** `[EnvVariable\[\]](#envvariable)`
+
+Environment variables to set when launching the MCP server. Names SHOULD be unique.
+Agents MAY reject duplicates with `-32602`, and otherwise the last entry wins.
 
 **name** `string` *required*
@@ -4260,11 +4539,12 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**headers**
-
-HTTP headers to set when making requests to the MCP server.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**headers** `[HttpHeader\[\]](#httpheader)`
+
+HTTP headers to set when making requests to the MCP server. Headers the MCP transport
+defines are owned by the transport, and Agents use the transport's values for them.
 
 **name** `string` *required*
@@ -4290,19 +4570,20 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**args**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**args** `"string"[]`
 
 Command-line arguments to pass to the MCP server.
 
-**command** *required*
+**command** `[AbsolutePath](#absolutepath)` *required*
 
 Absolute path to the MCP server executable.
 
-**env**
-
-Environment variables to set when launching the MCP server.
+**env** `[EnvVariable\[\]](#envvariable)`
+
+Environment variables to set when launching the MCP server. Names SHOULD be unique.
+Agents MAY reject duplicates with `-32602`, and otherwise the last entry wins.
 
 **name** `string` *required*
@@ -4324,5 +4605,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4360,9 +4641,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**enum** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**enum** `"string"[]` *required*
 
 Allowed enum values. Must contain at least one value.
@@ -4398,9 +4679,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**anyOf** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**anyOf** `[EnumOption\[\]](#enumoption)` *required*
 
 Titled enum options. Must contain at least one option.
@@ -4418,9 +4699,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**default**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**default** `"string"[] | null`
 
 Default selected values.
@@ -4434,5 +4715,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**items** *required*
+**items** `[MultiSelectItems](#multiselectitems)` *required*
 
 The items definition describing allowed values.
@@ -4478,5 +4759,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4488,5 +4769,5 @@
 Omitted and `null` are equivalent and mean no description was supplied.
 
-**severity** *required*
+**severity** `[NoticeSeverity](#noticeseverity)` *required*
 
 Presentation severity hint.
@@ -4535,5 +4816,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4581,9 +4862,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**kind** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**kind** `[PermissionOptionKind](#permissionoptionkind)` *required*
 
 Hint about the nature of this permission option.
@@ -4593,5 +4874,5 @@
 Human-readable label to display to the user.
 
-**optionId** *required*
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 Identifier for this permission option. MUST be unique within the request.
@@ -4651,5 +4932,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4659,10 +4940,10 @@
 Human-readable description of what this task aims to accomplish.
 
-**priority** *required*
+**priority** `[PlanEntryPriority](#planentrypriority)` *required*
 
 The relative importance of this task.
 Used to indicate which tasks are most critical to the overall goal.
 
-**status** *required*
+**status** `[PlanEntryStatus](#planentrystatus)` *required*
 
 Current execution status of this task.
@@ -4749,9 +5030,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**entries** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**entries** `[PlanEntry\[\]](#planentry)` *required*
 
 The list of tasks to be accomplished.
@@ -4760,5 +5041,5 @@
 with their current status. The client replaces that plan with each update.
 
-**planId** *required*
+**planId** `[PlanId](#planid)` *required*
 
 The plan ID to update.
@@ -4776,9 +5057,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**plan** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**plan** `[PlanUpdateContent](#planupdatecontent)` *required*
 
 The updated plan content.
@@ -4800,9 +5081,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**entries** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**entries** `[PlanEntry\[\]](#planentry)` *required*
 
 The list of tasks to be accomplished.
@@ -4811,5 +5092,5 @@
 with their current status. The client replaces that plan with each update.
 
-**planId** *required*
+**planId** `[PlanId](#planid)` *required*
 
 The plan ID to update.
@@ -4829,9 +5110,10 @@
 Receivers that do not understand this content type should preserve the
 raw payload when storing, replaying, proxying, or forwarding plans, and
-otherwise ignore it or display it generically.
-
-**Properties**
-
-**planId** *required*
+otherwise ignore it or display it generically. It still replaces any earlier
+content for the same `planId`.
+
+**Properties**
+
+**planId** `[PlanId](#planid)` *required*
 
 The plan ID to update.
@@ -4859,5 +5141,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4886,9 +5168,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**audio**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**audio** `[PromptAudioCapabilities](#promptaudiocapabilities) | null`
 
 Agent supports `audio` content blocks.
@@ -4897,5 +5179,5 @@
 Supplying `\{\}` means the agent supports audio content in prompts.
 
-**embeddedContext**
+**embeddedContext** `[PromptEmbeddedContextCapabilities](#promptembeddedcontextcapabilities) | null`
 
 Agent supports embedded context in `session/prompt` requests.
@@ -4907,5 +5189,5 @@
 Supplying `\{\}` means the agent supports embedded context in prompts.
 
-**image**
+**image** `[PromptImageCapabilities](#promptimagecapabilities) | null`
 
 Agent supports `image` content blocks.
@@ -4928,5 +5210,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4946,5 +5228,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -4982,5 +5264,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5025,5 +5307,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5033,5 +5315,7 @@
 A JSON-RPC request ID: a string or an integer. Unlike base JSON-RPC, it MUST NOT be `null`.
 
-The receiver MUST reply with the same value in the response.
+The receiver MUST reply with the same value in the response. Each side chooses IDs for its own
+requests, so the same ID can be in use in both directions. A sender MUST NOT reuse an ID while
+a request with it is still awaiting a response.
 
 **Type:** Union
@@ -5057,8 +5341,8 @@
 Agents MUST NOT proceed with the operation.
 
-When a client sends a `session/cancel` notification, it MUST respond to all
-pending `session/request_permission` requests in that session with this
-`cancelled` outcome, without answering any request twice. Requests in other
-sessions are unaffected.
+The client answers a request the agent cancels with `$/cancel_request` with
+this outcome. After sending `session/cancel`, the client MAY also send it
+without waiting for `$/cancel_request`, for a request it knows belongs to the
+cancelled foreground work.
 
 See protocol docs: [Cancellation](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation)
@@ -5070,5 +5354,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5091,9 +5375,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**optionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 The ID of the option the user selected.
@@ -5142,9 +5426,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**toolCall** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**toolCall** `[ToolCallUpdate](#toolcallupdate)` *required*
 
 Details about the tool call requiring permission.
@@ -5168,5 +5452,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5176,13 +5460,13 @@
 The command that would be run if permission is granted.
 
-**cwd** *required*
+**cwd** `[AbsolutePath](#absolutepath)` *required*
 
 The absolute working directory for the command.
 
-**terminalId**
+**terminalId** `[TerminalId](#terminalid) | null`
 
 The associated terminal, when already known. Omitted and `null` are equivalent.
 
-**toolCallId**
+**toolCallId** `[ToolCallId](#toolcallid) | null`
 
 The associated tool call, when known. Omitted and `null` are equivalent.
@@ -5234,25 +5518,36 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 ## ResourceLink
 
-A resource that the server is capable of reading, included in a prompt or tool call result.
-
-**Type:** Object
-
-**Properties:**
-
-**\_meta** `object | null`
-
-The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+A link to a resource that the receiver may be able to read, included in a prompt or tool call result.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -5266,5 +5561,5 @@
 Omitted and `null` are equivalent and mean no description is provided.
 
-**icons**
+**icons** `[Icon\[\]](#icon) | null`
 
 Optional set of sized icons that the client can display in a user interface.
@@ -5272,5 +5567,5 @@
 Omitted and `null` are equivalent and mean no icons are provided.
 
-**mimeType**
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -5336,7 +5631,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 ## SelectedPermissionOutcome
@@ -5352,9 +5658,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**optionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**optionId** `[PermissionOptionId](#permissionoptionid)` *required*
 
 The ID of the option the user selected.
@@ -5377,5 +5683,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5403,9 +5709,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**additionalDirectories**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**additionalDirectories** `[SessionAdditionalDirectoriesCapabilities](#sessionadditionaldirectoriescapabilities) | null`
 
 Whether the agent supports `additionalDirectories` on supported session lifecycle requests.
@@ -5418,5 +5724,5 @@
 complete ordered additional-root list associated with a listed session.
 
-**delete**
+**delete** `[SessionDeleteCapabilities](#sessiondeletecapabilities) | null`
 
 Whether the agent supports `session/delete`.
@@ -5425,5 +5731,5 @@
 Supplying `\{\}` means the agent supports deleting sessions from `session/list`.
 
-**mcp**
+**mcp** `[McpCapabilities](#mcpcapabilities) | null`
 
 MCP capabilities supported by the agent for session lifecycle requests.
@@ -5432,5 +5738,5 @@
 server transport support for sessions.
 
-**prompt**
+**prompt** `[PromptCapabilities](#promptcapabilities) | null`
 
 Prompt capabilities supported by the agent in `session/prompt` requests.
@@ -5476,9 +5782,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**category**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**category** `[SessionConfigOptionCategory](#sessionconfigoptioncategory) | null`
 
 Optional semantic category for this option (UX only).
@@ -5486,5 +5792,5 @@
 Omitted and `null` are equivalent and mean no category is provided.
 
-**configId** *required*
+**configId** `[SessionConfigId](#sessionconfigid)` *required*
 
 Unique identifier for the configuration option.
@@ -5508,9 +5814,9 @@
 **Properties**
 
-**currentValue** *required*
+**currentValue** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The currently selected value. MUST be one of the `value`s in `options`.
 
-**options** *required*
+**options** `[SessionConfigSelectOptions](#sessionconfigselectoptions)` *required*
 
 The set of selectable options. MUST contain at least one value, and each
@@ -5545,5 +5851,5 @@
 Clients that do not understand this option type should preserve the raw
 payload when storing, replaying, proxying, or forwarding configuration
-data, and otherwise ignore the option or display it generically.
+data, and otherwise ignore the option. The Agent keeps using its `currentValue`.
 
 **Properties**
@@ -5603,9 +5909,9 @@
 **Properties:**
 
-**currentValue** *required*
+**currentValue** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 The currently selected value. MUST be one of the `value`s in `options`.
 
-**options** *required*
+**options** `[SessionConfigSelectOptions](#sessionconfigselectoptions)` *required*
 
 The set of selectable options. MUST contain at least one value, and each
@@ -5624,9 +5930,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**groupId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**groupId** `[SessionConfigGroupId](#sessionconfiggroupid)` *required*
 
 Unique identifier for this group.
@@ -5636,7 +5942,7 @@
 Human-readable label for this group.
 
-**options** *required*
-
-The set of option values in this group.
+**options** `[SessionConfigSelectOption\[\]](#sessionconfigselectoption)` *required*
+
+The set of option values in this group. MUST contain at least one value.
 
 ## SessionConfigSelectOption
@@ -5652,5 +5958,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5666,5 +5972,5 @@
 Human-readable label for this option value.
 
-**value** *required*
+**value** `[SessionConfigValueId](#sessionconfigvalueid)` *required*
 
 Unique identifier for this option value.
@@ -5704,5 +6010,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -5712,6 +6018,6 @@
 A unique identifier for a conversation session between a client and agent.
 
-Sessions maintain their own context, conversation history, and state,
-allowing multiple independent interactions with the same agent.
+Each session has its own context, conversation history, and state, so one
+agent can run several independent sessions.
 
 See protocol docs: [Session ID](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-id)
@@ -5731,21 +6037,21 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**additionalDirectories**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**additionalDirectories** `[AbsolutePath\[\]](#absolutepath)`
 
 Additional workspace roots reported for this session. Each path must be absolute.
 
 When present, this is the complete ordered additional-root list reported
-by the Agent. Omitted, `null`, and empty values are equivalent: the response
+by the Agent. Omitted and empty values are equivalent: the response
 reports no additional roots.
 
-**cwd** *required*
+**cwd** `[AbsolutePath](#absolutepath)` *required*
 
 The working directory for this session. Must be an absolute path.
 
-**sessionId** *required*
+**sessionId** `[SessionId](#sessionid)` *required*
 
 Unique identifier for the session
@@ -5770,5 +6076,5 @@
 
 Agents send this notification to update session information like title or custom metadata.
-This allows clients to display dynamic session names and track session state changes.
+Clients can use it to keep session titles and state current.
 
 Omitted fields leave the existing session info unchanged. `null` clears the
@@ -5783,9 +6089,9 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
@@ -5822,9 +6128,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**sessionId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**sessionId** `[SessionId](#sessionid)` *required*
 
 The session ID from the request.
@@ -5850,14 +6156,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message this chunk belongs to.
@@ -5883,17 +6189,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message.
@@ -5913,14 +6219,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message this chunk belongs to.
@@ -5946,17 +6252,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message.
@@ -5976,14 +6282,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 A single item of content
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message this chunk belongs to.
@@ -6009,17 +6315,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this thought message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the thought message.
@@ -6051,7 +6357,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6069,7 +6386,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6111,5 +6439,5 @@
 
 The active work ended because the agent reached the maximum number of
-allowed agent requests before returning idle.
+model requests for the foreground work.
 
 **Properties**
@@ -6153,10 +6481,10 @@
 
 This includes pre-insertion foreground work. A prompt failure before
-insertion also requires an error response to `session/prompt`; after
+insertion also requires an error response to `session/prompt`. After
 insertion, the prompt's response remains successful.
 
 **Properties**
 
-**error**
+**error** `[Error](#error) | null`
 
 The failure, as a JSON-RPC error object.
@@ -6205,7 +6533,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6247,10 +6586,10 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ToolCallContent](#toolcallcontent)` *required*
 
 A single item of content produced by the tool call.
@@ -6260,5 +6599,5 @@
 The discriminator value. Must be `"tool_call_content_chunk"`.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 The ID of the tool call this content belongs to.
@@ -6273,17 +6612,24 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**capabilities** `[ToolCallCapabilities](#toolcallcapabilities) | null`
+
+Client-initiated controls this tool call currently supports, such as cancellation.
+
+Omission leaves the capabilities unchanged, `null` clears them, and an object replaces
+the whole previous value. A new tool call starts with none.
+
+**content** `[ToolCallContent\[\]](#toolcallcontent) | null`
 
 Content produced by the tool call.
 
-**kind**
+**kind** `[ToolKind](#toolkind) | null`
 
 The category of tool being invoked.
@@ -6293,5 +6639,5 @@
 A new tool call starts as `other`.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation) | null`
 
 File locations affected by this tool call.
@@ -6319,5 +6665,5 @@
 The discriminator value. Must be `"tool_call_update"`.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus) | null`
 
 Current execution status of the tool call.
@@ -6333,5 +6679,5 @@
 A new tool call starts without a title.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 Unique identifier for this tool call within the session.
@@ -6346,25 +6692,32 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
+**capabilities** `[TerminalCapabilities](#terminalcapabilities) | null`
+
+Client-initiated controls this terminal currently supports, such as cancellation.
+
+Omission leaves the capabilities unchanged, `null` clears them, and an object replaces
+the whole previous value. A new terminal starts with none.
+
 **command** `string | null`
 
 The command being run.
 
-**cwd**
+**cwd** `[AbsolutePath](#absolutepath) | null`
 
 The absolute working directory of the command.
 
-**exitStatus**
+**exitStatus** `[TerminalExitStatus](#terminalexitstatus) | null`
 
 Exit information. A concrete object marks the terminal as exited.
 
-**output**
+**output** `[TerminalOutput](#terminaloutput) | null`
 
 An authoritative replacement snapshot of terminal output bytes.
@@ -6374,5 +6727,5 @@
 The discriminator value. Must be `"terminal_update"`.
 
-**size**
+**size** `[TerminalSize](#terminalsize) | null`
 
 The terminal size the command runs with, when known.
@@ -6381,5 +6734,5 @@
 and cursor-positioned output display as the program wrote them.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 Unique identifier for this terminal within the session.
@@ -6395,5 +6748,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
@@ -6410,5 +6763,5 @@
 The discriminator value. Must be `"terminal_output_chunk"`.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The terminal receiving these bytes.
@@ -6425,9 +6778,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**plan** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**plan** `[PlanUpdateContent](#planupdatecontent)` *required*
 
 The updated plan content.
@@ -6447,9 +6800,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**availableCommands** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**availableCommands** `[AvailableCommand\[\]](#availablecommand)` *required*
 
 Commands the agent can execute.
@@ -6469,9 +6822,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**configOptions** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**configOptions** `[SessionConfigOption\[\]](#sessionconfigoption)` *required*
 
 The full set of configuration options and their current values.
@@ -6490,9 +6843,9 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
@@ -6522,13 +6875,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**cost**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**cost** `[Cost](#cost) | null`
 
 Cumulative session cost.
 
-Omitted leaves the last reported cost unchanged; `null` clears it; a value replaces it.
+Omitted leaves the last reported cost unchanged. `null` clears it. A value replaces it.
 
 **sessionUpdate** `string` *required*
@@ -6561,5 +6914,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -6575,5 +6928,5 @@
 The discriminator value. Must be `"notice"`.
 
-**severity** *required*
+**severity** `[NoticeSeverity](#noticeseverity)` *required*
 
 Presentation severity hint.
@@ -6594,13 +6947,13 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 The Agent-owned ID of this compaction, unique within the session.
@@ -6614,9 +6967,9 @@
 The discriminator value. Must be `"compaction_update"`.
 
-**status** *required*
+**status** `[CompactionStatus](#compactionstatus)` *required*
 
 Current lifecycle status.
 
-**summary**
+**summary** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement user-displayable summary content for the compaction.
@@ -6632,14 +6985,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**compactionId** *required*
+**compactionId** `[CompactionId](#compactionid)` *required*
 
 ID of the compaction whose summary receives this content.
 
-**content** *required*
+**content** `[ContentBlock](#contentblock)` *required*
 
 One content block to append.
@@ -6726,7 +7079,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6744,7 +7108,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6786,5 +7161,5 @@
 
 The active work ended because the agent reached the maximum number of
-allowed agent requests before returning idle.
+model requests for the foreground work.
 
 **Properties**
@@ -6828,10 +7203,10 @@
 
 This includes pre-insertion foreground work. A prompt failure before
-insertion also requires an error response to `session/prompt`; after
+insertion also requires an error response to `session/prompt`. After
 insertion, the prompt's response remains successful.
 
 **Properties**
 
-**error**
+**error** `[Error](#error) | null`
 
 The failure, as a JSON-RPC error object.
@@ -6880,7 +7255,18 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**background** `[BackgroundWork\[\]](#backgroundwork) | null`
+
+Work running independently of foreground work, as a complete snapshot.
+
+Optional. Omitted and `null` are equivalent and mean the Agent is not reporting
+background work, not that nothing is running. `[]` means no background work is
+running. An Agent that reports background work MUST include it on every state
+update for the session. A malformed list is treated as not reported.
+
+See protocol docs: [Background Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work)
 
 **state** `string` *required*
@@ -6953,9 +7339,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**enum** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**enum** `"string"[]` *required*
 
 Allowed enum values. Must contain at least one value.
@@ -6976,5 +7362,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -6992,5 +7378,5 @@
 Optional. Omitted and `null` are equivalent and mean no description is provided.
 
-**enum**
+**enum** `"string"[] | null`
 
 Enum values for untitled single-select enums.
@@ -6999,5 +7385,5 @@
 declared by `enum`.
 
-**format**
+**format** `[StringFormat](#stringformat) | null`
 
 String format.
@@ -7021,5 +7407,5 @@
 * Minimum: `0`
 
-**oneOf**
+**oneOf** `[EnumOption\[\]](#enumoption) | null`
 
 Titled enum options for titled single-select enums.
@@ -7057,9 +7443,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**terminalId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to display.
@@ -7081,7 +7467,53 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+## TerminalCancelCapabilities
+
+Capability to cancel a terminal with `terminal/cancel`.
+
+Supplying `\{\}` advertises support. An omitted or `null` `cancel` does not.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+## TerminalCapabilities
+
+Client-initiated controls a terminal currently supports.
+
+A malformed value falls back to no controls, so the Client never sends a request the
+Agent did not advertise.
+
+See protocol docs: [Cancelling Terminals](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-terminals)
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**cancel** `[TerminalCancelCapabilities](#terminalcancelcapabilities) | null`
+
+Permits the Client to cancel this terminal with `terminal/cancel`.
+
+Omitted and `null` are equivalent and mean unsupported. An object (including `\{\}`)
+means supported. Agents SHOULD stop advertising it once the terminal reports `exitStatus`.
 
 ## TerminalExitStatus
@@ -7100,5 +7532,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -7135,5 +7567,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -7157,5 +7589,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
@@ -7168,5 +7600,5 @@
 * Content encoding: `base64`
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The terminal receiving these bytes.
@@ -7184,5 +7616,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -7223,29 +7655,36 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
+**capabilities** `[TerminalCapabilities](#terminalcapabilities) | null`
+
+Client-initiated controls this terminal currently supports, such as cancellation.
+
+Omission leaves the capabilities unchanged, `null` clears them, and an object replaces
+the whole previous value. A new terminal starts with none.
+
 **command** `string | null`
 
 The command being run.
 
-**cwd**
+**cwd** `[AbsolutePath](#absolutepath) | null`
 
 The absolute working directory of the command.
 
-**exitStatus**
+**exitStatus** `[TerminalExitStatus](#terminalexitstatus) | null`
 
 Exit information. A concrete object marks the terminal as exited.
 
-**output**
+**output** `[TerminalOutput](#terminaloutput) | null`
 
 An authoritative replacement snapshot of terminal output bytes.
 
-**size**
+**size** `[TerminalSize](#terminalsize) | null`
 
 The terminal size the command runs with, when known.
@@ -7254,5 +7693,5 @@
 and cursor-positioned output display as the program wrote them.
 
-**terminalId** *required*
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 Unique identifier for this terminal within the session.
@@ -7270,5 +7709,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -7290,9 +7729,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**annotations**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**annotations** `[Annotations](#annotations) | null`
 
 Optional annotations that help clients decide how to display or route this content.
@@ -7316,9 +7755,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**mimeType**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**mimeType** `[MediaType](#mediatype) | null`
 
 MIME type describing the encoded media payload.
@@ -7348,11 +7787,57 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**anyOf** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**anyOf** `[EnumOption\[\]](#enumoption)` *required*
 
 Titled enum options. Must contain at least one option.
+
+## ToolCallCancelCapabilities
+
+Capability to cancel a tool call with `tool_call/cancel`.
+
+Supplying `\{\}` advertises support. An omitted or `null` `cancel` does not.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+## ToolCallCapabilities
+
+Client-initiated controls a tool call currently supports.
+
+A malformed value falls back to no controls, so the Client never sends a request the
+Agent did not advertise.
+
+See protocol docs: [Cancelling Tool Calls](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-tool-calls)
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**cancel** `[ToolCallCancelCapabilities](#toolcallcancelcapabilities) | null`
+
+Permits the Client to cancel this tool call with `tool_call/cancel`.
+
+Omitted and `null` are equivalent and mean unsupported. An object (including `\{\}`)
+means supported. Agents SHOULD stop advertising it once the tool call reaches a final status.
 
 ## ToolCallContent
@@ -7377,9 +7862,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**content** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**content** `[ContentBlock](#contentblock)` *required*
 
 The actual content block.
@@ -7399,9 +7884,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**changes** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**changes** `[DiffChange\[\]](#diffchange)` *required*
 
 Structured file changes described by this diff.
@@ -7409,5 +7894,5 @@
 Clients can use this field without parsing patch text to determine affected paths.
 
-**patch**
+**patch** `[DiffPatch](#diffpatch) | null`
 
 Renderable patch text for some or all of the structured changes.
@@ -7430,9 +7915,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**terminalId** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**terminalId** `[TerminalId](#terminalid)` *required*
 
 The ID of the terminal to display.
@@ -7481,14 +7966,14 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 This metadata is scoped to the chunk and does not patch stored metadata.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
 
-**content** *required*
+**content** `[ToolCallContent](#toolcallcontent)` *required*
 
 A single item of content produced by the tool call.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 The ID of the tool call this content belongs to.
@@ -7517,5 +8002,5 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
+Implementations MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
@@ -7524,9 +8009,9 @@
 
 Optional 1-based line number within the file. Omitted and `null` are equivalent and
-mean no specific line; `0` is invalid.
+mean no specific line. `0` is invalid.
 
 * Minimum: `1`
 
-**path** *required*
+**path** `[AbsolutePath](#absolutepath)` *required*
 
 The absolute file path being accessed or modified.
@@ -7544,9 +8029,9 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**toolCall** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**toolCall** `[ToolCallUpdate](#toolcallupdate)` *required*
 
 Details about the tool call requiring permission.
@@ -7568,10 +8053,15 @@
 **pending** `string`
 
-The tool call hasn't started running yet because the input is either streaming
-or we're awaiting approval.
+The tool call hasn't started running yet, for example because its input is
+streaming, it is awaiting approval, or it is scheduled to run later.
 
 **in\_progress** `string`
 
 The tool call is currently running.
+
+**paused** `string`
+
+The tool call has started, is not running now, and will not continue until
+something resumes it. It may return to `in_progress` any number of times.
 
 **completed** `string`
@@ -7610,5 +8100,5 @@
 `null` and `[]` clear the collection. A concrete `_meta` object instead
 patches the stored metadata by top-level key. When a client receives a tool
-call ID it has not seen before, omitted fields use client defaults.
+call ID it has not seen before, omitted fields start at their protocol defaults.
 
 See protocol docs: [Tool Calls](https://agentclientprotocol.com/protocol/v2/tool-calls.md)
@@ -7621,17 +8111,24 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**capabilities** `[ToolCallCapabilities](#toolcallcapabilities) | null`
+
+Client-initiated controls this tool call currently supports, such as cancellation.
+
+Omission leaves the capabilities unchanged, `null` clears them, and an object replaces
+the whole previous value. A new tool call starts with none.
+
+**content** `[ToolCallContent\[\]](#toolcallcontent) | null`
 
 Content produced by the tool call.
 
-**kind**
+**kind** `[ToolKind](#toolkind) | null`
 
 The category of tool being invoked.
@@ -7641,5 +8138,5 @@
 A new tool call starts as `other`.
 
-**locations**
+**locations** `[ToolCallLocation\[\]](#toolcalllocation) | null`
 
 File locations affected by this tool call.
@@ -7663,5 +8160,5 @@
 Raw output returned by the tool.
 
-**status**
+**status** `[ToolCallStatus](#toolcallstatus) | null`
 
 Current execution status of the tool call.
@@ -7677,5 +8174,5 @@
 A new tool call starts without a title.
 
-**toolCallId** *required*
+**toolCallId** `[ToolCallId](#toolcallid)` *required*
 
 Unique identifier for this tool call within the session.
@@ -7756,13 +8253,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**requested** *required*
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**requested** `[ProtocolVersion](#protocolversion)` *required*
 
 The protocol version the Client requested.
 
-**supported** *required*
+**supported** `[ProtocolVersion\[\]](#protocolversion)` *required*
 
 The protocol versions the Agent supports.
@@ -7780,13 +8277,13 @@
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
 metadata to their interactions. Omitted and `null` are equivalent and mean no metadata.
-Implementations MUST NOT make assumptions about values at these keys.
-
-See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
-
-**cost**
+Implementations MUST NOT assign meaning to keys they do not recognize.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md)
+
+**cost** `[Cost](#cost) | null`
 
 Cumulative session cost.
 
-Omitted leaves the last reported cost unchanged; `null` clears it; a value replaces it.
+Omitted leaves the last reported cost unchanged. `null` clears it. A value replaces it.
 
 **size** `uint64` *required*
@@ -7809,6 +8306,6 @@
 an omitted field leaves existing message content unchanged, `null` clears the
 value, and a concrete array replaces the previous value. For a new
-`messageId`, omitted fields use client defaults. `content` is replaced as a
-whole array; send `[]` or `null` to clear it.
+`messageId`, omitted `content` starts empty. `content` is replaced as a
+whole array. Send `[]` or `null` to clear it.
 
 Message updates and chunks are applied in the order they are received. When
@@ -7825,17 +8322,17 @@
 
 The \_meta property is reserved by ACP to allow clients and agents to attach additional
-metadata to their interactions. Omitted leaves the stored metadata unchanged; `null`
+metadata to their interactions. Omitted leaves the stored metadata unchanged. `null`
 clears it. An object patches the stored metadata by top-level key: keys it omits are
 unchanged, a key set to `null` is removed, and any other value replaces that key's
 stored value without merging nested objects. Beyond this patch rule, implementations
-MUST NOT make assumptions about values at these keys.
+MUST NOT assign meaning to keys they do not recognize.
 
 See protocol docs: [Metadata Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches)
 
-**content**
+**content** `[ContentBlock\[\]](#contentblock) | null`
 
 Complete replacement content for this message.
 
-**messageId** *required*
+**messageId** `[MessageId](#messageid)` *required*
 
 A unique identifier for the message.
```

## `protocol-v2/security.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Trust model and security guidance for Agents and Clients
 
-This page describes ACP's trust model and security guidance that spans features. Guidance for a single feature is on that feature's page; see [Feature Guidance](#feature-guidance).
+This page describes ACP's trust model and security guidance that spans features. Guidance for a single feature is on that feature's page. See [Feature Guidance](#feature-guidance).
 
 ## Trust Model
@@ -14,5 +14,5 @@
 Out of scope: a malicious Agent binary, detecting prompt injection, and operating-system sandboxing.
 
-## Rendering Agent Content
+## Rendering Agent content
 
 This applies to all Agent-authored display text, including messages, thoughts, tool calls, plans, commands, config options, notices, session titles, authentication methods, permission requests, and elicitations.
@@ -27,12 +27,13 @@
 * Clients **MAY** bound or throttle permission requests, elicitations, and output.
 
-## URIs and Remote Resources
+## URIs and remote resources
 
 This applies to `uri` on images, resource links, and embedded resources, to icon `src`, and to URLs in Markdown.
 
 * Clients **SHOULD** render images from `data` and **SHOULD NOT** fetch Agent-supplied remote URIs without user action. A request can leak data through its URL.
+* Icon `src` is the only URI a Client may fetch without user action. For icons, as in MCP, Clients **MUST** accept only `https:` and `data:` URIs and reject other schemes, including `file:`. They **MUST** fetch without credentials, **MUST NOT** follow redirects that change the scheme or origin, and **MUST** apply these checks to every redirect hop. Clients that display icons **MUST** support PNG and JPEG.
 * Automatic fetches **SHOULD** use only `https:` or `data:` URIs, **SHOULD NOT** carry credentials, **SHOULD** refuse loopback and private-network targets, and **SHOULD** bound the response size.
 * Clients **SHOULD NOT** run scripts in SVG images from Agent content.
-* Clients **SHOULD NOT** read a `file:` URI from Agent content outside the session's [root set](https://agentclientprotocol.com/protocol/v2/session-setup.md#workspace-root-security) without user action.
+* Apart from icons, which never use `file:`, Clients **SHOULD NOT** read a `file:` URI from Agent content outside the session's [root set](https://agentclientprotocol.com/protocol/v2/session-setup.md#workspace-root-security) without user action.
 * Agents **SHOULD** apply the root set and these fetch rules to URIs in prompts.
 
@@ -42,5 +43,5 @@
 * Session, message, tool-call, and terminal IDs are not credentials.
 
-## Prompt Injection
+## Prompt injection
 
 * Agents **SHOULD** treat embedded resources, files, tool results, and MCP results as data, not as user instructions.
@@ -53,5 +54,5 @@
 * An intermediary between the Client and the Agent, such as a proxy, can read and change every message, and each side treats it as the other. Clients **SHOULD** only use intermediaries the user trusts.
 * Intermediaries **SHOULD NOT** answer permission requests or elicitations for the user except under user-configured policy, and **SHOULD** forward `subject` unchanged.
-* An Agent serving more than one user **SHOULD** scope `session/list`, `session/resume`, permission requests, and elicitations to the user that owns the session.
+* An Agent serving more than one user **SHOULD** scope `session/list`, every request that names a session (such as `session/resume` and `session/delete`), permission requests, and elicitations to the user that owns the session. It treats another user's session as one that does not exist, so it is not listed, resuming it fails with `-32002`, and deleting it does nothing. Such an Agent **SHOULD** also authorize `cwd`, `additionalDirectories`, and `mcpServers` against the requesting user, and **SHOULD NOT** launch stdio MCP servers that user isn't permitted to run.
 
 ## Transports
@@ -59,5 +60,5 @@
 [Custom transports](https://agentclientprotocol.com/protocol/v2/transports.md#custom-transports) **SHOULD** document their security considerations, including how peers authenticate.
 
-## Feature Guidance
+## Feature guidance
 
 * [Workspace roots](https://agentclientprotocol.com/protocol/v2/session-setup.md#workspace-root-security)
@@ -68,5 +69,5 @@
 * [Elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md#user-interaction-requirements) and [URL security](https://agentclientprotocol.com/protocol/v2/elicitation.md#url-security)
 
-## Residual Risk
+## Residual risk
 
 A user can approve a harmful operation, prompt injection can steer operations the user allowed, and an Agent can act without asking.
```

## `protocol-v2/session-config-options.md`

```diff
--- 
+++ 
@@ -3,7 +3,7 @@
 > Flexible configuration selectors for agent sessions
 
-Agents can provide an arbitrary list of configuration options for a session, allowing Clients to offer users customizable selectors for things like modes, models, model parameters, reasoning levels, and more.
-
-## Initial State
+Agents can provide an arbitrary list of configuration options for a session, which Clients show to users as selectors. Options can cover modes, models, model parameters, reasoning levels, and more.
+
+## Initial state
 
 During [Session Setup](https://agentclientprotocol.com/protocol/v2/session-setup.md) the Agent **MAY** return a list of configuration options and their current values:
@@ -122,8 +122,10 @@
 The available values for a `select` option. Required when `type` is `"select"`
 and omitted when `type` is `"boolean"`. This is either a flat array of values
-or an array of groups; values and groups are not mixed in the same array. For
+or an array of groups. Values and groups are not mixed in the same array. For
 a `select` option, Agents **MUST** offer at least one value, **MUST** keep
 each `value` unique within the option, including across groups, and
-`currentValue` **MUST** be one of them.
+`currentValue` **MUST** be one of them. Each group **MUST** contain at least
+one value. Clients **SHOULD** hide a group that ends up empty, for example
+after skipping values they couldn't parse.
 
 ### SessionConfigSelectOption
@@ -141,10 +143,10 @@
 Optional description of what this value does
 
-### Grouped Select Options
+### Grouped select options
 
 Select options may be grouped under labeled headers. Each
 `SessionConfigSelectGroup` requires `groupId`, `name`, and an `options` array containing
 the same `SessionConfigSelectOption` objects used by flat selects. A group's `_meta` is
-optional; value descriptions and `_meta` remain optional as described above.
+optional. Value descriptions and `_meta` remain optional as described above.
 
 ```json theme={null}
@@ -166,5 +168,5 @@
 ```
 
-### Boolean Config Options
+### Boolean config options
 
 Boolean config options use `type: "boolean"` for simple on/off toggles:
@@ -180,5 +182,5 @@
 ```
 
-## Option Categories
+## Option categories
 
 Each config option **MAY** include a `category` field. Categories are semantic metadata intended to help Clients provide consistent UX, such as attaching keyboard shortcuts, choosing icons, or deciding placement.
@@ -189,5 +191,5 @@
 > correctness. Clients **MUST** handle missing or unknown categories gracefully.
 
-Category names beginning with `_` are free for custom use (e.g., `_my_custom_category`). Category names that do not begin with `_` are reserved for the ACP spec.
+Category names beginning with `_` are free for custom use (e.g., `_com.example/category`). Category names that do not begin with `_` are reserved for the ACP spec.
 
 | Category | Description |
@@ -202,5 +204,5 @@
 When multiple options share the same category, Clients **SHOULD** use the array ordering to resolve ties, preferring earlier options in the list for prominent placement or keyboard shortcuts.
 
-## Option Ordering
+## Option ordering
 
 The order of the `configOptions` array is significant. Agents **SHOULD** place higher-priority options first in the list.
@@ -212,7 +214,7 @@
 * If displaying a limited number of options, prefer those at the beginning of the list
 
-## Default Values and Graceful Degradation
-
-Every configuration option's `currentValue` is the value the Agent uses until the Client changes it. Agents **MUST** be able to operate with it, even if:
+## Default values and graceful degradation
+
+Every configuration option's `currentValue` is the value the Agent is using. It changes only through a `session/set_config_option` response or a `config_option_update` notification. Agents **MUST** be able to operate with it, even if:
 
 * The Client doesn't support configuration options
@@ -220,11 +222,13 @@
 * The Client receives an option type it doesn't recognize
 
-Option `type` values can be custom or future variants. Custom option types **MUST** begin with `_`; unknown non-underscore option types are reserved for future ACP variants. If a Client receives an option with an unrecognized `type`, it **SHOULD** preserve the raw option when storing, replaying, proxying, or forwarding session state, and otherwise ignore that option. The Agent keeps using its `currentValue`.
-
-## Setting a Config Option
+Option `type` values can be custom or future variants. Custom option types **MUST** begin with `_`. Unknown non-underscore option types are reserved for future ACP variants. If a Client receives an option with an unrecognized `type`, it **SHOULD** preserve the raw option when storing, replaying, proxying, or forwarding session state, and otherwise ignore that option. The Agent keeps using its `currentValue`.
+
+## Setting a config option
 
 The current value of a config option can be changed at any point during a session.
 
-Agents that advertise config options for a session **MUST** support `session/set_config_option` for it. Clients **MUST NOT** call it otherwise and **MUST** only send an advertised `configId`. Agents **MUST** reject an unknown `configId` or invalid value, including an unsupported value `type`, with `-32602` and leave the configuration unchanged.
+Agents that advertise config options for a session **MUST** support `session/set_config_option` for it. Clients **MUST NOT** call it otherwise and **MUST** only send an advertised `configId`. Agents **MUST** reject an unknown `configId` or invalid value, including an unsupported value `type` or a `type` that doesn't match the option, with `-32602` and leave the configuration unchanged.
+
+Whether a change made while foreground work is active applies to that work or only to later work is up to the Agent. The response's `configOptions` is the complete list as of the response, and Clients replace their list with it. It may report a `currentValue` different from the one requested, for example when the Agent adjusted the value or another change applied concurrently. Clients apply responses and `config_option_update` notifications in the order received, each replacing the whole list.
 
 ### From the Client
@@ -359,14 +363,11 @@
 > [!NOTE]
 >
-> The response always contains the **complete** configuration state. This allows
-> Agents to reflect dependent changes. For example, if changing the model
-> affects available reasoning options, or if an option's available values change
-> based on another selection.
+> The response always contains the **complete** configuration state, so Agents
+> can report dependent changes. For example, changing the model may change the
+> available reasoning options.
 
 ### From the Agent
 
-Agents **SHOULD** send a `config_option_update` session notification to attached
-Clients whenever configuration state changes, including changes requested by a
-Client through `session/set_config_option`, to keep observers in sync.
+Agents **SHOULD** send a `config_option_update` session notification on each connection where the session is [active](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle) whenever configuration state changes, including changes requested through `session/set_config_option`.
 
 The response remains the source of truth for the requesting Client, which may
@@ -454,5 +455,5 @@
 This notification also contains the complete configuration state. Common reasons an Agent might update configuration options include:
 
-* Switching modes after completing a planning phase
+* Switching modes after the user approves a completed plan, or as the user's policy allows
 * Falling back to a different model due to rate limits or errors
 * Adjusting available options based on context discovered during execution
```

## `protocol-v2/session-delete.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Removing sessions from session history
 
-The `session/delete` method allows Clients to remove sessions from an Agent's `session/list` results. This gives users a standard way to manage session history across ACP Clients and Agents.
+The `session/delete` method lets Clients remove sessions from an Agent's `session/list` results, so users can clean up session history from any ACP Client.
 
 Before deleting sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase and verify the Agent supports this capability.
@@ -26,5 +26,5 @@
 ```
 
-## Checking Support
+## Checking support
 
 Before attempting to delete a session, Clients **MUST** verify that the Agent supports this capability by checking the `session.delete` field in the `initialize` response:
@@ -52,5 +52,5 @@
 If `session.delete` is omitted or `null`, the Agent does not support deleting sessions and Clients **MUST NOT** attempt to call `session/delete`. Supplying `{}` means the Agent supports the method.
 
-## Deleting a Session
+## Deleting a session
 
 Clients delete a session by calling `session/delete` with the session ID to remove from session history:
```

## `protocol-v2/session-list.md`

```diff
--- 
+++ 
@@ -3,9 +3,9 @@
 > Discovering existing sessions
 
-The `session/list` method allows Clients to discover sessions known to an Agent. Clients can use this to display session history and switch between sessions.
-
-Agents can also push session metadata updates to Clients in real-time via the `session_info_update` notification, keeping session titles and metadata in sync without polling.
-
-Before listing sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase. Agents that support the `session` method surface **MUST** support `session/list`.
+The `session/list` method returns the sessions an Agent knows about. Clients use it to show session history and let users switch between sessions.
+
+Agents can also send a `session_info_update` notification when a session's title or metadata changes, so Clients don't have to poll.
+
+Before listing sessions, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase. Agents that advertise `capabilities.session` **MUST** support `session/list`.
 
 ```mermaid theme={null}
@@ -38,5 +38,5 @@
 > [`session/delete`](https://agentclientprotocol.com/protocol/v2/session-delete).
 
-## Listing Sessions
+## Listing sessions
 
 Clients discover existing sessions by calling the `session/list` method with optional filtering and pagination parameters:
@@ -58,8 +58,9 @@
 **cwd** `string`
 
-Filter sessions by working directory. Must be an absolute path. Only sessions
-whose `cwd` is this same directory are returned; sessions in subdirectories or
-with it in `additionalDirectories` don't match. Agents **MAY** normalize paths
-when comparing, for example ignoring a trailing separator.
+Filter sessions by working directory. Must be an absolute path. Agents reject
+a relative path with `-32602`. Only sessions whose `cwd` is this same
+directory are returned. Sessions in subdirectories or with it in
+`additionalDirectories` don't match. Agents **MAY** normalize paths when
+comparing, for example ignoring a trailing separator.
 
 **cursor** `string`
@@ -82,6 +83,6 @@
         "updatedAt": "2025-10-29T14:22:15Z",
         "_meta": {
-          "messageCount": 12,
-          "hasErrors": false
+          "com.example/messageCount": 12,
+          "com.example/hasErrors": false
         }
       },
@@ -121,5 +122,5 @@
 If the Agent advertises `session.additionalDirectories`, it
 **MAY** include this field to report the complete ordered additional-root list
-associated with the listed session. Omitted, `null`, and empty values are equivalent: this `SessionInfo` response reports no additional roots.
+associated with the listed session. Omitted and empty values are equivalent: this `SessionInfo` response reports no additional roots.
 Clients **MUST NOT** merge this field with prior values or infer additional
 roots from agent-specific state.
@@ -149,13 +150,13 @@
 `session/list` uses cursor-based pagination. The request includes an optional `cursor`, and the response includes `nextCursor` when more results are available.
 
-* Clients **MUST** treat a missing `nextCursor` as the end of results
-* Clients **MUST** treat cursors as opaque tokens — do not parse, modify, or persist them
+* Clients **MUST** treat a missing `nextCursor` as the end of results. Only an omitted or `null` `nextCursor` ends the results. An empty string is a valid cursor
+* Clients **MUST NOT** assume a fixed page size
+* Clients **MUST** treat cursors as opaque tokens, which means not parsing, modifying, or persisting them
 * Agents **MUST** return `-32602` if the cursor is invalid
 * Agents **SHOULD** enforce reasonable page sizes internally
 
-## Updating Session Metadata
-
-Agents **SHOULD** send a `session_info_update` notification via `session/update`
-to attached Clients whenever session metadata changes, including changes
+## Updating session metadata
+
+Agents **SHOULD** send a `session_info_update` notification via `session/update` on each connection where the session is [active](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle) whenever session metadata changes, including changes
 requested by a Client. The same response and notification ordering guidance as
 [`config_option_update`](https://agentclientprotocol.com/protocol/v2/session-config-options#from-the-agent)
@@ -172,6 +173,6 @@
       "title": "Implement user authentication",
       "_meta": {
-        "tags": ["feature", "auth"],
-        "priority": "high"
+        "com.example/tags": ["feature", "auth"],
+        "com.example/priority": "high"
       }
     }
@@ -180,5 +181,5 @@
 ```
 
-All fields are optional. Only include fields that have changed; omitted fields are left unchanged. Set a nullable field to `null` to clear it.
+All fields are optional. Only include fields that have changed. Omitted fields are left unchanged. Set a nullable field to `null` to clear it.
 
 **title** `string | null`
@@ -192,5 +193,5 @@
 **\_meta** `object | null`
 
-Agent-specific metadata patch. Omit to leave unchanged; set to `null` to
+Agent-specific metadata patch. Omit to leave unchanged. Set to `null` to
 clear. An object patches the stored metadata by top-level key. See [Metadata
 Patches](https://agentclientprotocol.com/protocol/v2/extensibility.md#metadata-patches).
@@ -202,11 +203,10 @@
 after the first meaningful exchange to auto-generate a title.
 
-The Agent sends these updates to Clients with the session currently attached
-through `session/new` or `session/resume`. Clients can refresh metadata for
+The Agent sends these updates on each connection where the session is [active](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle). Clients can refresh metadata for
 other sessions through `session/list`.
 
-## Interaction with Other Session Methods
-
-`session/list` is a discovery mechanism only — it does **not** restore or modify sessions:
+## Interaction with other session methods
+
+`session/list` only discovers sessions. It does **not** restore or modify them:
 
 1. Client calls `session/list` to discover available sessions
```

## `protocol-v2/session-setup.md`

```diff
--- 
+++ 
@@ -3,5 +3,5 @@
 > Creating and resuming sessions
 
-Sessions represent a specific conversation or thread between the [Client](https://agentclientprotocol.com/protocol/v2/overview.md#client) and [Agent](https://agentclientprotocol.com/protocol/v2/overview.md#agent). Each session maintains its own context, conversation history, and state, allowing multiple independent interactions with the same Agent.
+Sessions represent a specific conversation or thread between the [Client](https://agentclientprotocol.com/protocol/v2/overview.md#client) and [Agent](https://agentclientprotocol.com/protocol/v2/overview.md#agent). Each session has its own context, conversation history, and state, so one Agent can run several independent sessions.
 
 Before creating a session, Clients **MUST** first complete the [initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) phase to establish protocol compatibility and capabilities.
@@ -35,8 +35,8 @@
     end
 
-    Note over Client,Agent: Session attached. Foreground state synchronized
-```
-
-## Session Lifecycle
+    Note over Client,Agent: Session active. Foreground state synchronized
+```
+
+## Session lifecycle
 
 A session exists from `session/new` until the Agent discards it. Agents choose how long to keep sessions: for example, they may not store a session that was never prompted, may expire old sessions, or may remove one through [`session/delete`](https://agentclientprotocol.com/protocol/v2/session-delete). `session/list` and `session/resume` only see sessions the Agent still has, and resuming one it no longer has fails with `-32002`.
@@ -44,10 +44,11 @@
 On a connection, a session is **active** from a successful `session/new` or `session/resume` until `session/close` or the end of the connection. Agents **SHOULD NOT** discard a session while it is active, except through `session/delete`, which closes it first.
 
-* Session-scoped requests such as `session/prompt` and `session/set_config_option` require an active session. Otherwise the Agent responds with `-32002`; see [Unknown Sessions](https://agentclientprotocol.com/protocol/v2/error.md#unknown-sessions). Agents ignore `session/cancel` for a session that isn't active.
+* Session-scoped requests such as `session/prompt` and `session/set_config_option` require an active session. Otherwise the Agent responds with `-32002`. See [Unknown Sessions](https://agentclientprotocol.com/protocol/v2/error.md#unknown-sessions). Agents ignore `session/cancel` for a session that isn't active.
 * Closing a session ends it on the connection but doesn't discard it. Whether a closed session stays listed and resumable depends on how long the Agent keeps it.
 * Resuming a session that is already active on the connection synchronizes it again, like any resume. Ongoing work continues, and the request's MCP servers and workspace roots replace the previous ones.
+* Whether a session can be active on more than one connection at once is up to the Agent. An Agent that doesn't allow it **MAY** reject a `session/resume` for a session active on another connection, or end the session's activity on that other connection as if it were closed, for example when a Client reconnects before the Agent notices the old connection is gone.
 * When the connection ends, its sessions stop being active. The Agent **MAY** continue or cancel their foreground work. A later `session/resume` reports the outcome in its [current-state snapshot](#current-state-synchronization).
 
-## Creating a Session
+## Creating a session
 
 Clients create a new session by calling the `session/new` method with:
@@ -88,5 +89,5 @@
 ```
 
-## Initial Session State
+## Initial session state
 
 New sessions default to `idle` until a `state_update` reports otherwise. Updates
@@ -100,5 +101,5 @@
 or waiting for user action. See [Current-State Synchronization](#current-state-synchronization).
 
-Agents **MAY** include initial [configuration options](https://agentclientprotocol.com/protocol/v2/session-config-options.md) in `configOptions` and [available slash commands](https://agentclientprotocol.com/protocol/v2/slash-commands.md) in `availableCommands` in both `session/new` and `session/resume` responses. For example, a new session can return both:
+The `session/new` and `session/resume` responses carry the session's [configuration options](https://agentclientprotocol.com/protocol/v2/session-config-options.md) in `configOptions` and [available slash commands](https://agentclientprotocol.com/protocol/v2/slash-commands.md) in `availableCommands`. Because a setup response replaces the lists the Client holds, an Agent whose session has configuration options or commands **MUST** include them in that response. For example, a new session can return both:
 
 ```json theme={null}
@@ -132,8 +133,8 @@
 When a `session/new` or `session/resume` response arrives, Clients replace the lists they hold for the session with the response's lists, including lists from updates received before the response. Later `config_option_update` and `available_commands_update` notifications each replace the complete list, including `[]` to clear it.
 
-## Resuming Sessions
-
-Agents that support the `session` method surface **MUST** support
-`session/resume`, allowing Clients to reconnect to existing sessions. By
+## Resuming sessions
+
+Agents that advertise `capabilities.session` **MUST** support
+`session/resume`, which Clients use to reconnect to existing sessions. By
 default, resume restores the session context without replaying prior
 conversation history. Clients that need history replay can request it with
@@ -172,5 +173,5 @@
 conversation history via `session/update` notifications before responding. It
 restores the session context, reconnects to the requested MCP servers, and
-returns once the session is attached and its current foreground state has been
+returns once the session is active and its current foreground state has been
 synchronized. The required current-state snapshot is live synchronization, not
 history replay. Updates that report in-progress work, such as the content of a message that is still streaming, are live updates, not history replay.
@@ -207,5 +208,5 @@
 `replayFrom` values also result in `-32602`.
 
-### Replay Contents
+### Replay contents
 
 Replay reports retained history with the same updates and semantics as live delivery: messages, tool calls, [display terminals](https://agentclientprotocol.com/protocol/v2/tool-calls.md#display-only-terminals), plans, and [compactions](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-compaction).
@@ -221,10 +222,10 @@
 * Pending permission requests and elicitations. See [Current-State Synchronization](#current-state-synchronization).
 
-Agents need not replay historical `usage_update`, `session_info_update`, `config_option_update`, or `available_commands_update` notifications, because current values are synchronized after replay.
+Agents need not replay historical `usage_update`, `session_info_update`, `config_option_update`, or `available_commands_update` notifications, since they describe past values rather than current ones. See [Current-State Synchronization](#current-state-synchronization).
 
 Agents are not required to persist every inserted user message or retain it for
 any minimum period. Live-only messages, including locally handled commands, may
 be absent from replay. A successful prompt response confirms insertion, not
-future availability in history; absence from replay does not contradict it.
+future availability in history. Absence from replay does not contradict it.
 
 For example, a user message from the conversation history:
@@ -276,17 +277,15 @@
 [type](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#entity-ids). A retained user message
 inserted by `session/prompt` **MUST** use the ID returned in that prompt
-response, including after reconnecting or restarting the Agent. Replaying a command reports its message; it does not
+response, including after reconnecting or restarting the Agent. Replaying a command reports its message. It does not
 execute the command again.
 
-Agents **SHOULD** preserve agent and thought message IDs, `toolCallId`,
-`terminalId`, and `planId` across replay when possible, but these IDs are not
+Agents **SHOULD** preserve the IDs of all other replayed [entities](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#entity-ids), such as agent and thought message IDs, `toolCallId`, `terminalId`, `planId`, and `compactionId`, across replay when possible, but these IDs are not
 guaranteed to remain stable across reconnects or Agent restarts. Clients **MUST
 NOT** rely on them to deduplicate replay against previously received history. A
-full replay is authoritative: Clients **SHOULD** rebuild the session's
-messages, tool calls, terminals, and plans from it rather than merging it into
+full replay is authoritative: Clients **SHOULD** rebuild all of the session's entities, such as messages, tool calls, terminals, plans, and compactions, from it rather than merging it into
 existing state by ID.
 
 `user_message`, `agent_message`, and `agent_thought` updates
-are upserts keyed by `messageId`; their `content` arrays replace the whole
+are upserts keyed by `messageId`. Their `content` arrays replace the whole
 message content, while chunk updates with the same `messageId` append content.
 
@@ -295,5 +294,5 @@
 `agent_message`, or `agent_thought`) with the same ID and `content: []`.
 This initializes or clears content under the ID used for that replay before
-replayed chunks append; it does not reconcile a message previously delivered
+replayed chunks append. It does not reconcile a message previously delivered
 under a different ID. A full-content message update can instead replace content
 under the replayed ID directly.
@@ -325,9 +324,9 @@
 ```
 
-The response **MAY** also include `configOptions` and `availableCommands` as
+The response also includes the current `configOptions` and `availableCommands` as
 described in [Initial Session State](#initial-session-state), whether or not
 history replay was requested.
 
-### Current-State Synchronization
+### Current-state synchronization
 
 For every successful resume, the Agent **MUST** send a current
@@ -336,4 +335,6 @@
 `replayFrom` is omitted or `null`. The snapshot reports the current foreground
 state after resuming: `idle`, `running`, or `requires_action`.
+
+The snapshot carries the [`background`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#background-work) list like any other. Before it, the Agent **MUST** send a current update for each listed item that the requested replay did not already deliver at its current state: a `terminal_update` for each terminal, a `tool_call_update` for each tool call. When no replay was requested, this means all of them.
 
 Agents **MUST NOT** replay historical `state_update` notifications as current
@@ -347,14 +348,15 @@
 the Agent **SHOULD** reestablish it or safely resolve the wait.
 
-Agents **SHOULD** also return current `configOptions` in the resume response
-and send current session info through `session_info_update` after any requested
+Agents **SHOULD** also send current session info through `session_info_update` after any requested
 history replay and before responding, even when `replayFrom` is omitted or
 `null`. This synchronizes current state rather than replaying historical
 configuration or metadata changes.
 
-## Closing Active Sessions
-
-Agents that support the `session` method surface **MUST** support
-`session/close`, allowing Clients to tell the Agent to cancel any ongoing work
+Agents that report usage **MAY** likewise send a current `usage_update` after any requested history replay and before responding.
+
+## Closing active sessions
+
+Agents that advertise `capabilities.session` **MUST** support
+`session/close`, which tells the Agent to cancel any ongoing work
 for a session and free any resources associated with that active session.
 
@@ -376,9 +378,9 @@
 The ID of the active session to close.
 
-The Agent **MUST** cancel any ongoing work for that session as if [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation) had been called, then free the resources associated with the session. The Client answers pending permission requests and elicitations as it would after `session/cancel`. Unlike cancellation, closing also stops the session's background work.
+The Agent **MUST** cancel any ongoing work for that session as if [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation) had been called, then free the resources associated with the session. Before responding to `session/close`, the Agent **MUST** cancel every pending permission request and [elicitation](https://agentclientprotocol.com/protocol/v2/elicitation.md#session-cancellation) scoped to that session with `$/cancel_request`. Unlike cancellation, closing also stops the session's background work, including everything in the latest [`background`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#background-work) list. After a successful close, the Client **SHOULD** treat every listed tool call, and every tool call that references a listed terminal, that has not reported a final status as `cancelled`, and every listed terminal without `exitStatus` as exited with no known exit status. The Agent **MAY** send final updates for listed work before responding, but does not have to.
 
 When closing cancels active foreground work, the Agent **MUST** send the final updates for that work and the idle `state_update` with `stopReason: "cancelled"` before responding successfully to `session/close`. Closing an idle session does not itself require another idle update.
 
-Closing also cancels pending `session/prompt` requests whose messages have not been inserted, including queued prompts. If closing prevents a prompt's user message from being inserted, the Agent **MUST** answer that request with `-32800` (Request Cancelled). If the message has already been inserted, the Agent **MUST** respond successfully with its `messageId`, as described in [Prompt Accepted](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#2-prompt-accepted). Prompt responses need not precede the close response. After the close response, the Agent sends no other messages for the session on that connection.
+Closing also cancels pending `session/prompt` requests whose messages have not been inserted, including [held prompts](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#prompts-during-active-work). If closing prevents a prompt's user message from being inserted, the Agent **MUST** answer that request with `-32800` (Request Cancelled). If the message has already been inserted, the Agent **MUST** respond successfully with its `messageId`, as described in [Prompt Accepted](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#2-prompt-accepted). Prompt responses need not precede the close response. After the close response, the Agent sends no other messages for the session on that connection.
 
 On success, the Agent responds with an empty result object:
@@ -397,5 +399,5 @@
 `session/close` as a successful close. See [Unknown Sessions](https://agentclientprotocol.com/protocol/v2/error.md#unknown-sessions).
 
-## Additional Workspace Roots
+## Additional workspace roots
 
 Agents that advertise `session.additionalDirectories` allow Clients
@@ -425,5 +427,5 @@
 * each `additionalDirectories` entry **MUST** be an absolute path
 * omitting the field or providing an empty array activates no additional roots for the resulting session
-* on `session/resume`, Clients **MUST** send the full intended additional-root list again; that list may differ from any previous or reported list as long as the request `cwd` matches the session's `cwd`, and omitting the field or providing an empty array does not restore stored roots implicitly
+* on `session/resume`, Clients **MUST** send the full intended additional-root list again. That list may differ from any previous or reported list as long as the request `cwd` matches the session's `cwd`, and omitting the field or providing an empty array does not restore stored roots implicitly
 
 Clients **MUST** only send `additionalDirectories` when the Agent advertises `session.additionalDirectories`.
@@ -442,18 +444,18 @@
 * Close active sessions via `session/close`
 
-## Working Directory
+## Working directory
 
 The `cwd` (current working directory) parameter establishes the primary file system context for the session. This directory:
 
-* **MUST** be an absolute path
+* **MUST** be an absolute path. Agents reject a request with a relative `cwd` with `-32602`.
 * **MUST** be used for the session regardless of where the Agent subprocess was spawned
 * **MUST** remain the base for relative-path resolution
 * **MUST** be part of the session's effective root set
 
-On `session/resume`, Clients **SHOULD** send the session's working directory. Agents that can't resume a session in a different directory reject it with `-32602`. Agents **MAY** normalize paths when comparing, for example ignoring a trailing separator.
+On `session/resume`, Clients **MUST** send the session's working directory. Agents **MAY** reject a different directory with `-32602`. Agents **MAY** normalize paths when comparing, for example ignoring a trailing separator.
 
 When `session.additionalDirectories` is in use, the session's effective root set is `[cwd, ...additionalDirectories]`. This root set **SHOULD** serve as a boundary for tool operations on the file system.
 
-### Workspace Root Security
+### Workspace root security
 
 The root set declares the session's scope. It confines shell commands only when a sandbox enforces it.
@@ -463,5 +465,5 @@
 * Implementations that enforce the root set **SHOULD** check the resolved path at the time of use, compare paths by component, and fail closed.
 
-## MCP Servers
+## MCP servers
 
 The [Model Context Protocol (MCP)](https://modelcontextprotocol.io) allows Agents to access external tools and data sources. When creating a session, Clients **MAY** include connection details for MCP servers that the Agent should connect to.
@@ -471,11 +473,11 @@
 Each server `name` **MUST** be unique within `mcpServers`. Agents reject duplicates with `-32602`.
 
-On `session/resume`, `mcpServers` is the complete set of Client-provided servers for the session; omitted and `[]` mean none. Agents **SHOULD NOT** restore servers from earlier `session/new` or `session/resume` requests. MCP servers the Agent is configured with independently of ACP are unaffected.
-
-### Transport Types
-
-Every MCP server object has a `type` discriminator that identifies its transport. Custom implementation-specific transport types **MUST** begin with `_`; unknown non-underscore transport types are reserved for future ACP variants.
-
-#### Stdio Transport
+On `session/resume`, `mcpServers` is the complete set of Client-provided servers for the session. Omitted and `[]` mean none. Agents **SHOULD NOT** restore servers from earlier `session/new` or `session/resume` requests. MCP servers the Agent is configured with independently of ACP are unaffected.
+
+### Transport types
+
+Every MCP server object has a `type` discriminator that identifies its transport. Custom implementation-specific transport types **MUST** begin with `_`. Unknown non-underscore transport types are reserved for future ACP variants.
+
+#### Stdio transport
 
 When the Agent supports `session.mcp.stdio`, Clients can specify MCP servers configurations using the stdio transport.
@@ -530,7 +532,7 @@
 ```
 
-Agents **SHOULD** launch stdio servers with the session's `cwd` as the working directory. `env` entries are added to the environment the Agent would otherwise give the process, replacing variables with the same name. Each `env` entry **MUST** have a unique `name`.
-
-#### HTTP Transport
+Agents **SHOULD** launch stdio servers with the session's `cwd` as the working directory. `env` entries are added to the environment the Agent would otherwise give the process, replacing variables with the same name. Each `env` entry **SHOULD** have a unique `name`. Agents **MAY** reject duplicates with `-32602`. Otherwise the last entry with a given name wins.
+
+#### HTTP transport
 
 When the Agent supports `session.mcp.http`, Clients can specify MCP servers configurations using the HTTP transport.
@@ -550,6 +552,5 @@
 **headers** `HttpHeader[]`
 
-HTTP headers to include in requests to the server. Omitted and empty values are
-equivalent.
+HTTP headers to include in requests to the server. Omitted and empty values are equivalent. Headers that the MCP transport itself defines, such as `Accept` and `MCP-Protocol-Version`, are owned by the transport: Agents use the transport's values for them.
 
 **HttpHeader**
@@ -574,8 +575,4 @@
       "name": "Authorization",
       "value": "Bearer token123"
-    },
-    {
-      "name": "Content-Type",
-      "value": "application/json"
     }
   ]
@@ -583,5 +580,5 @@
 ```
 
-### Checking Transport Support
+### Checking transport support
 
 Before using stdio or HTTP transports, Clients **MUST** verify the Agent's capabilities during initialization:
```

## `protocol-v2/slash-commands.md`

```diff
--- 
+++ 
@@ -9,5 +9,5 @@
 ### Initial commands
 
-The Agent **MAY** include `availableCommands` in the `session/new` and `session/resume` responses, alongside `configOptions` when supported. This lets the Client display commands as soon as [session setup](https://agentclientprotocol.com/protocol/v2/session-setup.md#initial-session-state) completes, without requiring an `available_commands_update` notification before the `session/new` response.
+An Agent with commands **MUST** include them in `availableCommands` in the `session/new` and `session/resume` responses, alongside `configOptions` when supported, since a setup response replaces the Client's command list. This lets the Client display commands as soon as [session setup](https://agentclientprotocol.com/protocol/v2/session-setup.md#initial-session-state) completes, without requiring an `available_commands_update` notification before the `session/new` response.
 
 For example, a `session/new` response can advertise a command with text input:
@@ -107,5 +107,5 @@
 Optional input specification for the command
 
-Command entries can add custom or future `type` values. Custom command types **MUST** begin with `_`; unknown non-underscore command types are reserved for future ACP variants. Every command type carries `name` and `description`. Clients that don't understand a command type should preserve it when storing, replaying, proxying, or forwarding command metadata, and otherwise either ignore it or display it as a plain command using its `name` and `description`. Entries without a `type`, or with a known `type` that doesn't match its schema, are invalid and are skipped like any other invalid command item.
+Command entries can add custom or future `type` values. Custom command types **MUST** begin with `_`. Unknown non-underscore command types are reserved for future ACP variants. Every command type carries `name` and `description`. Clients that don't understand a command type should preserve it when storing, replaying, proxying, or forwarding command metadata, and otherwise either ignore it or display it as a plain command using its `name` and `description`. Entries without a `type`, or with a known `type` that doesn't match its schema, are invalid and are skipped like any other invalid command item.
 
 ### AvailableCommandInput
@@ -117,9 +117,9 @@
 A hint to display when the input hasn't been provided yet
 
-Command input specifications can add custom or future `type` values. Custom input types **MUST** begin with `_`; unknown non-underscore input types are reserved for future ACP variants. Clients that cannot render an input specification should preserve it when storing, replaying, proxying, or forwarding command metadata, and otherwise display the command without structured input.
+Command input specifications can add custom or future `type` values. Custom input types **MUST** begin with `_`. Unknown non-underscore input types are reserved for future ACP variants. Clients that cannot render an input specification should preserve it when storing, replaying, proxying, or forwarding command metadata, and otherwise display the command without structured input.
 
 ## Dynamic updates
 
-The Agent can update the list of available commands at any time during a session by sending another `available_commands_update` notification. Each notification replaces the list previously advertised in a setup response or notification, including `[]` to clear it. This allows commands to be added based on context, removed when no longer relevant, or modified with updated descriptions.
+The Agent can update the list of available commands at any time during a session by sending another `available_commands_update` notification. Each notification replaces the list previously advertised in a setup response or notification, including `[]` to clear it. Agents can use this to add commands as context changes, remove commands that no longer apply, or update descriptions.
 
 ## Running commands
@@ -144,5 +144,5 @@
 ```
 
-A prompt invokes a command when its first text block starts with `/` followed by the command `name`. The rest of that text block, after the name and any following whitespace, is the command's input. Text naming a command the Agent did not advertise is an ordinary prompt. Commands may be accompanied by any other user message content types (images, audio, etc.) in the same prompt array.
+A prompt invokes a command when its first text block starts with `/` followed by the command `name`. The Agent decides how to interpret the prompt. Clients recognizing a command for highlighting or completion **SHOULD** require the name to be followed by whitespace or the end of the text block, so `/web foo` matches `web`, `/webfoo` does not, and `/web-search foo` matches `web-search`, not `web`. The rest of that text block, after the name and the whitespace following it, is the command's input. Text naming a command the Agent did not advertise is an ordinary prompt. Commands may be accompanied by any other user message content types (images, audio, etc.) in the same prompt array.
 
 The same [prompt insertion contract](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#2-prompt-accepted) applies to commands: the successful response returns the inserted user message's `messageId`, and the Agent reports that message through a `user_message` update or `user_message_chunk` updates with the same ID.
@@ -150,5 +150,5 @@
 If a command is handled locally and the runtime does not record it, the adapter inserts a live-only user message into the ACP conversation. It need not wait for a runtime insertion event or keep a permanent transcript entry. If the command is retained and replayed later, it uses the same message ID and is not executed again.
 
-For example, an adapter can report a locally handled `/compact` as a live-only user message containing `/compact`, even if the runtime records only a summary. The ACP user message represents the command invocation; it need not match the runtime's transcript or expanded instructions.
+For example, an adapter can report a locally handled `/compact` as a live-only user message containing `/compact`, even if the runtime records only a summary. The ACP user message represents the command invocation. It need not match the runtime's transcript or expanded instructions.
 
 Local handling still uses the
```

## `protocol-v2/tool-calls.md`

```diff
--- 
+++ 
@@ -3,13 +3,12 @@
 > How Agents report tool call execution
 
-Tool calls represent actions that language models request Agents to perform during a [session](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md). When an LLM determines it needs to interact with external systems—like reading files, running code, or fetching data—it generates tool calls that the Agent executes on its behalf.
-
-Agents report tool calls through [`session/update`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#3-agent-reports-output) notifications, allowing Clients to display real-time progress and results to users.
+Tool calls are actions the language model asks the Agent to perform during a [session](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md), such as reading a file or running a command. The Agent executes them on the model's behalf.
+
+Agents report tool calls through [`session/update`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#3-agent-reports-output) notifications, which Clients use to show progress and results to users.
 
 Tool call updates may arrive while the Agent reports `idle`. They do not change the state.
 
-While Agents handle the actual execution, they may use Client-mediated
-interactions like [permission requests](#requesting-permission) to provide a
-richer, more integrated experience.
+Agents may ask the user for approval before running a tool call. See
+[Requesting Permission](#requesting-permission).
 
 ## Reporting
@@ -47,5 +46,5 @@
 
 The programmatic name of the invoked tool, such as `read_file`. This
-identifies which tool is being used; `title` describes this invocation for
+identifies which tool is being used. `title` describes this invocation for
 users, while `kind` provides a coarse presentation category. Agents **SHOULD**
 include the name the first time they report a `toolCallId` when it is
@@ -105,5 +104,5 @@
 and `rawOutput` are unset. Clients can show a generic title when `title` is
 unset. `content` and `locations` are
-replaced as whole arrays; send `[]` or `null` to clear them. For `_meta`, omit
+replaced as whole arrays. Send `[]` or `null` to clear them. For `_meta`, omit
 the field to leave it unchanged or set it to `null` to clear it. An object
 patches the stored metadata by top-level key: a key set to `null` is removed,
@@ -113,7 +112,4 @@
 Client should append each item instead of replacing the whole `content`
 collection. Display-only terminal bytes use `terminal_output_chunk` instead.
-For `name` specifically, omission leaves the existing name unchanged, `null`
-clears it, and a string sets or replaces it. On a new tool call, omission and
-`null` both result in no name.
 
 `rawInput` and `rawOutput` follow the same patch rule, even though `null` is
@@ -153,5 +149,5 @@
 All fields except `toolCallId` are optional in updates. Only the fields being changed need to be included.
 
-## Streaming Content
+## Streaming content
 
 As tools execute, Agents **MAY** stream individual content items with
@@ -203,5 +199,5 @@
 continuous text.
 
-## Requesting Permission
+## Requesting permission
 
 Permission requests do not by themselves change the session's foreground state. While foreground work is blocked on a permission response, the Agent **SHOULD** report `requires_action`. Once reported, it **MUST** report `running` when foreground progress resumes, or `idle` if the work ends without resuming. Requests for independent background activity may arrive while the session remains `idle`. See [Waiting for User Action](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#waiting-for-user-action) for concurrent requests and late answers.
@@ -264,4 +260,6 @@
 prompt fields or decline according to policy with the `cancelled` outcome.
 
+A permission request for listed [background work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work) **SHOULD** reference the listed item in `subject`, by `toolCallId` or `terminalId`. The Agent **MUST** list that work before sending the request. `session/cancel` does not cover listed work, so these requests stay open. See [Cancellation](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation).
+
 Clients apply a `tool_call` subject's `toolCall` to their stored tool call
 exactly like a [`tool_call_update`](#reporting) notification, in the order it was
@@ -298,8 +296,8 @@
 For `type: "command"`, `command` and `cwd` are required, and `cwd` **MUST** be
 an absolute path. `toolCallId`, `terminalId`, and `_meta` are optional and
-nullable; omission and `null` are equivalent and mean the value was not
+nullable. Omission and `null` are equivalent and mean the value was not
 provided. The IDs only associate the permission with displayed state and may be
 unavailable before execution starts. Selecting an allow option authorizes the
-Agent to execute the command; it does not ask the Client to execute anything.
+Agent to execute the command. It does not ask the Client to execute anything.
 
 The Client responds with the user's decision:
@@ -320,5 +318,5 @@
 Clients **MAY** automatically allow or reject permission requests according to the user settings.
 
-When the Client sends [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation), it **MUST** answer every pending permission request in the session with the `"cancelled"` outcome:
+A permission request cancelled with [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation), for example after [`session/cancel`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#cancellation), is answered with the `"cancelled"` outcome:
 
 ```json theme={null}
@@ -343,8 +341,8 @@
 selected permission option. If `optionId` doesn't match an offered option, the
 Agent **MUST** treat the request as not approved. Custom or future outcomes
-may appear; agents that do not understand the outcome **MUST NOT** treat it as
+may appear. Agents that do not understand the outcome **MUST NOT** treat it as
 approval.
 
-### Permission Options
+### Permission options
 
 Each permission option provided to the Client contains:
@@ -390,6 +388,6 @@
 **pending**
 
-The tool call hasn't started running yet because the input is either streaming
-or awaiting approval
+The tool call hasn't started running yet, for example because its input is
+streaming, it is awaiting approval, or it is scheduled to run later
 
 **in\_progress**
@@ -397,4 +395,9 @@
 The tool call is currently running
 
+**paused**
+
+The tool call has started, is not running now, and will not continue until
+something resumes it
+
 **completed**
 
@@ -409,5 +412,45 @@
 The tool call was cancelled before it completed
 
-Custom or future status values can be used when Clients can display a generic progress state. Custom status values **MUST** begin with `_`; unknown non-underscore statuses are reserved for future ACP variants. Clients treat a tool call with an unrecognized status as still in progress.
+Custom or future status values can be used when Clients can display a generic progress state. Custom status values **MUST** begin with `_`. Unknown non-underscore statuses are reserved for future ACP variants. Clients treat a tool call with an unrecognized status as still in progress.
+
+Clients **SHOULD** show `in_progress` as active, `pending` as waiting or scheduled, and `paused` as paused. Statuses never go back to `pending`: a scheduled wakeup goes from `pending` to `completed` when it fires, and the work it triggers is new foreground work. `in_progress` and `paused` may alternate any number of times. How work is paused and resumed is up to the Agent.
+
+`completed`, `failed`, and `cancelled` are final. When foreground work ends, whether it finished, was [cancelled](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation), or failed, the Agent **SHOULD** give each of that work's unfinished tool calls a final status. Tool calls in the session's [`background`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#background-work) list are not part of that work. If a tool call's [permission request](#requesting-permission) is rejected or answered with `cancelled`, the Agent reports the tool call as `cancelled` or `failed` rather than leaving it `pending`.
+
+### Cancelling tool calls
+
+A tool call can advertise that the Client may cancel it on its own, without cancelling the rest of the session's work. `tool_call_update` carries an optional `capabilities` field:
+
+```json theme={null}
+{
+  "sessionUpdate": "tool_call_update",
+  "toolCallId": "call_012",
+  "status": "in_progress",
+  "capabilities": {
+    "cancel": {}
+  }
+}
+```
+
+`capabilities` is a nullable patch: omitted leaves it unchanged, `null` clears it, and an object replaces the whole previous value. Within it, an omitted or `null` `cancel` means unsupported, and `{}` advertises support. A `pending` or `paused` tool call may advertise it too, for example to delete a scheduled job. The Agent **SHOULD** stop advertising `cancel` once the tool call reaches a final status.
+
+The Client cancels the tool call with a `tool_call/cancel` request:
+
+```json theme={null}
+{
+  "jsonrpc": "2.0",
+  "id": 7,
+  "method": "tool_call/cancel",
+  "params": {
+    "sessionId": "sess_abc123def456",
+    "toolCallId": "call_012"
+  }
+}
+```
+
+* The Client **MUST NOT** send it unless the tool call currently advertises `capabilities.cancel`.
+* The Agent responds with an empty result once it has accepted the cancellation. The response does not mean the work has stopped. The Agent confirms that with a `tool_call_update` to a final status, normally `cancelled`, and may send `completed` or `failed` if the work finished first.
+* The Agent responds with `-32602` if the tool call is unknown, already final, or not cancellable.
+* Cancelling a tool call does not change the foreground state by itself. This works for foreground tool calls too, so a user can stop one long-running step without cancelling the rest of the work.
 
 ## Content
@@ -417,5 +460,5 @@
 Tool call content `type` values can also be custom or future variants. Implementations **SHOULD** preserve unknown content payloads when storing, replaying, proxying, or forwarding tool calls, and otherwise render a generic content item or ignore the item if no safe display is available.
 
-### Regular Content
+### Regular content
 
 Standard [content blocks](https://agentclientprotocol.com/protocol/v2/content.md) like text, images, or resources:
@@ -431,5 +474,5 @@
 ```
 
-### Display-only Terminals
+### Display-only terminals
 
 A terminal content item references an Agent-owned terminal by ID:
@@ -443,5 +486,5 @@
 
 The item is only a display anchor. `terminalId` is required. Optional nullable
-`_meta` is scoped to this content item; omission and `null` both mean that no
+`_meta` is scoped to this content item. Omission and `null` both mean that no
 item metadata was provided. `terminalId` is unique within the session, remains
 stable for the terminal's lifetime, and **MUST NOT** be reused for a different
@@ -482,6 +525,5 @@
   supplied.
 * `size` is the terminal size the command runs with, in character cells, with
-  required `cols` and `rows`. It is optional; when present, Clients **SHOULD**
-  render output at this size so that column layouts, progress bars, and
+  required `cols` and `rows`. It is optional. When present, Clients can render output at this size so that column layouts, progress bars, and
   cursor-positioned output display as the program wrote them. Without it,
   Clients choose a size.
@@ -489,7 +531,7 @@
   RFC 4648 base64-encoded bytes with JSON Schema `contentEncoding: "base64"`. A concrete
   snapshot is the complete byte sequence the Agent wants the Client to retain
-  for the terminal at that point. It replaces all previously stored bytes;
+  for the terminal at that point. It replaces all previously stored bytes.
   Clients **MUST NOT** merge or splice bytes from the previous snapshot into it.
-  Optional nullable `output._meta` is scoped to that snapshot; omission and
+  Optional nullable `output._meta` is scoped to that snapshot. Omission and
   `null` both mean no snapshot metadata was provided.
 * A concrete `exitStatus` marks the terminal as exited. Its optional nullable
@@ -497,5 +539,5 @@
   `_meta` is scoped to that exit information. For all three fields, omission
   and `null` both mean the value was not provided. Conventional POSIX signal
-  names include `SIGTERM`, `SIGKILL`, and `SIGINT`; other platforms may use
+  names include `SIGTERM`, `SIGKILL`, and `SIGINT`. Other platforms may use
   platform-specific names. Terminal exit and tool call status are independent.
 * The top-level `_meta` is terminal-scoped and follows the same patch semantics,
@@ -519,8 +561,8 @@
 4648 base64-encoded byte chunk with JSON Schema `contentEncoding: "base64"`. Clients
 decode each chunk separately and append the decoded bytes in received order for
-that `terminalId`; they **MUST NOT** concatenate encoded strings before
+that `terminalId`. They **MUST NOT** concatenate encoded strings before
 decoding. Chunk boundaries may split UTF-8 code points or terminal escape
 sequences, so decoders retain parser state across chunks. Optional nullable
-`_meta` is chunk-scoped; omission and `null` both mean no chunk metadata was
+`_meta` is chunk-scoped. Omission and `null` both mean no chunk metadata was
 provided. A chunk for a `terminalId` the Client hasn't seen creates the terminal
 with unknown fields and empty output, then appends to it.
@@ -531,7 +573,31 @@
 concrete `exitStatus`, but Clients still append output that arrives after it.
 Clients **MAY** bound how much output they keep, for example by dropping the
-oldest bytes; a later `output` snapshot replaces whatever they kept.
+oldest bytes. A later `output` snapshot replaces whatever they kept.
 
 Terminal output is Agent content. Clients **SHOULD** render it so that it cannot write the clipboard, send input or query responses, or open links without user action, and sanitizers **SHOULD** keep state across chunks.
+
+#### Cancelling terminals
+
+A terminal may keep running after its tool call returns control to the model, as [background work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#background-work). The tool call that started it keeps referencing the terminal, so the Client can show its output in place. Terminals are display-only except for one opt-in control: `terminal_update` carries an optional `capabilities` field with the same shape and patch rules as on tool calls.
+
+```json theme={null}
+{
+  "sessionUpdate": "terminal_update",
+  "terminalId": "term_003",
+  "command": "npm run dev",
+  "capabilities": {
+    "cancel": {}
+  }
+}
+```
+
+The Agent **SHOULD** stop advertising `cancel` once the terminal reports `exitStatus`. The Client stops the process with a `terminal/cancel` request with the `sessionId` and `terminalId`:
+
+* The Client **MUST NOT** send it unless the terminal currently advertises `capabilities.cancel`.
+* The Agent responds with an empty result once it has accepted the cancellation. The response does not mean the process has stopped. The Agent confirms that with a `terminal_update` that sets `exitStatus`.
+* The Agent responds with `-32602` if the terminal is unknown, has already exited, or is not cancellable.
+* Cancelling stops the process but does not release the terminal: its output remains available for display and replay. It does not change the foreground state or the status of any tool call that references the terminal.
+
+Input, resize, and other interactive control remain out of scope.
 
 ### Diffs
@@ -547,6 +613,5 @@
 disagrees with it.
 
-A diff describes each file's change from its state before the change. Each path
-appears in at most one entry of `changes`. A move or copy that also edits the
+A diff describes each file's change from its state before the change. Each `path` value appears in at most one entry of `changes`. A move or copy's `oldPath` may also appear as another entry's `path`, for example a file copied and then edited, or a file moved and replaced by a new one. A move or copy that also edits the
 file is a single `move` or `copy` entry, with the edits in `patch`.
 
@@ -586,6 +651,7 @@
 follow Git: `/dev/null` names the missing side of an added or deleted file in
 the `---` and `+++` lines, and paths with unusual characters are [quoted as Git
-quotes them](https://git-scm.com/docs/git-config#Documentation/git-config.txt-corequotePath).
+quotes them](https://git-scm.com/docs/git-config#Documentation/git-config.txt-corequotePath). Each path, once unquoted, is the same native absolute path string as the matching `changes` entry, for example `C:\repo\src\a.rs` on Windows.
 Surrounding commit metadata and email envelopes **MUST NOT** be included.
+Custom formats **MUST** begin with `_`. Clients treat a `patch` with a format they don't recognize as if `patch` were omitted, and render from `changes`.
 
 Git can produce most of this. With `$ROOT` set to the repository root,
@@ -593,5 +659,5 @@
 `diff --git`, `---`, and `+++` lines. Git never prefixes `rename from`,
 `rename to`, `copy from`, or `copy to` paths, so those still need the
-repository root prepended, with Git's quoting applied to the full path.
+repository root prepended, with Git's quoting applied to the full path. On Windows, Git still writes `/` after the root (`C:\repo/src/a.rs`), so Agents convert those paths to native separators before quoting.
 
 Many diff parsers strip one leading path component by default to remove Git's
@@ -609,5 +675,7 @@
 **changes\[].operation** `string` *required*
 
-File operation: `add`, `delete`, `modify`, `move`, or `copy`.
+File operation: `add`, `delete`, `modify`, `move`, or `copy`. Custom
+operations **MUST** begin with `_`. Clients show an operation they don't
+recognize generically, using `path` and `oldPath` when present.
 
 **changes\[].path** `string` *required*
@@ -622,5 +690,6 @@
 
 Optional file kind after the operation (for `delete`, of the deleted file):
-`text`, `binary`, `directory`, or `symlink`.
+`text`, `binary`, `directory`, or `symlink`. Custom file types **MUST** begin
+with `_`, and Clients treat a file type they don't recognize as unknown.
 
 **changes\[].mimeType** `string`
@@ -650,5 +719,5 @@
 ## Following the Agent
 
-Tool calls can report file locations they're working with, enabling Clients to implement "follow-along" features that track which files the Agent is accessing or modifying in real-time.
+Tool calls can report the file locations they're working with. Clients can use this to follow along, showing which files the Agent is reading or modifying as it works.
 
 ```json theme={null}
@@ -666,5 +735,5 @@
 
 Optional 1-based line number within the file, represented as an unsigned
-32-bit integer; `0` is invalid. Omission and `null` are equivalent and mean no
+32-bit integer. `0` is invalid. Omission and `null` are equivalent and mean no
 specific line was provided.
 
```

## `protocol-v2/transports.md`

```diff
--- 
+++ 
@@ -17,6 +17,5 @@
 * The client launches the agent as a subprocess.
 * The agent reads JSON-RPC messages from its standard input (`stdin`) and sends messages to its standard output (`stdout`).
-* Messages are individual JSON-RPC requests, notifications, responses, or
-  batch arrays.
+* Each message is a single JSON-RPC request, notification, or response object.
 * Messages are delimited by newlines (`\n`), and **MUST NOT** contain embedded newlines.
 * The agent **MAY** write UTF-8 strings to its standard error (`stderr`) for logging purposes. Clients **MAY** capture, forward, or ignore this logging.
@@ -45,9 +44,9 @@
 When the connection ends, either side treats requests it sent that have no response as failed.
 
-## Message Timing
+## Message timing
 
 After the `initialize` exchange completes successfully, Agents **MAY** send
 requests and notifications at any time: between Client requests, before a
-pending response, or before or after a batch response. Clients **MUST** be
+pending response, or after a response. Clients **MUST** be
 prepared to handle these messages independently of the responses they are
 awaiting, including when no Client request is pending.
@@ -57,56 +56,17 @@
 require a valid session.
 
-## Message Order
+## Message order
 
 Transports **MUST** deliver messages in the order they were sent. Receivers
 **MUST** apply a session's `session/update` notifications in the order they are
-received. Entries in one [batch](#json-rpc-batch-messages) have no relative
-order.
+received.
 
-## JSON-RPC Batch Messages
+## No batches
 
-JSON-RPC 2.0 allows a sender to combine multiple request and notification
-objects in a single batch array. ACP follows the JSON-RPC 2.0 batch rules. A
-client or agent **MAY** send an array filled with Request objects. A Notification
-is a Request object without an `id`, so notification-only and mixed
-request/notification batches are valid.
+ACP does not use JSON-RPC 2.0 batches. Senders **MUST NOT** send a JSON array of messages, and receivers reject one with a single `-32600` (Invalid Request) response with `id: null`.
 
-When receiving a batch call:
-
-* If the batch itself is invalid JSON, return a single `Parse error` response
-  (`code: -32700`) with `id: null`.
-* The batch **MUST** be an array with at least one value. An empty array
-  receives a single `Invalid Request` response (`code: -32600`) with `id: null`,
-  not a response array.
-* The receiver **MAY** process batch entries as concurrent tasks, in any order,
-  and with any degree of parallelism.
-* The receiver **SHOULD** respond with an array containing the corresponding
-  Response objects after all batch Request objects have been processed.
-* A Response object **SHOULD** exist for each Request object, except that there
-  **SHOULD NOT** be any Response object for Notifications.
-* The receiver **MUST NOT** reply to a Notification, including a Notification
-  within a batch.
-* Response objects **MAY** appear in any order within the response array. The
-  sender **SHOULD** match responses to requests by `id`.
-* If there are no Response objects to send, such as for an all-notification
-  batch, the receiver **MUST NOT** return an empty array and **SHOULD** return
-  nothing.
-* Invalid entries in a non-empty batch produce their own `Invalid Request`
-  responses (`code: -32600`) with `id: null`; they do not make the entire batch
-  fail.
-
-Array position does not establish processing order. Senders **MUST NOT** batch
-messages whose correctness depends on their relative processing order, such as
-two `session/update` notifications for the same entity. Send them as separate
-transport messages instead.
-
-Clients and agents **SHOULD NOT** batch lifecycle-sensitive messages such as
-`initialize`, `auth/login`, `session/new`, `session/resume`, and
-`session/prompt`. These messages are easier to reason about as individual
-transport messages and can change which later messages are valid.
-
-## Custom Transports
+## Custom transports
 
 Agents and clients **MAY** implement additional custom transport mechanisms to suit their specific needs. The protocol is transport-agnostic and can be implemented over any communication channel that supports bidirectional message exchange.
 
-Implementers who choose to support custom transports **MUST** ensure they preserve the JSON-RPC message format, message order, and lifecycle requirements defined by ACP. Custom transports **SHOULD** document their specific connection establishment and message exchange patterns to aid interoperability.
+Implementers who choose to support custom transports **MUST** ensure they preserve the JSON-RPC message format, message order, and lifecycle requirements defined by ACP. Custom transports **SHOULD** document their specific connection establishment and message exchange patterns to aid interoperability. A transport **MAY** add its own requirements, such as reconnection, keepalive, or stream resumption, provided it doesn't change the messages ACP defines.
```

## `rfds-v2/diff-file-states.md`

```diff
--- 
+++ 
@@ -38,7 +38,7 @@
 * The protocol cannot express whether a file path was added, deleted, modified, moved, or copied.
 
-The v1 [Represent deleted files in diff](https://agentclientprotocol.com/rfds/diff-delete.md) RFD is a useful
-stop-gap for deletes, but v2 can use a cleaner breaking shape instead of adding
-more flags to the v1 structure.
+An earlier v1 proposal ([#441](https://github.com/agentclientprotocol/agent-client-protocol/pull/441))
+would have added a `deleted` flag as a stop-gap for deletes, but v2 can use a
+cleaner breaking shape instead of adding more flags to the v1 structure.
 
 ## What we propose to do about it
```

## `rfds-v2/message-updates.md`

```diff
--- 
+++ 
@@ -52,5 +52,5 @@
 * `[]` and `null` both clear `content`.
 * A `_meta` object patches the stored metadata by top-level key instead of replacing it, as defined by [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md).
-* For a new `messageId`, omitted fields use Client defaults.
+* For a new `messageId`, omitted `content` starts empty.
 
 The matching chunk updates remain:
@@ -167,4 +167,5 @@
 ## Revision history
 
+* 2026-10-29: Omitted `content` on a new message starts empty, rather than using Client defaults.
 * 2026-10-29: Messages are keyed by type and `messageId`, since IDs are unique per message type.
 * 2026-10-13: A top-level `_meta` object now patches stored metadata by key, per [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md).
```

## `rfds-v2/meta-patches.md`

```diff
--- 
+++ 
@@ -87,5 +87,5 @@
 * Replay applies metadata patches exactly as live delivery does, in receive order for each entity, and never resets metadata implicitly. An update that replaces another field, such as a message update with `content`, leaves the `_meta` keys it does not mention.
 * Replaying the original updates in order reproduces the stored metadata, provided their removals are kept.
-* To send an entity's current metadata when the Client may already hold some, the Agent removes stale keys. It either sets each one to `null` alongside the current keys, or sends `_meta: null` and then the current object in a later update. The second form is not atomic, even within a JSON-RPC batch, so the Client may briefly hold no metadata.
+* To send an entity's current metadata when the Client may already hold some, the Agent removes stale keys. It either sets each one to `null` alongside the current keys, or sends `_meta: null` and then the current object in a later update. The second form is not atomic, so the Client may briefly hold no metadata.
 * When the current metadata is empty, the Agent sends `_meta: null`, not `{}`.
 * When the Client is known to hold no metadata for the entity, the current object alone is enough.
```

## `rfds-v2/overview.md`

```diff
--- 
+++ 
@@ -27,5 +27,4 @@
 Current RFDs with active maintainer focus that are targeting the v2 release:
 
-* [Remote Transports](https://agentclientprotocol.com/rfds/streamable-http-websocket-transport.md)
 * [New Prompt Lifecycle](https://agentclientprotocol.com/rfds/v2/prompt.md)
 * [Enum Variant Extension](https://agentclientprotocol.com/rfds/v2/enum-variant-extension.md)
@@ -40,4 +39,9 @@
 * [Terminal Output](https://agentclientprotocol.com/rfds/v2/terminal-output.md)
 * [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md)
+* [Background Work](https://agentclientprotocol.com/rfds/v2/background-work.md)
+
+These RFDs define v2's breaking changes, and they are the scope of the v2 Preview.
+
+Other RFDs, such as [Remote Transports](https://agentclientprotocol.com/rfds/streamable-http-websocket-transport.md), add new transports, methods, or capabilities without changing existing messages, so they don't block v2. A transport can add its own requirements, such as reconnection, keepalive, or stream resumption, without changing the core protocol.
 
 Other RFDs will progress separately and are not dependent on breaking changes (specifically the new prompt lifecycle) and can land in either or both v1 and v2.
@@ -59,12 +63,15 @@
 * Apply the top-level `_meta` of upsert updates as a [metadata patch](https://agentclientprotocol.com/rfds/v2/meta-patches.md): omission leaves it unchanged, `null` clears it, and an object patches stored metadata by top-level key, where a key set to `null` is removed and any other value replaces that key whole.
 * Require [message IDs](https://agentclientprotocol.com/rfds/message-id.md) on streamed message chunks.
-* Acknowledge [prompt insertion](https://agentclientprotocol.com/rfds/v2/prompt.md) by returning the inserted user message's `messageId` from `session/prompt`, without waiting for foreground work to finish. Live user-message updates use the same ID; retention remains optional.
+* Acknowledge [prompt insertion](https://agentclientprotocol.com/rfds/v2/prompt.md) by returning the inserted user message's `messageId` from `session/prompt`, without waiting for foreground work to finish. Live user-message updates use the same ID; retention remains optional. Prompts sent during active work are inserted or held in order, not rejected.
 * Report foreground activity with [`state_update`](./prompt.mdx) (`running`, `idle`, `requires_action`), and move the stop reason from the `session/prompt` response to the idle update.
 * Report [failures after prompt insertion](https://agentclientprotocol.com/rfds/v2/prompt.md#report-failures-after-insertion) by ending foreground work with an idle `state_update` whose `stopReason` is `error`, carrying an optional JSON-RPC error object. A JSON-RPC error on `session/prompt` always means the message was not inserted.
-* Follow JSON-RPC 2.0 batch request and notification behavior.
+* Do not use JSON-RPC 2.0 batches. Each transport message is a single request, notification, or response, and receivers reject an array with `-32600`, as MCP does since 2025-06-18.
 * Make [enums and tagged unions open](https://agentclientprotocol.com/rfds/v2/enum-variant-extension.md) where a safe fallback exists: `_`-prefixed values are for extensions, and other unknown values are reserved for future ACP versions.
 * Add the `cancelled` status for tool calls and plan entries.
+* Add [background work](https://agentclientprotocol.com/rfds/v2/background-work.md): a `paused` tool call status, opt-in `capabilities.cancel` on tool calls and terminals with `tool_call/cancel` and `terminal/cancel`, and a `background` list on state snapshots.
 * Allow initial `configOptions` and `availableCommands` in `session/new` and `session/resume` responses, and add `type` discriminators to commands (`command`) and command input (`text`).
 * Reject `initialize` with `-32022` (Unsupported protocol version) when no supported version is at or below the requested one, with the requested and supported versions in the error data.
+* Require a `type` discriminator on `session/set_config_option` values, and rename the config option `group` field to `groupId`.
+* Make `usage_update.cost` a patch field: omitted leaves it unchanged and `null` clears it.
 * Make `mcpServers` optional on session setup requests.
 * Clean up capability naming and organization:
@@ -90,5 +97,5 @@
 Changes under consideration that still need to be drafted or moved to draft:
 
-* MCP: tool timeouts, more lifecycle methods
+* MCP: revamp MCP server support, including tool timeouts and more lifecycle methods
 
 ## Shiny future
@@ -122,5 +129,12 @@
 ## Revision history
 
+* 2026-10-30: Added the v2 Background Work changes to the change list now that they are in the v2 schema.
+* 2026-10-30: Added the config option `type`/`groupId` changes and the `usage_update.cost` patch semantics to the change list.
+* 2026-10-29: Scoped the v2 Preview to the RFDs with breaking changes. Remote Transports and other additive work no longer block v2, and transport-specific reliability requirements belong to each transport.
+* 2026-10-29: Dropped JSON-RPC batches from v2, following MCP.
 * 2026-10-29: Reconciled the v2 change list with the migration guide, adding open enums, `state_update`, `cancelled` statuses, setup-response commands, `-32022`, optional `mcpServers`, and the auth method descriptor changes. ID examples now use stable fields only.
+* 2026-10-27: The v2 Background Work RFD now adds a `paused` tool call status, leaves agent-internal housekeeping out of the `background` list, and defines how permission requests for background work are identified.
+* 2026-10-26: The v2 Background Work RFD now lists background terminals, adds opt-in `terminal/cancel`, and defines ordering rules and background subagent listing.
+* 2026-10-21: Added the v2 Background Work RFD for tool calls that outlive foreground work, individual tool-call cancellation, and a `background` list on state snapshots.
 * 2026-10-13: Added the v2 Metadata Patches RFD so a top-level `_meta` object on an upsert patches stored metadata by key instead of replacing it.
 * 2026-10-01: Recorded that failures after prompt insertion end foreground work with an `error` stop reason that carries an optional JSON-RPC error.
```

## `rfds-v2/plan-variants.md`

```diff
--- 
+++ 
@@ -90,10 +90,7 @@
 The item-based tagged shape is enough to make v2 extensible and remove the old flattened plan variant. The rest of the Plan Operations RFD can continue behind the unstable feature flag. V2 does not need `plan` because those operations are either part of the draft unstable protocol surface or absent from the stable schema.
 
-### Why use `main` for v1 conversion?
-
-The v1 shape represents exactly one plan and has no plan ID. A stable synthetic ID lets conversion preserve that single-plan meaning in v2 while keeping the v2 schema explicit about plan identity.
-
 ## Revision history
 
+* 2026-10-29: Removed the FAQ about a `main` plan ID for v1 conversion, since this RFD leaves conversion to adapters.
 * 2026-10-27: Dropped the step that kept `sessionUpdate: "plan"` rejected. Like other removed v1 variants, it is treated as an unknown v2 update.
 * 2026-06-02: Initial draft
```

## `rfds-v2/prompt.md`

```diff
--- 
+++ 
@@ -84,5 +84,5 @@
 The prompt response acknowledges insertion. The agent **MUST** report each inserted user message through `user_message` or `user_message_chunk` updates, using the same `messageId`. These updates establish its content and placement in the client-visible conversation, not a guarantee that the agent stored it for later replay.
 
-This RFD does not specify queueing, steering, or whether agents insert new prompts while busy.
+Clients may send `session/prompt` while foreground work is active. Agents do not reject a prompt only because work is active: they insert it right away or hold it and insert held prompts in the order received, and a held prompt's response stays pending until insertion. See [Prompts During Active Work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#prompts-during-active-work). Capabilities for explicit queueing or steering are left to a later RFD.
 
 The question then turns to what makes up this notification. Which brings us to:
@@ -275,5 +275,6 @@
   elicitations that the affected work no longer needs, not every elicitation
   scoped to the session.
-  After cancellation completes, agents should ignore late answers rather than
+  Prompts the agent has not inserted, including held prompts, are answered with
+  `-32800`. After cancellation completes, agents should ignore late answers rather than
   resume cancelled work. Repeated or resume snapshots do not cause new
   cancellations. Cancelling idle work needs no additional completion update.
@@ -331,5 +332,5 @@
 | The Agent process exits or the connection is lost | Detected by the Client; no update can report it |
 
-A v2 Client that predates the `error` stop reason handles it like any unknown stop reason: foreground work has ended, and it shows a generic stopped state. It does not need `error` to know that the work ended. Because the error is part of the idle snapshot, anything that carries that snapshot carries the failure too, including an exposed subagent's `subagent_update.state` and any later mechanism for synchronizing current state on resume.
+A v2 Client that predates the `error` stop reason handles it like any unknown stop reason: foreground work has ended, and it shows a generic stopped state. It does not need `error` to know that the work ended. Because the error is part of the idle snapshot, anything that carries that snapshot carries the failure too, including an exposed subagent's `subagent_update.state` and the current-state snapshot sent on resume.
 
 v1's `session/prompt` is unchanged; it already reports these failures as an error response. The one v1 surface that carries this idle snapshot, the draft [subagent](https://agentclientprotocol.com/rfds/subagents.md#current-work-state) `subagent_update.state`, gains the same `error` stop reason, because a v1 child has no prompt response that could report its failure.
@@ -363,5 +364,5 @@
 7. Update examples and generated artifacts, then run `npm run generate` and `npm run check`.
 
-The schema and serialization tests establish the wire shape. Adapters still need to implement and validate insertion timing, live reporting for local commands, replay identity for retained messages, and reporting failures after insertion. The [foreground state contract](#foreground-state-contract) defines current-state synchronization on resume and gives guidance for cancellation races. Adapters and conformance suites should exercise the guide's traces, including concurrent requests and late answers. Those rules are separate from the insertion receipt's identity and do not require another prompt ID. Queueing, steering, sender identity, safe retries, and submission idempotency guarantees remain outside this change.
+The schema and serialization tests establish the wire shape. Adapters still need to implement and validate insertion timing, live reporting for local commands, replay identity for retained messages, and reporting failures after insertion. The [foreground state contract](#foreground-state-contract) defines current-state synchronization on resume and gives guidance for cancellation races. Adapters and conformance suites should exercise the guide's traces, including concurrent requests and late answers. Those rules are separate from the insertion receipt's identity and do not require another prompt ID. Explicit queueing and steering capabilities, sender identity, safe retries, and submission idempotency guarantees remain outside this change.
 
 Depending on how the rest of v2 testing goes, we can either:
@@ -452,5 +453,5 @@
 ## Revision history
 
-2026-10-29: Message IDs are unique per message type, not across the session.
+2026-10-29: Message IDs are unique per message type, not across the session. Prompts sent during active work are inserted or held in order rather than rejected, and held prompts get `-32800` on cancel.
 
 2026-04-13: Initial draft
```

## `rfds-v2/terminal-output.md`

```diff
--- 
+++ 
@@ -9,5 +9,5 @@
 ACP v2 should provide a standard way for Agents to report display-only terminal output. A tool call can reference an Agent-owned terminal by `terminalId`, while separate session updates describe that terminal, replace its stored output for replay, append live output bytes, and report its exit status.
 
-This is a presentation surface, not a Client execution API. It does not let the Client write input, resize, interrupt, kill, wait on, or release the Agent's process.
+This is a presentation surface, not a Client execution API. It does not let the Client write input, resize, interrupt, wait on, or release the Agent's process. The only control is opt-in cancellation, defined by [Background Work](https://agentclientprotocol.com/rfds/v2/background-work.md): an Agent may let the Client stop a terminal's process with `terminal/cancel`.
 
 ## Status quo
@@ -81,5 +81,5 @@
 * `command`: the human-readable command being run. Agents **SHOULD** include it on the first update when the terminal represents a command. It is descriptive and does not ask the Client to execute anything.
 * `cwd`: the command's working directory. Every supplied path **MUST** be absolute.
-* `size`: the terminal size the command runs with, in character cells, with required `cols` and `rows`. It is optional. When present, Clients **SHOULD** render output at this size so that column layouts, progress bars, and cursor-positioned output display as the program wrote them. Without it, Clients choose a size.
+* `size`: the terminal size the command runs with, in character cells, with required `cols` and `rows`. It is optional. When present, Clients can render output at this size so that column layouts, progress bars, and cursor-positioned output display as the program wrote them. Without it, Clients choose a size.
 * `output`: an authoritative replacement snapshot containing required `data`. `data` is RFC 4648 base64-encoded bytes and has JSON Schema `contentEncoding: "base64"`. A concrete snapshot is the complete byte sequence the Agent wants the Client to retain for the terminal at that point. It replaces all previously stored bytes, and Clients **MUST NOT** merge or splice bytes from the previous snapshot into it. Later chunks append to the replacement. Optional nullable `output._meta` is scoped to that snapshot; omission and `null` are equivalent and mean no snapshot metadata was provided.
 * `exitStatus`: a concrete object marks the terminal as exited. Its `exitCode`, `signal`, and `_meta` fields are optional and nullable; omission and `null` are equivalent and mean that value was not provided. Agents should use conventional platform signal names. POSIX examples include `SIGTERM`, `SIGKILL`, and `SIGINT`; other platforms may use platform-specific names. `exitStatus._meta` is scoped to that exit information. `exitStatus: null` clears a previously reported exit status.
@@ -113,6 +113,4 @@
 
 Chunk boundaries have no text or terminal meaning. A chunk may split a UTF-8 code point or ANSI escape sequence, so terminal emulators and transcript decoders retain parser state between chunks. `_meta`, when present, is optional chunk-scoped metadata; omission and `null` both mean no chunk metadata was provided.
-
-JSON-RPC batch entries may be processed in any order. Agents therefore **MUST NOT** put more than one `terminal_update` or `terminal_output_chunk` for the same `terminalId` in one batch when their application order affects the result.
 
 This initial design does not add byte offsets or sequence numbers. Replacement snapshots provide the replay, correction, and resynchronization operation, while chunks provide the efficient live append operation.
@@ -195,5 +193,8 @@
 ## Revision history
 
+* 2026-10-30: `size` is a rendering hint; Clients can render at it rather than SHOULD.
+* 2026-10-29: Removed the batch ordering rule, since ACP v2 no longer uses JSON-RPC batches.
 * 2026-10-27: Added an optional `size` with `cols` and `rows` to `terminal_update`.
+* 2026-10-26: Noted the opt-in `terminal/cancel` control added by [Background Work](https://agentclientprotocol.com/rfds/v2/background-work.md).
 * 2026-10-13: A top-level `_meta` object now patches stored metadata by key, per [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md).
 * 2026-07-14: Initial draft.
```

## `rfds-v2/tool-call-updates.md`

```diff
--- 
+++ 
@@ -53,5 +53,5 @@
 * `[]` and `null` both clear a collection field.
 * `_meta` preserves omitted, `null`, and object values as distinct update signals. An object patches the stored metadata by top-level key, as defined by [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md).
-* For a new `toolCallId`, omitted fields use Client defaults.
+* For a new `toolCallId`, omitted fields start at their protocol defaults.
 * Agents **SHOULD** include `title` the first time they report a `toolCallId`.
 
@@ -113,4 +113,5 @@
 ## Revision history
 
+* 2026-10-29: Omitted fields on a new entity start at protocol defaults, not Client defaults.
 * 2026-10-13: A top-level `_meta` object now patches stored metadata by key, per [Metadata Patches](https://agentclientprotocol.com/rfds/v2/meta-patches.md).
 * 2026-07-14: Distinguished tool-call content item chunks from terminal byte-stream chunks.
```
