// F40: grouped select value descriptions survive v1 projection, reach the
// shared picker model and are displayed on the option row.

import assert from "node:assert/strict";
import { join } from "node:path";
import { captureSessionOptions, parseConfigOptions } from "../src/domain/acpProjection.js";
import { buildOptionsPanel } from "../src/presentation/sessionOptions.js";
import { loadWebviewModule, minimalContext, type Element } from "./support/fakeDom.js";

const GROUPED_OPTION = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select" as const,
  currentValue: "a",
  options: [
    {
      group: "fast",
      name: "Fast",
      options: [
        { value: "a", name: "Small", description: "Fast for everyday tasks" },
        { value: "b", name: "Medium" },
      ],
    },
    { value: "c", name: "Flat", description: "Ungrouped description" },
  ],
};

describe("option value descriptions (F40)", () => {
  it("keeps grouped value descriptions in the v1 projection like ungrouped ones", () => {
    const options = parseConfigOptions([GROUPED_OPTION]);
    assert.ok(options);
    assert.deepEqual(options[0]!.values, [
      { value: "a", label: "Small", description: "Fast for everyday tasks", group: "Fast" },
      { value: "b", label: "Medium", group: "Fast" },
      { value: "c", label: "Flat", description: "Ungrouped description" },
    ]);
  });

  it("carries descriptions through buildOptionsPanel to the picker values", () => {
    const panel = buildOptionsPanel(captureSessionOptions({ configOptions: [GROUPED_OPTION] }));
    assert.deepEqual(panel.blocks[0]!.pickers[0]!.values, [
      { value: "a", label: "Small", description: "Fast for everyday tasks", group: "Fast" },
      { value: "b", label: "Medium", group: "Fast" },
      { value: "c", label: "Flat", description: "Ungrouped description" },
    ]);
  });

  it("renders the value description on its option row", () => {
    const env = minimalContext();
    const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "optionPicker.js"));
    const create = mod.createOptionPicker as (o: unknown) => { root: Element };
    const { root } = create({
      picker: {
        id: "model",
        name: "Model",
        currentValue: "a",
        currentLabel: "Small",
        values: [
          { value: "a", label: "Small", description: "Fast for everyday tasks", group: "Fast" },
          { value: "b", label: "Medium", group: "Fast" },
        ],
      },
      pendingValue: undefined,
      intents: { select: () => undefined },
      variant: "inline",
      emptyLabel: "No models match",
    });
    env.root.appendChild(root);
    const row = root.querySelectorAll(".model-picker-option")
      .find((option) => option.querySelector(".model-picker-option-label")?.textContent === "Small");
    assert.ok(row, "Small option row");
    const description = row!.querySelector(".model-picker-option-description");
    assert.ok(description, "the option row must render the value description");
    assert.equal(description!.textContent, "Fast for everyday tasks");
    const plain = root.querySelectorAll(".model-picker-option")
      .find((option) => option.querySelector(".model-picker-option-label")?.textContent === "Medium");
    assert.equal(plain?.querySelector(".model-picker-option-description"), undefined);
  });
});
