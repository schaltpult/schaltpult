// Drives one chat through the in-process project runtimes (no HTTP, no real
// child): select a fresh project, grant consent, start a conversation, and
// submit a prompt. Shared by the request-reachability and elicitation suites.
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectRuntimes } from "../../src/server/projects.js";
import type { ActivationPorts } from "../../src/server/projectTypes.js";
import type { CatalogEntry } from "../../src/discovery/catalog.js";
import { settle } from "./serverWaits.js";

/** Select a fresh project under `tmpPrefix`, grant `entry`'s consent and start a conversation. */
export async function startChat(
  fx: { projects: ProjectRuntimes; ports: ActivationPorts },
  entry: CatalogEntry,
  tmpPrefix: string,
): Promise<{ projectId: string; chatId: string }> {
  const selection = await fx.projects.select(await realpath(await mkdtemp(join(tmpdir(), tmpPrefix))));
  if (!selection.ok) throw new Error(`selection failed: ${selection.reason}`);
  const runtime = fx.projects.get(selection.projectId)!;
  runtime.consent.grant(entry.name, entry.agentDefinition);
  const { application } = runtime.activate(fx.ports);
  const outcome = await application.service.startConversation(entry, { cwdDir: runtime.canonicalDir });
  if (outcome.status !== "started") throw new Error(`conversation failed: ${outcome.status}`);
  return { projectId: runtime.projectId, chatId: outcome.chatId };
}

/** Submit `text` as the native tab and let the host settle. */
export async function sendPrompt(
  fx: { projects: ProjectRuntimes; counts: { prompts: unknown[] } },
  projectId: string,
  chatId: string,
  text: string,
): Promise<void> {
  const app = fx.projects.get(projectId)!.application()!;
  const outcome = await app.service.acceptSubmission({ chatId, text, actionId: `a-${fx.counts.prompts.length + 1}-${text.length}`, draftRevision: 1, identity: { runtimeId: projectId, projectId, tabId: "t-native" } });
  if (outcome.status === "refused") throw new Error(`submission refused: ${outcome.reason}`);
  await settle(25);
}

