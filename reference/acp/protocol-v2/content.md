> ## Documentation Index
> Fetch the complete documentation index at: https://agentclientprotocol.com/llms.txt
> Use this file to discover all available pages before exploring further.

# Content

> Understanding content blocks in the Agent Client Protocol

A content block is one piece of content: text, an image, audio, a link to a resource, or an embedded resource.

Content blocks appear in:

* User prompts sent via [`session/prompt`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#1-user-message)
* Language model output reported through [`session/update`](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle#3-agent-reports-output) notifications as message updates or streamed chunks
* [Session-directed messages](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-directed-messages)
* Summaries of [compacted context](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-compaction)
* Progress updates and results from [tool calls](https://agentclientprotocol.com/protocol/v2/tool-calls.md), including streamed tool-call content chunks
* [System prompts](https://agentclientprotocol.com/protocol/v2/session-setup.md#system-prompt) sent on session setup requests

## Plain text and Markdown

Display strings are plain text unless the field specifies Markdown. Clients **SHOULD NOT** render plain-text fields as Markdown. These include tool call and session titles, command and config option names, labels, input hints, and error messages. For example, the underscores in a tool call title of `Read /work/_draft_.md` are part of the filename, not emphasis.

When displaying the following fields, Clients **SHOULD** render them as [CommonMark](https://spec.commonmark.org/) and **MAY** support [GitHub Flavored Markdown](https://github.github.com/gfm/) extensions such as tables:

* `text` in a [text content block](#text-content), wherever the block appears.
* `content` in a [plan entry](https://agentclientprotocol.com/protocol/v2/agent-plan.md#plan-entries) or a [Markdown plan](https://agentclientprotocol.com/protocol/v2/agent-plan.md#markdown-plans).
* `description` on an [authentication method](https://agentclientprotocol.com/protocol/v2/authentication.md#authentication-method-types), a [command](https://agentclientprotocol.com/protocol/v2/slash-commands.md), a [config option or one of its select values](https://agentclientprotocol.com/protocol/v2/session-config-options.md), a [permission request](https://agentclientprotocol.com/protocol/v2/tool-calls.md#requesting-permission), or a [subagent](https://agentclientprotocol.com/protocol/v2/subagents.md).

The `description` of a [notice](https://agentclientprotocol.com/protocol/v2/prompt-lifecycle.md#session-notices), a [resource link](#resource-link), an [elicitation form, property, or option](https://agentclientprotocol.com/protocol/v2/elicitation.md#form-mode), or an [account](https://agentclientprotocol.com/protocol/v2/authentication.md#accounts) reported by `auth/status` is plain text. See [Rendering Agent content](https://agentclientprotocol.com/protocol/v2/security.md#rendering-agent-content) for handling raw HTML and links when displaying Markdown.

Payloads have their own formats. An embedded resource's `text` is the resource itself, a diff's `patch.text` is in the format named by `patch.format`, and terminal output carries bytes. None of these is a text content block.

## Content types

Content from the Agent is untrusted. See [Rendering Agent Content](https://agentclientprotocol.com/protocol/v2/security.md#rendering-agent-content) and [URIs and Remote Resources](https://agentclientprotocol.com/protocol/v2/security.md#uris-and-remote-resources).

ACP's `ContentBlock` is compatible with, and a superset of, the [Model Context Protocol (MCP) 2026-07-28 `ContentBlock`](https://modelcontextprotocol.io/specification/2026-07-28/schema#contentblock), so Agents can forward content from MCP tool outputs unchanged. ACP adds an optional `uri` on image content, `_meta` on icons and annotations, extensible `Role` and `IconTheme` values, and the open `type` fallback described below.

A content type from a later MCP revision that ACP doesn't define isn't forwarded as is. Agents convert it to a supported type, such as an embedded resource, or omit it.

Content block `type` values can be custom or future variants when the receiver can preserve or display them generically. Custom content block types **MUST** begin with `_`. Unknown non-underscore content block types are reserved for future ACP variants. In prompts, Clients send only baseline content types (`text` and `resource_link`) and content types the Agent advertised, including custom types advertised through a [custom capability](https://agentclientprotocol.com/protocol/v2/extensibility.md#advertising-custom-capabilities), and Agents **MUST** reject others with `-32602`.

When displaying Agent output, Clients **SHOULD** show text content. For image, audio, resource, and resource link content they can't render, Clients **SHOULD** show a placeholder with whatever identifies it, such as its name, title, URI, or MIME type, and **SHOULD NOT** drop it silently. Agents that need content to reach the user in a particular form **SHOULD** also include it as text.

`annotations` are hints with [MCP semantics](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations). In `audience`, `user` means the person using the Client and `assistant` means the Agent's model. `priority` ranges from 0 (least important) to 1 (most important). `lastModified` is the time the underlying resource was last modified, as an ISO 8601 string such as `2025-01-12T15:00:58Z`. Clients **MAY** collapse or hide content whose `audience` doesn't include `user`, which is an exception to the display rule above.

### Text content

Adjacent text blocks form one continuous text. Clients **SHOULD** join them without a separator before rendering. This applies wherever text blocks appear, including in user and Agent messages, thoughts, tool-call content, and compaction summaries.

```json theme={null}
{
  "type": "text",
  "text": "What's the weather like today?"
}
```

All Agents **MUST** support text content blocks when included in prompts.

**text** `string` *required*

The text to display. It can be plain text or
[Markdown](#plain-text-and-markdown).

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).

### Image content&#x20;

Images can be included for visual context or analysis.

```json theme={null}
{
  "type": "image",
  "mimeType": "image/png",
  "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
}
```

&#x20;Requires the `image` [prompt
capability](https://agentclientprotocol.com/protocol/v2/initialization.md#session-prompt-capabilities) when
included in prompts.

**data** `string` *required*

Base64-encoded image data

**mimeType** `string` *required*

The MIME type of the image (e.g., "image/png", "image/jpeg")

**uri** `string`

Optional URI reference for the image source

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).

### Audio content&#x20;

Audio data for transcription or analysis.

```json theme={null}
{
  "type": "audio",
  "mimeType": "audio/wav",
  "data": "UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="
}
```

&#x20;Requires the `audio` [prompt
capability](https://agentclientprotocol.com/protocol/v2/initialization.md#session-prompt-capabilities) when
included in prompts.

**data** `string` *required*

Base64-encoded audio data

**mimeType** `string` *required*

The MIME type of the audio (e.g., "audio/wav", "audio/mp3")

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).

### Embedded resource&#x20;

Complete resource contents embedded directly in the message.

```json theme={null}
{
  "type": "resource",
  "resource": {
    "uri": "file:///home/user/script.py",
    "mimeType": "text/x-python",
    "text": "def hello():\n    print('Hello, world!')"
  }
}
```

This is the preferred way to include context in prompts, such as when using @-mentions to reference files or other resources.

By embedding the content directly in the request, Clients can include context from sources that the Agent might not have direct access to.

&#x20;Requires the `embeddedContext` [prompt
capability](https://agentclientprotocol.com/protocol/v2/initialization.md#session-prompt-capabilities) when
included in prompts.

**resource** `EmbeddedResourceResource` *required*

The embedded resource contents, which can be either:

**Text resource**

**uri** `string` *required*

The URI identifying the resource

**text** `string` *required*

The contents of the resource. Its `mimeType`, when provided, describes the
format, for example `text/plain` or `text/markdown`.

**mimeType** `string`

Optional MIME type of the text content

**Blob resource**

**uri** `string` *required*

The URI identifying the resource

**blob** `string` *required*

Base64-encoded binary data

**mimeType** `string`

Optional MIME type of the blob

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).

### Resource link

References to resources that the receiver may be able to read.

All Agents **MUST** support resource links when included in prompts.

```json theme={null}
{
  "type": "resource_link",
  "uri": "file:///home/user/document.pdf",
  "name": "document.pdf",
  "mimeType": "application/pdf",
  "icons": [
    {
      "src": "https://example.com/icons/pdf.png",
      "mimeType": "image/png",
      "sizes": ["48x48"]
    }
  ],
  "size": 1024000
}
```

**uri** `string` *required*

The URI of the resource

**name** `string` *required*

A human-readable name for the linked resource, in plain text

**mimeType** `string`

The MIME type of the resource

**title** `string`

Optional plain-text title for displaying the resource to users

**description** `string`

Optional human-readable description shown with the link. It describes the
resource contents in plain text.

**icons** `Icon[]`

Optional icons Clients can display for this resource. Each icon requires a
`src` URI and may include `mimeType`, `sizes`, and `theme`. `theme` names the
background the icon is designed for: `light` or `dark`.

**size** `integer`

Optional size of the resource in bytes

**annotations** `Annotations`

Optional metadata about how the content should be used or displayed. [Learn
more](https://modelcontextprotocol.io/specification/2026-07-28/schema#annotations).
