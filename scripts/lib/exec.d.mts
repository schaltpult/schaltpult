export interface ToolInvocationOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  root?: string;
  exists?(path: string): boolean;
}
export interface ToolInvocation {
  command: string;
  args: string[];
  shell?: boolean;
}
export function windowsQuote(value: string): string;
export function toolInvocation(name: string, args?: readonly string[], options?: ToolInvocationOptions): ToolInvocation;
export function execTool(name: string, args: readonly string[], options?: {
  stdio?: "inherit" | "ignore" | "pipe";
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  encoding?: BufferEncoding;
  maxBuffer?: number;
  root?: string;
}): string | Buffer;
export function posixQuote(value: string): string;
