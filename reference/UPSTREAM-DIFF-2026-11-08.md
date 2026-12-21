# ACP reference docs — upstream diff vs. local snapshot

Compared: 2026-11-08. Local snapshot last refreshed 2026-11-04.
Fresh copies fetched from agentclientprotocol.com (all `.md` URLs listed in `llms.txt`).
Diffs are computed after normalizing the known ingest transformations (upstream
boilerplate header/footer lines, trailing blank lines). A `+` line is added upstream,
`-` means removed upstream relative to our snapshot.

| File | Status | Changed lines (+/-) |
|---|---|---|
| `announcements/acp-agent-registry-stabilized.md` | unchanged | — |
| `announcements/acp-v2-draft.md` | unchanged | — |
| `announcements/additional-directories-stabilized.md` | unchanged | — |
| `announcements/boolean-config-option-stabilized.md` | unchanged | — |
| `announcements/elicitation-stabilized.md` | unchanged | — |
| `announcements/implementation-information.md` | unchanged | — |
| `announcements/logout-method-stabilized.md` | unchanged | — |
| `announcements/message-id-stabilized.md` | unchanged | — |
| `announcements/model-config-category-stabilized.md` | unchanged | — |
| `announcements/request-cancellation-stabilized.md` | unchanged | — |
| `announcements/sdk-1-0-releases.md` | unchanged | — |
| `announcements/sergey-ignatov-lead-maintainer.md` | unchanged | — |
| `announcements/session-close-stabilized.md` | unchanged | — |
| `announcements/session-config-options-stabilized.md` | unchanged | — |
| `announcements/session-delete-stabilized.md` | unchanged | — |
| `announcements/session-info-update-stabilized.md` | unchanged | — |
| `announcements/session-list-stabilized.md` | unchanged | — |
| `announcements/session-resume-stabilized.md` | unchanged | — |
| `announcements/session-usage-stabilized.md` | unchanged | — |
| `announcements/tool-call-name-stabilized.md` | unchanged | — |
| `announcements/transports-working-group.md` | unchanged | — |
| `get-started/agents.md` | changed | 1 |
| `get-started/architecture.md` | unchanged | — |
| `get-started/clients.md` | changed | 5 |
| `get-started/introduction.md` | unchanged | — |
| `get-started/registry.md` | changed | 12 |
| `libraries/community.md` | unchanged | — |
| `libraries/java.md` | unchanged | — |
| `libraries/kotlin.md` | unchanged | — |
| `libraries/python.md` | unchanged | — |
| `libraries/rust.md` | unchanged | — |
| `libraries/testing.md` | unchanged | — |
| `libraries/typescript.md` | unchanged | — |
| `protocol-v1/agent-plan.md` | unchanged | — |
| `protocol-v1/authentication.md` | unchanged | — |
| `protocol-v1/cancellation.md` | unchanged | — |
| `protocol-v1/content.md` | unchanged | — |
| `protocol-v1/elicitation.md` | unchanged | — |
| `protocol-v1/error.md` | changed | 2 |
| `protocol-v1/extensibility.md` | unchanged | — |
| `protocol-v1/file-system.md` | unchanged | — |
| `protocol-v1/initialization.md` | changed | 8 |
| `protocol-v1/overview.md` | unchanged | — |
| `protocol-v1/prompt-turn.md` | unchanged | — |
| `protocol-v1/schema.md` | changed | 184 |
| `protocol-v1/security.md` | changed | 1 |
| `protocol-v1/session-config-options.md` | unchanged | — |
| `protocol-v1/session-delete.md` | unchanged | — |
| `protocol-v1/session-list.md` | unchanged | — |
| `protocol-v1/session-modes.md` | changed | 2 |
| `protocol-v1/session-setup.md` | changed | 60 |
| `protocol-v1/slash-commands.md` | unchanged | — |
| `protocol-v1/terminals.md` | unchanged | — |
| `protocol-v1/tool-calls.md` | unchanged | — |
| `protocol-v1/transports.md` | unchanged | — |
| `protocol-v2/agent-plan.md` | unchanged | — |
| `protocol-v2/authentication.md` | unchanged | — |
| `protocol-v2/cancellation.md` | unchanged | — |
| `protocol-v2/content.md` | unchanged | — |
| `protocol-v2/elicitation.md` | unchanged | — |
| `protocol-v2/error.md` | changed | 2 |
| `protocol-v2/extensibility.md` | unchanged | — |
| `protocol-v2/initialization.md` | changed | 8 |
| `protocol-v2/migration.md` | changed | 4 |
| `protocol-v2/overview.md` | unchanged | — |
| `protocol-v2/prompt-lifecycle.md` | unchanged | — |
| `protocol-v2/schema.md` | changed | 174 |
| `protocol-v2/security.md` | changed | 1 |
| `protocol-v2/session-config-options.md` | unchanged | — |
| `protocol-v2/session-delete.md` | unchanged | — |
| `protocol-v2/session-list.md` | unchanged | — |
| `protocol-v2/session-setup.md` | changed | 63 |
| `protocol-v2/slash-commands.md` | unchanged | — |
| `protocol-v2/tool-calls.md` | unchanged | — |
| `protocol-v2/transports.md` | unchanged | — |
| `rfds-v2/client-filesystem-terminal-capabilities.md` | unchanged | — |
| `rfds-v2/diff-file-states.md` | unchanged | — |
| `rfds-v2/enum-variant-extension.md` | unchanged | — |
| `rfds-v2/message-updates.md` | unchanged | — |
| `rfds-v2/meta-patches.md` | unchanged | — |
| `rfds-v2/overview.md` | unchanged | — |
| `rfds-v2/permission-requests.md` | unchanged | — |
| `rfds-v2/plan-variants.md` | unchanged | — |
| `rfds-v2/prompt.md` | unchanged | — |
| `rfds-v2/required-session-methods.md` | unchanged | — |
| `rfds-v2/session-resume-replay.md` | unchanged | — |
| `rfds-v2/terminal-output.md` | unchanged | — |
| `rfds-v2/tool-call-updates.md` | unchanged | — |
| `rfds/about.md` | unchanged | — |
| `rfds/acp-agent-registry.md` | unchanged | — |
| `rfds/additional-directories.md` | unchanged | — |
| `rfds/auth-methods.md` | unchanged | — |
| `rfds/boolean-config-option.md` | unchanged | — |
| `rfds/client-system-prompt.md` | changed | 25 |
| `rfds/custom-llm-endpoint.md` | unchanged | — |
| `rfds/elicitation.md` | unchanged | — |
| `rfds/end-turn-token-usage.md` | unchanged | — |
| `rfds/get-auth-state.md` | unchanged | — |
| `rfds/introduce-rfd-process.md` | unchanged | — |
| `rfds/logout-method.md` | unchanged | — |
| `rfds/mcp-over-acp.md` | unchanged | — |
| `rfds/message-id.md` | unchanged | — |
| `rfds/meta-propagation.md` | unchanged | — |
| `rfds/model-config-category.md` | unchanged | — |
| `rfds/plan-operations.md` | unchanged | — |
| `rfds/proxy-chains.md` | unchanged | — |
| `rfds/request-cancellation.md` | unchanged | — |
| `rfds/rust-sdk-v1.md` | unchanged | — |
| `rfds/session-archive.md` | unchanged | — |
| `rfds/session-close.md` | unchanged | — |
| `rfds/session-compaction.md` | unchanged | — |
| `rfds/session-config-options.md` | unchanged | — |
| `rfds/session-delete.md` | unchanged | — |
| `rfds/session-fork.md` | unchanged | — |
| `rfds/session-info-update.md` | unchanged | — |
| `rfds/session-list.md` | unchanged | — |
| `rfds/session-notices.md` | unchanged | — |
| `rfds/session-resume.md` | unchanged | — |
| `rfds/session-set-title.md` | unchanged | — |
| `rfds/session-status.md` | unchanged | — |
| `rfds/session-usage.md` | unchanged | — |
| `rfds/streamable-http-websocket-transport.md` | unchanged | — |
| `rfds/subagents.md` | changed | 5 |
| `rfds/tool-call-name.md` | unchanged | — |
| `rfds/updates.md` | changed | 11 |
| `rfds-v2/background-work.md` | moved | — |
| `announcements/client-system-prompt-stabilized.md` | new | — |
| `brand.md` | new | — |
| `community/code-of-conduct.md` | new | — |
| `community/communication.md` | new | — |
| `community/contributing.md` | new | — |
| `community/governance.md` | new | — |
| `community/working-interest-groups.md` | new | — |
| `publications.md` | new | — |
| `updates.md` | new | — |

# Summary

Upstream changed since the 2026-11-04 refresh: 18 of 126 snapshotted pages differ,
107 are unchanged, and one page was moved. One substantive protocol change landed:
**client-provided system prompts are stabilized** (RFD Completed, 2026-11-06).

1. Client-provided system prompts are now stable in **both** protocol versions. The
   `SystemPrompt`, `SystemPromptMode`, and `SessionSystemPrompt*Capabilities` types
   (plus `systemPrompt` on `session/new`, `session/load`, `session/resume`) moved
   from draft/unstable into the stable v1 and v2 schemas, initialization, session setup,
   error guidance, and security pages. `append` is the baseline mode; `override` requires
   the nested capability. v1 keeps `load`; v2 uses `resume` only.
2. `protocol-v2/migration.md` corrects the `plan_update` shape: the plan payload is
   nested under a `plan` field (`{ "sessionUpdate": "plan_update", "plan": { ... } }`),
   and drops the "Draft only" note for `systemPrompt`.
3. `rfds/client-system-prompt.md` records stabilization, and the new
   `announcements/client-system-prompt-stabilized.md` plus `rfds/updates.md` entry
   document the lifecycle change.
4. `rfds/subagents.md` allows `tool_call/cancel` and `terminal/cancel` for a child's
   items that advertise `capabilities.cancel`, sent with the child's `sessionId`.
5. `protocol-v1/session-modes.md` fixes a schema anchor (`set_mode` not `set-mode`).
6. `get-started/agents.md`, `clients.md`, and `registry.md` are list churn only.

Housekeeping: the previous refresh stored the v2 Background Work RFD at
`rfds/v2/background-work.md`; it belongs with its peers at `rfds-v2/background-work.md`
and has been moved there (content unchanged, so llms.txt and `reference/README.md` are
now consistent).

New upstream pages snapshotted in this refresh (they were previously excluded from the
tree): the site-wide `updates.md`, `publications.md`, `brand.md`, the five `community/`
pages, and `announcements/client-system-prompt-stabilized.md`. Together with the
existing set this covers every textual `.md` page in `llms.txt`.

Verdict: **update applied**. ACP v1 is unchanged apart from the stabilized system-prompt
surface and the anchor fix; the v2 protocol remains a draft.

# Detailed diffs

## `get-started/agents.md`

```diff
--- 
+++ 
@@ -9,4 +9,5 @@
 The following agents can be used with an ACP Client:
 
+* [acp-llm-adapter](https://github.com/euri10/acp-llm-adapter) (DeepSeek, GLM, Groq)
 * [AgentPool](https://phil65.github.io/agentpool/advanced/acp-integration/)
 * [Augment Code](https://docs.augmentcode.com/cli/acp)
```

## `get-started/clients.md`

```diff
--- 
+++ 
@@ -67,5 +67,5 @@
 * [AgentConnect](https://github.com/agentconnect-md/agentconnect) — open-source multi-agent platform that brings ACP agents into team workflows across Slack, Telegram, Discord, Lark, GitHub, and GitLab, managed from a web console
 * [AgentRQ](https://github.com/agentrq/agentrq) — Human-in-the-loop realtime task management and collaboration (Web)
-* [AionUi](https://github.com/iOfficeAI/AionUi)
+* [AionUi](https://github.com/iOfficeAI/AionUi) — open-source desktop client that runs several ACP agents side by side in one window, each in its own session, with MCP support, file preview, scheduled tasks, and a WebUI for reaching the same sessions from another device (Windows, macOS, Linux)
 * [AiRC Orchestration](https://github.com/AiRC-ai/AiRC-Orchestration) — desktop ACP client and agent orchestrator with configurable parallel model teams, MCP tools, persistent project goals and plans, approval controls, and optional supervision across supported local and hosted providers (Windows, macOS, Linux)
 * [aizen](https://aizen.win)
@@ -80,4 +80,5 @@
 * [Coincide](https://coincide.dev) ([GitHub](https://github.com/apoorvdarshan/coincide)) — open-source (MIT) native macOS app (AppKit) that runs Cursor, Grok Build and Antigravity over ACP alongside Claude Code, Codex and OpenCode in one window, and lets a thread switch agents mid-conversation with a recap of the turns the next agent missed
 * [CompozyOS](https://github.com/compozy/compozy) — open-source agent OS: runs ACP agents as a team on loops and schedules, with shared memory and approvals (Web, CLI)
+* [Daruda](https://github.com/daruda-ai/daruda) — open-source (AGPL-3.0) native Rust/GPUI desktop app that runs Claude Code, Codex, Gemini and other ACP agents side by side, each in its own git worktree, with tool-call cards, inline permission approvals, word-level diffs, YAML flows and Ghostty terminals (macOS, Windows, Linux)
 * [DeepChat](https://github.com/ThinkInAIXYZ/deepchat)
 * [Devin Desktop](https://devin.ai/desktop)
@@ -113,4 +114,5 @@
 * [Shellular](https://shellular.dev) ([GitHub](https://github.com/shellular-org))
 * [Sidequery](https://sidequery.dev)
+* [Skylands](https://skylands.ai) ([GitHub](https://github.com/skylands-ai/skylands)) — One self-hosted 3D world of all your machines: run Claude Code, Codex, Goose, and other ACP agents on each, see which files every session is working on, and approve their actions with a unified rule set (Web; Linux, macOS, Windows)
 * [Superlite](https://superlite.dev) - blazing-fast Rust-native desktop client for ACP coding agents with parallel sessions, browser remote, and push notifications (macOS, Windows, Linux, Web)
 * [Tidewave](https://tidewave.ai/)
@@ -118,4 +120,5 @@
 * [Vibex](https://github.com/vibex-ai/vibex) — A native, local-first AI coding workbench for Agent-powered software development. Powered by GPUI and ACP. Your agents. Your workspace. Your control—from prompt to commit, desktop to mobile. Works with Codex, Claude Code, OpenCode, Pi, Grok, DeepSeek Harness, Antigravity, and many more through ACP.
 * [VibeAround](https://github.com/jazzenchen/VibeAround) — all-in-one hub for ACP coding agents (Claude Code, Codex CLI, Gemini CLI, Pi, OpenCode): launch with any model provider, continue the same session across desktop, CLI/TUI, web, mobile browser, and messaging apps, with local and time-scoped remote preview (macOS, Windows, Linux)
+* [Volant](https://usevolant.com) ([GitHub](https://github.com/mysticcoders/volant)) — open-source (MIT) macOS launcher that starts Claude Code, Codex and OpenCode conversations over ACP from one shortcut, with replies, tool status and permission choices in the launcher, alongside app search, notes and clipboard history (macOS)
 * [Web Browser with AI SDK](https://github.com/mcpc-tech/ai-elements-remix-template) (powered by [@mcpc/acp-ai-provider](https://github.com/mcpc-tech/mcpc/tree/main/packages/acp-ai-provider))
 * [Kangaroo](https://github.com/dbkangaroo/kangaroo) — database IDE with Agent Client Protocol support
```

## `get-started/registry.md`

```diff
--- 
+++ 
@@ -177,9 +177,15 @@
 > [https://github.com/getkimchi/kimchi](https://github.com/getkimchi/kimchi)
 
-> [card] [Kimi CLI](https://moonshotai.github.io/kimi-cli/)
->
-> Moonshot AI's coding assistant
+> [card] [Kimi CLI (Legacy)](https://moonshotai.github.io/kimi-cli/)
+>
+> Archived by Moonshot AI. Use Kimi Code instead
 >
 > [https://github.com/MoonshotAI/kimi-cli](https://github.com/MoonshotAI/kimi-cli)
+
+> [card] [Kimi Code](https://moonshotai.github.io/kimi-code/)
+>
+> Moonshot AI's next-gen coding agent
+>
+> [https://github.com/MoonshotAI/kimi-code](https://github.com/MoonshotAI/kimi-code)
 
 > [card] [Kiro CLI](https://kiro.dev/docs/cli/acp/)
```

## `protocol-v1/error.md`

```diff
--- 
+++ 
@@ -50,4 +50,6 @@
 Malformed parameters and unsupported values get `-32602`. For example, an invalid `session/list` cursor, or an unknown `configId` or value in `session/set_config_option`. The same applies to an unknown mode in `session/set_mode`.
 
+A `systemPrompt` the Agent cannot apply gets an error, and `-32602` is recommended. See [System prompt](https://agentclientprotocol.com/protocol/v1/session-setup.md#system-prompt).
+
 ### Unknown sessions
 
```

## `protocol-v1/initialization.md`

```diff
--- 
+++ 
@@ -301,4 +301,12 @@
 Supplying `{}` means the Agent supports additional workspace roots.
 
+**systemPrompt** `SessionSystemPromptCapabilities Object`
+
+The Agent supports
+[`systemPrompt`](https://agentclientprotocol.com/protocol/v1/session-setup#system-prompt) on session
+lifecycle requests. Omitted or `null` both mean the Agent does not
+advertise support. Supplying `{}` means the Agent supports `append` mode.
+Supplying `{ "mode": { "override": {} } }` also advertises `override` mode.
+
 > [!NOTE]
 >
```

## `protocol-v1/schema.md`

```diff
--- 
+++ 
@@ -453,4 +453,14 @@
 The ID of the session to load.
 
+**systemPrompt** `[SystemPrompt](#systemprompt) | null`
+
+System-level instructions for the loaded session.
+
+Optional. Omitted and `null` are equivalent. The Agent may then keep a
+system prompt it stored with the session or use its default instructions.
+Clients MUST only send this when the Agent advertises
+`sessionCapabilities.systemPrompt`, and SHOULD send the same value they used
+when the session was created.
+
 #### LoadSessionResponse
 
@@ -528,4 +538,12 @@
 
 List of MCP (Model Context Protocol) servers the agent should connect to.
+
+**systemPrompt** `[SystemPrompt](#systemprompt) | null`
+
+System-level instructions for the new session.
+
+Optional. Omitted and `null` are equivalent and mean the Agent uses its
+own default instructions. Clients MUST only send this when the Agent
+advertises `sessionCapabilities.systemPrompt`.
 
 #### NewSessionResponse
@@ -691,4 +709,14 @@
 The ID of the session to resume.
 
+**systemPrompt** `[SystemPrompt](#systemprompt) | null`
+
+System-level instructions for the resumed session.
+
+Optional. Omitted and `null` are equivalent. The Agent may then keep a
+system prompt it stored with the session or use its default instructions.
+Clients MUST only send this when the Agent advertises
+`sessionCapabilities.systemPrompt`, and SHOULD send the same value they used
+when the session was created.
+
 #### ResumeSessionResponse
 
@@ -4697,4 +4725,11 @@
 Supplying `\{\}` means the agent supports resuming sessions.
 
+**systemPrompt** `[SessionSystemPromptCapabilities](#sessionsystempromptcapabilities) | null`
+
+Whether the agent supports `systemPrompt` on session lifecycle requests.
+
+Optional. Omitted or `null` both mean the agent does not advertise support.
+Supplying `\{\}` means the agent supports `systemPrompt` in `append` mode.
+
 ## SessionCloseCapabilities
 
@@ -5148,4 +5183,75 @@
 See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
 
+## SessionSystemPromptCapabilities
+
+Capabilities for client-provided system prompts.
+
+Supplying `\{\}` means the agent supports `systemPrompt` on session lifecycle
+requests in `append` mode.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Implementations MUST NOT make assumptions about values at
+these keys.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
+
+**mode** `[SessionSystemPromptModeCapabilities](#sessionsystempromptmodecapabilities) | null`
+
+Delivery modes the agent supports in addition to `append`.
+
+Optional. Omitted or `null` both mean the agent supports only `append`.
+
+## SessionSystemPromptModeCapabilities
+
+System prompt delivery modes the agent supports in addition to `append`.
+
+`append` has no entry because every agent advertising
+`sessionCapabilities.systemPrompt` supports it.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Implementations MUST NOT make assumptions about values at
+these keys.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
+
+**override** `[SessionSystemPromptOverrideCapabilities](#sessionsystempromptoverridecapabilities) | null`
+
+Whether the agent supports `override` mode.
+
+Optional. Omitted or `null` both mean the agent does not advertise support.
+Supplying `\{\}` means the agent supports replacing its built-in default
+instructions with the client-provided system prompt.
+
+## SessionSystemPromptOverrideCapabilities
+
+Capabilities for the `override` system prompt mode.
+
+Supplying `\{\}` means the agent supports replacing its built-in default
+instructions with the client-provided system prompt.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Implementations MUST NOT make assumptions about values at
+these keys.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
+
 ## SessionUpdate
 
@@ -5769,4 +5875,82 @@
 Optional. Omitted and `null` are equivalent and mean no title is provided.
 
+## SystemPrompt
+
+Client-provided system-level instructions for a session.
+
+Clients MUST only send this when the Agent advertises
+`sessionCapabilities.systemPrompt`. Agents that cannot apply it, for example
+because of an unadvertised mode or an unsupported content block type, MUST
+return an error instead of creating, loading, or resuming the session.
+
+**Type:** Object
+
+**Properties:**
+
+**\_meta** `object | null`
+
+The \_meta property is reserved by ACP to allow clients and agents to attach additional
+metadata to their interactions. Implementations MUST NOT make assumptions about values at
+these keys.
+
+See protocol docs: [Extensibility](https://agentclientprotocol.com/protocol/v1/extensibility.md)
+
+**content** `[ContentBlock\[\]](#contentblock)` *required*
+
+The system prompt content.
+
+Agents advertising the capability MUST accept `text` content blocks.
+Clients MUST NOT send other content block types until a future
+capability allows them, and Agents MUST return an error for content
+blocks they do not support.
+
+Clients MUST NOT send an empty array. Agents MAY reject one with
+`-32602` without creating, loading, or resuming the session.
+
+**mode** `[SystemPromptMode](#systempromptmode)` *required*
+
+How the Agent combines `content` with its own instructions.
+
+Required. Agents MUST return an error for a mode they do not support rather than
+treating it as `append` or `override`.
+
+## SystemPromptMode
+
+How the Agent combines a client-provided system prompt with its own instructions.
+
+Unknown modes are preserved so they can be stored,
+proxied, or forwarded. An Agent MUST return an error for a mode it does not
+support rather than treating it as `append` or `override`.
+
+**Type:** Union
+
+**append** `string`
+
+Add the content to the Agent's own instructions rather than replacing them.
+
+Every Agent that advertises `sessionCapabilities.systemPrompt` supports this mode.
+Agents SHOULD give the content system-level precedence, for example in the
+model's system prompt or developer instructions rather than in user-turn
+content. Where it is placed and how it is formatted is implementation-defined.
+
+**override** `string`
+
+Replace the Agent's built-in default instructions with the content.
+
+This does not change tool availability, MCP servers, permissions, or session
+configuration. Context the Agent supplies from the workspace or environment
+MAY still be included. Clients that use this mode take responsibility for any
+tool guidance or safety instructions the Agent's default instructions
+provided, and MUST only use it when the Agent advertises
+`sessionCapabilities.systemPrompt.mode.override`.
+
+**other** `string`
+
+Custom or future system prompt mode.
+
+Values beginning with `_` are reserved for implementation-specific
+extensions. Unknown values that do not begin with `_` are reserved for
+future ACP variants.
+
 ## Terminal
 
```

## `protocol-v1/security.md`

```diff
--- 
+++ 
@@ -52,4 +52,5 @@
 * Agents **SHOULD** request permission before writing files that control execution or approval, such as version-control hooks, editor or Agent settings, and MCP configuration.
 * Clients **SHOULD NOT** open links, run commands, change settings, or send data based only on Agent-authored text.
+* A [system prompt](https://agentclientprotocol.com/protocol/v1/session-setup.md#system-prompt) carries more weight than user turns. Clients **SHOULD** only send content they trust at that level, and Agents **MAY** reject it.
 
 ## Intermediaries
```

## `protocol-v1/session-modes.md`

```diff
--- 
+++ 
@@ -84,5 +84,5 @@
 ### From the Client
 
-Typically, Clients display the available modes to the user and allow them to change the current one, which they can do by calling the [`session/set_mode`](https://agentclientprotocol.com/protocol/v1/schema#session%2Fset-mode) method.
+Typically, Clients display the available modes to the user and allow them to change the current one, which they can do by calling the [`session/set_mode`](https://agentclientprotocol.com/protocol/v1/schema#session%2Fset_mode) method.
 
 ```json theme={null}
```

## `protocol-v1/session-setup.md`

```diff
--- 
+++ 
@@ -361,4 +361,64 @@
 Clients **MUST** only send `additionalDirectories` when the Agent advertises `sessionCapabilities.additionalDirectories`.
 
+## System prompt
+
+Agents that advertise `sessionCapabilities.systemPrompt` allow Clients to include
+system-level instructions on `session/new`, `session/load`, and
+`session/resume`.
+
+```json theme={null}
+{
+  "jsonrpc": "2.0",
+  "id": 1,
+  "method": "session/new",
+  "params": {
+    "cwd": "/home/user/project",
+    "mcpServers": [],
+    "systemPrompt": {
+      "mode": "append",
+      "content": [
+        {
+          "type": "text",
+          "text": "You are a code review specialist. Focus on security issues."
+        }
+      ]
+    }
+  }
+}
+```
+
+`systemPrompt` has the following behavior:
+
+* `mode` is required and selects how the Agent combines `content` with its own instructions
+* `mode` values beginning with `_` are reserved for implementation-specific modes, and other unknown values for future ACP modes. Clients **MUST** only use a mode the Agent advertised. An Agent that receives a mode it does not support **MUST** return an error rather than treating it as `append` or `override`
+* `append` adds `content` to the Agent's own instructions rather than replacing them. The Agent **SHOULD** give it system-level precedence, for example in the model's system prompt or developer instructions rather than in user-turn content. Where it is placed and how it is formatted is up to the Agent
+* `override` replaces the Agent's built-in default instructions. It does not change tool availability, MCP servers, permissions, or session configuration. Context the Agent supplies from the workspace or environment, such as `AGENTS.md` files or skill listings, **MAY** still be included, and Agents **SHOULD** document what they keep. Clients that use `override` take responsibility for any tool guidance or safety instructions the Agent's default instructions provided
+* only `text` content blocks are supported for now: Agents **MUST** accept them, and Clients **MUST NOT** send other content block types until a future capability allows them
+* Clients **MUST NOT** send an empty `content` array. Agents **MAY** reject one with `-32602` without creating, loading, or resuming the session
+* omitting the field or setting it to `null` on `session/new` means the Agent uses its default instructions
+* on `session/load` and `session/resume`, Clients **SHOULD** send the same `systemPrompt` they used when the session was created. When it is omitted, the Agent may keep a prompt it stored with the session or use its default. When it differs, the Agent **SHOULD** apply it, and **MAY** defer the change until it next rebuilds its prompt (for example, after compaction) when applying it immediately would discard prompt caches or preserved reasoning
+* if the Agent cannot apply a supplied `systemPrompt`, for example because of an unadvertised mode, an unsupported content block type, or content that exceeds its limits, it **MUST** return an error and **MUST NOT** create, load, or resume the session. JSON-RPC `-32602` (Invalid params) is the **RECOMMENDED** error for malformed or unsupported values
+
+Clients **MUST** only send `systemPrompt` when the Agent advertises `sessionCapabilities.systemPrompt`, and **MUST** only use `override` mode when the Agent also advertises `sessionCapabilities.systemPrompt.mode.override`:
+
+```json highlight={8-10} theme={null}
+{
+  "jsonrpc": "2.0",
+  "id": 0,
+  "result": {
+    "protocolVersion": 1,
+    "agentCapabilities": {
+      "sessionCapabilities": {
+        "systemPrompt": {
+          "mode": { "override": {} }
+        }
+      }
+    }
+  }
+}
+```
+
+Content delivered at system level carries more weight with the model than user turns or tool output. Clients **SHOULD** only send content they trust at that level.
+
 ## Session ID
 
```

## `protocol-v2/error.md`

```diff
--- 
+++ 
@@ -51,4 +51,6 @@
 Malformed parameters and unsupported values get `-32602`. For example, an invalid `session/list` cursor, or in `session/set_config_option` an unknown `configId`, an invalid value, or a value `type` that is unsupported or doesn't match the option.
 
+A `systemPrompt` the Agent cannot apply gets an error, and `-32602` is recommended. See [System prompt](https://agentclientprotocol.com/protocol/v2/session-setup.md#system-prompt).
+
 ### Unknown sessions
 
```

## `protocol-v2/initialization.md`

```diff
--- 
+++ 
@@ -254,4 +254,12 @@
 Supplying `{}` means the Agent supports additional workspace roots.
 
+**systemPrompt** `SessionSystemPromptCapabilities Object`
+
+The Agent supports
+[`systemPrompt`](https://agentclientprotocol.com/protocol/v2/session-setup#system-prompt) on session
+lifecycle requests. Omitted or `null` both mean the Agent does not
+advertise support. Supplying `{}` means the Agent supports `append` mode.
+Supplying `{ "mode": { "override": {} } }` also advertises `override` mode.
+
 #### Session prompt capabilities
 
```

## `protocol-v2/migration.md`

```diff
--- 
+++ 
@@ -216,5 +216,5 @@
 | `sessionCapabilities.delete` | `session.delete`. |
 | `sessionCapabilities.additionalDirectories` | `session.additionalDirectories`. |
-| `sessionCapabilities.systemPrompt`, including `mode.override` | **Draft only.** `session.systemPrompt`, including `mode.override`. Object markers unchanged. |
+| `sessionCapabilities.systemPrompt`, including `mode.override` | `session.systemPrompt`, including `mode.override`. Object markers unchanged. |
 | `sessionCapabilities.fork` | **Draft only.** `session.fork`. |
 | `auth.logout` | Marker removed. A non-empty `authMethods` list requires both `auth/login` and `auth/logout`. |
@@ -902,5 +902,5 @@
 8. **Diffs.** Replace `oldText`/`newText` with `changes` (+ `fileType`/`mimeType` where known) and provide `patch` in `git_patch` format whenever feasible. If a tool's input describes an edit only as a snippet, read the file somewhere the tool waits on, before it can run, or send no diff until the change is done (see [Edits known only as a snippet](#edits-known-only-as-a-snippet)).
 9. **Permissions.** Put prompt copy in required `title` (+ optional `description`). Use the `tool_call` subject for tool-call state and the `command` subject for a command, required absolute cwd, and optional tool-call/terminal associations. Treat a `cancelled` outcome as "don't proceed with this operation", not as the turn ending.
-10. **Plans.** Send `plan_update` with `{ "type": "items", "planId": ..., "entries": [...] }`.
+10. **Plans.** Send `plan_update` with `{ "sessionUpdate": "plan_update", "plan": { "type": "items", "planId": ..., "entries": [...] } }`.
 11. **Modes and config options.** Drop `session/set_mode`, `modes`, and `current_mode_update`. Expose the same state as config options with `category: "mode"` and emit `config_option_update`. Rename option `id` to `configId` and group `group` to `groupId`, and require the `type` discriminator (`"id"` or `"boolean"`) on `session/set_config_option`.
 12. **Replay.** Handle `replayFrom` on `session/resume`. Replay history as ordinary `session/update` notifications when asked, current-state snapshots such as terminal `output` are fine. When the Client may already hold an entity's `_meta`, remove stale keys explicitly, since an `_meta` object no longer replaces them. Start chunked messages with an empty-content update. Remove `session/load`.
```

## `protocol-v2/schema.md`

```diff
--- 
+++ 
@@ -502,4 +502,12 @@
 List of MCP (Model Context Protocol) servers the agent should connect to.
 
+**systemPrompt** `[SystemPrompt](#systemprompt) | null`
+
+System-level instructions for the new session.
+
+Optional. Omitted and `null` are equivalent and mean the Agent uses its
+own default instructions. Clients MUST only send this when the Agent
+advertises `session.systemPrompt`.
+
 #### NewSessionResponse
 
@@ -715,4 +723,14 @@
 
 The ID of the session to resume.
+
+**systemPrompt** `[SystemPrompt](#systemprompt) | null`
+
+System-level instructions for the resumed session.
+
+Optional. Omitted and `null` are equivalent. The Agent may then keep a
+system prompt it stored with the session or use its default instructions.
+Clients MUST only send this when the Agent advertises
+`session.systemPrompt`, and SHOULD send the same value they used when the
+session was created.
 
 #### ResumeSessionResponse
@@ -5750,4 +5768,11 @@
 required by `session/prompt`.
 
+**systemPrompt** `[SessionSystemPromptCapabilities](#sessionsystempromptcapabilities) | null`
+
+Whether the agent supports `systemPrompt` on session lifecycle requests.
+
+Optional. Omitted and `null` are equivalent and mean the agent does not advertise support.
+Supplying `\{\}` means the agent supports `systemPrompt` in `append` mode.
+
 ## SessionConfigBoolean
 
@@ -6139,4 +6164,75 @@
 
 The session ID from the request.
+
+## SessionSystemPromptCapabilities
+
+Capabilities for client-provided system prompts.
+
+Supplying `\{\}` means the agent supports `systemPrompt` on session lifecycle
+requests in `append` mode.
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
+**mode** `[SessionSystemPromptModeCapabilities](#sessionsystempromptmodecapabilities) | null`
+
+Delivery modes the agent supports in addition to `append`.
+
+Optional. Omitted and `null` are equivalent and mean the agent supports only `append`.
+
+## SessionSystemPromptModeCapabilities
+
+System prompt delivery modes the agent supports in addition to `append`.
+
+`append` has no entry because every agent advertising `session.systemPrompt`
+supports it.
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
+**override** `[SessionSystemPromptOverrideCapabilities](#sessionsystempromptoverridecapabilities) | null`
+
+Whether the agent supports `override` mode.
+
+Optional. Omitted and `null` are equivalent and mean the agent does not advertise support.
+Supplying `\{\}` means the agent supports replacing its built-in default
+instructions with the client-provided system prompt.
+
+## SessionSystemPromptOverrideCapabilities
+
+Capabilities for the `override` system prompt mode.
+
+Supplying `\{\}` means the agent supports replacing its built-in default
+instructions with the client-provided system prompt.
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
 
 ## SessionUpdate
@@ -7432,4 +7528,82 @@
 Optional. Omitted and `null` are equivalent and mean no title is provided.
 
+## SystemPrompt
+
+Client-provided system-level instructions for a session.
+
+Clients MUST only send this when the Agent advertises
+`session.systemPrompt`. Agents that cannot apply it, for example because of
+an unadvertised mode or an unsupported content block type, MUST return an
+error instead of creating or resuming the session.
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
+**content** `[ContentBlock\[\]](#contentblock)` *required*
+
+The system prompt content.
+
+Agents advertising the capability MUST accept `text` content blocks.
+Clients MUST NOT send other content block types until a future
+capability allows them, and Agents MUST return an error for content
+blocks they do not support, including unknown types.
+
+Clients MUST NOT send an empty array. Agents MAY reject one with
+`-32602` without creating or resuming the session.
+
+**mode** `[SystemPromptMode](#systempromptmode)` *required*
+
+How the Agent combines `content` with its own instructions.
+
+Required. Agents MUST return an error for a mode they do not support rather than
+treating it as `append` or `override`.
+
+## SystemPromptMode
+
+How the Agent combines a client-provided system prompt with its own instructions.
+
+Unknown modes are preserved so they can be stored,
+proxied, or forwarded. An Agent MUST return an error for a mode it does not
+support rather than treating it as `append` or `override`.
+
+**Type:** Union
+
+**append** `string`
+
+Add the content to the Agent's own instructions rather than replacing them.
+
+Every Agent that advertises `session.systemPrompt` supports this mode.
+Agents SHOULD give the content system-level precedence, for example in the
+model's system prompt or developer instructions rather than in user-turn
+content. Where it is placed and how it is formatted is implementation-defined.
+
+**override** `string`
+
+Replace the Agent's built-in default instructions with the content.
+
+This does not change tool availability, MCP servers, permissions, or session
+configuration. Context the Agent supplies from the workspace or environment
+MAY still be included. Clients that use this mode take responsibility for any
+tool guidance or safety instructions the Agent's default instructions
+provided, and MUST only use it when the Agent advertises
+`session.systemPrompt.mode.override`.
+
+**other** `string`
+
+Custom or future system prompt mode.
+
+Values beginning with `_` are reserved for implementation-specific
+extensions. Unknown values that do not begin with `_` are reserved for
+future ACP variants.
+
 ## Terminal
 
```

## `protocol-v2/security.md`

```diff
--- 
+++ 
@@ -53,4 +53,5 @@
 * Agents **SHOULD** request permission before writing files that control execution or approval, such as version-control hooks, editor or Agent settings, and MCP configuration.
 * Clients **SHOULD NOT** open links, run commands, change settings, or send data based only on Agent-authored text.
+* A [system prompt](https://agentclientprotocol.com/protocol/v2/session-setup.md#system-prompt) carries more weight than user turns. Clients **SHOULD** only send content they trust at that level, and Agents **MAY** reject it.
 
 ## Intermediaries
```

## `protocol-v2/session-setup.md`

```diff
--- 
+++ 
@@ -437,4 +437,67 @@
 Agents that advertise the capability **MUST** reject a request with `-32602` if any entry is not an absolute path, and **MAY** reject entries that don't exist or aren't directories. Agents **MAY** ignore duplicate entries and entries equal to `cwd`, so the list reported in [`SessionInfo`](https://agentclientprotocol.com/protocol/v2/session-list) can differ from the request. Agents that don't advertise the capability ignore the field.
 
+## System prompt
+
+Agents that advertise `session.systemPrompt` allow Clients to include
+system-level instructions on `session/new` and `session/resume`.
+
+```json theme={null}
+{
+  "jsonrpc": "2.0",
+  "id": 1,
+  "method": "session/new",
+  "params": {
+    "cwd": "/home/user/project",
+    "systemPrompt": {
+      "mode": "append",
+      "content": [
+        {
+          "type": "text",
+          "text": "You are a code review specialist. Focus on security issues."
+        }
+      ]
+    }
+  }
+}
+```
+
+`systemPrompt` has the following behavior:
+
+* `mode` is required and selects how the Agent combines `content` with its own instructions
+* `mode` values beginning with `_` are reserved for implementation-specific modes, and other unknown values for future ACP modes. Clients **MUST** only use a mode the Agent advertised. An Agent that receives a mode it does not support **MUST** return an error rather than treating it as `append` or `override`
+* `append` adds `content` to the Agent's own instructions rather than replacing them. The Agent **SHOULD** give it system-level precedence, for example in the model's system prompt or developer instructions rather than in user-turn content. Where it is placed and how it is formatted is up to the Agent
+* `override` replaces the Agent's built-in default instructions. It does not change tool availability, MCP servers, permissions, or session configuration. Context the Agent supplies from the workspace or environment, such as `AGENTS.md` files or skill listings, **MAY** still be included, and Agents **SHOULD** document what they keep. Clients that use `override` take responsibility for any tool guidance or safety instructions the Agent's default instructions provided
+* only `text` content blocks are supported for now: Agents **MUST** accept them, and Clients **MUST NOT** send other content block types until a future capability allows them. Agents **MUST** return an error for content blocks they do not support, including unknown types
+* Clients **MUST NOT** send an empty `content` array. Agents **MAY** reject one with `-32602` without creating or resuming the session
+* omitting the field or setting it to `null` on `session/new` means the Agent uses its default instructions
+* on `session/resume`, Clients **SHOULD** send the same `systemPrompt` they used when the session was created. When it is omitted, the Agent may keep a prompt it stored with the session or use its default. When it differs, the Agent **SHOULD** apply it, and **MAY** defer the change until it next rebuilds its prompt (for example, after compaction) when applying it immediately would discard prompt caches or preserved reasoning
+* if the Agent cannot apply a supplied `systemPrompt`, for example because of an unadvertised mode, an unsupported content block type, or content that exceeds its limits, it **MUST** return an error and **MUST NOT** create or resume the session. JSON-RPC `-32602` (Invalid params) is the **RECOMMENDED** error for malformed or unsupported values
+
+Clients **MUST** only send `systemPrompt` when the Agent advertises `session.systemPrompt`, and **MUST** only use `override` mode when the Agent also advertises `session.systemPrompt.mode.override`:
+
+```json highlight={8-10} theme={null}
+{
+  "jsonrpc": "2.0",
+  "id": 0,
+  "result": {
+    "protocolVersion": 2,
+    "capabilities": {
+      "session": {
+        "systemPrompt": {
+          "mode": { "override": {} }
+        }
+      }
+    },
+    "info": {
+      "name": "my-agent",
+      "title": "My Agent",
+      "version": "1.0.0"
+    }
+  }
+}
+```
+
+Content delivered at system level carries more weight with the model than user turns or tool output. Clients **SHOULD** only send content they trust at that level.
+
 ## Session ID
 
```

## `rfds/client-system-prompt.md`

```diff
--- 
+++ 
@@ -177,19 +177,19 @@
 
 The unstable schema landed in
-[PR #2361](https://github.com/agentclientprotocol/agent-client-protocol/pull/2361),
-behind the `unstable_session_system_prompt` Cargo feature:
+[PR #2361](https://github.com/agentclientprotocol/agent-client-protocol/pull/2361)
+and was stabilized for both protocol versions:
 
 * Both protocol versions define `SystemPrompt`, `SystemPromptMode`, and the
   `SessionSystemPrompt*Capabilities` types, and accept `systemPrompt` on their
-  session lifecycle requests.
-* The unstable JSON schemas and the draft protocol guides for both versions
-  describe the capability and the field. See the
-  [v1 guide](https://agentclientprotocol.com/protocol/v1/draft/session-setup.md#system-prompt-unstable) and
-  [v2 guide](https://agentclientprotocol.com/protocol/v2/draft/session-setup.md#system-prompt-unstable).
-
-The feature remains behind `unstable_session_system_prompt` and is not included
-in the stable schemas. Preview does not stabilize the wire contract.
-
-Agent implementations have also landed for both protocol versions:
+  session lifecycle requests. `session/fork` itself remains unstable, so the
+  field on fork requests stays behind `unstable_session_fork`.
+* The stable JSON schemas and protocol guides for both versions describe the
+  capability and the field. See the
+  [v1 guide](https://agentclientprotocol.com/protocol/v1/session-setup.md#system-prompt) and
+  [v2 guide](https://agentclientprotocol.com/protocol/v2/session-setup.md#system-prompt).
+
+### External implementation evidence
+
+Agent implementations have landed for both protocol versions:
 
 | Implementation | Reference | Behavior |
@@ -368,2 +368,3 @@
 * 2026-10-12: Added the unstable v1 and v2 schema behind `unstable_session_system_prompt`, with draft docs. Made `mode` extensible under the enum variant extension rule
 * 2026-10-30: Moved to Preview. Clients must not send an empty `content` array, and Agents may reject one. Added the Claude Agent and Codex adapter implementations
+* 2026-11-06: Moved to Completed. Stabilized `systemPrompt` and its capability in both protocol versions with the Preview semantics unchanged. Protocol v2 remains draft overall
```

## `rfds/subagents.md`

```diff
--- 
+++ 
@@ -959,5 +959,8 @@
 changes runtime attachment and is not a read-only history query. The only
 mutation capability defined by this RFD is `cancel`; direct child load, resume,
-and close are therefore not allowed. The parent Agent's own communication with
+and close are therefore not allowed. A child's tool call or terminal that
+advertises its own `capabilities.cancel` enables `tool_call/cancel` or
+`terminal/cancel` for that item, sent with the child's `sessionId`, whether or
+not the child advertises `cancel`. It enables nothing else on the child. The parent Agent's own communication with
 its children is not a Client-initiated mutation and is not restricted by these
 capabilities.
```

## `rfds/updates.md`

```diff
--- 
+++ 
@@ -8,4 +8,15 @@
 
 This page tracks lifecycle changes for ACP Requests for Dialog. For broader ACP announcements, see [Updates](https://agentclientprotocol.com/updates.md).
+
+**November 6, 2026**
+
+## Client-Provided System Prompt RFD moves to Completed
+
+The Client-Provided System Prompt RFD has been stabilized and is now included in
+the protocol schemas and guides for ACP v1 and v2. See the
+[v1 guide](https://agentclientprotocol.com/protocol/v1/session-setup.md#system-prompt), the
+[v2 guide](https://agentclientprotocol.com/protocol/v2/session-setup.md#system-prompt), and the
+[RFD](https://agentclientprotocol.com/rfds/client-system-prompt.md) for delivery modes, lifecycle, and error
+semantics.
 
 **October 30, 2026**
```
