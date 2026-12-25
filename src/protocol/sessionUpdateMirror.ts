// GENERATED FILE — DO NOT EDIT.
// Regenerate with: node scripts/generateSessionUpdateMirror.mjs
// Source: @agentclientprotocol/sdk@2.16.1 schema/v1/schema.unstable.json ($defs.SessionUpdate + 79 reachable definitions)
// SDK integrity: sha512-3+rJtBJ5DIKW6pqMV1Ny1rLi3SNlnOrvOZleS5TzFHpj/kvzqhrqIjW6duuroxxy0Wluiykw6uOM487Qda78QA==  (must equal TESTED_SDK_INTEGRITY in test/sdkPin.ts)
// Draft extension: the `subagent_update` member is replaced by
// src/protocol/subagentWire.ts#subagentUpdateSchema (upstream 2.4.0 field set +
// draft title/description), and an unknown-sessionUpdate-discriminator catch-all
// is added at the union level.

import * as z from "zod/v4";
import { subagentUpdateSchema } from "./subagentWire.js";
import { defaultOnError, requiredDefaultOnError, excludeKnownTags, preserveCustomPayload, vecSkipError, wideInt } from "./mirrorPrelude.js";

export const zRole = z.enum(["assistant", "user"]);

export const zAnnotations = z.object({
  audience: defaultOnError(vecSkipError(zRole).nullish(), () => undefined),
  lastModified: defaultOnError(z.string().nullish(), () => undefined),
  priority: defaultOnError(z.number().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTextContent = z.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  text: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zImageContent = z.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  data: z.string(),
  mimeType: z.string(),
  uri: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAudioContent = z.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  data: z.string(),
  mimeType: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zResourceLink = z.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  description: defaultOnError(z.string().nullish(), () => undefined),
  mimeType: defaultOnError(z.string().nullish(), () => undefined),
  name: z.string(),
  size: defaultOnError(wideInt().nullish(), () => undefined),
  title: defaultOnError(z.string().nullish(), () => undefined),
  uri: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTextResourceContents = z.object({
  mimeType: defaultOnError(z.string().nullish(), () => undefined),
  text: z.string(),
  uri: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zBlobResourceContents = z.object({
  blob: z.string(),
  mimeType: defaultOnError(z.string().nullish(), () => undefined),
  uri: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zEmbeddedResourceResource = z.union([zTextResourceContents, zBlobResourceContents]);

export const zEmbeddedResource = z.object({
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  resource: zEmbeddedResourceResource,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zContentBlock = z.union([
  zTextContent.and(z.object({ type: z.literal("text") })),
  zImageContent.and(z.object({ type: z.literal("image") })),
  zAudioContent.and(z.object({ type: z.literal("audio") })),
  zResourceLink.and(z.object({ type: z.literal("resource_link") })),
  zEmbeddedResource.and(z.object({ type: z.literal("resource") })),
]);

export const zMessageId = z.string();

export const zContentChunk = z.object({
  content: zContentBlock,
  messageId: defaultOnError(zMessageId.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallId = z.string();

export const zToolKind = z.enum(["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"]);

export const zToolCallStatus = z.enum(["pending", "in_progress", "completed", "failed"]);

export const zContent = z.object({
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zDiff = z.object({
  path: z.string(),
  oldText: defaultOnError(z.string().nullish(), () => undefined),
  newText: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalId = z.string();

export const zTerminal = z.object({
  terminalId: zTerminalId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionId = z.string();

export const zSessionReference = z.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallContent = z.union([
  zContent.and(z.object({ type: z.literal("content") })),
  zDiff.and(z.object({ type: z.literal("diff") })),
  zTerminal.and(z.object({ type: z.literal("terminal") })),
  zSessionReference.and(z.object({ type: z.literal("session") })),
]);

export const zToolCallLocation = z.object({
  path: z.string(),
  line: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCall = z.object({
  toolCallId: zToolCallId,
  title: z.string(),
  name: defaultOnError(z.string().nullish(), () => undefined),
  kind: defaultOnError(zToolKind.optional(), () => undefined),
  status: defaultOnError(zToolCallStatus.optional(), () => undefined),
  content: defaultOnError(vecSkipError(zToolCallContent).optional(), () => []),
  locations: defaultOnError(vecSkipError(zToolCallLocation).optional(), () => []),
  rawInput: defaultOnError(z.unknown().optional(), () => undefined),
  rawOutput: defaultOnError(z.unknown().optional(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallUpdate = z.object({
  toolCallId: zToolCallId,
  kind: defaultOnError(zToolKind.nullish(), () => undefined),
  status: defaultOnError(zToolCallStatus.nullish(), () => undefined),
  title: defaultOnError(z.string().nullish(), () => undefined),
  name: defaultOnError(z.string().nullish(), () => undefined),
  content: defaultOnError(vecSkipError(zToolCallContent).nullish(), () => undefined),
  locations: defaultOnError(vecSkipError(zToolCallLocation).nullish(), () => undefined),
  rawInput: defaultOnError(z.unknown().optional(), () => undefined),
  rawOutput: defaultOnError(z.unknown().optional(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanEntryPriority = z.enum(["high", "medium", "low"]);

export const zPlanEntryStatus = z.enum(["pending", "in_progress", "completed"]);

export const zPlanEntry = z.object({
  content: z.string(),
  priority: zPlanEntryPriority,
  status: zPlanEntryStatus,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlan = z.object({
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanId = z.string();

export const zPlanItems = z.object({
  planId: zPlanId,
  entries: requiredDefaultOnError(vecSkipError(zPlanEntry), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanMarkdown = z.object({
  planId: zPlanId,
  content: z.string(),
  path: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanUpdateContent = z.union([
  zPlanItems.and(z.object({ type: z.literal("items") })),
  zPlanMarkdown.and(z.object({ type: z.literal("markdown") })),
]);

export const zPlanUpdate = z.object({
  plan: zPlanUpdateContent,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanRemoved = z.object({
  planId: zPlanId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zUnstructuredCommandInput = z.object({
  hint: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAvailableCommandInput = z.union([zUnstructuredCommandInput]);

export const zAvailableCommand = z.object({
  name: z.string(),
  description: z.string(),
  input: defaultOnError(zAvailableCommandInput.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAvailableCommandsUpdate = z.object({
  availableCommands: requiredDefaultOnError(vecSkipError(zAvailableCommand), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionModeId = z.string();

export const zCurrentModeUpdate = z.object({
  currentModeId: zSessionModeId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionConfigId = z.string();

export const zSessionConfigOptionCategory = z.string();

export const zSessionConfigValueId = z.string();

export const zSessionConfigSelectOption = z.object({
  value: zSessionConfigValueId,
  name: z.string(),
  description: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionConfigGroupId = z.string();

export const zSessionConfigSelectGroup = z.object({
  group: zSessionConfigGroupId,
  name: z.string(),
  options: requiredDefaultOnError(vecSkipError(zSessionConfigSelectOption), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionConfigSelectOptions = z.union([z.array(zSessionConfigSelectOption), z.array(zSessionConfigSelectGroup)]);

export const zSessionConfigSelect = z.object({
  currentValue: zSessionConfigValueId,
  options: zSessionConfigSelectOptions,
});

export const zSessionConfigBoolean = z.object({
  currentValue: z.boolean(),
});

export const zSessionConfigOption = z.intersection(z.union([
  zSessionConfigSelect.and(z.object({ type: z.literal("select") })),
  zSessionConfigBoolean.and(z.object({ type: z.literal("boolean") })),
]), z.object({
  id: zSessionConfigId,
  name: z.string(),
  description: defaultOnError(z.string().nullish(), () => undefined),
  category: defaultOnError(zSessionConfigOptionCategory.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
}));

export const zConfigOptionUpdate = z.object({
  configOptions: requiredDefaultOnError(vecSkipError(zSessionConfigOption), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionInfoUpdate = z.object({
  title: defaultOnError(z.string().nullish(), () => undefined),
  updatedAt: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCost = z.object({
  amount: z.number(),
  currency: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zUsage = z.object({
  totalTokens: wideInt().gte(0),
  inputTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  outputTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  thoughtTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  cachedReadTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  cachedWriteTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zModelUsage = z.object({
  model: z.string(),
  usage: zUsage,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCumulativeUsage = z.object({
  totalTokens: wideInt().gte(0),
  inputTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  outputTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  thoughtTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  cachedReadTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  cachedWriteTokens: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
  models: defaultOnError(z.array(zModelUsage).nullish(), () => undefined),
});

export const zUsageUpdate = z.object({
  used: wideInt().gte(0),
  size: wideInt().gte(0),
  cost: defaultOnError(zCost.nullish(), () => undefined),
  cumulativeUsage: defaultOnError(zCumulativeUsage.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zNoticeSeverity = z.string();

export const zNotice = z.object({
  severity: zNoticeSeverity,
  title: z.string().min(1),
  description: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCompactionId = z.string();

export const zCompactionStatus = z.string();

export const zCompactionUpdate = z.object({
  compactionId: zCompactionId,
  status: zCompactionStatus,
  summary: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  error: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCompactionSummaryChunk = z.object({
  compactionId: zCompactionId,
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPromptSuggestion = z.object({
  prompt: z.array(zContentBlock).min(1),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPromptSuggestionsUpdate = z.object({
  suggestions: vecSkipError(zPromptSuggestion),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorId = z.string();

export const zCursorForkCapabilities = z.object({
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorCapabilities = z.object({
  fork: defaultOnError(zCursorForkCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorAnchorPosition = z.string();

export const zCursorMessageAnchor = z.object({
  messageId: zMessageId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorToolCallAnchor = z.object({
  toolCallId: zToolCallId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorCompactionAnchor = z.object({
  compactionId: zCompactionId,
  position: zCursorAnchorPosition,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorAnchor = preserveCustomPayload(z.union([
  zCursorMessageAnchor.and(z.object({ type: z.literal("user_message") })),
  zCursorMessageAnchor.and(z.object({ type: z.literal("agent_message") })),
  zCursorMessageAnchor.and(z.object({ type: z.literal("agent_thought") })),
  zCursorMessageAnchor.and(z.object({ type: z.literal("session_message") })),
  zCursorToolCallAnchor.and(z.object({ type: z.literal("tool_call") })),
  zCursorCompactionAnchor.and(z.object({ type: z.literal("compaction") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["user_message", "agent_message", "agent_thought", "session_message", "tool_call", "compaction"]),
]), "type", ["user_message", "agent_message", "agent_thought", "session_message", "tool_call", "compaction"]);

export const zCursorUpdate = z.object({
  cursorId: zCursorId,
  capabilities: defaultOnError(zCursorCapabilities.nullish(), () => undefined),
  anchor: zCursorAnchor.nullish().optional(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTokenUsage = z.object({
  usage: zUsage,
  model: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionMessage = z.object({
  messageId: zMessageId,
  senderSessionId: defaultOnError(zSessionId.nullish(), () => undefined),
  recipientSessionId: defaultOnError(zSessionId.nullish(), () => undefined),
  senderMessageId: defaultOnError(zMessageId.nullish(), () => undefined),
  recipientMessageId: defaultOnError(zMessageId.nullish(), () => undefined),
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionMessageChunk = z.object({
  messageId: zMessageId,
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

/** Mirrors the SDK's zSessionUpdate, plus the draft subagent_update member and
 *  the unknown-discriminator catch-all (see header). */
export const sessionUpdateMirror = z.union([
  zContentChunk.and(z.object({ sessionUpdate: z.literal("user_message_chunk") })),
  zContentChunk.and(z.object({ sessionUpdate: z.literal("agent_message_chunk") })),
  zContentChunk.and(z.object({ sessionUpdate: z.literal("agent_thought_chunk") })),
  zToolCall.and(z.object({ sessionUpdate: z.literal("tool_call") })),
  zToolCallUpdate.and(z.object({ sessionUpdate: z.literal("tool_call_update") })),
  zPlan.and(z.object({ sessionUpdate: z.literal("plan") })),
  zPlanUpdate.and(z.object({ sessionUpdate: z.literal("plan_update") })),
  zPlanRemoved.and(z.object({ sessionUpdate: z.literal("plan_removed") })),
  zAvailableCommandsUpdate.and(z.object({ sessionUpdate: z.literal("available_commands_update") })),
  zCurrentModeUpdate.and(z.object({ sessionUpdate: z.literal("current_mode_update") })),
  zConfigOptionUpdate.and(z.object({ sessionUpdate: z.literal("config_option_update") })),
  zSessionInfoUpdate.and(z.object({ sessionUpdate: z.literal("session_info_update") })),
  zUsageUpdate.and(z.object({ sessionUpdate: z.literal("usage_update") })),
  zNotice.and(z.object({ sessionUpdate: z.literal("notice") })),
  zCompactionUpdate.and(z.object({ sessionUpdate: z.literal("compaction_update") })),
  zCompactionSummaryChunk.and(z.object({ sessionUpdate: z.literal("compaction_summary_chunk") })),
  zPromptSuggestionsUpdate.and(z.object({ sessionUpdate: z.literal("prompt_suggestions_update") })),
  zCursorUpdate.and(z.object({ sessionUpdate: z.literal("cursor_update") })),
  zTokenUsage.and(z.object({ sessionUpdate: z.literal("token_usage") })),
  subagentUpdateSchema,
  zSessionMessage.and(z.object({ sessionUpdate: z.literal("session_message") })),
  zSessionMessageChunk.and(z.object({ sessionUpdate: z.literal("session_message_chunk") })),
  preserveCustomPayload(excludeKnownTags(z.looseObject({ sessionUpdate: z.string() }), "sessionUpdate", ["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan", "plan_update", "plan_removed", "available_commands_update", "current_mode_update", "config_option_update", "session_info_update", "usage_update", "notice", "compaction_update", "compaction_summary_chunk", "prompt_suggestions_update", "cursor_update", "token_usage", "subagent_update", "session_message", "session_message_chunk"]), "sessionUpdate", ["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan", "plan_update", "plan_removed", "available_commands_update", "current_mode_update", "config_option_update", "session_info_update", "usage_update", "notice", "compaction_update", "compaction_summary_chunk", "prompt_suggestions_update", "cursor_update", "token_usage", "subagent_update", "session_message", "session_message_chunk"]),
]);
