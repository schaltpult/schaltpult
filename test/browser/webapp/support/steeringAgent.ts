// An ACP v2 agent that thinks without a pause, under one message id, and takes a
// message sent during the turn only after STEER_INSERT_MS. Raw NDJSON, no SDK.
import { createInterface } from "node:readline";

const INSERT_MS = Number(process.env.STEER_INSERT_MS ?? 1500);
const write = (message: object): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };
const update = (sessionId: unknown, body: object): void => write({ method: "session/update", params: { sessionId, update: body } });
let messages = 0;
let thinking: NodeJS.Timeout | undefined;

createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line) as { id?: unknown; method?: string; params?: { sessionId?: unknown; prompt?: { text?: string }[] } };
  const answer = (result: object): void => { if (id !== undefined) write({ id, result }); };
  if (method === "initialize") return answer({ protocolVersion: 2, info: { name: "steering", version: "1" }, capabilities: { session: { prompt: {} } }, authMethods: [] });
  if (method === "session/new") return answer({ sessionId: "steering-1" });
  if (method === "session/cancel") {
    clearInterval(thinking);
    thinking = undefined;
    return update(params?.sessionId, { sessionUpdate: "state_update", state: "idle", stopReason: "cancelled" });
  }
  if (method !== "session/prompt") return answer({});
  const sessionId = params?.sessionId;
  const messageId = `user-${messages += 1}`;
  const insert = (): void => {
    answer({ messageId });
    update(sessionId, { sessionUpdate: "user_message", messageId, content: params?.prompt });
  };
  if (thinking !== undefined) { setTimeout(insert, INSERT_MS); return; }
  insert();
  update(sessionId, { sessionUpdate: "state_update", state: "running" });
  let count = 0;
  thinking = setInterval(() => update(sessionId, {
    sessionUpdate: "agent_thought_chunk", messageId: "thought-1", content: { type: "text", text: `thinking line ${count += 1}\n\n` },
  }), 50);
});
process.stdin.once("end", () => process.exit(0));
