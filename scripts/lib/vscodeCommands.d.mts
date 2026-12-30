export interface VsCodeCommand {
  readonly title: string;
  readonly category: string | undefined;
  readonly palette: string;
}
export function vscodeCommand(commandId: string): VsCodeCommand;
