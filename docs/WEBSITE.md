# Website: regenerating screenshots and videos

Every image on the website is generated from the real product: the web app against a real server in Chromium (at 1920 × 1080 on desktop, and a 360 × 640 phone viewport at 3× for the 1080 × 1920 mobile gallery), the terminal client on a pseudo-terminal whose screen is drawn in Chromium, and the extension inside a real VS Code, all driven by a scripted demo agent. From the repository root (not `website/`):

```sh
npm run screenshots          # every surface
npm run screenshots:webapp   # desktop web app only
npm run screenshots:mobile   # phone web app only
npm run screenshots:vscode   # VS Code only
npm run screenshots:tui      # terminal client only
```

The demo videos on the landing page and the gallery page are generated from the same real product runs, also not committed:

```sh
npm run videos          # every demo video
npm run videos:tour     # one live chat in the browser, on a phone and in the terminal
npm run videos:webapp   # desktop web app clip only
npm run videos:mobile   # phone-sized web app clip only
npm run videos:vscode   # VS Code clip only
npm run videos:tui      # terminal client clip only
```

The screenshots and videos are not committed (they are gitignored). `npm run build:website` generates a surface only when its files are missing and otherwise keeps the existing ones; refreshing them is always a manual `npm run screenshots`, `npm run videos` or `npm run tutorials`. `npm run build:website-incl-assets` regenerates every screenshot, video and tutorial surface and then rebuilds the site. The first VS Code run downloads the pinned VS Code version into `.vscode-test/`. The scripts run `build:vscode`, `build:webapp` and `build:standalone` as needed first. A shot is rewritten only when it differs visibly from the existing image; the PNGs go to `website/src/assets/screenshots/`, the captions to `website/src/data/screenshots/`, the WebM clips to `website/src/assets/videos/` and the tutorial shots to `website/src/assets/tutorials/`.

The Changelog page (`/reference/changelog/`) is built from `docs/CHANGELOG.md` by `website/src/lib/changelog.ts`: released versions only, without `[Unreleased]`. It changes only when the website is published, so publish the website after each release.
