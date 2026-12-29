// What a user sees around a message sent into a running turn. The same checks
// hold for the page of the web app and for the chat view of VS Code.
import { expect, type Frame, type Page } from "@playwright/test";

type Ui = Page | Frame;
const thought = (ui: Ui) => ui.locator(".row.thought");
const timeline = (ui: Ui) => ui.locator("[data-role='timeline']").first();
const composer = (ui: Ui) => ui.locator("textarea[data-role='composer-input']");
const queueRow = (ui: Ui, text: string) => ui.locator("[data-role='queue-preview'] .queue-item", { hasText: text });
const userRow = (ui: Ui, text: string) => ui.locator("[data-role='row-user']", { hasText: text });

const lines = async (ui: Ui): Promise<number> => ((await thought(ui).locator(".thought-body").textContent()) ?? "").split("thinking line").length - 1;
const fromEnd = (ui: Ui): Promise<number> => timeline(ui).evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);

/** The reasoning is open, new text arrives, and the view follows it. */
async function expectFollowing(ui: Ui): Promise<void> {
  const before = { lines: await lines(ui), top: await timeline(ui).evaluate(el => el.scrollTop) };
  await expect.poll(() => lines(ui)).toBeGreaterThan(before.lines + 3);
  await expect(thought(ui)).toHaveCount(1);
  await expect(thought(ui).locator(".thought-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(thought(ui).locator(".thought-body")).toBeVisible();
  await expect.poll(() => fromEnd(ui)).toBeLessThan(60);
  expect(await timeline(ui).evaluate(el => el.scrollTop)).toBeGreaterThan(before.top);
}

export async function checkSteering(ui: Ui, shot: (name: string) => Promise<unknown> = async () => {}): Promise<void> {
  await composer(ui).fill("begin");
  await composer(ui).press("Enter");
  await expect.poll(() => lines(ui), { timeout: 20_000 }).toBeGreaterThan(40);
  await expectFollowing(ui);

  // Sent during the turn: the agent has not taken it yet.
  await composer(ui).fill("steer me");
  await ui.locator("[data-role='composer-send-now']").click();
  await expect(queueRow(ui, "steer me")).toContainText("Sent, waiting for the agent");
  await expectFollowing(ui);
  await shot("held");

  // Taken: it says so, and the reasoning goes on.
  await expect(userRow(ui, "steer me")).toContainText("Added to the running turn");
  await expect(userRow(ui, "begin")).not.toContainText("running turn");
  await expectFollowing(ui);
  await shot("inserted");

  // Queued first, then sent now past the one before it.
  for (const text of ["stays queued", "now please"]) {
    await composer(ui).fill(text);
    await composer(ui).press("Enter");
    await expect(queueRow(ui, text)).toHaveCount(1);
  }
  await shot("queued");
  await queueRow(ui, "now please").getByRole("button", { name: /^Send now/ }).click();
  await expect(queueRow(ui, "now please")).toContainText("Sent, waiting for the agent");
  await expect(userRow(ui, "now please")).toContainText("Added to the running turn");
  await expect(queueRow(ui, "stays queued")).toHaveCount(1);
  await expectFollowing(ui);

  // A reader further up keeps the place through a send and its insertion.
  await timeline(ui).hover();
  await timeline(ui).evaluate(el => { el.scrollTop = Math.floor(el.scrollHeight / 3); });
  const place = await timeline(ui).evaluate(el => el.scrollTop);
  await composer(ui).fill("while reading");
  await ui.locator("[data-role='composer-send-now']").click();
  await expect(userRow(ui, "while reading")).toHaveCount(1);
  await expect(thought(ui).locator(".thought-toggle")).toHaveAttribute("aria-expanded", "true");
  expect(Math.abs(await timeline(ui).evaluate(el => el.scrollTop) - place)).toBeLessThan(5);
}
