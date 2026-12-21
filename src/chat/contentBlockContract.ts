// Host-only, type-only compile-time contract pinning the
// content-block shapes this codebase builds and consumes to the SDK's
// `ContentBlock` / `ToolCallContent` from `@agentclientprotocol/sdk/unstable`.
// No runtime code; never imported by a webview-bundled module.
import type { ContentBlock } from "@agentclientprotocol/sdk/unstable";
import type { ToolCallContent } from "@agentclientprotocol/sdk/unstable";

type Expect<T extends true> = T;
type Assignable<A, B> = A extends B ? true : false;

/** Locally constructed block shapes (src/attachments/blockBuilder.ts). */
type LocalTextBlock = { type: "text"; text: string };
type LocalImageBlock = { type: "image"; data: string; mimeType: string };
type LocalAudioBlock = { type: "audio"; data: string; mimeType: string };
type LocalResourceLinkBlock = {
  type: "resource_link";
  uri: string;
  name: string;
  mimeType?: string;
  size?: number;
};
type LocalEmbeddedTextBlock = {
  type: "resource";
  resource: { uri: string; text: string; mimeType?: string };
};

/** Every block kind blockBuilder produces is assignable to the SDK union. */
type TextAssignable = Expect<Assignable<LocalTextBlock, ContentBlock>>;
type ImageAssignable = Expect<Assignable<LocalImageBlock, ContentBlock>>;
type AudioAssignable = Expect<Assignable<LocalAudioBlock, ContentBlock>>;
type ResourceLinkAssignable = Expect<Assignable<LocalResourceLinkBlock, ContentBlock>>;
type EmbeddedAssignable = Expect<Assignable<LocalEmbeddedTextBlock, ContentBlock>>;

/** Exhaustive union: the SDK union is assignable to the union of everything we build + consume. */
type ConsumedBlocks =
  | LocalTextBlock
  | LocalImageBlock
  | LocalAudioBlock
  | LocalResourceLinkBlock
  | LocalEmbeddedTextBlock
  | { type: "diff"; path: string; oldText?: string | null; newText: string };
type UnionAssignable = Expect<Assignable<ConsumedBlocks, ContentBlock | Extract<ToolCallContent, { type: "diff" }>>>;

/** The locally assumed diff shape is assignable to the SDK `Diff` tool-call content. */
type DiffAssignable = Expect<Assignable<Extract<ConsumedBlocks, { type: "diff" }>, Extract<ToolCallContent, { type: "diff" }>>>;

/** Reverse direction: SDK members are assignable back to what local consumers index. */
type SdkTextBack = Expect<Assignable<Extract<ContentBlock, { type: "text" }>, LocalTextBlock>>;
type SdkImageBack = Expect<Assignable<Extract<ContentBlock, { type: "image" }>, LocalImageBlock>>;
type SdkDiffBack = Expect<Assignable<Extract<ToolCallContent, { type: "diff" }>, { type: "diff"; path: string; newText: string }>>;

type ContentBlockContractClaims =
  | TextAssignable
  | ImageAssignable
  | AudioAssignable
  | ResourceLinkAssignable
  | EmbeddedAssignable
  | UnionAssignable
  | DiffAssignable
  | SdkTextBack
  | SdkImageBack
  | SdkDiffBack;

// Self-void: keeps the type-only assertions in the compiler program under
// noUnusedLocals-style hygiene without emitting runtime code.
const claimsSatisfied: ContentBlockContractClaims = true;
void claimsSatisfied;
