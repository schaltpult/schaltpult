//@ts-check
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const webpack = require("webpack");
const { builtinModules } = require("node:module");
const { WEBAPP_FONTS } = require("./scripts/lib/fonts.mjs");
const { sourceBuildId } = require("./scripts/lib/buildId.mjs");

class WindowsBridgeAsset {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap("WindowsBridgeAsset", (compilation) => {
      const asset = path.join(__dirname, "src/processTree/windowsBridge.ps1");
      compilation.fileDependencies.add(asset);
      compilation.hooks.processAssets.tap({
        name: "WindowsBridgeAsset",
        stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => compilation.emitAsset("processTree/windowsBridge.ps1", new webpack.sources.RawSource(fs.readFileSync(asset))));
    });
  }
}

// UI refresh stage 2.5: the two bundled Latin variable faces. The browser app
// serves them from /fonts/*, so they are emitted next to main.js, not bundled.
class WebappFontAssets {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap("WebappFontAssets", (compilation) => {
      const fonts = WEBAPP_FONTS.map(({ request, asset }) => {
        const source = require.resolve(request);
        compilation.fileDependencies.add(source);
        return [asset, source];
      });
      compilation.hooks.processAssets.tap({
        name: "WebappFontAssets",
        stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => {
        for (const [name, source] of fonts) compilation.emitAsset(name, new webpack.sources.RawSource(fs.readFileSync(source)));
      });
    });
  }
}

// Mocha's highlight pair (src/webview/standalone/tokens.ts). A standalone SVG
// gets no page color, so `currentColor` becomes a fixed glyph color there.
const FAVICON_BACKGROUND = "#fab387";
const FAVICON_GLYPH = "#11111b";

/** Plates the shared line icon in the Mocha accent color for favicon use. */
function faviconSvg(source) {
  const viewBox = /viewBox="([^"]+)"/.exec(source)?.[1]?.trim().split(/\s+/).map(Number);
  if (viewBox?.length !== 4 || viewBox.some(value => !Number.isFinite(value))) throw new Error("favicon: media/schaltpult.svg needs a numeric viewBox");
  const [x, y, width, height] = viewBox;
  // Inserted as the first child so the plate paints behind the glyph.
  return source
    .replaceAll("currentColor", FAVICON_GLYPH)
    .replace(/(<svg\b[^>]*>)/, `$1<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${Math.min(width, height) * 0.1875}" stroke="none" fill="${FAVICON_BACKGROUND}"/>`);
}

// The browser build's favicon is derived from the shared activity-bar icon, so
// an icon update reaches the webapp on the next build.
class WebappFaviconAsset {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap("WebappFaviconAsset", (compilation) => {
      const source = path.join(__dirname, "media/schaltpult.svg");
      compilation.fileDependencies.add(source);
      compilation.hooks.processAssets.tap({
        name: "WebappFaviconAsset",
        stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
      }, () => compilation.emitAsset("favicon.svg", new webpack.sources.RawSource(faviconSvg(fs.readFileSync(source, "utf8")))));
    });
  }
}

// 06.2-18 (R04/A07): build-time browser boundary gate. The webview target must
// never gain host/SDK/Node/VS Code construction code; violations abort the
// compilation instead of shipping a contaminated browser bundle.
const HOST_ONLY_RESOURCES = [
  /[\\/]src[\\/]connection[\\/]/,
  /[\\/]src[\\/]application[\\/]/,
  /[\\/]src[\\/]chat[\\/]/,
  /[\\/]src[\\/]extension\.ts$/,
  /[\\/]src[\\/]protocol[\\/]/,
  /[\\/]src[\\/]processTree[\\/]/,
  /[\\/]src[\\/]server[\\/]/,
  /[\\/]node_modules[\\/]@agentclientprotocol/,
  /[\\/]node_modules[\\/]ws[\\/]/,
];
const NODE_BUILTINS = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
const isNodeBuiltin = request => request.startsWith("node:") || NODE_BUILTINS.has(request) || NODE_BUILTINS.has(request.split("/")[0]);

/** Build a plugin that rejects a module when `check(module)` throws. */
function makeBoundaryGate(name, check) {
  return {
    apply(compiler) {
      compiler.hooks.thisCompilation.tap(name, (compilation) => {
        compilation.hooks.finishModules.tap(name, () => {
          for (const m of compilation.modules) check(m, compilation);
        });
      });
    },
  };
}

const makeWebviewBoundaryGate = () => makeBoundaryGate("WebviewBoundaryGate", (m) => {
  const resource = m.resource || "";
  for (const banned of HOST_ONLY_RESOURCES) {
    if (banned.test(resource)) {
      throw new Error(`WebviewBoundary: host-only module entered the webview graph: ${resource}`);
    }
  }
  const request = m.rawRequest || "";
  if (isNodeBuiltin(request)) {
    throw new Error(`WebviewBoundary: node-only runtime import in the webview graph: ${request}`);
  }
  if (request === "vscode") {
    throw new Error("WebviewBoundary: vscode import in the webview graph");
  }
});

const resolveTs = {
  extensions: [".ts", ".js"],
  // TS sources import each other with ESM-style ".js" specifiers.
  extensionAlias: { ".js": [".ts", ".js"] },
};

const tsRule = {
  test: /\.ts$/,
  exclude: /node_modules/,
  use: [{ loader: "ts-loader" }],
};

// Stylesheets are imported as text: the hosts inline or serve the composed sheet.
const cssRule = { test: /\.css$/, type: "asset/source" };

/**
 * Base target config: mode, resolve and ts-loader rule are shared by every
 * bundle; only target, entry, output, externals and plugins differ.
 * @param {string} name
 * @param {{ target: string, entry: Record<string, string>, output?: object, plugins?: object[], externals?: object, libraryTarget?: string }} options
 */
function targetConfig(name, { target, entry, output, plugins = [], externals, libraryTarget }) {
  return {
    name,
    target,
    mode: "none",
    entry,
    output: {
      path: __dirname + "/dist",
      filename: "[name].js",
      ...(libraryTarget ? { libraryTarget } : {}),
      ...output,
    },
    ...(externals ? { externals } : {}),
    resolve: resolveTs,
    module: { rules: [tsRule, cssRule] },
    plugins,
  };
}

const nodeOutput = {
  libraryTarget: "commonjs2",
  devtoolModuleFilenameTemplate: "../[resource-path]",
};

/** @type {import('webpack').Configuration} */
const extensionConfig = targetConfig("extension", {
  target: "node",
  entry: {
    extension: "./src/extension.ts",
  },
  output: nodeOutput,
  externals: {
    vscode: "commonjs vscode",
  },
  plugins: [new WindowsBridgeAsset()],
});

/** @type {import('webpack').Configuration} */
const webviewConfig = targetConfig("webview", {
  target: "web",
  entry: {
    webview: "./src/vscode/main.ts",
  },
  plugins: [makeWebviewBoundaryGate()],
});

// 06.3-04 (§11.2): the overview lives in its own webview document — an
// independent entry/bundle under the same WebviewBoundaryGate. Emitted at
// src/webview/agentOverview.js so dist mirrors the dist-test layout the
// fakeDom harness boots.
/** @type {import('webpack').Configuration} */
const overviewConfig = {
  ...webviewConfig,
  name: "overview",
  entry: {
    // 47-02: the entry adapter owns acquireVsCodeApi()/the window listener;
    // the emitted filename stays agentOverview.js for the native provider join.
    agentOverview: "./src/vscode/overviewEntry.ts",
  },
  output: {
    ...webviewConfig.output,
    filename: "src/webview/[name].js",
  },
};

// 13-01 (D13-14): the Agents view webview document — same gate, emitted at
// src/webview/agentsView.js (dist mirrors the dist-test fakeDom layout).
/** @type {import('webpack').Configuration} */
const agentsViewConfig = {
  ...webviewConfig,
  name: "agentsView",
  entry: {
    // 47-01: the entry adapter owns acquireVsCodeApi()/the window listener;
    // the emitted filename stays agentsView.js for the native provider join.
    agentsView: "./src/vscode/agentsEntry.ts",
  },
  output: {
    ...webviewConfig.output,
    filename: "src/webview/[name].js",
  },
};

const makeServerBoundaryGate = () => makeBoundaryGate("ServerBoundaryGate", (m) => {
  if (m.rawRequest === "vscode") throw new Error("ServerBoundary: vscode import in server graph");
});

// ws probes these optional native addons inside try/catch and falls back to JS.
// As externals the probe still throws at runtime, and webpack stops warning.
const WS_OPTIONAL_ADDONS = {
  bufferutil: "commonjs bufferutil",
  "utf-8-validate": "commonjs utf-8-validate",
};

// The server, the web app and the terminal client compare this id (src/wire/buildId.ts).
const buildIdPlugin = () => new webpack.DefinePlugin({ __SCHALTPULT_BUILD_ID__: JSON.stringify(sourceBuildId(__dirname)) });

const serverConfig = targetConfig("server", {
  target: "node",
  entry: { main: "./src/server/main.ts" },
  output: { ...nodeOutput, path: path.join(__dirname, "dist/server") },
  externals: WS_OPTIONAL_ADDONS,
  plugins: [new WindowsBridgeAsset(), buildIdPlugin(), makeServerBoundaryGate()],
});
const webappConfig = targetConfig("webapp", {
  target: "web",
  entry: { main: "./src/webapp/entry.ts" },
  output: { path: path.join(__dirname, "dist/webapp") },
  plugins: [makeWebviewBoundaryGate(), buildIdPlugin(), new WebappFontAssets(), new WebappFaviconAsset()],
});

const makeTuiBoundaryGate = () => makeBoundaryGate("TuiBoundaryGate", (m) => {
  // The terminal client talks to a server process; it never becomes one.
  if (m.rawRequest === "vscode" || /[\\/]src[\\/](?:server|vscode|webview|webapp)[\\/]/.test(m.resource || "")) {
    throw new Error(`TuiBoundary: ${m.resource || m.rawRequest} entered the terminal graph`);
  }
});

/** @type {import('webpack').Configuration} */
const tuiConfig = {
  ...targetConfig("tui", {
    target: "node",
    entry: { main: "./src/tui/main.ts" },
    output: { ...nodeOutput, path: path.join(__dirname, "dist/tui") },
    externals: WS_OPTIONAL_ADDONS,
    plugins: [
      // pi-tui is ESM and looks for its optional clipboard helper beside its own
      // file. In this CommonJS bundle that is the bundle, not the build machine.
      new webpack.DefinePlugin({ "import.meta.url": "require('node:url').pathToFileURL(__filename).href" }),
      buildIdPlugin(),
      makeTuiBoundaryGate(),
    ],
  }),
  node: { __dirname: false, __filename: false },
  // pi-tui builds its own `require` for optional native helpers, which are not
  // shipped; webpack must leave that call alone instead of trying to follow it.
  module: { rules: [tsRule, cssRule], parser: { javascript: { createRequire: false } } },
};

/**
 * Persistent cache (node_modules/.cache/webpack), one pack per config name.
 * webpack validates every cached module against its inputs, so an unchanged
 * rebuild (the test pre-steps run one each time) costs seconds, not a full
 * compile. This file is a build dependency: editing it drops the cache.
 * @param {import('webpack').Configuration} config
 * @returns {import('webpack').Configuration}
 */
function withCache(config) {
  return { ...config, cache: { type: "filesystem", name: String(config.name), buildDependencies: { config: [__filename] } } };
}

module.exports = [extensionConfig, webviewConfig, overviewConfig, agentsViewConfig, serverConfig, webappConfig, tuiConfig].map(withCache);
