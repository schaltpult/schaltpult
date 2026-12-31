> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Overview

> How the Agent Client Protocol works

The Agent Client Protocol allows [Agents](#agent) and [Clients](#client) to communicate by exposing methods that each side can call and sending notifications to inform each other of events.

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **NOT RECOMMENDED**, **MAY**, and **OPTIONAL** in the protocol pages and schema descriptions are to be interpreted as described in [RFC 2119](https://datatracker.ietf.org/doc/html/rfc2119) and [RFC 8174](https://datatracker.ietf.org/doc/html/rfc8174) when, and only when, they appear in all capitals, as shown here.

## Communication model

The protocol follows the [JSON-RPC 2.0](https://www.jsonrpc.org/specification) specification with two types of messages:

* Methods are request-response pairs that expect a result or error.
* Notifications are one-way messages that don't expect a response.

ACP does not use [JSON-RPC batches](https://agentclientprotocol.com/protocol/v2/transports.md#no-batches).

### Request IDs

For each request, the sender **MUST** set `id` to a string or an integer from `-9007199254740991` to `9007199254740991` inclusive.

Use a string such as `"9007199254740993"` for values outside the [integer range in RFC 8259 §6](https://www.rfc-editor.org/rfc/rfc8259#section-6). Some JSON parsers read `9007199254740992` and `9007199254740993` as the same number.

Each side chooses IDs independently, so the same ID can be in use in both directions. A sender **MUST NOT** reuse an ID while waiting for the response.

The receiver **MUST** preserve the value and type of a valid ID in its response. The number `1` and the string `"1"` identify different requests. This distinction also applies to `requestId` in [cancellation notifications](https://agentclientprotocol.com/protocol/v2/cancellation.md) and [request-scoped elicitations](https://agentclientprotocol.com/protocol/v2/elicitation.md).

Notifications omit `id`. If a message has a `method` and an invalid `id`, including `null`, the receiver **MUST** return `-32600` (Invalid request) with `id: null`. An error response uses `id: null` only when the receiver cannot determine a valid request ID.

## Message flow

A typical flow follows this pattern:

**1. Initialization phase**

* Client → Agent: `initialize` to establish connection
* Client: completes an advertised authentication flow if required. For example,
  `auth/login` for an Agent-handled method or launch and reconnect for a
  terminal method

**2. Session setup, either:**

* Client → Agent: `session/new` to create a new session
* Client → Agent: `session/resume` to resume an existing session

**3. Prompt lifecycle**

* Client → Agent: `session/prompt` to send user message
* Agent → Client: `session/prompt` response once the prompt is accepted
* Agent → Client: `session/update` notifications for accepted messages, state updates, progress updates, and user-facing notices
* Agent → Client: Permission requests as needed
* Client → Agent: `session/cancel` to cancel foreground work if needed
* Agent → Client: An idle `state_update` with a stop reason when foreground work ends, even if background activity continues

## Agent

Agents are programs that use generative AI to autonomously modify code. They typically run as subprocesses of the Client.

### Baseline methods

Some baseline methods are optional as a group. An Agent that returns a non-empty `authMethods` list **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method. The `session/*` methods require `capabilities.session`.

**initialize**

[Negotiate versions and exchange capabilities.](https://agentclientprotocol.com/protocol/v2/initialization.md).

**auth/login**

Authenticate with the Agent (if required).

**auth/logout**

[End the current authenticated
state](https://agentclientprotocol.com/protocol/v2/authentication.md#logging-out).

**session/new**

[Create a new conversation
session](https://agentclientprotocol.com/protocol/v2/session-setup.md#creating-a-session).

**session/prompt**

[Send user prompts](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#1-user-message) to the
Agent.

**session/list**

[List known sessions](https://agentclientprotocol.com/protocol/v2/session-list.md).

**session/resume**

[Resume an existing session, optionally replaying
history](https://agentclientprotocol.com/protocol/v2/session-setup.md#resuming-sessions).

**session/close**

[Close an active session](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions).

### Optional methods

**auth/status**

[Query the Agent's authentication
status](https://agentclientprotocol.com/protocol/v2/authentication.md#authentication-status) (requires the
`auth.status` capability).

**session/set\_config\_option**

[Change a session configuration
option](https://agentclientprotocol.com/protocol/v2/session-config-options.md#from-the-client) (required when
the Agent advertises config options).

**session/options**

[Get the config options a session would start
with](https://agentclientprotocol.com/protocol/v2/session-config-options.md#options-before-a-session-exists)
(requires the `session.options` capability).

**session/delete**

[Delete a session](https://agentclientprotocol.com/protocol/v2/session-delete.md) (requires the `session.delete`
capability).

**session/set\_title**

[Set the title of a session](https://agentclientprotocol.com/protocol/v2/session-titles.md) (requires the
`session.title` capability).

**tool\_call/cancel**

[Cancel one tool call](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-tool-calls)
(required when the Agent advertises `capabilities.cancel` on a tool call).

**terminal/cancel**

[Stop one terminal's process](https://agentclientprotocol.com/protocol/v2/tool-calls.md#cancelling-terminals)
(required when the Agent advertises `capabilities.cancel` on a terminal).

### Notifications

**session/cancel**

[Cancel the session's foreground
work](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#cancellation) (no response expected).

## Client

Clients provide the interface between users and Agents. They are typically code editors (IDEs, text editors) but can also be other UIs for interacting with Agents. Clients manage the environment, handle user interactions, and control access to resources.

### Baseline methods

**session/request\_permission**

[Request user authorization](https://agentclientprotocol.com/protocol/v2/tool-calls.md#requesting-permission)
for operations such as tool calls and commands.

### Optional methods

**elicitation/create**

[Request structured information from the user](https://agentclientprotocol.com/protocol/v2/elicitation.md)
(requires the matching `elicitation` mode capability).

### Notifications

**elicitation/complete**

[Report completion of an out-of-band URL
interaction](https://agentclientprotocol.com/protocol/v2/elicitation.md#url-completion) (no response expected).

**auth/status\_update**

[Report a change to the Agent's authentication
status](https://agentclientprotocol.com/protocol/v2/authentication.md#status-updates) (no response expected).

**session/update**

[Send session updates](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#3-agent-reports-output)
to inform the Client of changes (no response expected). This includes [message
updates and chunks](https://agentclientprotocol.com/protocol/v2/content.md), [tool calls, updates, and content
chunks](https://agentclientprotocol.com/protocol/v2/tool-calls.md), [display-only terminal state and output
chunks](https://agentclientprotocol.com/protocol/v2/tool-calls.md#display-only-terminals),
[plans](https://agentclientprotocol.com/protocol/v2/agent-plan.md), [subagent sessions](https://agentclientprotocol.com/protocol/v2/subagents.md),
[available commands
updates](https://agentclientprotocol.com/protocol/v2/slash-commands.md#advertising-commands), [config option
updates](https://agentclientprotocol.com/protocol/v2/session-config-options.md#from-the-agent), [context
compactions](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-compaction), and
[user-facing notices](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-notices).

## Request cancellation

Either side can send [`$/cancel_request`](https://agentclientprotocol.com/protocol/v2/cancellation) to cancel a request it sent (no response expected).

## Retrying requests

A request can take effect even if the sender never receives a response. The method's retry class tells the sender whether and how to retry.

| Class | Meaning | Retry rule |
| - | - | - |
| Idempotent | The receiver **MUST** ensure that repeating a request has the same intended effect on protocol state as sending it once. | The sender **MAY** retry with the same parameters. |
| Keyed | The request accepts an `idempotencyKey`. The Agent recognizes retries while it retains the key. | The Client **MAY** retry with the same key. A missing or forgotten key makes the retry a new operation. |
| Duplicating | Each request creates something new, and an extra one does little harm. | The Client **MAY** send it again. If the first request also took effect, what it created is left unused. |
| Not retried | Notifications have no response. Separate rules apply to [repeating `initialize`](https://agentclientprotocol.com/protocol/v2/initialization#repeating-initialization). | The sender **MUST NOT** retry a notification in this class, even after reconnecting. |

The method's requirements apply to every attempt. For example, the Client **MUST NOT** retry `tool_call/cancel` unless the tool call still advertises `capabilities.cancel`.

The receiver handles an idempotent retry using the current state. Even if the first attempt succeeded, a retry can prompt the user again, return a different result, or fail.

Read-only requests are idempotent even when their results change. For example, a second `session/list` can include sessions created since the first request.

Requests the Client sends:

| Method | Class | Sending it again with the same parameters |
| - | - | - |
| `initialize` | Not retried | The Client can repeat it before its first other request, and the latest successful one applies. It is not sent again after that. See [Version negotiation](https://agentclientprotocol.com/protocol/v2/initialization.md#version-negotiation). |
| `auth/login` | Idempotent | The Agent **MAY** ask the user to sign in again. A successful retry leaves the user signed in. |
| `auth/logout` | Idempotent | If the user is already signed out, the Agent **SHOULD** return an empty result. |
| `auth/status` | Idempotent | Read-only. |
| `session/new` | Duplicating | Creates a second session. If the first response was lost, the Client never learned that session's ID. The Agent [can discard](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle) a session that was never prompted. |
| `session/resume` | Idempotent | Synchronizes the session again. The request's MCP servers and workspace roots replace the previous ones, which are the same on a retry. |
| `session/prompt` | Keyed | A missing or forgotten key can mean a second insertion, even immediately after reconnecting. See [Retrying a prompt](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#retrying-a-prompt). |
| `session/set_config_option` | Idempotent | A retry can overwrite a newer value for the same option. On success, the Agent **MUST** return the complete list of options and their current values. |
| `session/list` | Idempotent | Read-only. |
| `session/close` | Idempotent | If the session is already closed, the Agent **SHOULD** return an empty result. Clients **SHOULD** treat `-32002` as success. |
| `session/delete` | Idempotent | If the session no longer exists, the Agent **SHOULD** return an empty result. Clients **SHOULD** treat `-32002` as success. |
| `session/set_title` | Idempotent | A retry can overwrite a newer title. On success, the Agent returns the title it stored. |
| `session/options` | Idempotent | Read-only. |
| `tool_call/cancel` | Idempotent | If the tool call ends before the retry arrives, the Agent returns `-32602`. The Client can read the final status in [`tool_call_update`](https://agentclientprotocol.com/protocol/v2/tool-calls#cancelling-tool-calls). |
| `terminal/cancel` | Idempotent | If the terminal exits before the retry arrives, the Agent returns `-32602`. The Client can read `exitStatus` in [`terminal_update`](https://agentclientprotocol.com/protocol/v2/tool-calls#cancelling-terminals). |

Requests the Agent sends:

| Method | Class | Sending it again with the same parameters |
| - | - | - |
| `session/request_permission` | Idempotent | The Client shows the request again. The response is the user's decision, and the action it allows stays with the Agent. After the connection is lost, the Agent [reestablishes or resolves](https://agentclientprotocol.com/protocol/v2/session-setup.md#current-state-synchronization) pending requests. |
| `elicitation/create` | Idempotent | The same as `session/request_permission`. A URL-mode request carries an `elicitationId` that links the completion notification. |

## Notifications and replay

Retrying a notification means sending it again because delivery is uncertain. Separate events can produce identical notifications. For example, an Agent can send two consecutive line breaks as two identical [`agent_message_chunk` updates](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#message-ids). The Client appends both line breaks.

To recover missed updates, the Client can [request a full replay](https://agentclientprotocol.com/protocol/v2/session-setup.md#resuming-sessions) by setting `replayFrom` to `{ "type": "start" }` in `session/resume`. The Agent sends new `session/update` notifications for the retained history. These can include content the Client already received.

| Notification | Class | Effect of a duplicate |
| - | - | - |
| `session/cancel` | Not retried | A late copy can cancel new foreground work or a newly held prompt. |
| `$/cancel_request` | Not retried | The receiver [ignores cancellations](https://agentclientprotocol.com/protocol/v2/cancellation.md) for unknown or already answered requests. |
| `session/update` | Not retried | A late update can overwrite newer state. A duplicate chunk can appear twice in the message. |
| `elicitation/complete` | Not retried | The Client [ignores the notification](https://agentclientprotocol.com/protocol/v2/elicitation.md#url-completion) if it already handled that `elicitationId`. |
| `auth/status_update` | Not retried | An older [authentication status](https://agentclientprotocol.com/protocol/v2/authentication.md#status-updates) can replace a newer one. |

## Argument requirements

* All file paths in the protocol **MUST** be absolute, in the native syntax of the machine the Agent runs on (for example `/home/user/project`, `C:\Users\user\project`, or `\\server\share\project`), and are not URIs.
* Line numbers are 1-based

## Error handling

All methods follow standard JSON-RPC 2.0 [error handling](https://www.jsonrpc.org/specification#error_object):

* Successful responses include a `result` field
* Errors include an `error` object with `code` and `message`
* Notifications never receive responses (success or error)

See [Errors](https://agentclientprotocol.com/protocol/v2/error.md) for the error codes ACP uses and when to use them.

## Conventions

Unless explicitly defined otherwise in the schema, ACP-defined JSON object property keys use `camelCase`. String values carried by discriminator fields use `snake_case`. The JSON-RPC envelope fields (`jsonrpc`, `id`, `method`, `params`, `result`, and `error`) follow the JSON-RPC 2.0 specification.

For an optional field whose schema allows `null`, omitting it and setting it to `null` are equivalent, unless the field says otherwise. Optional fields whose schema does not allow `null`, such as most arrays and objects, are omitted rather than sent as `null`. Upsert updates are the exception: there an omitted field leaves the stored value unchanged and `null` clears it.

Selected enum-like fields and tagged unions can define custom or future fallbacks. For those fields, `_`-prefixed values are reserved for implementation-specific extensions, while unknown non-underscore values are reserved for future ACP variants.

## Extensibility

Implementations can extend the protocol without breaking compatibility:

* Add custom data using `_meta` fields
* Create custom methods by prefixing their name with underscore (`_`)
* Advertise custom capabilities during initialization

See [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) for details.

## Next steps

* [Security Considerations](https://agentclientprotocol.com/protocol/v2/security.md) covers the trust model. Read it before shipping an Agent or Client.
* [Initialization](https://agentclientprotocol.com/protocol/v2/initialization.md) covers version and capability negotiation.
* [Session Setup](https://agentclientprotocol.com/protocol/v2/session-setup.md) covers creating, resuming, and closing sessions.
* [Prompt Lifecycle](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md) covers how prompts run and how Agents report progress.
* [Subagents](https://agentclientprotocol.com/protocol/v2/subagents.md) covers the child sessions an Agent delegates work to.
* [Extensibility](https://agentclientprotocol.com/protocol/v2/extensibility.md) covers custom data, methods, and capabilities.
* The [Test Compatibility Kit](https://agentclientprotocol.com/libraries/testing.md) checks an Agent implementation against the protocol.
