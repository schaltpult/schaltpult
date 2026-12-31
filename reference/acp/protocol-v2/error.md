> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Errors

> Error handling in the Agent Client Protocol

Failed requests return a [JSON-RPC 2.0 error object](https://www.jsonrpc.org/specification#error_object):

* `code`: an integer identifying the kind of error
* `message`: a short, human-readable description of the error, in plain text
* `data` (optional): additional information whose shape depends on the code

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 3,
  "error": {
    "code": -32002,
    "message": "Resource not found",
    "data": { "sessionId": "sess_abc123def456" }
  }
}
```

## Error codes

| Code | Message | Meaning |
| - | - | - |
| `-32700` | Parse error | The message is not valid JSON. |
| `-32600` | Invalid request | Invalid request object or ordering error in [initialization](#requests-before-initialization) or [replay](https://agentclientprotocol.com/protocol/v2/session-setup.md#replay-complete). |
| `-32601` | Method not found | The receiver does not implement the method. |
| `-32602` | Invalid params | The parameters are malformed or contain a value the receiver does not support. |
| `-32603` | Internal error | The receiver failed unexpectedly. |
| `-32800` | Request cancelled | The request was [cancelled](https://agentclientprotocol.com/protocol/v2/cancellation.md). |
| `-32000` | Authentication required | The request requires [authentication](https://agentclientprotocol.com/protocol/v2/authentication.md) first, or an `auth/login` attempt failed. |
| `-32002` | Resource not found | A referenced resource, such as a session, does not exist. |
| `-32022` | Unsupported protocol version | The Agent supports no [protocol version](https://agentclientprotocol.com/protocol/v2/initialization.md#version-negotiation) at or below the requested one. |

Receivers **MUST** treat an unrecognized code as a generic failure. Senders **SHOULD** use codes outside `-32768` to `-32000` and `-32899` to `-32800` for implementation-specific errors. Those ranges are reserved for JSON-RPC and ACP. ACP takes `-32800` (Request cancelled) from the second range, which LSP also reserves.

## Common cases

### Unknown methods

A receiver that does not implement a method, or receives a capability-gated method it did not advertise, **MUST** respond with `-32601`. This applies to custom and standard methods alike. Notifications can't be answered, so receivers **SHOULD** ignore unknown ones.

For [`tool_call/cancel`](https://agentclientprotocol.com/protocol/v2/tool-calls#cancelling-tool-calls) and [`terminal/cancel`](https://agentclientprotocol.com/protocol/v2/tool-calls#cancelling-terminals), the Agent advertises support on individual tool calls and terminals. Neither method requires a capability in `initialize`. If the Agent implements the method but the tool call or terminal does not advertise `capabilities.cancel`, the Agent **MUST** respond with `-32602` (Invalid params).

### Invalid parameters

`-32602` (Invalid params) covers malformed parameters and unsupported values. What the receiver accepts depends on the method and the [general validation rules](https://agentclientprotocol.com/protocol/v2/extensibility.md#validation).

For example, [`session/set_config_option`](https://agentclientprotocol.com/protocol/v2/session-config-options#from-the-client) fails with `-32602` for an unknown `configId` or an invalid value. During [session setup](https://agentclientprotocol.com/protocol/v2/session-config-options.md#how-the-agent-handles-initial-values), the Agent ignores an unknown `configId` if the request is otherwise valid.

The Agent also returns `-32602` for an [invalid `session/list` cursor](https://agentclientprotocol.com/protocol/v2/session-list#pagination) or a [title that fails validation](https://agentclientprotocol.com/protocol/v2/session-titles.md#errors). For [`systemPrompt`](https://agentclientprotocol.com/protocol/v2/session-setup#system-prompt), this error applies to an unadvertised mode, an unsupported content block type, or content that exceeds the Agent's limits.

### Unknown sessions

If a session-scoped request names a session that does not exist or is not active on the connection, the Agent **MUST** respond with `-32002` and copy `params.sessionId` to `data.sessionId`. A session is active once it is created or resumed on the connection, until it is closed or the connection ends. See [Session Lifecycle](https://agentclientprotocol.com/protocol/v2/session-setup.md#session-lifecycle).

This applies to `session/prompt`, `session/set_config_option`, `tool_call/cancel`, and `terminal/cancel`, and to `session/resume` of a session that does not exist or was deleted. `session/close` and `session/delete` are exceptions: Agents **SHOULD** still return success when closing a session that does not exist or is not active, or deleting one that does not exist. Clients **SHOULD** treat a `-32002` response to either as success. See [Closing Active Sessions](https://agentclientprotocol.com/protocol/v2/session-setup.md#closing-active-sessions) and [Deleting Sessions](https://agentclientprotocol.com/protocol/v2/session-delete.md).

For [`session/set_title`](https://agentclientprotocol.com/protocol/v2/session-titles#errors), the `-32002` response with `data.sessionId` applies only when the session does not exist. The Agent **MUST NOT** reject the request solely because the session isn't active on this connection.

For [`session/options`](https://agentclientprotocol.com/protocol/v2/session-config-options#querying-options) with a `sessionId`, the Agent **MUST NOT** reject the request solely because the session isn't active on this connection. If the session does not exist, the Agent **MUST** respond with `-32002`.

A [child session](https://agentclientprotocol.com/protocol/v2/subagents.md) that the Agent announced with `subagent_update` is not an unknown session, although the Client did not create or resume it. `session/cancel`, `tool_call/cancel`, and `terminal/cancel` can name a child as [Restricted methods](https://agentclientprotocol.com/protocol/v2/subagents.md#restricted-methods) describes. Agents **SHOULD** reject any other request that names a child with `-32602`.

### Requests before initialization

Agents **MUST** reject any request other than `initialize` that arrives before initialization completes with `-32600`, and ignore notifications. They **MUST** also reject an `initialize` repeated after another request with `-32600`. See [Before Initialization Completes](https://agentclientprotocol.com/protocol/v2/initialization.md#before-initialization-completes).
