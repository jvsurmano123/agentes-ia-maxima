/**
 * Uso (com DATABASE_URL do ambiente alvo): `tsx scripts/limpar-referencias-orfas.ts [--aplicar]`
 * Sem `--aplicar` só relata. Com `--aplicar`, guarde o JSON impresso como backup/rollback:
 * rotinas pausadas voltam com PUT `{ "ativo": true }`; POPs inativados podem ser recriados
 * pelo Agent Studio com o frontmatter/instruções do snapshot.
 *
 * ATENÇÃO: rodar com `--aplicar` em produção é inativação de dados (pausa rotinas e inativa
 * POPs) e exige aprovação explícita do dono via Boss, mesmo com o PR aprovado. Nunca rode
 * contra produção sem essa aprovação; o relatório é impresso antes de qualquer mutação.
 */
import { limparReferenciasOrfas } from "../src/admin/referencias-orfas.js";
import { loadConfig } from "../src/config.js";
import { loadEnvFiles } from "../src/env.js";
import { createMaximaRuntime } from "../src/runtime.js";

loadEnvFiles();
const aplicar = process.argv.includes("--aplicar");
const runtime = await createMaximaRuntime({ config: loadConfig() });
try {
  const previa = await limparReferenciasOrfas(runtime.store, { aplicar: false });
  console.log(JSON.stringify(previa, null, 2));
  if (!aplicar) {
    console.error(`[limpeza] dry-run: ${previa.achados.length} referência(s) órfã(s); rode com --aplicar para pausar/inativar.`);
  } else {
    console.error(`[limpeza] snapshot impresso acima (${previa.achados.length} achado(s)); aplicando...`);
    const relatorio = await limparReferenciasOrfas(runtime.store, { aplicar: true });
    console.error(`[limpeza] ${relatorio.achados.length} referência(s) órfã(s) tratada(s); snapshot acima para rollback.`);
  }
} finally {
  await runtime.stop().catch(() => undefined);
}
