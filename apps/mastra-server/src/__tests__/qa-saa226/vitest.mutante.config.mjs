// PROVA QA (SAA-226), NÃO MERGEAR. Troca trechos do código só na carga do módulo; nenhum arquivo é editado.
import { appendFileSync } from "node:fs";

const { trocas, marca } = JSON.parse(process.env.QA_MUTANTE);

export default {
  root: process.env.QA_RAIZ,
  plugins: [
    {
      name: "qa-mutante",
      enforce: "pre",
      transform(codigo, id) {
        const minhas = trocas.filter((t) => id.split("?")[0].endsWith(t.arquivo));
        if (minhas.length === 0) return null;
        let novo = codigo;
        for (const t of minhas) {
          if (novo.split(t.de).length !== 2) throw new Error(`QA: trecho não é único em ${t.arquivo}: ${t.de}`);
          novo = novo.replace(t.de, () => t.para);
          appendFileSync(marca, `${t.arquivo}\n`);
        }
        return { code: novo, map: null };
      },
    },
  ],
  // O cache em disco do vitest 5 devolveria o módulo sem a troca.
  test: { fsModuleCache: false, fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 },
};
