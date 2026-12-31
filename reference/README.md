# reference/

Third-party documentation snapshots, kept verbatim as served in markdown form.

## acp/ — Agent Client Protocol

Source: https://agentclientprotocol.com/ (Mintlify pages fetched as `.md`). Last refreshed 2026-12-30; supersede older copies when consulting protocol behavior. The v1 set backs `build-spec.md`'s reference set (`@agentclientprotocol/sdk` 0.21.x ⇒ protocol v1; SDK 2.x still speaks v1 by default via its stable entrypoint). The v2 set is the published **Preview** for ACP v2 (`@agentclientprotocol/sdk/experimental/v2`). Drift vs. the previous snapshot is documented in `UPSTREAM-DIFF-2026-12-30.md`; the tree now covers every textual `.md` page listed in `llms.txt`.

### acp/get-started/

| File | Upstream |
|---|---|
| `get-started/introduction.md` | https://agentclientprotocol.com/get-started/introduction |
| `get-started/architecture.md` | https://agentclientprotocol.com/get-started/architecture |
| `get-started/clients.md` | https://agentclientprotocol.com/get-started/clients |
| `get-started/agents.md` | https://agentclientprotocol.com/get-started/agents |
| `get-started/registry.md` | https://agentclientprotocol.com/get-started/registry |
| `get-started/related-protocols.md` | https://agentclientprotocol.com/get-started/related-protocols |

### acp/protocol-v1/ — stable protocol

| File | Upstream |
|---|---|
| `protocol-v1/overview.md` | https://agentclientprotocol.com/protocol/v1/overview |
| `protocol-v1/transports.md` | https://agentclientprotocol.com/protocol/v1/transports |
| `protocol-v1/initialization.md` | https://agentclientprotocol.com/protocol/v1/initialization |
| `protocol-v1/authentication.md` | https://agentclientprotocol.com/protocol/v1/authentication |
| `protocol-v1/session-setup.md` | https://agentclientprotocol.com/protocol/v1/session-setup |
| `protocol-v1/session-modes.md` | https://agentclientprotocol.com/protocol/v1/session-modes |
| `protocol-v1/session-config-options.md` | https://agentclientprotocol.com/protocol/v1/session-config-options |
| `protocol-v1/session-list.md` | https://agentclientprotocol.com/protocol/v1/session-list |
| `protocol-v1/session-delete.md` | https://agentclientprotocol.com/protocol/v1/session-delete |
| `protocol-v1/session-titles.md` | https://agentclientprotocol.com/protocol/v1/session-titles — renaming sessions from the Client (`session/set_title`, stable 2026-12-09) |
| `protocol-v1/prompt-turn.md` | https://agentclientprotocol.com/protocol/v1/prompt-turn |
| `protocol-v1/cancellation.md` | https://agentclientprotocol.com/protocol/v1/cancellation |
| `protocol-v1/tool-calls.md` | https://agentclientprotocol.com/protocol/v1/tool-calls |
| `protocol-v1/agent-plan.md` | https://agentclientprotocol.com/protocol/v1/agent-plan |
| `protocol-v1/content.md` | https://agentclientprotocol.com/protocol/v1/content |
| `protocol-v1/file-system.md` | https://agentclientprotocol.com/protocol/v1/file-system |
| `protocol-v1/terminals.md` | https://agentclientprotocol.com/protocol/v1/terminals |
| `protocol-v1/slash-commands.md` | https://agentclientprotocol.com/protocol/v1/slash-commands |
| `protocol-v1/elicitation.md` | https://agentclientprotocol.com/protocol/v1/elicitation |
| `protocol-v1/subagents.md` | https://agentclientprotocol.com/protocol/v1/subagents |
| `protocol-v1/extensibility.md` | https://agentclientprotocol.com/protocol/v1/extensibility |
| `protocol-v1/security.md` | https://agentclientprotocol.com/protocol/v1/security |
| `protocol-v1/error.md` | https://agentclientprotocol.com/protocol/v1/error |
| `protocol-v1/schema.md` | https://agentclientprotocol.com/protocol/v1/schema |

### acp/protocol-v2/ — ACP v2 (Preview)

| File | Upstream |
|---|---|
| `protocol-v2/overview.md` | https://agentclientprotocol.com/protocol/v2/overview |
| `protocol-v2/migration.md` | https://agentclientprotocol.com/protocol/v2/migration — v1→v2 breaking changes and step-by-step migration |
| `protocol-v2/initialization.md` | https://agentclientprotocol.com/protocol/v2/initialization |
| `protocol-v2/authentication.md` | https://agentclientprotocol.com/protocol/v2/authentication |
| `protocol-v2/session-setup.md` | https://agentclientprotocol.com/protocol/v2/session-setup |
| `protocol-v2/session-list.md` | https://agentclientprotocol.com/protocol/v2/session-list |
| `protocol-v2/session-delete.md` | https://agentclientprotocol.com/protocol/v2/session-delete |
| `protocol-v2/session-titles.md` | https://agentclientprotocol.com/protocol/v2/session-titles — renaming sessions from the Client (`session/set_title`, stable 2026-12-09) |
| `protocol-v2/prompt-lifecycle.md` | https://agentclientprotocol.com/protocol/v2/prompt-lifecycle — replaces v1 `prompt-turn` |
| `protocol-v2/content.md` | https://agentclientprotocol.com/protocol/v2/content |
| `protocol-v2/tool-calls.md` | https://agentclientprotocol.com/protocol/v2/tool-calls |
| `protocol-v2/elicitation.md` | https://agentclientprotocol.com/protocol/v2/elicitation |
| `protocol-v2/subagents.md` | https://agentclientprotocol.com/protocol/v2/subagents |
| `protocol-v2/cancellation.md` | https://agentclientprotocol.com/protocol/v2/cancellation |
| `protocol-v2/agent-plan.md` | https://agentclientprotocol.com/protocol/v2/agent-plan |
| `protocol-v2/session-config-options.md` | https://agentclientprotocol.com/protocol/v2/session-config-options |
| `protocol-v2/slash-commands.md` | https://agentclientprotocol.com/protocol/v2/slash-commands |
| `protocol-v2/extensibility.md` | https://agentclientprotocol.com/protocol/v2/extensibility |
| `protocol-v2/transports.md` | https://agentclientprotocol.com/protocol/v2/transports |
| `protocol-v2/security.md` | https://agentclientprotocol.com/protocol/v2/security |
| `protocol-v2/error.md` | https://agentclientprotocol.com/protocol/v2/error |
| `protocol-v2/schema.md` | https://agentclientprotocol.com/protocol/v2/schema |

### acp/rfds-v2/ — v2 design rationale (RFDs)

| File | Upstream |
|---|---|
| `rfds-v2/overview.md` | https://agentclientprotocol.com/rfds/v2/overview — ACP v2 proposal |
| `rfds-v2/prompt.md` | https://agentclientprotocol.com/rfds/v2/prompt |
| `rfds-v2/enum-variant-extension.md` | https://agentclientprotocol.com/rfds/v2/enum-variant-extension |
| `rfds-v2/client-filesystem-terminal-capabilities.md` | https://agentclientprotocol.com/rfds/v2/client-filesystem-terminal-capabilities |
| `rfds-v2/plan-variants.md` | https://agentclientprotocol.com/rfds/v2/plan-variants |
| `rfds-v2/tool-call-updates.md` | https://agentclientprotocol.com/rfds/v2/tool-call-updates |
| `rfds-v2/message-updates.md` | https://agentclientprotocol.com/rfds/v2/message-updates |
| `rfds-v2/permission-requests.md` | https://agentclientprotocol.com/rfds/v2/permission-requests |
| `rfds-v2/required-session-methods.md` | https://agentclientprotocol.com/rfds/v2/required-session-methods |
| `rfds-v2/session-resume-replay.md` | https://agentclientprotocol.com/rfds/v2/session-resume-replay |
| `rfds-v2/diff-file-states.md` | https://agentclientprotocol.com/rfds/v2/diff-file-states |
| `rfds-v2/terminal-output.md` | https://agentclientprotocol.com/rfds/v2/terminal-output |
| `rfds-v2/meta-patches.md` | https://agentclientprotocol.com/rfds/v2/meta-patches |
| `rfds-v2/background-work.md` | https://agentclientprotocol.com/rfds/v2/background-work |
| `rfds-v2/idempotency-keys.md` | https://agentclientprotocol.com/rfds/v2/idempotency-keys |
| `rfds-v2/session-replay-complete.md` | https://agentclientprotocol.com/rfds/v2/session-replay-complete |

### acp/rfds/ — general RFDs (process and v1-era accepted RFDs)

| File | Upstream |
|---|---|
| `rfds/about.md` | https://agentclientprotocol.com/rfds/about — RFD process |
| `rfds/updates.md` | https://agentclientprotocol.com/rfds/updates — RFD lifecycle/status log |
| `rfds/acp-agent-registry.md` | https://agentclientprotocol.com/rfds/acp-agent-registry |
| `rfds/additional-directories.md` | https://agentclientprotocol.com/rfds/additional-directories |
| `rfds/agent-skills.md` | https://agentclientprotocol.com/rfds/agent-skills |
| `rfds/auth-methods.md` | https://agentclientprotocol.com/rfds/auth-methods |
| `rfds/boolean-config-option.md` | https://agentclientprotocol.com/rfds/boolean-config-option |
| `rfds/client-system-prompt.md` | https://agentclientprotocol.com/rfds/client-system-prompt |
| `rfds/custom-llm-endpoint.md` | https://agentclientprotocol.com/rfds/custom-llm-endpoint |
| `rfds/elicitation.md` | https://agentclientprotocol.com/rfds/elicitation |
| `rfds/get-auth-state.md` | https://agentclientprotocol.com/rfds/get-auth-state |
| `rfds/introduce-rfd-process.md` | https://agentclientprotocol.com/rfds/introduce-rfd-process |
| `rfds/logout-method.md` | https://agentclientprotocol.com/rfds/logout-method |
| `rfds/message-id.md` | https://agentclientprotocol.com/rfds/message-id |
| `rfds/meta-propagation.md` | https://agentclientprotocol.com/rfds/meta-propagation |
| `rfds/mcp-over-acp.md` | https://agentclientprotocol.com/rfds/mcp-over-acp |
| `rfds/model-config-category.md` | https://agentclientprotocol.com/rfds/model-config-category |
| `rfds/plan-operations.md` | https://agentclientprotocol.com/rfds/plan-operations |
| `rfds/prompt-suggestions.md` | https://agentclientprotocol.com/rfds/prompt-suggestions |
| `rfds/quotas-and-limits.md` | https://agentclientprotocol.com/rfds/quotas-and-limits — Draft: `quota/status`, `quota/status_update`, `-32003` Quota exceeded; not in the published schema pages |
| `rfds/proxy-chains.md` | https://agentclientprotocol.com/rfds/proxy-chains |
| `rfds/request-cancellation.md` | https://agentclientprotocol.com/rfds/request-cancellation |
| `rfds/rust-sdk-v1.md` | https://agentclientprotocol.com/rfds/rust-sdk-v1 |
| `rfds/session-archive.md` | https://agentclientprotocol.com/rfds/session-archive |
| `rfds/session-close.md` | https://agentclientprotocol.com/rfds/session-close |
| `rfds/session-compaction.md` | https://agentclientprotocol.com/rfds/session-compaction |
| `rfds/session-config-options.md` | https://agentclientprotocol.com/rfds/session-config-options |
| `rfds/session-cursors.md` | https://agentclientprotocol.com/rfds/session-cursors |
| `rfds/session-delete.md` | https://agentclientprotocol.com/rfds/session-delete |
| `rfds/session-fork.md` | https://agentclientprotocol.com/rfds/session-fork |
| `rfds/session-info-update.md` | https://agentclientprotocol.com/rfds/session-info-update |
| `rfds/session-list.md` | https://agentclientprotocol.com/rfds/session-list |
| `rfds/session-notices.md` | https://agentclientprotocol.com/rfds/session-notices |
| `rfds/session-options.md` | https://agentclientprotocol.com/rfds/session-options |
| `rfds/session-resume.md` | https://agentclientprotocol.com/rfds/session-resume |
| `rfds/session-rewind.md` | https://agentclientprotocol.com/rfds/session-rewind — Draft: `session/rewind`, `session_rewound`; not in the published schema pages |
| `rfds/session-set-title.md` | https://agentclientprotocol.com/rfds/session-set-title |
| `rfds/session-status.md` | https://agentclientprotocol.com/rfds/session-status |
| `rfds/session-usage.md` | https://agentclientprotocol.com/rfds/session-usage |
| `rfds/speed-config-category.md` | https://agentclientprotocol.com/rfds/speed-config-category |
| `rfds/streamable-http-websocket-transport.md` | https://agentclientprotocol.com/rfds/streamable-http-websocket-transport |
| `rfds/subagents.md` | https://agentclientprotocol.com/rfds/subagents |
| `rfds/token-usage.md` | https://agentclientprotocol.com/rfds/token-usage — Draft: `token_usage` session update and `cumulativeUsage` on `usage_update`; not in the published schema pages |
| `rfds/tool-call-name.md` | https://agentclientprotocol.com/rfds/tool-call-name |

### acp/announcements/, acp/libraries/

| File | Upstream |
|---|---|
| `announcements/session-options-stabilized.md` | https://agentclientprotocol.com/announcements/session-options-stabilized |
| `announcements/session-titles-stabilized.md` | https://agentclientprotocol.com/announcements/session-titles-stabilized
| `announcements/auth-status-stabilized.md` | https://agentclientprotocol.com/announcements/auth-status-stabilized
| `announcements/acp-v2-draft.md` | https://agentclientprotocol.com/announcements/acp-v2-draft |
| `announcements/acp-v2-preview.md` | https://agentclientprotocol.com/announcements/acp-v2-preview |
| `announcements/implementation-information.md` | https://agentclientprotocol.com/announcements/implementation-information |
| `announcements/session-config-options-stabilized.md` | https://agentclientprotocol.com/announcements/session-config-options-stabilized |
| `announcements/sergey-ignatov-lead-maintainer.md` | https://agentclientprotocol.com/announcements/sergey-ignatov-lead-maintainer |
| `announcements/session-list-stabilized.md` | https://agentclientprotocol.com/announcements/session-list-stabilized |
| `announcements/session-info-update-stabilized.md` | https://agentclientprotocol.com/announcements/session-info-update-stabilized |
| `announcements/acp-agent-registry-stabilized.md` | https://agentclientprotocol.com/announcements/acp-agent-registry-stabilized |
| `announcements/client-system-prompt-stabilized.md` | https://agentclientprotocol.com/announcements/client-system-prompt-stabilized |
| `announcements/auth-methods-stabilized.md` | https://agentclientprotocol.com/announcements/auth-methods-stabilized |
| `announcements/transports-working-group.md` | https://agentclientprotocol.com/announcements/transports-working-group |
| `announcements/session-resume-stabilized.md` | https://agentclientprotocol.com/announcements/session-resume-stabilized |
| `announcements/session-close-stabilized.md` | https://agentclientprotocol.com/announcements/session-close-stabilized |
| `announcements/logout-method-stabilized.md` | https://agentclientprotocol.com/announcements/logout-method-stabilized |
| `announcements/additional-directories-stabilized.md` | https://agentclientprotocol.com/announcements/additional-directories-stabilized |
| `announcements/session-delete-stabilized.md` | https://agentclientprotocol.com/announcements/session-delete-stabilized |
| `announcements/session-usage-stabilized.md` | https://agentclientprotocol.com/announcements/session-usage-stabilized |
| `announcements/message-id-stabilized.md` | https://agentclientprotocol.com/announcements/message-id-stabilized |
| `announcements/model-config-category-stabilized.md` | https://agentclientprotocol.com/announcements/model-config-category-stabilized |
| `announcements/sdk-1-0-releases.md` | https://agentclientprotocol.com/announcements/sdk-1-0-releases |
| `announcements/request-cancellation-stabilized.md` | https://agentclientprotocol.com/announcements/request-cancellation-stabilized |
| `announcements/boolean-config-option-stabilized.md` | https://agentclientprotocol.com/announcements/boolean-config-option-stabilized |
| `announcements/elicitation-stabilized.md` | https://agentclientprotocol.com/announcements/elicitation-stabilized |
| `announcements/tool-call-name-stabilized.md` | https://agentclientprotocol.com/announcements/tool-call-name-stabilized |
| `announcements/plan-operations-stabilized.md` | https://agentclientprotocol.com/announcements/plan-operations-stabilized |
| `announcements/session-compaction-stabilized.md` | https://agentclientprotocol.com/announcements/session-compaction-stabilized |
| `announcements/session-notices-stabilized.md` | https://agentclientprotocol.com/announcements/session-notices-stabilized |
| `announcements/speed-config-category-stabilized.md` | https://agentclientprotocol.com/announcements/speed-config-category-stabilized |
| `announcements/subagents-stabilized.md` | https://agentclientprotocol.com/announcements/subagents-stabilized |

### acp/libraries/

| File | Upstream |
|---|---|
| `libraries/typescript.md` | https://agentclientprotocol.com/libraries/typescript |
| `libraries/rust.md` | https://agentclientprotocol.com/libraries/rust |
| `libraries/python.md` | https://agentclientprotocol.com/libraries/python |
| `libraries/java.md` | https://agentclientprotocol.com/libraries/java |
| `libraries/kotlin.md` | https://agentclientprotocol.com/libraries/kotlin |
| `libraries/testing.md` | https://agentclientprotocol.com/libraries/testing |
| `libraries/community.md` | https://agentclientprotocol.com/libraries/community |

### acp/community/, acp/publications.md, acp/updates.md, acp/brand.md

| File | Upstream |
|---|---|
| `community/communication.md` | https://agentclientprotocol.com/community/communication |
| `community/code-of-conduct.md` | https://agentclientprotocol.com/community/code-of-conduct |
| `community/governance.md` | https://agentclientprotocol.com/community/governance |
| `community/working-interest-groups.md` | https://agentclientprotocol.com/community/working-interest-groups |
| `community/contributing.md` | https://agentclientprotocol.com/community/contributing |
| `publications.md` | https://agentclientprotocol.com/publications |
| `updates.md` | https://agentclientprotocol.com/updates |
| `brand.md` | https://agentclientprotocol.com/brand |

Notes:
- Each page begins with a three-line pointer to `https://agentclientprotocol.com/llms.txt`; that is upstream boilerplate, not part of the page content. Since 2026-12-30 every fetched page also carries a YAML frontmatter block with agent search instructions and the trailing "hosted on Mintlify" footer line; both are stripped on ingest.
- `protocol-v1/schema.md` (224,503 bytes, about 224 KB) and `protocol-v2/schema.md` (313,764 bytes, about 314 KB) are the generated JSON-schema references.
- `rfds/` is the general RFD corpus (process docs plus v1-era accepted RFDs); RFD status lives in `rfds/updates.md`. `rfds-v2/` stays the v2 design set. Several `rfds/` topics have since been stabilized and folded into the protocol pages; the RFDs remain the design rationale.
- v2 status: Preview (2026-11-20), still opt-in and subject to change before stable; entrypoint in the TS SDK is `@agentclientprotocol/sdk/experimental/v2`. `protocol-v2/migration.md` is the definitive v1→v2 delta list. Steering and queueing of prompts are not part of Preview; the prompt lifecycle defines insertion during active work but leaves its meaning to the Agent. v2 request IDs are strings or integers within `±9007199254740991` (RFC 8259 §6 range); receivers preserve value and type, and invalid IDs (including `null`) get `-32600`.
- Subagent sessions were stabilized on 2026-11-20: `protocol-v1/subagents.md` and `protocol-v2/subagents.md` are normative, while `rfds/subagents.md` retains the design rationale. v2 has them in the baseline (no Client capability); v1 Clients opt in with `clientCapabilities.subagents: {}`. In both versions a Client may only observe a child and use its advertised controls; `session/prompt` is not permitted on a child and `cancel` is the only defined child capability.
- v2 has no `session-modes`, `file-system`, or `terminals` pages: modes are folded into `session-config-options`, and the client filesystem/terminal surface moved into capabilities (see `rfds-v2/client-filesystem-terminal-capabilities.md`).
- Authentication status was stabilized on 2026-12-07: the "Authentication status" sections of `protocol-v1/authentication.md` and `protocol-v2/authentication.md` are normative for `auth/status` (no parameters) and the `auth/status_update` snapshot notification. The Agent capability is `agentCapabilities.auth.status` (v1) and `capabilities.auth.status` (v2). An update is a complete connection-scoped snapshot and may repeat the held status; in v2 an Agent without the capability MUST NOT send it. `rfds/get-auth-state.md` retains the design rationale.
- Client-set session titles were stabilized on 2026-12-09: `protocol-v1/session-titles.md` and `protocol-v2/session-titles.md` are normative for `session/set_title`. The Agent capability is `sessionCapabilities.title` (v1) and `session.title` (v2). `rfds/session-set-title.md` retains the design rationale.
- v2 `usage_update`: `used`, `size` and `cost` are patch fields that may be omitted (unchanged) or `null` (cleared), as described in `protocol-v2/prompt-lifecycle.md`. v1 keeps `used` and `size` required.
- Session options were stabilized on 2026-12-15: "Options before a session exists" in `protocol-v1/session-config-options.md` and `protocol-v2/session-config-options.md` is normative for `session/options` and initial `configOptions` on session setup. The Agent capability is `sessionCapabilities.options` (v1) and `session.options` (v2). `rfds/session-options.md` retains the design rationale; `configOptions` on `session/fork` stays unstable with `session/fork`.
- Still drafts, not in the published schema pages: Quotas and Limits (`rfds/quotas-and-limits.md`: `quota/status`, `quota/status_update`, `-32003` Quota exceeded), Token Usage (`rfds/token-usage.md`, which replaces the former End-Turn Token Usage RFD: `token_usage`, `cumulativeUsage`), Session Rewind (`rfds/session-rewind.md`: `session/rewind`, `session_rewound`; v2 only since 2026-12-16, removed from the v1 draft), and the `-32004` (Overloaded) code from `rfds/mcp-over-acp.md`.
- Upstream also serves draft protocol pages under `https://agentclientprotocol.com/protocol/v{1,2}/draft/*` (e.g. `session-rewind`, `quotas`, `session-fork`, `prompt-lifecycle`, `subagents`). They are linked from RFDs but listed neither in `llms.txt` nor in the sitemap; this snapshot keeps the `llms.txt` scope and does not include them.
- The Rust crate `agent-client-protocol` enables no features by default; `libraries/rust.md` requires `--features stdio` or `--features process`.
