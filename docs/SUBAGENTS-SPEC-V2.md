# Subagent support specification — current ACP baseline

- **Status:** Current implementation contract
- **Date:** 2026-12-01
- **Protocol target:** ACP v1 stable Subagent Sessions; ACP v2 Preview
- **Client:** ACPGUI (VS Code extension and standalone web app)
- **SDK:** `@agentclientprotocol/sdk@2.15.0`; ACP v2 through
  `@agentclientprotocol/sdk/experimental/v2/unstable`
- **Supersedes:** the earlier draft-era subagent specification (removed).
  This file describes the current protocol and the current client behavior;
  it is not a roadmap.

The words MUST, MUST NOT, SHOULD, and MAY describe the current contract.

## 1. Current ACP status

ACP v1 became stable for subagent sessions on 2026-11-20. A v1 Client opts in
with `clientCapabilities.subagents: {}`; without it an Agent MUST NOT send
`subagent_update`, `session_message`, `session_message_chunk`, or `session`
tool-call content. A child is a restricted session on the parent connection.
The Client observes it and answers the Agent's requests for it. `cancel` is
the only per-child mutation capability.

ACP v2 entered Preview on 2026-11-20. Subagent sessions are part of the v2
baseline: every Client must handle `subagent_update`, child-addressed updates,
and session-directed messages, with no Client capability. The same
restricted-session rules apply.

ACP v2 Preview does **not** define steering or queueing of prompts. A Client
MUST NOT send `session/prompt` (or any other work-creating request) to a child.
The client's own root-prompt insertion behavior is separate and does not
extend to child sessions.

| Surface | ACP v1 | ACP v2 Preview |
| --- | --- | --- |
| Client opt-in | `clientCapabilities.subagents: {}` | none; baseline |
| Child announcement | `subagent_update` on the parent | same |
| Child state | `subagent_update.state` on the parent | child `state_update`, optionally mirrored on the association |
| Inter-session messages | `session_message` / `session_message_chunk` | same |
| Tool-call session reference | `session` content item | same |
| Child cancellation | `session/cancel` while `capabilities.cancel` is present | same |
| Item cancellation | item-advertised `tool_call/cancel` / `terminal/cancel` | same |
| Replay boundary | `session/load` / `session/resume` response | per-session `replay_complete` |
| Steering / queueing | not defined | not defined in Preview |

The current upstream pages are
`reference/acp/protocol-v1/subagents.md`,
`reference/acp/protocol-v2/subagents.md`, and
`reference/acp/protocol-v2/prompt-lifecycle.md`. The v2 migration guide is
`reference/acp/protocol-v2/migration.md`. The old RFD remains design rationale
at `reference/acp/rfds/subagents.md`.

## 2. Product decisions

| Area | Decision |
| --- | --- |
| Delegation owner | The Agent creates and manages subagents. The Client does not create, schedule, load, resume, prompt, close, delete, or fork a child. |
| Visibility | The Client renders announced children as nested rows and as inspectable child conversations. |
| Control surface | The Client answers child-scoped requests and may cancel a child only when the child advertises `cancel`. |
| Steering | Not supported. No child composer, queue, prompt, or follow-up input exists. |
| Permissions | A child inherits the root chat's effective Ask / Allow all policy, captured when the request is received. |
| Attention | Pending input and unread activity roll up through collapsed ancestors. |
| Idle children | Idle branches are inspectable and grouped under their immediate parent. |
| Recovery | Recovery is parent-mediated. There is no durable local child transcript store. |
| Navigation | Root and child targets are distinct; a child's wire session ID is never used as a root chat ID. |

## 3. Current implementation status

| Area | Current behavior | Main modules |
| --- | --- | --- |
| Protocol selection | Per-agent `protocol: "v1" \| "v2" \| "auto"`; missing defaults to v1. `auto` probes v2, falls back to a fresh v1 process, and caches the result. | `src/domain/agentProtocol.ts`, `src/protocol/negotiate.ts` |
| v1 handshake | Advertises `subagents: {}` alongside terminal auth and elicitation. | `src/connection/connection.ts`, `src/server/standalonePorts.ts` |
| v2 handshake | Sends no `subagents` marker; v2 is the experimental entrypoint. | `src/protocol/v2/initialize.ts` |
| Wire parsing | v1 and v2 adapters normalize association, message, chunk, and `session` content fields into explicit keep/clear/set ops. | `src/protocol/subagentWire.ts` |
| Routing | A generation-owned router maps the root session ID and announced child session IDs to the root or a child node. Unannounced traffic is diagnosed, not attached to the focused chat. | `src/subagents/router.ts`, `src/chat/chatAggregate.ts` |
| Tree model | First association creates a child; later updates patch it. Self-parent, cycles, root-as-child, reparenting, and unknown parents are rejected. | `src/subagents/associations.ts` |
| Child state | Each child owns an independent reducer, transcript, options, commands, usage, pending requests, view state, and work state. | `src/subagents/childNode.ts` |
| Directed messages | `session_message` / `session_message_chunk` become transcript entries labeled by direction; the Client never forwards or synthesizes them. | `src/subagents/directedMessages.ts` |
| Work state | v1 association state and v2 child `state_update` map to running, requires_action, idle, unknown, unrecognized, or unconfirmed. | `src/subagents/workState.ts` |
| Cancellation | One fresh-grant, one-send cancel path per child; confirmation comes from the child's idle `cancelled`, not from the acknowledgement. | `src/subagents/cancellation.ts` |
| Restrictions | The child-target allowlist is cancel, permission answer, elicitation answer, and local selection. All other child-targeted operations are refused before any effect. | `src/subagents/restrictedActions.ts`, host validators |
| Interactions | Child permission and elicitation requests use the same scope, policy, and exactly-once settlement path as the root. | `src/connection/connection.ts`, `src/protocol/v2/handlers.ts`, `src/subagents/interactions.ts` |
| Recovery | v1 load/resume and v2 resume-with-replay stage child state; replayed grants are historical until the corresponding boundary. Children are never directly loaded or resumed. | `src/chat/chatAggregate.ts`, `src/subagents/associations.ts` |
| UI | Nested Running agents tree, child strip/tab, read-only child conversation, attention rollups, cancellation, and request cards. The child host omits the composer, queue, root options, and root cards. | `src/agentOverview/*`, `src/webview/childStrip.ts`, `src/webview/chatMount.ts` |
| Accounting | Child usage is independent and read-only; missing usage is unknown, never inherited. The Client does not sum parent and child costs. | `src/subagents/childNode.ts`, `src/host/childFactsView.ts` |

## 4. Protocol contract

### 4.1 Negotiation and capability

- v1: the Client MUST advertise `subagents: {}` before an Agent may send
  subagent updates. The current v1 profile does.
- v2: there is no Client subagent capability. The current v2 profile sends no
  `subagents` marker and accepts child traffic as baseline.
- The protocol version is negotiated per connection. A v1 connection MUST NOT
  receive v2-only traffic, and a v2 connection MUST NOT be treated as v1.
- `protocol: "auto"` may respawn a v1 process after a v2 probe fails. A child
  is never the reason for a respawn.

### 4.2 Associations and routing

- `subagent_update` is an upsert. The first update for a child `sessionId`
  announces ownership; later updates patch the same child.
- The outer `sessionId` is the child's immediate parent. A child has exactly
  one parent. The Client MUST reject self-parenting, cycles, a root announced
  as a child, reparenting, and an unknown parent without changing the tree.
- An announcement MUST precede any child-addressed update, request, message,
  background entry, or session reference.
- Session IDs are scoped to the connection. Two roots may reuse the same
  session IDs without sharing state.
- A child is not created through `session/new`, and the Client MUST NOT call
  `session/load` (v1) or `session/resume` (v2) for a child.
- Association fields are patches: omission keeps, `null` clears, and a value
  replaces the whole field. `capabilities` and `state` are replaced as whole
  values, never recursively merged. A child whose `capabilities` was never
  supplied permits nothing.

### 4.3 Child content and directed messages

- Child updates reduce through the same timeline and content paths as root
  updates, but into the child's own state. Tool-call, message, plan, option,
  usage, and thinking IDs are scoped to the session that reports them.
- The parent's association `title` and `description` are roster metadata. A
  child's own `session_info_update` title is its conversation title; it MUST
  NOT overwrite the association label.
- `session_message` and `session_message_chunk` form one directed-message
  entry per transcript-local `messageId`. Chunks append content only; identity
  and references are patched by whole-message upserts. Omitted fields keep,
  `null` clears, and concrete content replaces.
- A directed message is not a user message and not a tool call. The Client
  MUST NOT forward its content, prompt a session because of it, infer receipt,
  or synthesize the other side's view. A link is shown only when the
  references establish one and the named participants are known on the same
  connection.
- `session` tool-call content is parsed and preserved. It is currently shown
  as a generic content label rather than a navigable session link.
- A child's reported commands are read-only display data. They MUST NOT enter
  the child or root composer.
- Child configuration is read-only. Reporting it does not authorize
  `session/set_config_option`.

### 4.4 Work state

- v1 reports child state on the parent's `subagent_update.state`. v2 reports
  it on the child's own `state_update` and may mirror the same snapshot on the
  association.
- The known states are `running`, `requires_action`, `idle`, and `unknown`.
  An omitted or cleared state means unconfirmed, not idle.
- `idle` carries an optional stop reason. `cancelled` confirms cancellation;
  `error` reports a failed outcome that still ends the child's foreground
  work. Unrecognized stop reasons stay idle with an unrecognized outcome and
  are preserved verbatim.
- `unknown` is not an outcome. It stops an earlier running state from being
  presented as confirmed live activity and does not close, cancel, or resolve
  the child.
- Silence, a child tool result, a sibling ending, a root prompt response, or a
  root idle state MUST NOT manufacture a child transition.
- A host cancel-pending flag is a display overlay. It clears only on an
  authoritative idle snapshot, never on repeated running frames.

### 4.5 Restricted client methods

For a child `sessionId`, the Client may send only:

- `session/cancel`, while that child's `capabilities.cancel` is an object;
- `tool_call/cancel` or `terminal/cancel` for an item that advertises its own
  `capabilities.cancel`;
- responses to the Agent's requests for that child.

It MUST NOT send `session/prompt`, `session/load`, `session/resume`,
`session/close`, `session/delete`, `session/set_mode`,
`session/set_config_option`, `session/fork`, prompt queue operations, or any
future work-creating request for a child. This is an allowlist, not a
blacklist. A child-targeted operation outside the allowlist is refused before
any effect; hiding a control is not the authorization.

Steering is therefore not available. The only way work reaches a child is the
Agent's own delegation and its session-directed messages. The Client does not
send, forward, or queue those messages.

Root prompt behavior is separate: on v2 a Client may send `session/prompt`
while the root turn is active, and the Agent decides whether insertion steers
or starts new work. The composer exposes that as the explicit **Send now**
mode (v2 only; one request in flight at a time, a waiting send-now is a next
row above the queue); the chat client's default queue still waits for the root
turn to settle on both protocols before sending its next item. That permission
does not apply to child sessions.

### 4.6 Cancellation and teardown

- Cancelling a child requires current membership, the owning connection
  generation, a committed restore, a fresh `capabilities.cancel` grant, and a
  work state that is not confirmed idle.
- The Client sends exactly one `session/cancel` on the root connection and
  records a pending flag. A second activation while pending is inert.
- Confirmation is the child's idle `stopReason: "cancelled"`. A successful
  send is not confirmation. A racing ordinary completion keeps its reported
  outcome.
- Cancelling a root or ancestor does not fan out speculative child cancels.
  The Agent decides which descendants stop, and the Client learns from their
  reported states.
- A child that reports idle `cancelled` settles that child's pending
  permission and elicitation cards exactly once.
- Any other idle leaves them open, with one exception: a child that reported
  `requires_action` and then idle, without running in between, ends the only
  request it opened since its work began (D-93).
- Closing the root stops and releases the whole descendant tree. The Client
  MUST NOT send `session/close` for a child.

### 4.7 Interactions and policy

- Child permission and elicitation requests are resolved to the owning root
  and announced child at the request choke point. An unannounced session
  receives an invalid-scope error and does not create an actionable card.
- A child request carries the child's identity and the effective root policy
  captured at receipt. A later policy change does not retroactively answer an
  existing request.
- Request IDs are composite: child identity, ID kind, and request ID. A
  same-numbered request from another child, another root, or another
  generation cannot resolve or overwrite this one.
- Elicitation remains explicit even under Allow all.
- Client filesystem and terminal methods are not advertised or handled. A
  child's `fs/*` or `terminal/*` request is out of contract. Agent-owned
  terminal display remains ordinary child content.

### 4.8 Recovery, replay, and resume

- v1 uses `session/load` for a replaying restore and `session/resume` for a
  non-replaying restore. v2 uses `session/resume`, with
  `replayFrom: { "type": "start" }` for a replaying restore.
- Only the root is loaded or resumed. Every restore RPC names the root session
  ID.
- At restore start the Client discards live child grants, marks nodes
  historical, and retires the generation. Until the restore succeeds, a child
  cancel is refused as restore-pending.
- Replayed `subagent_update.state` and `capabilities` are historical. They
  MUST NOT authorize cancellation or establish confirmed current activity.
- In v2, each replayed session has its own `replay_complete`. A parent's
  boundary says nothing about its children. Current state and capabilities
  apply only after the relevant session's boundary.
- A failed or cancelled restore rolls staged child content back. A live
  request for a child announced during a failed restore may be retained as
  request-only context until it settles or the tree retires.
- Restored identity continues only when the complete ancestor chain matches
  within the same root session. A coincident session ID on a fresh root or a
  different connection never merges history.
- A child whose history is unavailable remains visible with unconfirmed state
  and no controls. The Client MUST NOT invent failure, cancellation, or
  completion from missing history.

### 4.9 Usage and cost

- Child usage is reported independently. Missing child usage is unknown, not
  zero and not inherited from the root.
- The Client does not add child cost to an ancestor's cost. In ACP v2 an
  ancestor's cost includes its descendants, so summing would double-count.
- Child usage and message images share the root tree's validation and
  cumulative image budget. Replay, replacement, and teardown preserve the
  accounting rules.

## 5. Not supported in the current client

- Client-side steering, queueing, or prompting of a child session.
- Child slash-command execution or child composer input.
- Child configuration or mode changes.
- Direct child load, resume, close, delete, or fork.
- Child item cancel from the child transcript. Item cancel is available for
  items in the root transcript; the child-target allowlist does not include
  `tool_call/cancel` or `terminal/cancel`.
- Persisted child state across an extension-host restart; recovery is
  parent-mediated.
- Client filesystem and terminal methods.
- Joining v2 `background` subagent entries to the child tree. The root
  foreground state exposes a background count only.
- Navigating a `session` tool-call reference; it renders as a generic content
  label.
- A consumer for `_meta` patches. v1 replaces the stored object; v2 applies a
  key-level patch internally, but no UI reads it.

## 6. Known documentation and implementation drift

- Some source comments still say "draft" or reference the old SDK 2.4.0 field
  set. The pinned SDK is 2.15.0 and the behavior follows the current schema.
- v2 is Preview. The experimental SDK entrypoint and the wire details may
  change before v2 is stable.
- v2 is opt-in per agent; v1 remains the default and the v1 path is frozen.

## 7. Verification

Current coverage includes:

- Wire and parser: `test/subagentWire.test.ts`, `test/subagentWireV2.test.ts`,
  `test/protocolFreeze.test.ts`, `test/sessionUpdateMirrorV2.test.ts`,
  `test/normalizeV1.test.ts`, `test/normalizeV2.test.ts`.
- Tree and routing: `test/sessionTreeRouting.e2e.test.ts`,
  `test/subagents/associations.test.ts`, `test/subagents/childNode.test.ts`.
- Work state and recovery: `test/subagents/workState.test.ts`,
  `test/subagents/recovery.test.ts`,
  `test/subagents/requestOnlyRestore.test.ts`,
  `test/subagentsV2.test.ts`.
- Restrictions and cancellation: `test/subagents/restrictedActions.test.ts`,
  `test/childForbiddenIntents.test.ts`, `test/childCancelAuthority.test.ts`,
  `test/subagents/cancellation.test.ts`, `test/childStripCancel.test.ts`,
  `test/serverChildCancel.test.ts`.
- Interactions: `test/subagents/requestScope.test.ts`,
  `test/subagents/interactions.test.ts`, `test/permissionV2.test.ts`,
  `test/childAnswerAuthority.test.ts`.
- Directed messages: `test/subagents/directedMessages.test.ts`.
- Browser and end-to-end: `test/browser/webapp/protocolV2Subagents.spec.ts`,
  `test/browser/childView.spec.ts`,
  `test/browser/webapp/childCancel.spec.ts`,
  `test/browser/webapp/childMessages.spec.ts`,
  `test/serverChildCapability.test.ts`,
  `test/browserSubagentCapability.test.ts`.

The v1 path must remain byte-identical. New v2 behavior is gated by the
per-agent `protocol` setting and must not alter a v1 connection's wire
traffic, transcript, or DOM.

## 8. References

- `reference/acp/protocol-v1/subagents.md` — stable v1 subagent contract.
- `reference/acp/protocol-v2/subagents.md` — v2 Preview subagent contract.
- `reference/acp/protocol-v2/prompt-lifecycle.md` — prompts, active work,
  session-directed messages, and background work.
- `reference/acp/protocol-v2/migration.md` — v1→v2 delta, including subagents.
- `reference/acp/announcements/subagents-stabilized.md` — stabilization notice.
- `reference/acp/announcements/acp-v2-preview.md` — Preview status and the
  explicit absence of steering/queueing.
- `reference/UPSTREAM-DIFF-2026-12-01.md` — the snapshot drift record.
- `test/sdkPin.ts` — tested SDK version and integrity pin.
