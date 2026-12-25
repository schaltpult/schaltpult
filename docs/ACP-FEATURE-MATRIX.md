# ACP feature matrix — schaltpult

Source snapshot: `reference/acp/` (last refreshed 2026-12-15). One table: what each feature is in ACP v1 and ACP v2, and whether schaltpult supports it.

## Official matrix check (2026-12-19)

The ACP website has **no official client/agent feature matrix**. Checked `https://agentclientprotocol.com/llms.txt`, the live site search API, the `get-started/clients` and `get-started/agents` pages, and the full `docs/` tree of `agentclientprotocol/agent-client-protocol`:

- `get-started/clients` and `get-started/agents` are implementer directories only (name, links, one-line description); no capability columns.
- Per-feature "implementations" tables exist only inside some RFDs (e.g. `rfds/plan-operations.md`, `rfds/client-system-prompt.md`, `rfds/agent-skills.md`); they cover one feature each, not the protocol.
- `libraries/testing` links the experimental `agentclientprotocol/acp-tck` Test Compatibility Kit. It reports per-requirement pass/fail verdicts for an Agent and is explicitly not an official conformance statement; it is not a feature matrix.

This document is therefore built from the protocol/RFD reference plus a code audit of schaltpult.

## Legend

- **ACP1 stable** — normative in `reference/acp/protocol-v1/` (stable protocol v1).
- **ACP1 RFD** — `✓` = covered by an RFD in `reference/acp/rfds/` (completed RFDs are already folded into v1 stable, and remain as design rationale); `draft` = RFD only, not in the published stable schema.
- **ACP2 stable** — normative in `reference/acp/protocol-v2/`. ACP v2 is **Preview** (2026-11-20), still subject to change; this column is the published v2 Preview baseline. `removed` = existed in v1 and was removed in v2.
- **ACP2 RFD** — `✓` = covered by `reference/acp/rfds-v2/` (v2 design rationale, folded into the v2 Preview pages) or a draft RFD; `draft` = RFD/draft only, not in the published v2 pages or schema.
- **Schaltpult** — ✅ supported; 🟡 partial or caveated; ❌ not supported. Evidence is in `src/` (shared by the VS Code extension and standalone web app).

## Feature matrix

| Area | Feature | ACP1 stable | ACP1 RFD | ACP2 stable | ACP2 RFD | Schaltpult | Comments |
|---|---|---|---|---|---|---|---|
| Transport | JSON-RPC 2.0 request/response/notification encoding | ✓ | — | ✓ | — | ✅ | SDK-provided on both versions. |
| Transport | stdio transport (newline-delimited JSON-RPC over child stdin/stdout) | ✓ | — | ✓ | — | ✅ | `connection/transport.ts`, `protocol/v2/connect.ts`; child-process stdio only. |
| Transport | stderr logging from agent | ✓ | — | ✓ | — | ✅ | Captured and surfaced in stderr/crash diagnostics. |
| Transport | Custom transports | ✓ | — | ✓ | — | ❌ | Only stdio is implemented. |
| Transport | Streamable HTTP / WebSocket transport | — | draft | — | draft | ❌ | RFD only (`rfds/streamable-http-websocket-transport.md`). |
| Transport | Request IDs are string or integer (v2: never `null`, no reuse while pending) | ✓ | — | ✓ | — | ✅ | Delegated to v1/v2 SDKs. |
| Transport | No JSON-RPC batches (v2 rejects arrays with `-32600`) | — | — | ✓ | — | ✅ | SDK framing. |
| Transport | Shutdown (Client closes Agent stdin; Agent exits) and process cleanup | implicit | — | ✓ | — | ✅ | Connection close rejects pending requests and aborts handler signals; chat retirement sends `session/close` when advertised, closes the transport, then kills the process tree (`connection/spawn.ts`, `processTree/`, `chatRetirement.ts`); no stdin-close handshake is relied on. |
| Transport | Message timing (agent may send requests/notifications any time after initialize) and ordering | ✓ | — | ✓ | — | ✅ | Handlers registered for the connection lifetime; updates applied in order per session. |
| Transport | Retry classes (Idempotent / Keyed / Duplicating / Not retried) | — | — | ✓ | ✓ | 🟡 | `session/prompt` idempotencyKey implemented and persisted for retries/failed work; other retry classes are not modeled. |
| Transport | Conventions: camelCase keys, snake_case discriminators, absolute paths, 1-based lines | ✓ | — | ✓ | — | ✅ | Follows SDK schemas; paths/lines validated where consumed. |
| Transport | Consistent ID naming (v2 `configId`, `groupId`, `methodId`) | — | — | ✓ | ✓ | ✅ | Supported in v2 parsing/rendering. |
| Initialization | `initialize` handshake (v1: `protocolVersion`/`clientCapabilities`/`clientInfo` ↔ `agentCapabilities`/`agentInfo`) | ✓ | — | removed | — | ✅ | Strict validation; connection closed on mismatch/malformed response. v1 `agentInfo` may be absent. |
| Initialization | `initialize` handshake (v2: `info` + `capabilities` on both sides) | — | — | ✓ | ✓ | ✅ | `protocol/v2/initialize.ts`. |
| Initialization | Version negotiation (single integer major version; v1 mismatched version closes) | ✓ | — | ✓ | ✓ | ✅ | v1 strictly checks the expected version; v2 maps `-32022` with `{requested, supported}`. |
| Initialization | Protocol auto-negotiation (`auto`: probe v2, fall back to v1 once) | — | — | — | — | ✅ | Product extension in `protocol/negotiate.ts`, not an ACP feature; caches result per agent definition; discards v2 attempt process before v1 retry. |
| Initialization | Repeating `initialize` before the first other request | — | — | ✓ | — | ❌ | Re-connection uses a new attempt/process instead of repeating initialize. |
| Initialization | Requests before initialization rejected with `-32600` | ✓ | — | ✓ | — | ✅ | SDK/client behavior; app sends only initialize first. |
| Initialization | Implementation info (`clientInfo`/`agentInfo`; v2 required `info` with name/title/version) | ✓ | — | ✓ | ✓ | ✅ | Name/version on both versions; v2 sends title "Schaltpult"; v1 clientInfo carries no title. |
| Capability (client) | `auth.terminal` | ✓ | ✓ | ✓ | ✓ | ✅ native / 🟡 standalone | Native VS Code advertises it on v1 and v2. Standalone omits it on both: a terminal would need `node-pty` (D-49). Terminal methods listed anyway are manual guidance. |
| Capability (client) | `elicitation.form` and `elicitation.url` (explicit per-mode markers) | ✓ | ✓ | ✓ | ✓ | ✅ | Native advertises both; standalone advertises configured modes and omits the group when none. |
| Capability (client) | `fs.readTextFile` / `fs.writeTextFile` | ✓ | — | removed | ✓ | ❌ | Deliberately not implemented for security reasons: exposing client-side file read/write would let an agent access host files outside the user-visible tool/permission path, so no fs handlers or capability are advertised. |
| Capability (client) | `terminal` (client `terminal/*` execution) | ✓ | — | removed | ✓ | ❌ | No client terminal handlers or capability advertisement. |
| Capability (client) | `plan` (opt-in for `plan_update`/`plan_removed`) | ✓ | ✓ | removed | ✓ | ❌ | Not advertised on v1. v1 mirror accepts the variants but the normalizer maps them to unknown/diagnostic; v2 plan ops work without a capability. |
| Capability (client) | `session.configOptions.boolean` | ✓ | ✓ | removed | ✓ | ❌ | Not advertised on v1 (peer throws on boolean). v2 boolean options are parsed and wire-settable but filtered out of the UI (see config options row). |
| Capability (client) | `session.notices` | ✓ | ✓ | removed | ✓ | ❌ | Not advertised on v1; v1 `notice` becomes an unsupported-update diagnostic row. v2 notices work (see notices row). |
| Capability (client) | `session.compaction` | ✓ | ✓ | removed | ✓ | ❌ | Not advertised on v1; v2 compaction updates are parsed but never rendered. |
| Capability (client) | `subagents` | ✓ | ✓ | removed (baseline) | ✓ | ✅ | Advertised on v1 by both hosts; v2 subagent updates handled without a capability. |
| Capability (client) | `session.promptSuggestions` | — | draft | — | draft | ❌ | RFD only; not advertised, no UI. |
| Capability (client) | `session.cursors` | — | draft | — | draft | ✅ | Advertised on v1 (`session: { cursors: {} }`), where agents send cursors only on request; see `cursor_update`. |
| Capability (client) | `session.rewind` | — | draft | — | draft | ✅ | Advertised by both hosts on v1 and v2, so agents send rewind positions and `session_rewound`. |
| Capability (client) | `session.commands.skill` | — | — | — | draft | ❌ | RFD only. |
| Capability (client) | Capability omission and object support-marker semantics | ✓ | — | ✓ | ✓ | ✅ | Presence checks (v2) and strict boolean checks (v1) implemented in capability mapping. |
| Capability (agent) | `loadSession` | ✓ | — | removed | — | ✅ | Gates v1 `session/load`; v2 maps `capabilities.session` presence to replay-capable resume. |
| Capability (agent) | Prompt capabilities (`image`, `audio`, `embeddedContext`; v2 `session.prompt.*`) | ✓ | — | ✓ | — | ✅ | All three gate prompt content-block construction. |
| Capability (agent) | MCP capabilities (v1 `http`/`sse`; v2 `session.mcp.stdio`/`http`) | ✓ | — | ✓ | — | 🟡 | Flags are mapped (v1: implicit stdio + `http`; SSE not mapped; v2: stdio/http) but have no consumer. Client-provided MCP server configuration is deliberately not implemented for security reasons (it would let an agent launch arbitrary MCP processes/tools through the client); agents use their own MCP setup instead. |
| Capability (agent) | `sessionCapabilities.list` / `resume` / `close` (v2 baseline `session` group) | ✓ | — | ✓ | ✓ | ✅ | List/resume/close are capability-gated and used. |
| Capability (agent) | `sessionCapabilities.delete` / v2 `session.delete` | ✓ | ✓ | ✓ | ✓ | ❌ | Flag mapped; v2 peer method defined capability-gated but no caller; v1 peer has no delete; product "forget" is local-store only. |
| Capability (agent) | `sessionCapabilities.title` / v2 `session.title` | ✓ | ✓ | ✓ | ✓ | ✅ | Gates `session/set_title` on rename; server-normalized title stored. |
| Capability (agent) | `sessionCapabilities.additionalDirectories` / v2 `session.additionalDirectories` | ✓ | ✓ | ✓ | ✓ | ❌ | Flag parsed; never sent on setup/list; only agent-reported child directories are displayed. |
| Capability (agent) | `sessionCapabilities.systemPrompt` including `mode.override` | ✓ | ✓ | ✓ | ✓ | ❌ | Not mapped in capability records and no `systemPrompt` is ever sent. |
| Capability (agent) | `sessionCapabilities.options` / v2 `session.options` | ✓ | ✓ | ✓ | ✓ | ✅ | Pre-session `session/options` query and initial `configOptions` on setup. |
| Capability (agent) | `auth.logout` (v1) / non-empty `authMethods` implying `auth/login` + `auth/logout` (v2) | ✓ | ✓ | ✓ | ✓ | ✅ | `capabilities.authLogout`; gates "Sign out…" in the View menu. |
| Capability (agent) | `auth.status` | ✓ | ✓ | ✓ | ✓ | ✅ | `capabilities.authStatus`; gates every `auth/status` call and update. |
| Capability (agent) | `providers` (configurable LLM providers) | — | draft | — | draft | ❌ | Capability flag parsed only; RFD draft. |
| Capability (agent) | `quota` | — | draft | — | draft | ❌ | RFD draft; only error-data schema mirrored. |
| Capability (agent) | `session.fork` | — | draft | — | draft | ✅ | Gates every fork action. |
| Capability (agent) | `session.archive` / `session.status` | — | draft | — | draft | ❌ | RFD drafts; not mapped. |
| Auth | `authMethods` descriptors (v1 `id`, default type `agent`, `terminal` args/env map; v2 `methodId`, required `type`, env array) | ✓ | ✓ | ✓ | ✓ | ✅ | Validated; malformed entries dropped (incl. duplicate v2 env names, bad args/env). |
| Auth | `authenticate` (v1) / `auth/login` (v2) | ✓ | ✓ | ✓ | ✓ | ✅ | Chat auth card and discovery auth retry. |
| Auth | Terminal auth launch (configured agent program + args/env, exit 0, reconnect/reinitialize) | ✓ | ✓ | ✓ | ✓ | ✅ native / 🟡 standalone | Native runs the terminal and relaunches; standalone has no terminal seam and shows manual guidance for terminal methods. |
| Auth | Terminal launch safety (argv array, no shell, env precedence, env not logged) | ✓ | ✓ | ✓ | ✓ | ✅ | Element-wise argv; env precedence shell < definition < method; env never logged. Added arguments and variables are shown for approval, risky variables with a warning (`terminalLaunchReview.ts`). A Windows batch file as the agent command is not refused. |
| Auth | `logout` (v1) / `auth/logout` (v2) | ✓ | ✓ | ✓ | ✓ | ✅ | View menu, after a confirmation (`chat/agentAccount.ts`). |
| Auth | `auth/status` and `auth/status_update` | ✓ | ✓ | ✓ | ✓ | ✅ | Account in the View menu; `unauthenticated` offers the sign-in card. Chat connections only, not history listings. |
| Auth | `-32000` Authentication required handling and retry after sign-in | ✓ | — | ✓ | ✓ | ✅ | Error routing (`util/errors.ts`), auth flow, one retry after successful sign-in. |
| Auth | Auth failure during v2 work (`stopReason: "error"` with `error.code: -32000`) | — | — | ✓ | ✓ | ✅ | Idle error stop reason becomes an agent failure record; no automatic resubmission. |
| Session | `session/new` (v1 requires `mcpServers`; v2 optional), cwd, config options | ✓ | — | ✓ | — | ✅ | Lazy session creation on first send; v1 sends `mcpServers: []`; v2 omits it; pending option picks sent. |
| Session | `session/load` (v1 history replay, gated by `loadSession`) | ✓ | — | removed | ✓ | ✅ | v1 calls `session/load`; v2 maps load to `session/resume` with `replayFrom: {type:"start"}`. |
| Session | `session/resume` | ✓ | ✓ | ✓ | ✓ | ✅ | Reconnect/recovery paths; capability-gated on v1. |
| Session | `replayFrom` cursor and `replay_complete` marker | — | — | ✓ | ✓ | ✅ | `{type:"start"}` replay; `replay_complete` drives per-session/child restore windows. |
| Session | `session/close` | ✓ | ✓ | ✓ | ✓ | ✅ | Capability-gated on v1; v2 baseline; 5s timeout; `-32002` tolerated. |
| Session | `session/delete` | ✓ | ✓ | ✓ | ✓ | ❌ | See capability row; local forget only. |
| Session | `session/list` with `cwd` filter and opaque cursor pagination | ✓ | ✓ | ✓ | ✓ | ✅ | Live history branch when advertised; `nextCursor` exhaustion; load-more reuses parked connection. |
| Session | `session/set_title` (agent-normalized title returned) | ✓ | ✓ | ✓ | ✓ | ✅ | Rename flows through `chat/sessionTitle.ts`; gated on capability; retries on next established session if connection died. |
| Session | `session_info_update` (title/updatedAt metadata) | ✓ | ✓ | ✓ | ✓ | ✅ | Applies title/updatedAt; v2 `null` clear is ignored because no meta-clear operation exists. |
| Session | `session/options` (options before a session exists) | ✓ | ✓ | ✓ | ✓ | ✅ | One background query per ready-without-session episode; picks sent as initial `configOptions`. |
| Session | Initial `configOptions` on `session/new`/`load`/`resume` | ✓ | ✓ | ✓ | ✓ | ✅ | Ordered by advertised options; v1 entries `{configId,value}`, v2 adds `type:"id"`; ignored picks not persisted. |
| Session | `additionalDirectories` on setup requests and `SessionInfo` | ✓ | ✓ | ✓ | ✓ | ❌ | Never sent; agent-reported child directories are displayed separately (subagents). |
| Session | `systemPrompt` (`append`/`override`, text blocks only) | ✓ | ✓ | ✓ | ✓ | ❌ | Absent everywhere. |
| Session | Working directory `cwd`, session ID, active-session rules | ✓ | — | ✓ | — | ✅ | cwd pinned per chat; session IDs bound to chats; child effective directories tracked. |
| Session | MCP servers (stdio/http; v1 SSE) | ✓ | — | ✓ (stdio/http; SSE removed) | — | ❌ | Deliberately not implemented for security reasons: the client does not supply MCP servers to agents (v1 sends the literal empty list `mcpServers: []`, v2 omits the field), avoiding unattended MCP process launches and tool injection through the client. |
| Session | Workspace root set and root security | ✓ | — | ✓ | — | 🟡 | cwd tracked; no client fs/terminal execution to gate; attachment path containment is symlink-resolved. |
| Config options | `configOptions` select options (flat list) | ✓ | ✓ | ✓ | ✓ | ✅ | Picker panel; `session/set_config_option` id-valued; response replaces complete state. |
| Config options | Grouped select options (v1 `group`; v2 `groupId`) | ✓ | ✓ | ✓ | ✓ | ✅ | Groups flattened with group labels. |
| Config options | Boolean config options | ✓ | ✓ | ✓ (baseline) | ✓ | 🟡 | v2 parses booleans and the wire supports `type:"boolean"`, but the options projection filters to `type:"select"` so no boolean control renders; v1 rejects/drops booleans. |
| Config options | Option categories (`mode`, `model`, `model_config`, `speed`, `thought_level`, custom) | ✓ | ✓ | ✓ | ✓ | ✅ | mode/model/model_config/thought_level mapped to panel groups; speed/unknown fall into Other. |
| Config options | `session/set_config_option` (v1 `value`; v2 required `type` discriminator) | ✓ | ✓ | ✓ | ✓ | ✅ | Select path used; v2 boolean wire path exists but has no caller/UI. |
| Config options | `config_option_update` (complete replacement list) | ✓ | ✓ | ✓ | ✓ | ✅ | Replaces options; legacy `current_mode_update` ignored when config options are active. |
| Config options | Session modes (`modes`, `session/set_mode`, `current_mode_update`) | ✓ | — | removed | — | ✅ | v1 legacy picker supported when configOptions absent (never both); v2 has no modes. |
| Config options | Option ordering and unknown option types ignored | ✓ | — | ✓ | — | ✅ | Select-only, unknown types ignored. |
| Prompt | `session/prompt` request and v1 stop-reason response | ✓ | — | ✓ (redesigned) | ✓ | ✅ | v1 completion = prompt response with stopReason. |
| Prompt | v2 acceptance semantics (`session/prompt` returns `{messageId}` at insertion) | — | — | ✓ | ✓ | ✅ | Prompt resolves at insertion; echo bound by messageId; turn settles on idle state. |
| Prompt | Message chunks (`user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`) and `messageId` | ✓ | ✓ | ✓ | ✓ | ✅ | v1 messageId optional; v2 required; chunks merge by id. |
| Prompt | Whole-message upserts (`user_message`, `agent_message`, `agent_thought`) | — | — | ✓ | ✓ | ✅ | Three-state content upsert/clear/primer semantics in the timeline reducer; images and other blocks get their own rows, as with chunks. A block added after later rows is shown below them. |
| Prompt | Entity IDs (message/tool/plan/compaction) and first-seen timeline position | — | — | ✓ | ✓ | ✅ | Message entities keyed by role+messageId; tool ids; agent-owned plan ids. |
| Prompt | `idempotencyKey` on `session/prompt` | — | — | ✓ | ✓ | ✅ | Fresh UUID per submission, 1–255 bound, preserved through queue and failed-work retry; never sent on v1. |
| Prompt | Held/queued prompts during active work and ordering | — | — | ✓ | ✓ | ✅ | FIFO prompt queue + send-now queue; on v2 a direct send during active work gets a handoff row whose cancel control is gated by `capabilities.session.prompt._meta["dev.schaltpult/heldPromptCancel"]`; aborting its signal makes the SDK send `$/cancel_request` for that prompt. |
| Prompt | `state_update` foreground states (`running`, `idle`, `requires_action`, `unknown`) | — | — | ✓ | ✓ | ✅ | v2 turn settles on idle; requires_action → waiting; unknown/custom retains payload without transition. |
| Prompt | `background` work list on `state_update` | — | — | ✓ | ✓ | ✅ | The indicator opens a list with name and status per item; Stop where the item advertises `cancel`, rows lead to the timeline row or subagent. Overview cards show the count and closing a chat asks first. A subagent is stopped from its own view, not from the list. |
| Prompt | Tool status `paused` | — | — | ✓ | ✓ | 🟡 | Accepted as a status but mapped into the running bucket; no distinct paused presentation. |
| Prompt | Stop reasons `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled` | ✓ | — | ✓ | ✓ | ✅ | Distinct end notices for non-end_turn; cancelled notice. |
| Prompt | Stop reason `error` with JSON-RPC error object (v2 idle state) | — | — | ✓ | ✓ | ✅ | Routed to agent failure records. |
| Prompt | `notice` session updates | ✓ | ✓ | ✓ (baseline) | ✓ | 🟡 | v2 handled via message center (not a timeline row; replayed notices suppressed); v1 not advertised → unsupported-update diagnostic. |
| Prompt | Session compaction (`compaction_update`, `compaction_summary_chunk`) | ✓ | ✓ | ✓ (baseline) | ✓ | ❌ | v2 normalized but reducer drops silently; no rendering or capability on v1. |
| Prompt | `usage_update` (`used`, `size`, `cost`; v2 patch semantics) | ✓ | ✓ | ✓ | ✓ | ✅ | Both versions; v2 tri-state; cost shown where reported; root v2 idle `usage` field is dropped. |
| Prompt | Token usage (`token_usage`, `cumulativeUsage`) | — | draft | — | draft | ❌ | RFD draft only. |
| Prompt | Slash commands (`available_commands_update`; v2 setup `availableCommands`) | ✓ | — | ✓ | — | ✅ | v1 updates (`parseAvailableCommands`); v2 setup responses (`parseAvailableCommandsV2`: `type:"command"` and `input.type:"text"` only) and v2 updates (shared parser). |
| Prompt | v2 slash command types (`command`, `skill`, custom) and input types | — | — | ✓ | ✓ (skill draft) | 🟡 | Normalized entries keep their `type` and `otherTypes` is recorded, but `otherTypes` has no consumer: the reducer feeds v2 update entries through the v1 `parseAvailableCommands`, which does not check `type`, so a `skill`/custom command from `available_commands_update` is shown; the setup-response path does filter to `type:"command"`. Non-text inputs hide the hint. |
| Prompt | Slash command input hint | ✓ | — | ✓ | — | ✅ | Text hint shown in composer slash UI. |
| Prompt | Agent-initiated foreground work (no `session/prompt`) | — | — | ✓ | ✓ | ✅ | Updates handled outside a turn; idle state settles/absence handled. |
| Content | `text` block | ✓ | — | ✓ | — | ✅ | Markdown rendered; raw HTML shown as escaped literal text; adjacent text joined. |
| Content | `image` block (base64 + mimeType + optional uri) | ✓ | — | ✓ | — | ✅ | Prompt side gated on promptImage; inbound images sniffed, size/dimension capped, SVG rejected. |
| Content | `audio` block | ✓ | — | ✓ | — | ✅ | Prompt side gated on promptAudio with host MIME sniff; inbound shown as placeholder. |
| Content | Embedded resource (text) | ✓ | — | ✓ | — | ✅ | Prompt side gated on embeddedContext; UTF-8 only. |
| Content | Embedded resource (blob) | ✓ | — | ✓ | — | ❌ | Binary resources are refused on send; inbound shown as placeholder. |
| Content | `resource_link` | ✓ | — | ✓ | — | ✅ | Default file attachment representation; inbound placeholder row. |
| Content | Content annotations | ✓ | — | ✓ | — | ❌ | Mirror-accepted but not rendered or used. |
| Content | v2 `resource_link.icons` | — | — | ✓ | ✓ | ❌ | Not rendered. |
| Content | Markdown rendering rules | ✓ | — | ✓ | — | ✅ | `marked` GFM; raw HTML shown as escaped literal text; only absolute http(s) links; remote images rendered as links. |
| Content | Unknown/custom content block types | — | — | ✓ | ✓ | 🟡 | Preserved by mirror; shown as a `[type]` label row, from chunks and from whole messages. |
| Content | Prompt capability gating (client restricts block types) | ✓ | — | ✓ | — | ✅ | Gated on promptCapabilities; failing per-attachment send aborts with visible error. |
| Tool | `tool_call` (v1 create) | ✓ | — | removed | ✓ | ✅ | v1 creation notifications handled. |
| Tool | `tool_call_update` (v1 patch; v2 upsert, first update creates) | ✓ | — | ✓ | ✓ | ✅ | v2 tri-state patch semantics; v1 update never creates. |
| Tool | Tool kinds (read/edit/delete/move/search/execute/think/fetch/switch_mode/other; v2 open enum) | ✓ | — | ✓ | ✓ | ✅ | Rendered with generic fallback. |
| Tool | Tool statuses (`pending`, `in_progress`, `completed`, `failed`; v2 adds `cancelled`, `paused`) | ✓ | — | ✓ | ✓ | ✅ | Mapped for display; `paused` falls into running bucket. |
| Tool | Tool `name` metadata | ✓ | ✓ | ✓ | ✓ | 🟡 | v2 parsed/normalized but not stored or displayed; v1 adapter drops it. |
| Tool | Tool content `content` (nested ContentBlock) | ✓ | — | ✓ | — | ✅ | Recursive block rendering with same image/markdown rules. |
| Tool | Tool content `diff` (v1 `path`/`oldText`/`newText`) | ✓ | — | removed | ✓ | ✅ | Rendered; null oldText = new file. |
| Tool | Tool content `diff` (v2 `changes[]` + `patch`/`git_patch`) | — | — | ✓ | ✓ | ✅ | Structured changes authoritative; git_patch parser; custom operations/formats preserved or ignored. |
| Tool | `tool_call_content_chunk` | — | — | ✓ | ✓ | ✅ | Appends one content item; later upsert content replaces all. |
| Tool | Tool content `terminal` (v1 client-owned terminal id) | ✓ | — | removed | ✓ | ❌ | v1 label only; no client terminal stream or methods. |
| Tool | Tool content `terminal` (v2 agent-owned display terminal) | — | — | ✓ | ✓ | ✅ | Live terminal view attached to the tool row. |
| Tool | Tool content `session` reference | ✓ | ✓ | ✓ | ✓ | 🟡 | Accepted/preserved on v2 but rendered as a generic "session content" label, not linkified. |
| Tool | Tool locations (`path`, optional `line`) | ✓ | — | ✓ | — | ✅ | Capped at 100; location open resolved host-side. |
| Tool | Tool `rawInput` / `rawOutput` | ✓ | — | ✓ | — | ✅ | Escaped text, 100 KB cap; permission rawInput wire-capped at 2000 chars. |
| Tool | `capabilities.cancel` + `tool_call/cancel` | — | — | ✓ | ✓ | ✅ | Cancel only while marker present and running, re-read at send; child per-item cancel absent. |
| Tool | `terminal/cancel` | — | — | ✓ | ✓ | ✅ | Same per-item capability gating as tool calls. |
| Permission | `session/request_permission` v1 (bare `toolCall`) | ✓ | — | — | — | ✅ | Card from toolCall title/kind/rawInput/locations; malformed construction settles cancelled. |
| Permission | `session/request_permission` v2 (`title`/`description`/`subject` `tool_call` or `command`) | — | — | ✓ | ✓ | ✅ | `tool_call` subject applied to timeline first; `command` becomes execute card with command/cwd; unknown subject generic. |
| Permission | Permission options and kinds (`allow_once`, `allow_always`, `reject_once`, `reject_always`) | ✓ | — | ✓ | ✓ | ✅ | Option id/name/kind validated; allow/reject styling; malformed options dropped. |
| Permission | Outcomes (`selected`/`cancelled`) and cancellation duties | ✓ | — | ✓ | ✓ | 🟡 | Constructs selected/cancelled only; on session cancel still preemptively cancels pending root requests (v1 rule) on v2 too. |
| Permission | Auto-approve / remembered-choice policy | ✓ | — | ✓ | — | ✅ | Durable setting or chat toggle; policy snapshotted at receipt; permission cards only (never elicitation); picks allow option. |
| Permission | Permission subject/security presentation and locations | ✓ | — | ✓ | ✓ | ✅ | Shows kind/raw input/locations; host resolves path; rawInput capped. |
| Plans | Legacy `plan` checklist | ✓ | — | removed | ✓ | ✅ | Per-turn synthetic plan id; closed status/priority vocabulary; 100-entry cap. |
| Plans | `plan_update` (items, agent-owned `planId`) | ✓ | ✓ | ✓ (baseline) | ✓ | 🟡 | v2 supported; v1 variant parsed by mirror but normalized unknown because the v1 `plan` capability is not advertised. |
| Plans | `plan_update` markdown and `path` | ✓ | ✓ | ✓ | ✓ | 🟡 | Markdown rendered; `path` parsed but not surfaced; v1 diagnostic. |
| Plans | `plan_removed` | ✓ | ✓ | ✓ | ✓ | 🟡 | v2 removes rows; v1 diagnostic. |
| Plans | Plan entry priorities/statuses incl. v2 `cancelled` and open enums | ✓ | — | ✓ | ✓ | ✅ | v1 closed vocabulary; v2 preserves known flags and renders raw fallback label. |
| Plans | Custom/future plan content types | — | — | ✓ | ✓ | 🟡 | Raw payload preserved; row shows an empty label. |
| Elicitation | `elicitation/create` form mode (schema, defaults, validation) | ✓ | ✓ | ✓ | ✓ | ✅ | String (min/max/pattern/default; no `format`), number/integer bounds, boolean, enum/oneOf/anyOf single-select, multi-select arrays; caps 64 fields/100 options; dangerous keys denied; host re-validates; two-step review for larger forms. |
| Elicitation | Elicitation string `pattern` | ✓ | — | removed | — | 🟡 | Shared form code parses/evaluates `pattern` on both versions even though v2 removes it. |
| Elicitation | Elicitation URL mode (consent, host display, no prefetch) | ✓ | ✓ | ✓ | ✓ | ✅ | Accept via `chat/url-open`; only http/https openable; warnings for non-https/userinfo/punycode/ip-literal; host re-checks before opening. |
| Elicitation | Elicitation scope (`sessionId`/`toolCallId` or `requestId`; v2 exactly one) | ✓ | ✓ | ✓ | ✓ | ✅ | v2 validates exactly one scope; session and child scope validated. |
| Elicitation | Responses (`accept`/`decline`/`cancel`; unknown action as cancel) | ✓ | ✓ | ✓ | ✓ | ✅ | Card answers request; unknown modes: native retains tracked fallback, standalone auto-cancels unsupported modes. |
| Elicitation | `elicitation/complete` notification | ✓ | ✓ | ✓ | ✓ | ✅ | Marks settled URL card finished. |
| Elicitation | Elicitation capability absence/mode errors (`-32601`/`-32602`) | ✓ | — | ✓ | — | 🟡 | Malformed params (missing/non-string `mode`, missing `message`, bad v2 scope) → `-32602`. An agent-requested mode the client did not advertise is not rejected with `-32602`: native registers and tracks it as a fallback card, standalone registers, dismisses and answers `cancel`. |
| Filesystem | `fs/read_text_file` | ✓ | — | removed | ✓ | ❌ | Deliberately not implemented for security reasons: the client does not expose host filesystem reads (no capability advertised, no handler registered); agents use their own file access within their sandbox/workspace. |
| Filesystem | `fs/write_text_file` | ✓ | — | removed | ✓ | ❌ | Deliberately not implemented for security reasons: the client does not expose host filesystem writes (no capability advertised, no handler registered); agents edit files with their own tools. |
| Terminals | Client terminal methods (`terminal/create`, `output`, `wait_for_exit`, `kill`, `release`) | ✓ | — | removed | ✓ | ❌ | Not advertised or implemented. |
| Terminals | v2 agent-owned display terminal (`terminal_update`, `terminal_output_chunk`) | — | — | ✓ | ✓ | ✅ | Per-chunk base64 decode, streaming UTF-8, ANSI/CSI/OSC strip, 20k tail cap; exit status label; `size` parsed but unused. |
| Terminals | v2 terminal content reference and `terminal/cancel` | — | — | ✓ | ✓ | ✅ | Live view attached to tool row; Stop button when `capabilities.cancel` present. |
| Terminals | Terminal output neutralization/security | ✓ | — | ✓ | — | ✅ | ANSI stripping, textContent only, no emulator/input/links. |
| Subagents | Child session announcement (`subagent_update`) and patch semantics | ✓ | ✓ | ✓ (baseline) | ✓ | ✅ | Registry, title/description/capabilities/state patch, effective directory inheritance, work state. |
| Subagents | Child session updates and per-child IDs | ✓ | ✓ | ✓ | ✓ | ✅ | Child timelines with reducer parity; per-child restore windows/replay. |
| Subagents | Child work state incl. `unknown` and error stop reasons | ✓ | ✓ | ✓ | ✓ | ✅ | Idle only confirmed by report; unknown keeps last context; error labels. |
| Subagents | Session-directed messages (`session_message`, `session_message_chunk`) | ✓ | ✓ | ✓ | ✓ | ✅ | Keyed per transcript; participant labels; link states; no forwarding/prompting path. |
| Subagents | `session` tool-call content reference | ✓ | ✓ | ✓ | ✓ | 🟡 | Generic label only. |
| Subagents | Restricted methods allowlist for children | ✓ | ✓ | ✓ | ✓ | ✅ | Child intents allowlist; fresh capabilities required; prompt not sent to child. |
| Subagents | Child cancellation (`capabilities.cancel`) | ✓ | ✓ | ✓ | ✓ | ✅ | `session/cancel` on child; requires current capability grant. |
| Subagents | Child config/options/commands capture (read-only) | ✓ | ✓ | ✓ | ✓ | ✅ | Captured and displayed read-only in child view. |
| Subagents | Child usage/cost independence and ancestor-inclusive rule | ✓ | ✓ | ✓ | ✓ | ✅ | Child usage tracked separately; never summed into parent; cost shown where reported. |
| Subagents | Parent replay/resume resets child state; ancestors first; per-child `replay_complete` | ✓ | ✓ | ✓ | ✓ | ✅ | v2 replay windows/commit/rollback. |
| Subagents | Closing parent cancels descendants | ✓ | ✓ | ✓ | ✓ | ✅ | Chat retirement sends `session/close` on the parent when advertised, closes the transport and kills the process tree; no `session/close` is sent for a child. Tree retirement settles child requests. |
| Extensibility | `_meta` fields | ✓ | ✓ | ✓ | ✓ | 🟡 | Mirrors preserve them; timeline ignores entity `_meta`; only one private extension is read (`session.prompt._meta["dev.schaltpult/heldPromptCancel"]`). |
| Extensibility | v2 metadata key-patch semantics (`null` clears key, object patches top-level keys) | — | — | ✓ | ✓ | 🟡 | Subagent ops carry `_meta` patches but no consumer applies them; entity metadata not stored. |
| Extensibility | Custom methods/notifications (`_` prefix) | ✓ | — | ✓ | — | 🟡 | No app-level extension dispatch; the SDK answers unknown requests with `-32601` and ignores unknown notifications. The one `_meta` extension read is heldPromptCancel. |
| Extensibility | Custom capabilities advertised in `_meta` | ✓ | ✓ | ✓ | ✓ | 🟡 | Only the private heldPromptCancel capability is read; none advertised. |
| Extensibility | Open enums/tagged unions (unknown values preserved) | — | — | ✓ | ✓ | ✅ | v2 open tool/plan/state/command/diff/content types preserved; unknown sessionUpdate variants become a visible diagnostic row. |
| Extensibility | Unknown object fields ignored | ✓ | — | ✓ | — | ✅ | Via SDK/zod parsing. |
| Cancellation | `session/cancel` notification | ✓ | — | ✓ | ✓ | ✅ | Once per turn; marks unfinished tools cancel-requested and cancels pending root requests; child cancel supported. |
| Cancellation | `$/cancel_request` notification | ✓ | ✓ | ✓ | ✓ | ✅ | Handled through the SDK core: aborting a request's `cancellationSignal` sends `$/cancel_request {requestId}`; an inbound `$/cancel_request` aborts the handler's `ctx.signal`, and permission/elicitation trackers answer `cancelled`/`cancel` (unknown or answered IDs are ignored by the SDK). App code never constructs the notification directly. |
| Cancellation | `-32800` Request cancelled | ✓ | ✓ | ✓ | ✓ | ✅ | Classified as user cancellation. |
| Cancellation | Internal cancellation | ✓ | ✓ | ✓ | ✓ | ✅ | Abort controllers on stop/close/retire; request signal wiring. |
| Cancellation | v2 cancellation boundary (inserted prompt success, idle `cancelled`, per-request `$/cancel_request` for pending permissions) | — | — | ✓ | ✓ | 🟡 | Idle cancelled handled; `requires_action` maps to waiting. Inbound per-request `$/cancel_request` dismisses and answers via the tracker. On local Stop, `tracker.cancelPending()` still answers all turn-scoped pending root requests (v1 rule); child-scoped requests opt out, but a root background-work request is not distinguished from foreground work. |
| Errors | JSON-RPC error object (`code`/`message`/`data`) | ✓ | — | ✓ | — | ✅ | SDK `RequestError`. |
| Errors | `-32700` Parse error | ✓ | — | ✓ | — | ✅ | SDK. |
| Errors | `-32600` Invalid request / pre-init / late initialize / batch / null id | ✓ | — | ✓ | ✓ | ✅ | SDK; v1-reply detection uses `-32600` data mapping. |
| Errors | `-32601` Method not found | ✓ | — | ✓ | ✓ | ✅ | SDK default for unimplemented methods. |
| Errors | `-32602` Invalid params | ✓ | — | ✓ | ✓ | ✅ | Request-owner scope validation; malformed agent requests; prompt failure classification. |
| Errors | `-32603` Internal error | ✓ | — | ✓ | — | ✅ | Generic error path. |
| Errors | `-32000` Authentication required | ✓ | — | ✓ | ✓ | ✅ | Auth routing; v2 idle error stop reason. |
| Errors | `-32002` Resource not found (v2 requires `data.sessionId`) | ✓ | — | ✓ | ✓ | ✅ | Session-gone classification; close/delete tolerate it. |
| Errors | `-32022` Unsupported protocol version (`data: {requested,supported}`) | — | — | ✓ | — | ✅ | Mapped to an explicit "agent does not support ACP v2 (supports …)" error and classified as `agent.protocol-mismatch`. It does not trigger auto fallback — only a v1 reply mismatch (`ProtocolVersionMismatchError{received:1}`) does. |
| Errors | `-32003` Quota exceeded | — | draft | — | draft | ❌ | RFD draft only; schema type mirrored. |
| Errors | `-32004` Overloaded | — | draft | — | draft | ❌ | `mcp-over-acp` RFD only. |
| Errors | Unrecognized error codes treated as generic failure | ✓ | — | ✓ | — | ✅ | Failure classification fallback. |
| Errors | v2 prompt failure classification before/after insertion | — | — | ✓ | ✓ | ✅ | Pre-delivery vs uncertain classification; failed-work recovery persists outcome/idempotencyKey. |
| Security | Untrusted agent content rendering (no scripts/HTML; Markdown sanitization) | ✓ | — | ✓ | — | ✅ | `marked` output sanitized; raw HTML escaped as literal text; textContent for agent data. |
| Security | Link handling (show target, no auto-open, confirm non-http(s)) | ✓ | — | ✓ | — | ✅ | Only absolute http/https links; URL open host-rechecked. |
| Security | Bidi/zero-width/tag character handling | ✓ | — | ✓ | — | ❌ | Not implemented. |
| Security | Remote URI/resource fetch rules (no auto-fetch, https/data only, no SVG scripts) | ✓ | — | ✓ | — | ✅ | Remote images rendered as links; SVG rejected by magic sniff; no prefetch. |
| Security | Credentials not in `_meta`/logs | ✓ | — | ✓ | — | ✅ | Secret redactor; auth env never logged. |
| Security | Prompt injection/permission policy guidance | ✓ | — | ✓ | — | ✅ | Auto-approve only via explicit allow option; permission card shows kind/rawInput/locations. |
| Security | Agent identity from client's own launch config, not `agentInfo` | ✓ | — | ✓ | — | ✅ | Agent definitions own launch; self-reported info displayed only. |
| Security | Intermediary/proxy guidance | ✓ | — | ✓ | — | — | Guidance only; no proxy support (see proxy-chains RFD). |
| RFD / draft | Agent skills (`type:"skill"` commands, `skill` content block, `session.prompt.skill`) | — | — | — | draft | ❌ | v2-only draft. No skill content block. Skill commands are filtered by the setup-response parser (`parseAvailableCommandsV2`) but not by the `available_commands_update` path (see slash-command types row). |
| RFD / draft | Prompt suggestions (`prompt_suggestions_update`, `session.promptSuggestions`) | — | draft | — | draft | ❌ | Not implemented; variant becomes unknown diagnostic on v2. |
| RFD / draft | Quotas and limits (`quota/status`, `quota/status_update`, `quota` capability) | — | draft | — | draft | ❌ | Not implemented. |
| RFD / draft | Token usage (`token_usage`, `cumulativeUsage`) | — | draft | — | draft | ❌ | Not implemented. |
| RFD / draft | Session fork (`session/fork`) | — | draft | — | draft | ✅ | "Fork chat", "Fork from here" and "Edit in new chat"; needs a replay (v1 `loadSession`). The copy opens as a chat with its own process. "Edit in new chat" does not carry attachments over. |
| RFD / draft | Session archive/unarchive (`session/archive`, `session/unarchive`, `archived` list filter) | — | draft | — | draft | ❌ | Not implemented. |
| RFD / draft | Session status (`session/status`) | — | draft | — | draft | ❌ | Not implemented. |
| RFD / draft | Session cursors (`cursor_update`) | — | draft | — | draft | ✅ | Positions for `session/fork` only (`src/chat/forkCursors.ts`): placed on user/agent rows; tool-call anchors serve the end of the chat; compaction anchors are not placed. Row actions exist only where the agent announces a position. On v1 a prompt sent here gets "Edit in new chat" from the position after the entity before it, so the first prompt has none unless the agent anchors a position directly before it. |
| RFD / draft | Session rewind (`session/rewind`, `session_rewound`) | — | draft | — | draft | ✅ | "Edit here" on prompts whose cursor offers `rewind`: asks first, stops running work, removes the prompt and everything after it, and puts the prompt back into the composer. Queued prompts stay paused. A rewind the agent makes itself is applied too. Attachments are not carried over, files are not restored, and subagents started by the removed history stay listed. |
| RFD / draft | Custom LLM providers (`providers/list`, `providers/set`, `providers/disable`) | — | draft | — | draft | ❌ | Capability flag parsed only. |
| RFD / draft | MCP over ACP (`mcp/message`, `type:"acp"` MCP server, `-32004`) | — | draft | — | draft | ❌ | Not implemented. |
| RFD / draft | Proxy chains (`proxy/initialize`, `proxy/successor`) | — | draft | — | draft | ❌ | Not implemented. |
| Ecosystem | ACP agent registry manifest (`<id>/agent.json`) | n/a | ✓ | n/a | — | ❌ | Agents are launched from user-configured definitions; the registry manifest is not consumed. |

## Headline gaps and oddities

- **Gaps by feature**: no client filesystem/terminal methods (correctly not advertised), no session deletion, no MCP server configuration, no `additionalDirectories` or `systemPrompt`, no compaction rendering, no boolean config option control, no plan operations on v1.
- **v1 capability mismatch**: v1 advertises `subagents` but not `plan`, `session.notices`, or `session.compaction`; the v1 mirror still accepts the associated update variants, so they land as `Unsupported update` diagnostic rows.
- **v2 partial surfaces**: `tool_call_update.name` and `terminal_update.size` are parsed but not rendered, `session` tool-content references show as a generic label, and root idle-state `usage` is dropped.
- **v2 slash commands**: `available_commands_update` entries go through the shared v1 parser without filtering `type`, so `skill`/custom commands are shown as slash commands; setup responses do filter to `type:"command"`, and `otherTypes` is computed but never read.
- **Held-prompt cancel**: gated by the private `dev.schaltpult/heldPromptCancel` marker on `session.prompt._meta` (v2 only); the cancel itself is the standard `$/cancel_request` the SDK emits when the prompt request's abort signal fires.
- **Host difference**: standalone omits `auth.terminal` on v1 and v2; standalone URL/form elicitation support is configurable and unsupported modes are auto-cancelled (native keeps unknown modes tracked).
