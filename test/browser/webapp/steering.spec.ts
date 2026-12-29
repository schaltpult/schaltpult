// A message sent into a running turn, on a real page with a real server: the
// reasoning stays open and scrolls, and the message is never out of sight.
import { join } from "node:path";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { test } from "./support/serverHarness";
import { checkSteering } from "./support/steeringChecks";
import { STANDARD } from "./support/timeouts";

// File-level Playwright timeout budget; per-test outliers keep a named override.
test.describe.configure({ timeout: STANDARD });

test("a message sent into a running turn stays in sight and does not fold the reasoning", async ({ page }) => {
  const ctx = await agentServer({
    configPrefix: "acp-steering-config-", projectPrefix: "acp-steering-project-", cleanup: true,
    agents: [{ key: "steering", displayName: "Steering Agent", protocol: "v2", args: ["--no-warnings", join(process.cwd(), "test/browser/webapp/support/steeringAgent.ts")] }],
  });
  try {
    await openChat(page, ctx.server.url, ctx.project, "steering");
    const shots = process.env.STEER_SHOTS;
    await checkSteering(page, async name => { if (shots) await page.screenshot({ path: join(shots, `web-${name}.png`) }); });
  } finally {
    await ctx.dispose();
  }
});
