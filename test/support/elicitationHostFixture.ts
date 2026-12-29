// Shared host-panel fixture for elicitation re-validation and URL-open e2e tests.
import type { CreateElicitationResponse, PromptResponse } from "@agentclientprotocol/sdk/unstable";
import type { MockAgent } from "../mocks/agent.js";
import { loadHostPanel, type HostHarness } from "./panelHostHarness.js";

export function elicitationHostFixture(opts: {
  answers: CreateElicitationResponse[];
  elicit: (mock: MockAgent) => Promise<CreateElicitationResponse> | Promise<CreateElicitationResponse[]>;
  openExternal?: (url: string) => Promise<boolean | void>;
}): HostHarness {
  return loadHostPanel(
    (getMock) => ({
      prompt: () =>
        new Promise<PromptResponse>((resolve) => {
          Promise.resolve(opts.elicit(getMock()))
            .then((result) => {
              if (Array.isArray(result)) opts.answers.push(...result);
              else opts.answers.push(result);
              resolve({ stopReason: "end_turn" });
            })
            .catch(() => resolve({ stopReason: "end_turn" }));
        }),
    }),
    undefined,
    opts.openExternal === undefined ? undefined : { openExternal: opts.openExternal },
  );
}
