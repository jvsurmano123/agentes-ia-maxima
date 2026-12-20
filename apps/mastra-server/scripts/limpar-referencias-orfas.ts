/**
 * Uso (com DATABASE_URL do ambiente alvo): `tsx scripts/limpar-referencias-orfas.ts [--aplicar]`
 * Sem `--aplicar` só relata. Com `--aplicar`, guarde o JSON impresso como backup/rollback:
 * rotinas pausadas voltam com PUT `{ "ativo": true }`; POPs inativados podem ser recriados
 * pelo Agent Studio com o frontmatter/instruções do snapshot.
 */
import { limparReferenciasOrfas } from "../src/admin/referencias-orfas.js";
import { loadConfig } from "../src/config.js";
import { loadEnvFiles } from "../src/env.js";
import { createMaximaRuntime } from "../src/runtime.js";

loadEnvFiles();
const aplicar = process.argv.includes("--aplicar");
const runtime = await createMaximaRuntime({ config: loadConfig() });
try {
  const relatorio = await limparReferenciasOrfas(runtime.store, { aplicar });
  console.log(JSON.stringify(relatorio, null, 2));
  console.error(
    aplicar
      ? `[limpeza] ${relatorio.achados.length} referência(s) órfã(s) tratada(s); snapshot acima para rollback.`
      : `[limpeza] dry-run: ${relatorio.achados.length} referência(s) órfã(s); rode com --aplicar para pausar/inativar.`,
  );
} finally {
  await runtime.stop().catch(() => undefined);
}
