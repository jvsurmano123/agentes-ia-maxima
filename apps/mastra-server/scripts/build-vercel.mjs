import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
// Sem argumentos, gera a função publicada. O teste passa outra entrada para conferir um pacote com as mesmas regras.
const [entrada = "src/vercel-entry.ts", saida = "dist/vercel-entry.mjs"] = process.argv.slice(2);
const outFile = resolve(appRoot, saida);
mkdirSync(dirname(outFile), { recursive: true });

await build({
  entryPoints: [resolve(appRoot, entrada)],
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
