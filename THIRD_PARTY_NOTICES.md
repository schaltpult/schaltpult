# Third-party notices

## Runtime dependencies

Packages bundled into the extension, web server, web app or terminal client.

| Package | Version | License | Source |
| --- | --- | --- | --- |
| @agentclientprotocol/sdk | 2.15.0 | Apache-2.0 | https://github.com/agentclientprotocol/typescript-sdk |
| @earendil-works/pi-tui | 1.11.0 | MIT | https://github.com/earendil-works/pi |
| get-east-asian-width | 1.6.0 | MIT | https://github.com/sindresorhus/get-east-asian-width |
| marked | 18.0.11, 18.4.2 | MIT | https://github.com/markedjs/marked |
| marked-cjk-friendly | 0.1.2 | MIT | https://github.com/tats-u/markdown-cjk-friendly |
| ws | 8.23.4 | MIT | https://github.com/websockets/ws |
| zod | 4.6.7 | MIT | https://github.com/colinhacks/zod |
| @fontsource-variable/inter | 5.3.2 | OFL-1.1 | https://github.com/fontsource/font-files |
| @fontsource-variable/jetbrains-mono | 5.3.1 | OFL-1.1 | https://github.com/fontsource/font-files |
| lucide-static | 1.83.0 | ISC (MIT for Feather-derived icons) | https://github.com/lucide-icons/lucide |
| catppuccin/palette | 1.8.0 | MIT | https://github.com/catppuccin/palette |
| folke/tokyonight.nvim | 4.14.1 | Apache-2.0 | https://github.com/folke/tokyonight.nvim |

The two `@fontsource-variable` packages are listed under `devDependencies` but
their WOFF2 files are emitted into the web app bundle (`dist/webapp/fonts`).
`get-east-asian-width`, `marked-cjk-friendly` and `marked` 18.0.11 are bundled
as dependencies of `@earendil-works/pi-tui`.
`lucide-static` is not a runtime dependency: `src/webview/icons.ts` carries
drawing data copied from it. Icons derived from Feather are MIT; the rest are
ISC.
`catppuccin/palette` and `folke/tokyonight.nvim` are not runtime dependencies:
`src/webview/standalone/tokens.ts` carries palette values copied from them.

## Development dependencies

Not distributed with any artifact; used for building and testing only.

| Package | Version | License | Source |
| --- | --- | --- | --- |
| @playwright/test | 1.66.1 | Apache-2.0 | https://github.com/microsoft/playwright |
| @types/mocha | 10.0.10 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/node | 24.19.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/sinon | 22.0.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/vscode | 1.125.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @types/ws | 8.18.2 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| @vscode/test-electron | 3.1.0 | MIT | https://github.com/microsoft/vscode-test |
| @vscode/vsce | 4.1.1 | MIT | https://github.com/microsoft/vsce |
| @xterm/headless | 5.5.0 | MIT | https://github.com/xtermjs/xterm.js |
| mocha | 12.0.3 | MIT | https://github.com/mochajs/mocha |
| sinon | 22.1.0 | BSD-3-Clause | https://github.com/sinonjs/sinon |
| ts-loader | 10.0.0 | MIT | https://github.com/TypeStrong/ts-loader |
| typescript | 7.1.2 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| webpack | 5.114.1 | MIT | https://github.com/webpack/webpack |
| webpack-cli | 7.3.3 | MIT | https://github.com/webpack/webpack-cli |
