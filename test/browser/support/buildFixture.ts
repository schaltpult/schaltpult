// Build an in-page fixture bundle into its own temp directory (webpack, browser target).
import webpack from "webpack";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface BuiltFixture {
  dir: string;
  path: string;
}

/** Bundles `entryFile` to `<dir>/<bundleName>`; any failure removes the temp dir. */
export async function buildFixture(bundleName: string, entryFile: string): Promise<BuiltFixture> {
  const dir = mkdtempSync(join(tmpdir(), "browser-fixture-"));
  const path = join(dir, bundleName);
  try {
    await new Promise<void>((done, reject) => {
      webpack({
        mode: "none",
        target: "web",
        entry: resolve(entryFile),
        output: { path: dir, filename: bundleName },
        resolve: { extensions: [".ts", ".js"], extensionAlias: { ".js": [".ts", ".js"] } },
        module: { rules: [{ test: /\.ts$/, exclude: /node_modules/, use: { loader: "ts-loader", options: { transpileOnly: true, compilerOptions: { rootDir: "." } } } }] },
      }, (error, stats) => {
        const failure = error ?? (stats?.hasErrors() ? new Error(stats.toString("errors-only")) : undefined);
        if (failure) reject(failure);
        else done();
      });
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, path };
}

/** Remove the temp dir a buildFixture call created. */
export function removeFixture(fixture: BuiltFixture | null | undefined): void {
  if (fixture) rmSync(fixture.dir, { recursive: true, force: true });
}
