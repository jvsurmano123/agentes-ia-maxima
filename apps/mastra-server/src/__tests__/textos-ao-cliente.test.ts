/**
 * O cliente só tem a conversa do WhatsApp: nenhum texto que chega a ele, nem instrução do
 * modelo ou nome de arquivo, fala em tela, link, painel, Admin ou portal, nem pede GPS.
 *
 * Duas varreduras: os textos já montados (POPs, instrução final de cada agente, ferramentas) e,
 * como rede de segurança, todo texto literal do código que produz resposta.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { RequestContextDataSchema } from "@maxima/shared-types";
import { loadCanonicalSkills, termosProibidosAoCliente, termosProibidosNoNomeDeArquivo } from "@maxima/sop-engine";
import { beforeAll, describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";
import { z } from "zod";
import { createTestConfig } from "../config.js";
import { buildMastraRequestContext } from "../context.js";
import { AGENT_CATALOG } from "../hierarchy/catalog.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime } from "../runtime.js";

const RAIZ = fileURLToPath(new URL("../../../../", import.meta.url));

interface Texto {
  /** Arquivo do repositório ou origem do texto montado. */
  origem: string;
  texto: string;
}

// ---------------------------------------------------------------------------
// Listas fechadas: item sem uso reprova
// ---------------------------------------------------------------------------

/** Textos que nunca chegam ao cliente nem ao modelo. Vale só o texto inteiro, no arquivo declarado. */
const EXCECOES: readonly { arquivo: string; texto: string; motivo: string }[] = [
  { arquivo: "apps/mastra-server/src/agents/dynamic-manager.ts", texto: "Operador não identificado: entre no Admin com o seu login da equipe Máxima.", motivo: "erro do Studio, só a equipe Máxima vê" },
  { arquivo: "apps/mastra-server/src/agents/dynamic-manager.ts", texto: "O Admin é exclusivo da equipe Máxima.", motivo: "erro do Studio, só a equipe Máxima vê" },
  { arquivo: "apps/mastra-server/src/porteiro/contrato.ts", texto: "admin:", motivo: "prefixo técnico da origem do envio" },
  { arquivo: "apps/mastra-server/src/porteiro/decidir.ts", texto: "admin:whatsapp-teste", motivo: "origem técnica do envio de teste" },
  { arquivo: "apps/mastra-server/src/processors/guardrails.ts", texto: "(?!(?: (?:profissional|sanitaria|tecnica))?(?: (?:d[aeo]s?|n[ao]|junto ao) (?:responsave(?:l|is) tecnic[oa]s?|veterinari[oa]s?|agronom[oa]s?|zootecnistas?|mapa|indea|crmv|crea))+\\b(?!.*\\b(?:sistemas?|login|senhas?|acess\\w+|api|tokens?|aplicativo|portal|site)\\b))", motivo: "expressão que lê o que a pessoa escreveu" },
  { arquivo: "apps/mastra-server/src/whatsapp/admin.ts", texto: "O provedor de WhatsApp configurado não gera link de convite.", motivo: "convite de grupo, só a equipe Máxima vê" },
  { arquivo: "apps/mastra-server/src/whatsapp/admin.ts", texto: "Não foi possível gerar o link de convite", motivo: "convite de grupo, só a equipe Máxima vê" },
  { arquivo: "apps/mastra-server/src/whatsapp/admin.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "apps/mastra-server/src/whatsapp/grupos.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "packages/channel-whatsapp/src/drivers/evolution.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "packages/channel-whatsapp/src/drivers/evolution.ts", texto: "Evolution não devolveu o link de convite.", motivo: "convite de grupo, só a equipe Máxima vê" },
  { arquivo: "packages/channel-whatsapp/src/drivers/evolution.ts", texto: "https://chat.whatsapp.com/{}", motivo: "convite de grupo, só a equipe Máxima vê" },
  { arquivo: "packages/channel-whatsapp/src/drivers/in-memory.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "packages/channel-whatsapp/src/drivers/in-memory.ts", texto: "https://chat.whatsapp.com/INMEM{}", motivo: "convite de grupo no canal de teste" },
  { arquivo: "packages/governance-db/src/repository.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "packages/governance-db/src/schema.ts", texto: "admin", motivo: "papel do participante no grupo do WhatsApp, valor técnico" },
  { arquivo: "packages/governance-db/src/schema.ts", texto: "{} in ('membro', 'admin', 'superadmin')", motivo: "regra da coluna do papel no banco" },
  { arquivo: "packages/tool-registry/src/adapters/pluggy.ts", texto: "https://api.pluggy.ai", motivo: "endereço técnico da API do provedor" },
];

/** Trechos em arquivos do integrador (`{}` = parte variável). Trocou no código, apague a linha daqui. */
const PENDENTE_DO_INTEGRADOR: readonly { arquivo: string; texto: string; novo: string }[] = [
  { arquivo: "apps/mastra-server/src/runtime.ts", texto: "a ativação exige Tela Vermelha com Aprovação Humana Nível 4", novo: "a ativação exige pedido de liberação com Aprovação Humana Nível 4" },
  { arquivo: "apps/mastra-server/src/runtime.ts", texto: "Nenhuma Tela Vermelha aberta para ativar", novo: "Nenhum pedido de liberação aberto para ativar" },
  { arquivo: "apps/mastra-server/src/runtime.ts", texto: "🟥 Tela Vermelha aberta ({}).", novo: "🟥 Pedido de liberação aberto ({})." },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "olhando só o seu painel", novo: "olhando só as suas próprias ferramentas" },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "desligada no Admin (reativar em Concessões de Ferramenta)", novo: "desligada (a equipe Máxima reativa a Concessão de Ferramenta)" },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "concedida só a outros agentes (ajustar no Admin, se este agente precisar)", novo: "concedida só a outros agentes (a equipe Máxima ajusta, se este agente precisar)" },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "(recadastrar o token no Admin)", novo: "(a equipe Máxima recadastra o acesso)" },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "configuração inválida (corrigir no Admin)", novo: "configuração inválida (a equipe Máxima corrige)" },
  { arquivo: "apps/mastra-server/src/agents/factory.ts", texto: "toda ativação exige Tela Vermelha com Aprovação Humana Nível 4", novo: "toda ativação exige pedido de liberação com Aprovação Humana Nível 4" },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Tela Vermelha + suspend() em divergência", novo: "Pedido de liberação + suspend() em divergência" },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Tela Vermelha ({}) — {}: {}", novo: "Pedido de liberação ({}) — {}: {}" },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Tela Vermelha informada no resume não corresponde à suspensão.", novo: "O pedido de liberação informado na retomada não corresponde à suspensão." },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Tela Vermelha não encontrada no GovernanceStore.", novo: "Pedido de liberação não encontrado no GovernanceStore." },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Resume recusado: Tela Vermelha está '{}'", novo: "Retomada recusada: o pedido de liberação está '{}'" },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "Aprovação Humana registrada (Tela Vermelha {}).", novo: "Aprovação Humana registrada (pedido de liberação {})." },
  { arquivo: "apps/mastra-server/src/workflows/three-layer-audit.ts", texto: "❌ A Tela Vermelha {} foi rejeitada.", novo: "❌ O pedido de liberação {} foi rejeitado." },
  { arquivo: "packages/governance-db/src/rules.ts", texto: "Tela Vermelha de ação irreversível exige acaoIrreversivel.", novo: "Pedido de liberação de ação irreversível exige acaoIrreversivel." },
  { arquivo: "packages/governance-db/src/rules.ts", texto: "Tela Vermelha {} já está {}.", novo: "O pedido de liberação {} já está {}." },
  { arquivo: "packages/governance-db/src/rules.ts", texto: "já registrou decisão nesta Tela Vermelha.", novo: "já registrou decisão neste pedido de liberação." },
  { arquivo: "packages/governance-db/src/repository.ts", texto: "Tela Vermelha não encontrada.", novo: "Pedido de liberação não encontrado." },
  { arquivo: "apps/mastra-server/src/metodologia/tools.ts", texto: "(foto, áudio, GPS, documento)", novo: "(foto, áudio, documento, número)" },
  { arquivo: "packages/tool-registry/src/adapters/ingestion.ts", texto: "duração, geolocalização, ", novo: "duração, local, " },
  { arquivo: "packages/tool-registry/src/adapters/ingestion.ts", texto: "Geolocalização inválida ou incompleta foi descartada.", novo: "Local inválido ou incompleto foi descartado." },
  { arquivo: "packages/pdf-reports/src/politica.ts", texto: "TelaVermelha", novo: "DetalhesDoPedido" },
];

// ---------------------------------------------------------------------------
// Rede de segurança: textos literais do código que produz resposta
// ---------------------------------------------------------------------------

/** Fora daqui: `admin/` e `app.ts` (só a equipe Máxima usa) e a configuração do servidor. */
const FONTES_DE_RESPOSTA = [
  "apps/mastra-server/src/runtime.ts",
  "apps/mastra-server/src/agents",
  "apps/mastra-server/src/hierarchy",
  "apps/mastra-server/src/metodologia",
  "apps/mastra-server/src/porteiro",
  "apps/mastra-server/src/processors",
  "apps/mastra-server/src/scheduler",
  "apps/mastra-server/src/whatsapp",
  "apps/mastra-server/src/workflows",
  "packages/channel-whatsapp/src",
  "packages/deterministic-tools/src",
  "packages/governance-db/src",
  "packages/pdf-reports/src",
  "packages/sop-engine/src/loader.ts",
  "packages/sop-engine/src/mastra-skills.ts",
  "packages/sop-engine/src/parser.ts",
  "packages/sop-engine/src/validator.ts",
  "packages/tool-registry/src",
];

function arquivosTs(relativo: string): string[] {
  const absoluto = path.join(RAIZ, relativo);
  if (statSync(absoluto).isFile()) return [relativo];
  return readdirSync(absoluto, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "__tests__" ? [] : arquivosTs(`${relativo}/${e.name}`);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [`${relativo}/${e.name}`] : [];
  });
}

/** Textos literais do arquivo, sem comentário nem caminho de import. Em `a ${x} b`, o trecho variável vira `{}`. */
function textosLiterais(origem: string, codigo: string): Texto[] {
  const textos: Texto[] = [];
  const visitar = (no: unknown): void => {
    if (Array.isArray(no)) {
      no.forEach(visitar);
      return;
    }
    if (no === null || typeof no !== "object") return;
    const { type, ...campos } = no as Record<string, unknown> & { type?: string };
    if (type === "TSLiteralType" || type === "ImportDeclaration" || type === "ExportAllDeclaration") return;
    if (type === "Literal" && typeof campos.value === "string") textos.push({ origem, texto: campos.value });
    if (type === "TemplateLiteral") {
      const partes = campos.quasis as Array<{ value: { cooked: string | null; raw: string } }>;
      textos.push({ origem, texto: partes.map((q) => q.value.cooked ?? q.value.raw).join("{}") });
    }
    Object.values(campos).forEach(visitar);
  };
  visitar(parseAst(codigo, { lang: "ts" }));
  return textos;
}

// ---------------------------------------------------------------------------
// Textos montados
// ---------------------------------------------------------------------------

function textosDosPops(): Texto[] {
  return loadCanonicalSkills({ forceReload: true }).flatMap((pop) => {
    const origem = `POP ${pop.frontmatter.name}`;
    return [pop.frontmatter.name, pop.frontmatter.description, pop.instructions, ...Object.values(pop.references)].map((texto) => ({ origem, texto }));
  });
}

interface FerramentaLida {
  description?: unknown;
  inputSchema?: unknown;
}

function textosDaFerramenta(id: string, ferramenta: FerramentaLida): Texto[] {
  const origem = `ferramenta ${id}`;
  const esquema = ferramenta.inputSchema instanceof z.ZodType ? JSON.stringify(z.toJSONSchema(ferramenta.inputSchema, { unrepresentable: "any" })) : "";
  return [String(ferramenta.description ?? ""), esquema.replace(/"\$schema":"[^"]*",?/, "")].map((texto) => ({ origem, texto }));
}

/** Instrução final e ferramentas de todos os agentes, na Máxima e numa fazenda, como o modelo recebe. */
async function textosDosAgentes(): Promise<{ textos: Texto[]; agentes: Set<string> }> {
  const config = createTestConfig({ cronTickMs: 0 });
  const store = new InMemoryGovernanceStore({ vaultKey: config.encryptionKey });
  const maxima = await store.createOrganizacao({ slug: "maxima", nome: "Máxima Agronegócios", tipo: "interna" });
  const fazenda = await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Teste", tipo: "cliente" });
  const modelo = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: () => ({ text: "ok" }) });
  const modelResolver: ModelResolver = {
    resolve: () => modelo.model as ReturnType<ModelResolver["resolve"]>,
    describe: () => ({ modelId: "anthropic/claude-scripted", family: "anthropic" }),
  };
  const runtime = await createMaximaRuntime({
    config,
    store,
    modelResolver,
    channel: { driver: new InMemoryChannelDriver({ sessions: [], allowUnsignedWebhooks: true }), queue: new InMemoryMessageQueue() },
    knownOrganizationIds: [maxima.id, fazenda.id],
  });
  const textos: Texto[] = [];
  const agentes = new Set<string>();
  try {
    for (const org of [maxima, fazenda]) {
      const papel = await store.createPapel(org.id, { nome: "Direção", nivelPermissao: 4 });
      const pessoa = await store.createUsuario(org.id, { nome: "Pessoa Teste", telefoneWhatsapp: org === maxima ? "550000000001" : "550000000002" });
      await store.atribuirPapel(org.id, pessoa.id, papel.id);
      const requestContext = buildMastraRequestContext(
        RequestContextDataSchema.parse({
          correlationId: "textos",
          organizationId: org.id,
          organizationSlug: org.slug,
          organizationTipo: org.tipo,
          userId: pessoa.id,
          userName: pessoa.nome,
          channelType: "whatsapp_dm",
          maxNivelPermissao: 4,
        }),
      );
      for (const [id, agente] of Object.entries((await runtime.agentManager.getGraph(org.id)).all)) {
        agentes.add(id);
        const origem = `agente ${id}`;
        textos.push({ origem, texto: JSON.stringify(await agente.getInstructions({ requestContext })) }, { origem, texto: agente.getDescription() });
        for (const [toolId, tool] of Object.entries(await agente.listTools({ requestContext }))) textos.push(...textosDaFerramenta(toolId, tool as FerramentaLida));
      }
    }
  } finally {
    await runtime.stop();
  }
  return { textos, agentes };
}

// ---------------------------------------------------------------------------
// Conferência
// ---------------------------------------------------------------------------

interface Liberados {
  excecoes: readonly { arquivo: string; texto: string }[];
  pendentes: readonly { arquivo: string; texto: string }[];
}
const LIBERADOS: Liberados = { excecoes: EXCECOES, pendentes: PENDENTE_DO_INTEGRADOR };
const NENHUM: Liberados = { excecoes: [], pendentes: [] };

/** Termos proibidos do texto, fora o que está liberado. O pendente também aparece no texto montado. */
function acusar({ origem, texto }: Texto, { excecoes, pendentes }: Liberados = LIBERADOS): string[] {
  if (excecoes.some((e) => e.arquivo === origem && e.texto === texto)) return [];
  const montado = !origem.endsWith(".ts");
  const resto = pendentes.filter((p) => montado || p.arquivo === origem).reduce((t, p) => t.replaceAll(p.texto, " "), texto);
  const nomeDeArquivo = origem.startsWith("packages/pdf-reports/") ? termosProibidosNoNomeDeArquivo(resto) : [];
  return [...termosProibidosAoCliente(resto), ...nomeDeArquivo].map((t) => `${origem}: ${t.termo} em "${t.trecho}"`);
}

const unicos = (xs: readonly string[]) => [...new Set(xs)].sort();

describe("textos ao cliente (sem tela, link, painel, Admin, portal ou GPS)", () => {
  const literais = FONTES_DE_RESPOSTA.flatMap(arquivosTs).flatMap((a) => textosLiterais(a, readFileSync(path.join(RAIZ, a), "utf8")));
  let agentes: Awaited<ReturnType<typeof textosDosAgentes>>;

  beforeAll(async () => {
    agentes = await textosDosAgentes();
  }, 60_000);

  it("POPs e referências", () => {
    const textos = textosDosPops();
    expect(textos.length).toBeGreaterThan(100);
    expect(unicos(textos.flatMap((t) => acusar(t)))).toEqual([]);
  });

  it("nomes dos arquivos dos POPs", () => {
    const nomes = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name, ...nomes(path.join(dir, e.name))] : [e.name]));
    const todos = nomes(path.join(RAIZ, "sops"));
    expect(todos.length).toBeGreaterThan(40);
    expect(todos.filter((n) => termosProibidosNoNomeDeArquivo(n).length > 0)).toEqual([]);
  });

  it("instrução final e ferramentas de todos os agentes do catálogo", () => {
    expect([...agentes.agentes].sort()).toEqual(AGENT_CATALOG.map((a) => a.id).sort());
    expect(unicos(agentes.textos.flatMap((t) => acusar(t)))).toEqual([]);
  });

  it("Ferramentas Determinísticas", () => {
    const textos = Object.entries(ALL_DETERMINISTIC_TOOLS).flatMap(([id, t]) => textosDaFerramenta(id, t));
    expect(unicos(textos.flatMap((t) => acusar(t)))).toEqual([]);
  });

  it("textos literais do código que produz resposta", () => {
    expect(literais.length).toBeGreaterThan(1000);
    expect(unicos(literais.flatMap((t) => acusar(t)))).toEqual([]);
  });

  it("nenhuma exceção ou pendência sobra sem uso", () => {
    const doArquivo = (arquivo: string) => literais.filter((l) => l.origem === arquivo).map((l) => l.texto);
    const semUso = [
      ...EXCECOES.filter((e) => !doArquivo(e.arquivo).includes(e.texto)),
      ...PENDENTE_DO_INTEGRADOR.filter((p) => !doArquivo(p.arquivo).some((texto) => texto.includes(p.texto))),
    ];
    expect(semUso.map((l) => `${l.arquivo}: ${l.texto}`)).toEqual([]);
    for (const { arquivo, texto } of [...EXCECOES, ...PENDENTE_DO_INTEGRADOR]) {
      expect(acusar({ origem: arquivo, texto }, NENHUM), `${texto}: item desnecessário`).not.toEqual([]);
    }
    for (const { novo } of PENDENTE_DO_INTEGRADOR) expect(termosProibidosAoCliente(novo), novo).toEqual([]);
  });

  it("acusa um texto ruim em cada fonte", () => {
    const ruim = "Abra a Tela Vermelha no painel.";
    for (const origem of ["POP x", "agente x", "ferramenta x", "apps/mastra-server/src/runtime.ts"]) {
      expect(acusar({ origem, texto: ruim }), origem).toHaveLength(2);
    }
    const ferramenta = { description: "Lê o Admin", inputSchema: z.object({ x: z.string().describe("Cole o link aqui") }) };
    expect(textosDaFerramenta("x", ferramenta).flatMap((t) => acusar(t))).toHaveLength(2);
    const codigo = 'import a from "./admin/tela.js";\nconst b = "Veja o portal"; // painel\nconst c = `Peça ao Admin ${b} hoje`;\nconst d = `${`tela`}`;';
    expect(textosLiterais("x.ts", codigo).flatMap((t) => acusar(t))).toHaveLength(3);
    expect(acusar({ origem: "packages/pdf-reports/src/nomeDoArquivo.ts", texto: "Max_TelaVermelha_X_20261222_v1.pdf" }, NENHUM)).toHaveLength(1);
  });

  it("exceção vale só para o texto inteiro e o arquivo declarado; pendente, só para o trecho", () => {
    const excecoes: Liberados = { excecoes: [{ arquivo: "a.ts", texto: "admin" }], pendentes: [] };
    expect(acusar({ origem: "a.ts", texto: "admin" }, excecoes)).toEqual([]);
    expect(acusar({ origem: "b.ts", texto: "admin" }, excecoes)).toHaveLength(1);
    expect(acusar({ origem: "a.ts", texto: "fale com o admin" }, excecoes)).toHaveLength(1);
    const pendentes: Liberados = { excecoes: [], pendentes: [{ arquivo: "a.ts", texto: "veja a tela" }] };
    expect(acusar({ origem: "a.ts", texto: "Para liberar, veja a tela." }, pendentes)).toEqual([]);
    expect(acusar({ origem: "b.ts", texto: "Para liberar, veja a tela." }, pendentes)).toHaveLength(1);
    expect(acusar({ origem: "a.ts", texto: "Para liberar, veja a tela e o painel." }, pendentes)).toHaveLength(1);
  });
});
