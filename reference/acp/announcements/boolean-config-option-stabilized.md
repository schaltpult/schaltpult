> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Boolean Config Options are stabilized

> Announcement that boolean session configuration options are now part of the stable ACP protocol.

**Published:** July 6, 2026

The [Boolean Config Option Type RFD](https://agentclientprotocol.com/rfds/boolean-config-option.md) has moved to Completed and boolean session configuration options are stabilized.

Agents can expose native on/off controls using `type: "boolean"`. In v1, Clients explicitly opt in through the `session.configOptions.boolean` capability, allowing Agents to preserve compatibility with Clients that only understand select options.

For the protocol documentation, see [Boolean Config Options](https://agentclientprotocol.com/protocol/v1/session-config-options.md#boolean-config-options).
