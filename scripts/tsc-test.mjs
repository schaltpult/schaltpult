// Incremental `tsc -p tsconfig.test.json` that self-heals partial dist-test deletions.
// tsc's incremental mode trusts .tsbuildinfo and never checks that emitted files still
// exist, so if any expected output is missing we drop the build info to force a full emit.
// The source list comes from tsconfig.test.json's include/exclude so the two cannot drift.
// Extra arguments are passed through to tsc.
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist-test");
const INFO = path.join(DIST, ".tsbuildinfo");

// tsconfig files are JSONC: strip comments outside strings before parsing.
function readJsonc(file) {
  const text = readFileSync(file, "utf8").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ""));
  return JSON.parse(text);
}

const config = readJsonc(path.join(ROOT, "tsconfig.test.json"));
const include = config.include ?? ["**/*"];
const exclude = config.exclude ?? [];

// tsconfig pattern semantics: a bare directory entry covers everything below it.
function matchesPattern(pattern, rel) {
  const p = pattern.replace(/^\.\//, "").replace(/\/+$/, "");
  if (/[*?[\]{}]/.test(p)) return path.matchesGlob(rel, pattern);
  return rel === p || rel.startsWith(p + "/");
}

const isExcluded = (rel) => exclude.some((pattern) => matchesPattern(pattern, rel));
const isIncluded = (rel) => include.some((pattern) => matchesPattern(pattern, rel));
const isSource = (rel) => rel.endsWith(".ts") && !rel.endsWith(".d.ts");

if (existsSync(INFO)) {
  const sources = globSync(include, { cwd: ROOT }).filter((f) => isSource(f) && isIncluded(f) && !isExcluded(f));
  const missing = sources.find((f) => !existsSync(path.join(DIST, f.replace(/\.ts$/, ".js"))));
  if (missing) {
    console.error(`tsc-test: dist-test/${missing.replace(/\.ts$/, ".js")} missing; discarding .tsbuildinfo`);
    rmSync(INFO);
  }
}
// tsc never deletes output: the compiled copy of a deleted source would keep running.
for (const f of globSync("dist-test/**/*.js", { cwd: ROOT })) {
  const source = f.slice("dist-test/".length).replace(/\.js$/, ".ts");
  // Only clean files the test tsconfig emits; copies and other assets stay.
  if (f.endsWith(".css.js") || !isSource(source) || !isIncluded(source) || isExcluded(source)) continue;
  if (existsSync(path.join(ROOT, source))) continue;
  console.error(`tsc-test: ${f} has no source; deleting it`);
  rmSync(path.join(ROOT, f));
}
// tsc emits `require("./x.css")` unchanged. Node resolves that to `x.css.js` when no `x.css`
// is beside it, so the text loads in every process, spawned servers included, without a hook.
for (const f of globSync("dist-test/src/**/*.css.js", { cwd: ROOT })) {
  if (!existsSync(path.join(ROOT, f.slice("dist-test/".length, -".js".length)))) rmSync(path.join(ROOT, f));
}
for (const f of globSync("src/**/*.css", { cwd: ROOT })) {
  const out = path.join(DIST, `${f}.js`);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `module.exports = ${JSON.stringify(readFileSync(path.join(ROOT, f), "utf8"))};\n`);
}
// Tests replace `vscode` in the require cache; a physical package makes
// require.resolve("vscode") portable between Node and Bun. Loading it without
// an installed stub still fails, like the missing module used to.
const vscodeStub = path.join(DIST, "node_modules", "vscode");
mkdirSync(vscodeStub, { recursive: true });
writeFileSync(path.join(vscodeStub, "package.json"), `${JSON.stringify({ name: "vscode", version: "0.0.0", private: true, main: "index.js" })}\n`);
writeFileSync(path.join(vscodeStub, "index.js"), `throw new Error("vscode is only available inside loadWithVscodeStub");\n`);
const res = spawnSync(process.execPath, [path.join(ROOT, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.test.json", ...process.argv.slice(2)], { cwd: ROOT, stdio: "inherit" });
process.exit(res.status ?? 1);
