> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# The speed config option category is stable

> Agents can tag fast mode toggles and speed selectors with the speed session config option category.

**Published:** November 26, 2026

Agents can now use `"category": "speed"` for an option that controls how fast the model responds. A Client can find that option across Agents, put it next to the model selector, or bind a shortcut to it. See the [Speed config option category RFD](https://agentclientprotocol.com/rfds/speed-config-category.md).

For a `boolean` toggle, `true` selects the faster setting. Agents with several speeds can offer a `select` ordered from slowest to fastest. The category needs no capability negotiation. In v1, a boolean toggle still requires the Client's `session.configOptions.boolean` capability. See the [v1 guide](https://agentclientprotocol.com/protocol/v1/session-config-options.md#speed-options) and the [v2 guide](https://agentclientprotocol.com/protocol/v2/session-config-options.md#speed-options).
