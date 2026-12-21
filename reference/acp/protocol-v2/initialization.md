> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Initialization

> How all Agent Client Protocol connections begin

The Initialization phase allows [Clients](https://agentclientprotocol.com/protocol/v2/overview.md#client) and [Agents](https://agentclientprotocol.com/protocol/v2/overview.md#agent) to negotiate protocol versions, capabilities, and authentication methods.

```mermaid theme={null}
sequenceDiagram
    participant Client
    participant Agent

    Note over Client, Agent: Connection established
    Client->>Agent: initialize
    Note right of Agent: Negotiate protocol<br/>version & capabilities
    Agent-->>Client: initialize response
    Note over Client,Agent: Ready for session setup
```

Before a Session can be created, Clients **MUST** initialize the connection by calling the `initialize` method with:

* The latest [protocol version](#protocol-version) supported
* The [capabilities](#client-capabilities) supported
* The [implementation information](#implementation-information) for the Client

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 0,
  "method": "initialize",
  "params": {
    "protocolVersion": 2,
    "capabilities": {
      "auth": {
        "terminal": {}
      }
    },
    "info": {
      "name": "my-client",
      "title": "My Client",
      "version": "1.0.0"
    }
  }
}
```

The Agent **MUST** respond with the chosen [protocol version](#protocol-version), the [capabilities](#agent-capabilities) it supports, and its [implementation information](#implementation-information):

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 0,
  "result": {
    "protocolVersion": 2,
    "capabilities": {
      "session": {
        "prompt": {
          "image": {},
          "audio": {},
          "embeddedContext": {}
        },
        "mcp": {
          "stdio": {},
          "http": {}
        }
      }
    },
    "info": {
      "name": "my-agent",
      "title": "My Agent",
      "version": "1.0.0"
    },
    "authMethods": []
  }
}
```

`authMethods` is optional. Returning a non-empty list means the Agent **MUST** implement both `auth/login` and `auth/logout`. If `authMethods` is omitted or empty, Clients **MUST NOT** call either method.

`capabilities.auth` is separate from `authMethods`. It advertises authentication-related extensions and does not change the availability rules for `auth/login` or `auth/logout`.

## Before initialization completes

Initialization completes when the Agent responds successfully to `initialize`. Until then:

* Clients **MUST NOT** send requests other than `initialize`. Agents **MUST** reject them with `-32600` and ignore notifications. See [Requests Before Initialization](https://agentclientprotocol.com/protocol/v2/error.md#requests-before-initialization).
* Agents **MUST NOT** send requests or notifications.
* If `initialize` fails, the connection is still uninitialized, and the Client **MAY** send `initialize` again, for example after correcting invalid params.

After initialization completes, the Client can repeat `initialize` only as described in [Repeating Initialization](#repeating-initialization).

## Protocol version

The protocol versions that appear in the `initialize` requests and responses are a single integer that identifies a major protocol version. This version is only incremented when breaking changes are introduced.

Clients and Agents **MUST** agree on a protocol version and act according to its specification.

See [Capabilities](#capabilities) to learn how non-breaking features are introduced.

### Version negotiation

The `initialize` request **MUST** include the latest protocol version the Client supports. After the Agent selects a lower version, the Client **MAY** send that version, or a lower version it supports, instead when it [repeats `initialize`](#repeating-initialization) or opens a new connection.

The Agent **MUST** read `protocolVersion` before validating any other parameter. Missing, non-integer, or out-of-range values are malformed parameters and **MUST** receive `-32602` (`Invalid params`). The range is 0 to 65535.

The Agent **MUST** select the highest protocol version it supports that is less than or equal to the requested version. If it supports the requested version, this selects that version. A successful `initialize` response **MUST NOT** select a version higher than the requested version and **MUST** use the selected version's initialization response shape.

If no supported version is less than or equal to the requested version, the Agent **MUST** reject `initialize` with error code `-32022` (`Unsupported protocol version`). The error's `data` **MUST** be an object containing the required, non-null fields `requested` (the requested protocol version) and `supported` (an array of the protocol versions the Agent supports). An empty `supported` array means the endpoint has no protocol implementations configured.

```json theme={null}
{
  "jsonrpc": "2.0",
  "id": 0,
  "error": {
    "code": -32022,
    "message": "Unsupported protocol version",
    "data": {
      "requested": 1,
      "supported": [2]
    }
  }
}
```

A version-mismatch error does not initialize the connection. The Agent **MUST NOT** begin version-specific operations on that connection, and the Client **SHOULD** close it and inform the user.

The Agent validates the remaining parameters against the selected version. If the requested version is newer than the selected one, the request was written for a version the Agent doesn't know, so the Agent **MUST** ignore parameters it can't parse under the selected version instead of rejecting the request.

The Client **MUST** check that it supports the version in a successful response. Advertising a latest version does not imply support for every earlier version. If the Client does not support the selected version, it **MAY** [repeat `initialize`](#repeating-initialization) with a lower version it supports. Otherwise it **SHOULD** close the connection and inform the user.

#### Repeating initialization

When the Agent selects a lower version than requested, it may have ignored parts of the Client's request, such as capabilities. The Client **MAY** then send `initialize` again with the selected version, or a lower version it supports, and that version's parameters.

The Client **MAY** repeat `initialize` any number of times before its first other request, waiting for each response before sending the next. The Agent handles each one like the first and treats the latest successful `initialize` as authoritative. A repeat that fails leaves the previous successful initialization in effect. `initialize` **MUST NOT** be repeated after any other request.

Agents that implement only an earlier protocol version might not accept a repeated `initialize`. To change its parameters with such an Agent, the Client opens a new connection.

## Capabilities

Capabilities describe features supported by the Client and the Agent.

All capabilities included in the `initialize` request or response are **OPTIONAL**. Clients and Agents **SHOULD** support all possible combinations of their peer's capabilities.

The introduction of new capabilities is not considered a breaking change. Therefore, Clients and Agents **MUST** treat all capabilities omitted in the `initialize` request or response as unsupported.

A capability may advertise a group of methods, such as the `session/*` methods,
or a nested feature that only applies when its parent capability is supported.

Capabilities may specify the availability of protocol methods, notifications, or a subset of their parameters. They may also signal behaviors of the Agent or Client implementation.

Receivers **MUST** ignore unknown capability fields at every nesting level, as described in [Unknown Object Fields](https://agentclientprotocol.com/protocol/v2/extensibility.md#unknown-object-fields). Unknown fields do not advertise support for any capability the receiver understands.

Implementations can also [advertise custom capabilities](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities) using the `_meta` field to indicate support for protocol extensions.

Experimental features follow their own documented negotiation requirements, not
a connection-wide unstable-schema flag. See [Experimental Features and
Negotiation](https://agentclientprotocol.com/protocol/v2/extensibility.md#experimental-features-and-negotiation)
for the distinction between capability-gated operations and capability-free
informational additions.

### Client capabilities

Clients **MAY** include defined capability fields in `capabilities`.
Omitted fields mean unsupported. Extension-specific capabilities belong in
`_meta`.

#### Terminal authentication

**auth.terminal** `TerminalAuthCapabilities Object`

The Client can reproduce the configured Agent invocation in an interactive
terminal. Omitted or `null` means unsupported. Supplying `{}` means the Agent
**MAY** advertise `type: "terminal"` authentication methods.

> [card]
>
> Learn more about Terminal Authentication
>
> [Open](https://agentclientprotocol.com/protocol/v2/authentication.md)

#### Elicitation

**elicitation** `ElicitationCapabilities Object`

The Client advertises its supported `elicitation/create` modes. Omitted or
`null` means no modes are advertised. A present object advertises each mode
only through its corresponding non-null `form` or `url` field. Empty and
all-null objects are valid but advertise no supported modes. Unlike MCP, ACP
does not treat `{}` as form support.

> [card]
>
> Learn more about Elicitation
>
> [Open](https://agentclientprotocol.com/protocol/v2/elicitation.md)

### Agent capabilities

The Agent **SHOULD** specify whether it supports the following capabilities:

**session** `SessionCapabilities Object`

The Agent supports the `session/*` methods. Omitted or `null` means the Agent
does not support session methods. Supplying `{}` means the Agent supports the
baseline session methods: `session/new`, `session/list`, `session/resume`,
`session/close`, `session/prompt`, `session/cancel`, and `session/update`.

**auth** `AgentAuthCapabilities Object`

Authentication-related extensions supported by the Agent. This field is
orthogonal to `authMethods` and does not advertise the availability of
`auth/login` or `auth/logout`.

**auth.status** `AuthStatusCapabilities Object`

The Agent supports
[`auth/status`](https://agentclientprotocol.com/protocol/v2/authentication#authentication-status) and can
send `auth/status_update`. Omitted or `null` means the Agent does not
advertise support. Supplying `{}` means the Agent supports both.

#### Session capabilities

Supplying `session: {}` means the Agent supports `session/new`,
`session/list`, `session/resume`, `session/close`, `session/prompt`,
`session/cancel`, and `session/update`.

Optionally, Agents **MAY** support prompt extensions, MCP server transports, and
additional session methods such as `session/delete` by specifying nested
capabilities.

Agents that advertise [config options](https://agentclientprotocol.com/protocol/v2/session-config-options.md#setting-a-config-option) for a
session the Client created or resumed **MUST** also support
`session/set_config_option`.

**prompt** `PromptCapabilities Object`

Object indicating the different types of [content](https://agentclientprotocol.com/protocol/v2/content.md) that
may be included in `session/prompt` requests. Omitted or `null` means the
Agent does not advertise any prompt extensions beyond the baseline text and
resource-link content required by `session/prompt`.

**mcp** `McpCapabilities Object`

Object indicating the MCP server transports that may be included in session
lifecycle requests. Omitted or `null` both mean the Agent does not advertise
MCP server transport support for sessions.

**delete** `SessionDeleteCapabilities Object`

The [`session/delete`](https://agentclientprotocol.com/protocol/v2/session-delete) method is available.
Omitted or `null` both mean the Agent does not advertise support. Supplying an
empty object means the Agent supports deleting sessions from `session/list`.

**title** `SessionTitleCapabilities Object`

The [`session/set_title`](https://agentclientprotocol.com/protocol/v2/session-titles) method is available.
Omitted or `null` both mean the Agent does not advertise support. Supplying an
empty object means Clients can set session titles. Agents report titles
through `session/list` and `session_info_update` whether or not they advertise
this capability.

**additionalDirectories** `SessionAdditionalDirectoriesCapabilities Object`

The Agent supports `additionalDirectories` on supported session lifecycle
requests. Omitted or `null` both mean the Agent does not advertise support.
Supplying `{}` means the Agent supports additional workspace roots.

**systemPrompt** `SessionSystemPromptCapabilities Object`

The Agent supports
[`systemPrompt`](https://agentclientprotocol.com/protocol/v2/session-setup#system-prompt) on session
lifecycle requests. Omitted or `null` both mean the Agent does not
advertise support. Supplying `{}` means the Agent supports `append` mode.
Supplying `{ "mode": { "override": {} } }` also advertises `override` mode.

**options** `SessionOptionsCapabilities Object`

The
[`session/options`](https://agentclientprotocol.com/protocol/v2/session-config-options#options-before-a-session-exists)
method and `configOptions` on session setup requests are available. Omitted or
`null` both mean the Agent does not advertise support. Supplying an empty
object means the Agent supports both.

#### Session prompt capabilities

As a baseline, Agents that advertise `session` **MUST** support `text` and `resource_link` content blocks in `session/prompt` requests.

Optionally, they **MAY** support more types of [content](https://agentclientprotocol.com/protocol/v2/content.md) by specifying the following capabilities:

**image** `PromptImageCapabilities Object`

The prompt may include `image` content blocks. Omitted or `null` means the
Agent does not advertise support. Supplying `{}` means the Agent supports
image content in prompts.

**audio** `PromptAudioCapabilities Object`

The prompt may include `audio` content blocks. Omitted or `null` means the
Agent does not advertise support. Supplying `{}` means the Agent supports
audio content in prompts.

**embeddedContext** `PromptEmbeddedContextCapabilities Object`

The prompt may include `resource` content blocks. Omitted or `null` means the
Agent does not advertise support. Supplying `{}` means the Agent supports
embedded context in prompts.

#### Session MCP capabilities

**stdio** `McpStdioCapabilities Object`

The Agent supports connecting to MCP servers over stdio. Omitted or `null`
means the Agent does not advertise support. Supplying `{}` means the Agent
supports stdio MCP server transports.

**http** `McpHttpCapabilities Object`

The Agent supports connecting to MCP servers over HTTP. Omitted or `null`
means the Agent does not advertise support. Supplying `{}` means the Agent
supports HTTP MCP server transports.

> [card]
>
> Learn more about Authentication
>
> [Open](https://agentclientprotocol.com/protocol/v2/authentication.md)

## Implementation information

Both Clients and Agents **MUST** provide information about their implementation in the `info` field. It takes the following three fields:

**name** `string` *required*

Name intended for programmatic or logical use. It can also serve as the
plain-text display name when `title` is absent.

**title** `string`

Optional human-readable title chosen to make the implementation easy to
recognize in the user interface. The title is plain text. Omission and `null`
are equivalent. When displaying an implementation without a title, the
receiver **SHOULD** use `name`.

**version** `string` *required*

Version of the implementation. Can be displayed to the user or used for
debugging or metrics purposes.

***

Once the connection is initialized, you're ready to [create a session](https://agentclientprotocol.com/protocol/v2/session-setup.md) and begin the conversation with the Agent.
