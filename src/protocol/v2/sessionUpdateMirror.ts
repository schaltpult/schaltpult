// GENERATED FILE — DO NOT EDIT.
// Regenerate with: node scripts/generateSessionUpdateMirror.mjs --version 2
// Source: @agentclientprotocol/sdk@2.16.1 schema/v2/schema.unstable.json ($defs.SessionUpdate + 126 reachable definitions)
// SDK integrity: sha512-3+rJtBJ5DIKW6pqMV1Ny1rLi3SNlnOrvOZleS5TzFHpj/kvzqhrqIjW6duuroxxy0Wluiykw6uOM487Qda78QA==  (must equal TESTED_SDK_INTEGRITY in test/sdkPin.ts)
// The v2 schema declares its own custom-`sessionUpdate` catch-all variant;
// the mirror keeps it (excludeKnownTags + preserveCustomPayload), so unknown
// variants keep their raw payload and malformed known ones still reject.

import * as z from "zod/v4";
import { defaultOnError, requiredDefaultOnError, excludeKnownTags, preserveCustomPayload, defaultOnErrorOptionalStringTag, vecSkipError, wideInt } from "../mirrorPrelude.js";

export const zMessageId = z.string();

export const zRole = z.string();

export const zAnnotations = z.object({
  audience: defaultOnError(vecSkipError(zRole).nullish(), () => undefined),
  lastModified: defaultOnError(z.string().nullish(), () => undefined),
  priority: defaultOnError(z.number().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTextContent = z.object({
  text: z.string(),
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zMediaType = z.string();

export const zImageContent = z.object({
  data: z.string(),
  mimeType: zMediaType,
  uri: defaultOnError(z.string().nullish(), () => undefined),
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAudioContent = z.object({
  data: z.string(),
  mimeType: zMediaType,
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zIconTheme = z.string();

export const zIcon = z.object({
  src: z.string(),
  mimeType: defaultOnError(zMediaType.nullish(), () => undefined),
  sizes: defaultOnError(vecSkipError(z.string()).nullish(), () => undefined),
  theme: defaultOnError(zIconTheme.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zResourceLink = z.object({
  name: z.string(),
  uri: z.string(),
  title: defaultOnError(z.string().nullish(), () => undefined),
  description: defaultOnError(z.string().nullish(), () => undefined),
  icons: defaultOnError(vecSkipError(zIcon).nullish(), () => undefined),
  mimeType: defaultOnError(zMediaType.nullish(), () => undefined),
  size: defaultOnError(wideInt().gte(0).nullish(), () => undefined),
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTextResourceContents = z.object({
  text: z.string(),
  uri: z.string(),
  mimeType: defaultOnError(zMediaType.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zBlobResourceContents = z.object({
  blob: z.string(),
  uri: z.string(),
  mimeType: defaultOnError(zMediaType.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zEmbeddedResourceResource = z.union([zTextResourceContents, zBlobResourceContents]);

export const zEmbeddedResource = z.object({
  resource: zEmbeddedResourceResource,
  annotations: defaultOnError(zAnnotations.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSkillReference = z.object({
  name: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zContentBlock = preserveCustomPayload(z.union([
  zTextContent.and(z.object({ type: z.literal("text") })),
  zImageContent.and(z.object({ type: z.literal("image") })),
  zAudioContent.and(z.object({ type: z.literal("audio") })),
  zResourceLink.and(z.object({ type: z.literal("resource_link") })),
  zEmbeddedResource.and(z.object({ type: z.literal("resource") })),
  zSkillReference.and(z.object({ type: z.literal("skill") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["text", "image", "audio", "resource_link", "resource", "skill"]),
]), "type", ["text", "image", "audio", "resource_link", "resource", "skill"]);

export const zContentChunk = z.object({
  messageId: zMessageId,
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zUserMessage = z.object({
  messageId: zMessageId,
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAgentMessage = z.object({
  messageId: zMessageId,
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAgentThought = z.object({
  messageId: zMessageId,
  content: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalId = z.string();

export const zBackgroundTerminal = z.object({
  terminalId: zTerminalId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallId = z.string();

export const zBackgroundToolCall = z.object({
  toolCallId: zToolCallId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionId = z.string();

export const zBackgroundSubagent = z.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zBackgroundWork = preserveCustomPayload(z.union([
  zBackgroundTerminal.and(z.object({ type: z.literal("terminal") })),
  zBackgroundToolCall.and(z.object({ type: z.literal("tool_call") })),
  zBackgroundSubagent.and(z.object({ type: z.literal("subagent") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["terminal", "tool_call", "subagent"]),
]), "type", ["terminal", "tool_call", "subagent"]);

export const zRunningStateUpdate = z.object({
  background: defaultOnError(z.array(zBackgroundWork).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zErrorCode = wideInt();

export const zProtocolVersion = wideInt().gte(0).lte(65535);

export const zUnsupportedProtocolVersionErrorData = z.object({
  requested: zProtocolVersion,
  supported: z.array(zProtocolVersion),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionNotFoundErrorData = z.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zQuotaPoolId = z.string();

export const zQuotaMeterId = z.string();

export const zQuotaExceededErrorData = z.object({
  poolId: defaultOnError(zQuotaPoolId.nullish(), () => undefined),
  meterId: defaultOnError(zQuotaMeterId.nullish(), () => undefined),
  resetsAt: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zErrorData = z.union([zUnsupportedProtocolVersionErrorData, zSessionNotFoundErrorData, zQuotaExceededErrorData, z.unknown()]);

export const zError = z.object({
  code: zErrorCode,
  message: z.string(),
  data: defaultOnError(zErrorData.nullish(), () => undefined),
});

export const zErrorStopReason = z.object({
  error: defaultOnError(zError.nullish(), () => undefined),
});

export const zIdleStateUpdate = defaultOnErrorOptionalStringTag(preserveCustomPayload(z.intersection(z.union([
  z.object({ stopReason: z.literal("end_turn") }),
  z.object({ stopReason: z.literal("max_tokens") }),
  z.object({ stopReason: z.literal("max_turn_requests") }),
  z.object({ stopReason: z.literal("refusal") }),
  z.object({ stopReason: z.literal("cancelled") }),
  zErrorStopReason.and(z.object({ stopReason: z.literal("error") })),
  excludeKnownTags(z.object({ stopReason: z.string() }), "stopReason", ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"]),
  z.object({ stopReason: z.null().optional() }),
]), z.object({
  background: defaultOnError(z.array(zBackgroundWork).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
  stopReason: defaultOnError(z.string().nullish(), () => undefined),
})), "stopReason", ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"]), "stopReason");

export const zRequiresActionStateUpdate = z.object({
  background: defaultOnError(z.array(zBackgroundWork).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zUnknownStateUpdate = z.object({
  background: defaultOnError(z.array(zBackgroundWork).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zStateUpdate = preserveCustomPayload(z.union([
  zRunningStateUpdate.and(z.object({ state: z.literal("running") })),
  zIdleStateUpdate.and(z.object({ state: z.literal("idle") })),
  zRequiresActionStateUpdate.and(z.object({ state: z.literal("requires_action") })),
  zUnknownStateUpdate.and(z.object({ state: z.literal("unknown") })),
  excludeKnownTags(z.object({ state: z.string() }), "state", ["running", "idle", "requires_action", "unknown"]),
]), "state", ["running", "idle", "requires_action", "unknown"]);

export const zContent = z.object({
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zDiffFileType = z.string();

export const zAbsolutePath = z.string();

export const zDiffPathChange = z.object({
  path: zAbsolutePath,
});

export const zDiffPathPairChange = z.object({
  oldPath: zAbsolutePath,
  path: zAbsolutePath,
});

export const zDiffChange = preserveCustomPayload(z.intersection(z.union([
  zDiffPathChange.and(z.object({ operation: z.literal("add") })),
  zDiffPathChange.and(z.object({ operation: z.literal("delete") })),
  zDiffPathChange.and(z.object({ operation: z.literal("modify") })),
  zDiffPathPairChange.and(z.object({ operation: z.literal("move") })),
  zDiffPathPairChange.and(z.object({ operation: z.literal("copy") })),
  excludeKnownTags(z.object({ operation: z.string() }), "operation", ["add", "delete", "modify", "move", "copy"]),
]), z.object({
  fileType: defaultOnError(zDiffFileType.nullish(), () => undefined),
  mimeType: defaultOnError(zMediaType.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
})), "operation", ["add", "delete", "modify", "move", "copy"]);

export const zDiffPatchFormat = z.string();

export const zDiffPatch = z.object({
  format: zDiffPatchFormat,
  text: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zDiff = z.object({
  changes: vecSkipError(zDiffChange),
  patch: defaultOnError(zDiffPatch.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminal = z.object({
  terminalId: zTerminalId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionReference = z.object({
  sessionId: zSessionId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallContent = preserveCustomPayload(z.union([
  zContent.and(z.object({ type: z.literal("content") })),
  zDiff.and(z.object({ type: z.literal("diff") })),
  zTerminal.and(z.object({ type: z.literal("terminal") })),
  zSessionReference.and(z.object({ type: z.literal("session") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["content", "diff", "terminal", "session"]),
]), "type", ["content", "diff", "terminal", "session"]);

export const zToolCallContentChunk = z.object({
  toolCallId: zToolCallId,
  content: zToolCallContent,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolKind = z.string();

export const zToolCallStatus = z.string();

export const zToolCallLocation = z.object({
  path: zAbsolutePath,
  line: defaultOnError(wideInt().gte(1).nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallCancelCapabilities = z.object({
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallCapabilities = z.object({
  cancel: defaultOnError(zToolCallCancelCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zToolCallUpdate = z.object({
  toolCallId: zToolCallId,
  name: defaultOnError(z.string().nullish(), () => undefined),
  title: defaultOnError(z.string().nullish(), () => undefined),
  kind: defaultOnError(zToolKind.nullish(), () => undefined),
  status: defaultOnError(zToolCallStatus.nullish(), () => undefined),
  content: defaultOnError(vecSkipError(zToolCallContent).nullish(), () => undefined),
  locations: defaultOnError(vecSkipError(zToolCallLocation).nullish(), () => undefined),
  rawInput: defaultOnError(z.unknown().optional(), () => undefined),
  rawOutput: defaultOnError(z.unknown().optional(), () => undefined),
  capabilities: defaultOnError(zToolCallCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalOutput = z.object({
  data: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalExitStatus = z.object({
  exitCode: defaultOnError(wideInt().nullish(), () => undefined),
  signal: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalSize = z.object({
  cols: wideInt().gte(1).lte(65535),
  rows: wideInt().gte(1).lte(65535),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalCancelCapabilities = z.object({
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalCapabilities = z.object({
  cancel: defaultOnError(zTerminalCancelCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalUpdate = z.object({
  terminalId: zTerminalId,
  command: defaultOnError(z.string().nullish(), () => undefined),
  cwd: defaultOnError(zAbsolutePath.nullish(), () => undefined),
  output: defaultOnError(zTerminalOutput.nullish(), () => undefined),
  exitStatus: defaultOnError(zTerminalExitStatus.nullish(), () => undefined),
  size: defaultOnError(zTerminalSize.nullish(), () => undefined),
  capabilities: defaultOnError(zTerminalCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTerminalOutputChunk = z.object({
  terminalId: zTerminalId,
  data: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanId = z.string();

export const zPlanEntryPriority = z.string();

export const zPlanEntryStatus = z.string();

export const zPlanEntry = z.object({
  content: z.string(),
  priority: zPlanEntryPriority,
  status: zPlanEntryStatus,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanItems = z.object({
  planId: zPlanId,
  entries: vecSkipError(zPlanEntry),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanMarkdown = z.object({
  planId: zPlanId,
  content: z.string(),
  path: defaultOnError(zAbsolutePath.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanUpdateContent = preserveCustomPayload(z.union([
  zPlanItems.and(z.object({ type: z.literal("items") })),
  zPlanMarkdown.and(z.object({ type: z.literal("markdown") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["items", "markdown"]),
]), "type", ["items", "markdown"]);

export const zPlanUpdate = z.object({
  plan: zPlanUpdateContent,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zPlanRemoved = z.object({
  planId: zPlanId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTextCommandInput = z.object({
  hint: z.string(),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAvailableCommandInput = preserveCustomPayload(z.union([
  zTextCommandInput.and(z.object({ type: z.literal("text") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["text"]),
]), "type", ["text"]);

export const zCommand = z.object({
  name: z.string(),
  description: z.string(),
  input: defaultOnError(zAvailableCommandInput.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSkill = z.object({
  name: z.string(),
  description: z.string(),
  path: defaultOnError(zAbsolutePath.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zAvailableCommand = preserveCustomPayload(z.union([
  zCommand.and(z.object({ type: z.literal("command") })),
  zSkill.and(z.object({ type: z.literal("skill") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["command", "skill"]),
]), "type", ["command", "skill"]);

export const zAvailableCommandsUpdate = z.object({
  availableCommands: vecSkipError(zAvailableCommand),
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
  groupId: zSessionConfigGroupId,
  name: z.string(),
  options: requiredDefaultOnError(vecSkipError(zSessionConfigSelectOption), () => []),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionConfigSelectOptions = z.union([z.array(zSessionConfigSelectOption).min(1), z.array(zSessionConfigSelectGroup).min(1)]);

export const zSessionConfigSelect = z.object({
  currentValue: zSessionConfigValueId,
  options: zSessionConfigSelectOptions,
});

export const zSessionConfigBoolean = z.object({
  currentValue: z.boolean(),
});

export const zSessionConfigOption = preserveCustomPayload(z.intersection(z.union([
  zSessionConfigSelect.and(z.object({ type: z.literal("select") })),
  zSessionConfigBoolean.and(z.object({ type: z.literal("boolean") })),
  excludeKnownTags(z.object({ type: z.string() }), "type", ["select", "boolean"]),
]), z.object({
  configId: zSessionConfigId,
  name: z.string(),
  description: defaultOnError(z.string().nullish(), () => undefined),
  category: defaultOnError(zSessionConfigOptionCategory.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
})), "type", ["select", "boolean"]);

export const zConfigOptionUpdate = z.object({
  configOptions: vecSkipError(zSessionConfigOption),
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
  used: wideInt().gte(0).nullish().optional(),
  size: wideInt().gte(0).nullish().optional(),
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
  status: defaultOnError(zCompactionStatus.nullish(), () => undefined),
  summary: defaultOnError(vecSkipError(zContentBlock).nullish(), () => undefined),
  error: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCompactionSummaryChunk = z.object({
  compactionId: zCompactionId,
  content: zContentBlock,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zReplayComplete = z.object({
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

export const zCursorRewindCapabilities = z.object({
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zCursorCapabilities = z.object({
  fork: defaultOnError(zCursorForkCapabilities.nullish(), () => undefined),
  rewind: defaultOnError(zCursorRewindCapabilities.nullish(), () => undefined),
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

export const zSessionRewound = z.object({
  cursorId: zCursorId,
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zTokenUsage = z.object({
  usage: zUsage,
  model: defaultOnError(z.string().nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSessionCancelCapabilities = z.object({
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSubagentSessionCapabilities = z.object({
  cancel: defaultOnError(zSessionCancelCapabilities.nullish(), () => undefined),
  _meta: defaultOnError(z.record(z.string(), z.unknown()).nullish(), () => undefined),
});

export const zSubagentUpdate = z.object({
  sessionId: zSessionId,
  title: defaultOnError(z.string().nullish(), () => undefined),
  description: defaultOnError(z.string().nullish(), () => undefined),
  capabilities: defaultOnError(zSubagentSessionCapabilities.nullish(), () => undefined),
  state: defaultOnError(zStateUpdate.nullish(), () => undefined),
  cwd: zAbsolutePath.nullish().optional(),
  additionalDirectories: z.array(zAbsolutePath).nullish().optional(),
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

/** Mirrors the SDK's zSessionUpdate, including the schema's own custom-variant
 *  catch-all (see header). */
export const sessionUpdateMirror = preserveCustomPayload(z.union([
  zContentChunk.and(z.object({ sessionUpdate: z.literal("user_message_chunk") })),
  zUserMessage.and(z.object({ sessionUpdate: z.literal("user_message") })),
  zContentChunk.and(z.object({ sessionUpdate: z.literal("agent_message_chunk") })),
  zAgentMessage.and(z.object({ sessionUpdate: z.literal("agent_message") })),
  zContentChunk.and(z.object({ sessionUpdate: z.literal("agent_thought_chunk") })),
  zAgentThought.and(z.object({ sessionUpdate: z.literal("agent_thought") })),
  zStateUpdate.and(z.object({ sessionUpdate: z.literal("state_update") })),
  zToolCallContentChunk.and(z.object({ sessionUpdate: z.literal("tool_call_content_chunk") })),
  zToolCallUpdate.and(z.object({ sessionUpdate: z.literal("tool_call_update") })),
  zTerminalUpdate.and(z.object({ sessionUpdate: z.literal("terminal_update") })),
  zTerminalOutputChunk.and(z.object({ sessionUpdate: z.literal("terminal_output_chunk") })),
  zPlanUpdate.and(z.object({ sessionUpdate: z.literal("plan_update") })),
  zPlanRemoved.and(z.object({ sessionUpdate: z.literal("plan_removed") })),
  zAvailableCommandsUpdate.and(z.object({ sessionUpdate: z.literal("available_commands_update") })),
  zConfigOptionUpdate.and(z.object({ sessionUpdate: z.literal("config_option_update") })),
  zSessionInfoUpdate.and(z.object({ sessionUpdate: z.literal("session_info_update") })),
  zUsageUpdate.and(z.object({ sessionUpdate: z.literal("usage_update") })),
  zNotice.and(z.object({ sessionUpdate: z.literal("notice") })),
  zCompactionUpdate.and(z.object({ sessionUpdate: z.literal("compaction_update") })),
  zCompactionSummaryChunk.and(z.object({ sessionUpdate: z.literal("compaction_summary_chunk") })),
  zReplayComplete.and(z.object({ sessionUpdate: z.literal("replay_complete") })),
  zPromptSuggestionsUpdate.and(z.object({ sessionUpdate: z.literal("prompt_suggestions_update") })),
  zCursorUpdate.and(z.object({ sessionUpdate: z.literal("cursor_update") })),
  zSessionRewound.and(z.object({ sessionUpdate: z.literal("session_rewound") })),
  zTokenUsage.and(z.object({ sessionUpdate: z.literal("token_usage") })),
  zSubagentUpdate.and(z.object({ sessionUpdate: z.literal("subagent_update") })),
  zSessionMessage.and(z.object({ sessionUpdate: z.literal("session_message") })),
  zSessionMessageChunk.and(z.object({ sessionUpdate: z.literal("session_message_chunk") })),
  excludeKnownTags(z.object({ sessionUpdate: z.string() }), "sessionUpdate", ["user_message_chunk", "user_message", "agent_message_chunk", "agent_message", "agent_thought_chunk", "agent_thought", "state_update", "tool_call_content_chunk", "tool_call_update", "terminal_update", "terminal_output_chunk", "plan_update", "plan_removed", "available_commands_update", "config_option_update", "session_info_update", "usage_update", "notice", "compaction_update", "compaction_summary_chunk", "replay_complete", "prompt_suggestions_update", "cursor_update", "session_rewound", "token_usage", "subagent_update", "session_message", "session_message_chunk"]),
]), "sessionUpdate", ["user_message_chunk", "user_message", "agent_message_chunk", "agent_message", "agent_thought_chunk", "agent_thought", "state_update", "tool_call_content_chunk", "tool_call_update", "terminal_update", "terminal_output_chunk", "plan_update", "plan_removed", "available_commands_update", "config_option_update", "session_info_update", "usage_update", "notice", "compaction_update", "compaction_summary_chunk", "replay_complete", "prompt_suggestions_update", "cursor_update", "session_rewound", "token_usage", "subagent_update", "session_message", "session_message_chunk"]);
