// 06.2-23 (R02) Task 2: pure interaction DTO projection tests. The presenter
// accepts captured domain state and returns wire DTOs — it has NO permission
// or RPC authority and imports no host infrastructure.

import assert from "node:assert/strict";
import {
  projectCatalog,
  projectInteractionGates,
  projectPendingInteractions,
  projectSettledElicitations,
  projectToolItemGates,
} from "../src/wire/interactionPresenter.js";
import type { ToolItem } from "../src/timeline/types.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { renderMarkdown } from "../src/timeline/markdown.js";
import type { AnsweredElicitation, PendingInteraction } from "../src/wire/interactionTypes.js";

describe("06.2-23 R02 interactionPresenter — pending card projection", () => {
  it("projects permission cards verbatim (options/locations/raw input)", () => {
    const card: PendingInteraction = {
      kind: "permission",
      interactionId: "i1",
      title: "Run command",
      toolKind: "edit",
      rawInput: "{}",
      locations: [{ path: "/w/a.ts", line: 3 }],
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    } as unknown as PendingInteraction;
    const [out] = projectPendingInteractions([card]);
    assert.equal(out.kind, "permission");
    assert.equal(out.interactionId, "i1");
    assert.deepEqual(
      out.kind === "permission" ? out.options : [],
      card.kind === "permission" ? card.options : [],
    );
    assert.deepEqual(
      out.kind === "permission" ? out.locations : [],
      [{ path: "/w/a.ts", line: 3 }],
    );
  });

  it("projects form and url elicitation cards with only display data", () => {
    const form: PendingInteraction = {
      kind: "elicitation",
      interactionId: "e1",
      mode: "form",
      message: "hi",
      fields: [],
      required: ["a"],
    } as unknown as PendingInteraction;
    const url: PendingInteraction = {
      kind: "elicitation",
      interactionId: "e2",
      mode: "url",
      message: "open",
      url: "https://x.test/",
      urlHost: "x.test",
      urlOpenable: true,
      elicitationId: "el-1",
    } as unknown as PendingInteraction;
    const out = projectPendingInteractions([form, url]);
    assert.equal(out[0].kind, "elicitation");
    if (out[0].kind === "elicitation") {
      assert.deepEqual(out[0].required, ["a"]);
      assert.equal(out[0].url, undefined);
    }
    if (out[1].kind === "elicitation") {
      assert.equal(out[1].urlHost, "x.test");
      assert.equal(out[1].urlOpenable, true);
      assert.equal(out[1].elicitationId, "el-1");
    }
  });

  it("projects pending question bodies as host-rendered messageHtml", () => {
    const message = "# Title\n\nPick **one**";
    const card: PendingInteraction = {
      kind: "elicitation",
      interactionId: "e1",
      mode: "form",
      message,
      fields: [{ name: "note", label: "Note", control: "text", required: true }],
      required: ["note"],
    } as unknown as PendingInteraction;
    const [out] = projectPendingInteractions([card]);
    assert.equal(out.kind, "elicitation");
    if (out.kind !== "elicitation") return;
    assert.equal(out.messageHtml, renderMarkdown(message));
    assert.ok(out.messageHtml?.includes("<h1>Title</h1>"), `heading missing: ${out.messageHtml}`);
    assert.ok(out.messageHtml?.includes("<strong>one</strong>"), `strong missing: ${out.messageHtml}`);
    assert.equal(out.message, message);
  });

  it("leaves permission projections without messageHtml", () => {
    const card: PendingInteraction = {
      kind: "permission",
      interactionId: "i1",
      title: "Run command",
      toolKind: "edit",
      rawInput: "{}",
      locations: [],
      options: [],
    } as unknown as PendingInteraction;
    const [out] = projectPendingInteractions([card]);
    assert.equal(out.kind, "permission");
    assert.equal("messageHtml" in out, false);
  });
});

describe("34-01 question body markdown — projection sanitizer matrix", () => {
  const pendingBody = (message: string): { message: string; messageHtml?: string } => {
    const [out] = projectPendingInteractions([
      {
        kind: "elicitation",
        interactionId: "e1",
        mode: "form",
        message,
        fields: [],
        required: [],
      } as unknown as PendingInteraction,
    ]);
    assert.equal(out.kind, "elicitation");
    return out as { message: string; messageHtml?: string };
  };

  const settledBody = (message: string): { message: string; messageHtml?: string } =>
    projectSettledElicitations([
      {
        kind: "elicitation",
        interactionId: "e2",
        mode: "form",
        message,
        outcome: "accept",
        finished: true,
      } as unknown as AnsweredElicitation,
    ])[0];

  const projections = [
    { name: "pending", project: pendingBody },
    { name: "settled", project: settledBody },
  ];

  it("emits renderMarkdown output for every non-empty body and keeps message verbatim", () => {
    for (const { name, project } of projections) {
      const message = "# Title\n\nPick **one**";
      const out = project(message);
      assert.equal(out.messageHtml, renderMarkdown(message), name);
      assert.equal(out.message, message, name);
    }
  });

  it("drops raw HTML and event attributes on both projections", () => {
    const message = "before <script>alert(1)</script> after\n\n<img src=x onerror=alert(1)>";
    for (const { name, project } of projections) {
      const { messageHtml } = project(message);
      assert.ok(!messageHtml?.includes("<script"), `${name}: script leaked: ${messageHtml}`);
      assert.ok(messageHtml?.includes("&lt;img src=x onerror=alert(1)&gt;"), `${name}: escaped HTML missing: ${messageHtml}`);
      assert.ok(messageHtml?.includes("before"), `${name}: surviving text missing: ${messageHtml}`);
    }
  });

  it("degrades a javascript: link to its text and keeps an http(s) href", () => {
    const message = "[click me](javascript:alert(1)) and [ok](https://example.com)";
    for (const { name, project } of projections) {
      const { messageHtml } = project(message);
      assert.ok(!messageHtml?.includes("javascript:"), `${name}: javascript: leaked: ${messageHtml}`);
      assert.ok(messageHtml?.includes("click me"), `${name}: link text dropped: ${messageHtml}`);
      assert.ok(
        messageHtml?.includes('href="https://example.com"'),
        `${name}: safe link missing: ${messageHtml}`,
      );
    }
  });

  it("renders allowed remote images as links with escaped alt/title, never a src", () => {
    for (const { name, project } of projections) {
      const rejected = project("![<b>alt</b>](javascript:foo)").messageHtml;
      assert.ok(!rejected?.includes("<img"), `${name}: rejected image became a tag: ${rejected}`);
      assert.ok(rejected?.includes("&lt;b&gt;alt&lt;/b&gt;"), `${name}: escaped alt missing: ${rejected}`);

      const allowed = project(
        '![alt <b> & "q"](https://example.com/i.png "title <b> & \\"q\\"")',
      ).messageHtml;
      assert.ok(
        allowed?.includes('href="https://example.com/i.png"'),
        `${name}: allowed link missing: ${allowed}`,
      );
      assert.ok(!allowed?.includes("<img"), `${name}: allowed image became a tag: ${allowed}`);
      assert.ok(!allowed?.includes("src="), `${name}: allowed image kept a src: ${allowed}`);
      assert.ok(allowed?.includes("&lt;b&gt;"), `${name}: alt/title not escaped: ${allowed}`);
      assert.ok(allowed?.includes("&quot;"), `${name}: quote not escaped: ${allowed}`);
    }
  });

  it("projects a whitespace-only body as an empty string", () => {
    for (const { name, project } of projections) {
      assert.equal(project("   \n\t\n").messageHtml, "", name);
    }
  });

  it("preserves every settled field on the spread copy", () => {
    const [out] = projectSettledElicitations([
      {
        kind: "elicitation",
        interactionId: "e3",
        mode: "url",
        message: "open",
        url: "https://x.test/",
        urlHost: "x.test",
        urlOpenable: true,
        outcome: "decline",
        finished: false,
      } as unknown as AnsweredElicitation,
    ]);
    assert.equal(out.interactionId, "e3");
    assert.equal(out.outcome, "decline");
    assert.equal(out.finished, false);
    assert.equal(out.url, "https://x.test/");
    assert.equal(out.urlHost, "x.test");
    assert.equal(out.messageHtml, renderMarkdown("open"));
    assert.equal(out.message, "open");
  });
});

describe("06.2-23 R02 interactionPresenter — validator gate projection", () => {
  it("interaction gates carry option ids, mode and location count", () => {
    const card: PendingInteraction = {
      kind: "permission",
      interactionId: "i1",
      title: "t",
      toolKind: "edit",
      rawInput: "",
      locations: [{ path: "a" }, { path: "b" }],
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    } as unknown as PendingInteraction;
    const [gate] = projectInteractionGates([card]);
    assert.equal(gate.kind, "permission");
    assert.deepEqual(gate.options, ["allow"]);
    assert.equal(gate.locationCount, 2);
  });
});

describe("06.2-23 R02 interactionPresenter — tool item gates", () => {
  it("availability flags mirror truncation and raw-text presence", () => {
    const items: ToolItem[] = [
      {
        type: "tool",
        toolCallId: "tc1",
        locations: [{ path: "a" }],
        diffs: [
          { path: "a.ts", oldText: "x", newText: "y" },
          { path: "b.ts", oldTruncated: true, oldText: "x", newText: "y" },
          { path: "c.ts", oldText: "x", newText: undefined as never },
        ],
        rawInput: "in",
      },
      { type: "tool", toolCallId: "tc2", rawOutput: "out" },
    ] as unknown as ToolItem[];
    const gates = projectToolItemGates(items);
    assert.deepEqual(gates[0].diffs, [
      { available: true },
      { available: false },
      { available: false },
    ]);
    assert.equal(gates[0].hasRawInput, true);
    assert.equal(gates[0].hasRawOutput, false);
    assert.equal(gates[1].hasRawInput, false);
    assert.equal(gates[1].hasRawOutput, true);
  });
});

describe("06.2-23 R02 interactionPresenter — catalog snapshot", () => {
  it("catalog entries project to name/displayName pairs", () => {
    const entries: CatalogEntry[] = [
      { name: "a", agentDefinition: { command: "a" } },
      { name: "b", agentDefinition: { command: "b", displayName: "Bee" } },
    ];
    assert.deepEqual(projectCatalog(entries), [
      { name: "a", displayName: "a" },
      { name: "b", displayName: "Bee" },
    ]);
  });
});
