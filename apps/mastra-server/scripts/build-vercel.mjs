import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const outFile = resolve(appRoot, "dist/vercel-entry.mjs");
mkdirSync(dirname(outFile), { recursive: true });

await build({
  entryPoints: [resolve(appRoot, "src/vercel-entry.ts")],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  sourcemap: true,
  plugins: [
    {
      name: "externalize-non-workspace-deps",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
          if (args.path.startsWith("@maxima/")) {
            return null; // bundle workspace packages inline
          }
          return { path: args.path, external: true };
        });
      },
    },
  ],
});

console.log("[build-vercel] bundled:", outFile);
