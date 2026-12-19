/**
 * Normaliza ajustes de agentes gravados antes da herança por campo (ADR-0012): naquela época,
 * editar um agente herdado gravava a cópia COMPLETA da definição e do treinamento. Cada campo ou
 * seção igual ao da camada de cima sai do registro e volta a herdar; registro sem diferença é
 * apagado. Toda gravação é auditada (`agente.ajuste_normalizado`, ator = sistema).
 *
 *   pnpm --filter @maxima/mastra-server normalizar-overrides --dry-run   # prévia (padrão)
 *   pnpm --filter @maxima/mastra-server normalizar-overrides --aplicar   # grava
 *
 * Opções:
 *   --org <id|slug>                   só uma Organização
 *   --voltar <agentId>:<parte>[,...]  descarta também estas partes (campo da definição, seção do
 *                                     treinamento ou `status`): valores que eram o padrão do Git
 *                                     na época da gravação, e não edições de alguém. Repetível.
 *
 * Lê `DATABASE_URL` do ambiente. Sem `--aplicar`, nada é gravado.
 */
import { PostgresGovernanceStore } from "@maxima/governance-db";
import { CAMPOS_AJUSTAVEIS, SECOES_TREINAMENTO } from "@maxima/shared-types";
import { loadCanonicalSkills } from "@maxima/sop-engine";
import { ToolRegistry } from "@maxima/tool-registry";
import { DynamicAgentManager, type NormalizacaoAjuste } from "../src/agents/dynamic-manager.js";
import { loadConfig } from "../src/config.js";
import { createRouterModelResolver } from "../src/models/model-resolver.js";

const PARTES_VALIDAS = new Set<string>([...CAMPOS_AJUSTAVEIS, ...SECOES_TREINAMENTO, "status"]);

interface Argumentos {
  aplicar: boolean;
  org: string | null;
  voltar: Map<string, string[]>;
}

function lerArgumentos(argv: string[]): Argumentos {
  const args: Argumentos = { aplicar: false, org: null, voltar: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--aplicar") args.aplicar = true;
    else if (a === "--dry-run") args.aplicar = false;
    else if (a === "--org") args.org = argv[++i] ?? null;
    else if (a === "--voltar") {
      const valor = argv[++i] ?? "";
      const [agentId, lista] = valor.split(":");
      const partes = (lista ?? "").split(",").map((p) => p.trim()).filter(Boolean);
      if (!agentId || partes.length === 0) throw new Error(`--voltar inválido: '${valor}' (use <agentId>:<parte>[,...]).`);
      const invalidas = partes.filter((p) => !PARTES_VALIDAS.has(p));
      if (invalidas.length > 0) throw new Error(`--voltar: parte(s) desconhecida(s) ${invalidas.join(", ")}.`);
      args.voltar.set(agentId, [...(args.voltar.get(agentId) ?? []), ...partes]);
    } else if (a !== "--") throw new Error(`Opção desconhecida: ${a}`);
  }
  return args;
}

function descrever(item: NormalizacaoAjuste, aplicar: boolean): string {
  const lista = (xs: string[]) => (xs.length > 0 ? xs.join(", ") : "—");
  const camada = item.escopo === "modelo_fazenda" ? "Modelo Fazenda" : item.organizacao;
  const acao = item.inalterado
    ? "já normalizado"
    : item.pendencia
      ? `PENDENTE: ${item.pendencia}`
      : item.apagar
        ? aplicar
          ? "registro apagado (herda tudo)"
          : "o registro seria apagado (herda tudo)"
        : aplicar
          ? "reduzido"
          : "seria reduzido";
  return [
    `• ${camada} · ${item.agentId}: ${acao}`,
    `    mantém: campos ${lista(item.mantidos.campos)} | treinamento ${lista(item.mantidos.secoes)}${item.mantidos.status ? ` | status ${item.mantidos.status}` : ""}`,
    `    descarta: campos ${lista(item.descartados.campos)} | treinamento ${lista(item.descartados.secoes)}${item.descartados.status ? " | status" : ""}`,
  ].join("\n");
}

async function main(): Promise<void> {
  const args = lerArgumentos(process.argv.slice(2));
  // O script só lê e grava ajustes: as travas de produção do servidor (operador, tokens) não se aplicam.
  const config = loadConfig({ ...process.env, NODE_ENV: "development" });
  if (!config.databaseUrl) throw new Error("Defina DATABASE_URL (banco de governança).");
  const store = new PostgresGovernanceStore({ connectionString: config.databaseUrl, vaultKey: config.encryptionKey });
  try {
    const canonicalSkills = loadCanonicalSkills();
    const manager = new DynamicAgentManager({
      store,
      factoryDeps: { store, toolRegistry: new ToolRegistry(), modelResolver: createRouterModelResolver(config.models), canonicalSkills },
      config,
      canonicalSkills,
      listOrganizationIds: () => [],
    });
    let organizationId: string | undefined;
    if (args.org) {
      const org = (await store.listAllOrganizacoes()).find((o) => o.id === args.org || o.slug === args.org);
      if (!org) throw new Error(`Organização '${args.org}' não encontrada.`);
      organizationId = org.id;
    }
    const itens = await manager.normalizarAjustes({
      aplicar: args.aplicar,
      ...(organizationId ? { organizationId } : {}),
      voltar: args.voltar,
    });
    console.log(`[normalizar-overrides] ${args.aplicar ? "APLICADO" : "prévia (nada gravado; use --aplicar)"}: ${itens.length} ajuste(s).`);
    for (const item of itens) console.log(descrever(item, args.aplicar));
    const usados = new Set(itens.map((i) => i.agentId));
    for (const agentId of args.voltar.keys()) {
      if (!usados.has(agentId)) console.warn(`  aviso: --voltar ${agentId}: nenhum ajuste desse agente encontrado.`);
    }
    if (itens.some((i) => i.pendencia)) process.exitCode = 2;
  } finally {
    await store.close();
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[normalizar-overrides] erro: ${msg.replace(/postgres(ql)?:\/\/\S+/g, "<DATABASE_URL>")}`);
  process.exit(1);
});
