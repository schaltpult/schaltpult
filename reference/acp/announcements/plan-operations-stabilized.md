> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Plan operations are stabilized

> Agents can update and remove identified checklists and Markdown plans in ACP v1 and the v2 baseline.

**Published:** November 20, 2026

The [Plan Operations Support RFD](https://agentclientprotocol.com/rfds/plan-operations.md) has moved to Completed. Agents can send a checklist or a complete Markdown document with `plan_update`, replace it using the same `planId`, and remove it with `plan_removed`. A Markdown plan can name its file with an absolute `path`. Clients do not need the file to display it.

In [ACP v1](https://agentclientprotocol.com/protocol/v1/agent-plan.md#plan-operations), Clients opt in with `clientCapabilities.plan: {}`. Agents continue to send legacy `plan` checklists to Clients that do not opt in. In [ACP v2](https://agentclientprotocol.com/protocol/v2/agent-plan.md), Markdown and removal join the existing item-based plan update with no Client capability.
