/** Fazenda, Organização e tenant de uma integração externa vêm do servidor, em REST e em MCP. */
import { standardSchemaToJSONSchema, toStandardSchema } from "@mastra/core/schema";
import { createTool } from "@mastra/core/tools";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { describe, expect, it } from "vitest";
import {
  createRestToolFromGrant,
  ehArgumentoDeTenant,
  EscopoDaConcessaoSchema,
  MAPA_CAPACIDADES_CENTRAL_MAXIMA,
  McpClientPool,
  motivoDoConfigInvalido,
  pareceCampoDeEscopo,
  ToolRegistry,
  type AnyTool,
  type HitlApproval,
  type RecusaDaConcessao,
} from "../index.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const FAZENDA = "fazenda-do-servidor";
const ALHEIA = "valor-do-modelo";
type Config = Record<string, unknown>;

function concessao(tipo: "rest_api" | "mcp_http", config: Config, modo: ConcessaoFerramenta["modo"]): ConcessaoFerramenta {
  return {
    id: "22222222-2222-4222-8222-222222222222", organizationId: ORG, agentId: null, toolKey: "central", nome: "Central",
    tipo, modo, minNivelPermissao: 0, capabilities: [], ativa: true, config,
    ...(tipo === "mcp_http" ? { endpointUrl: "https://mcp.example.com/mcp" } : {}),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const chamar = (tool: AnyTool, input: unknown): Promise<any> => tool.execute!(input as never, {} as never) as Promise<any>;
const schemaDe = (tool: AnyTool) => JSON.stringify(standardSchemaToJSONSchema(tool.inputSchema!, { io: "input" }));

/** Como o runtime entrega a ferramenta ao agente: valida pelo schema mostrado e repassa. */
const reembrulhar = (tool: AnyTool) => createTool({
  id: tool.id, description: tool.description, inputSchema: tool.inputSchema as never, execute: async (i: unknown, c: unknown) => tool.execute!(i as never, c as never),
}) as AnyTool;

const PARAMS = {
  p_fazenda_id: { type: "string", required: true },
  organizationId: { type: "string" },
  p_ano: { type: "integer" },
  filtros: { type: "object" },
  itens: { type: "array" },
  consulta: { type: "string" },
};

function rest(opcoes: { escopo?: Config; extra?: Config; operacao?: Config; approvals?: HitlApproval[] } = {}) {
  const enviados: Array<{ url: string; corpo: Config; texto: string }> = [];
  const approvals = opcoes.approvals ?? [];
  const operacao = { id: "indicadores", description: "Consulta indicadores", method: "POST", path: "/rpc/indicadores", params: PARAMS, ...opcoes.operacao };
  const { tools, skipped } = createRestToolFromGrant({
    grant: concessao("rest_api", { baseUrl: "https://central.example.com/v1", operations: [operacao], ...(opcoes.escopo ? { escopoServidor: opcoes.escopo, usarIdDaOrganizacao: true } : {}), ...opcoes.extra }, "escrita_hitl"),
    hitl: { organizationId: ORG, approvals },
    fetch: async (url, init) => {
      const texto = typeof init?.body === "string" ? init.body : "{}";
      enviados.push({ url: String(url), corpo: JSON.parse(texto) as Config, texto: `${String(url)} ${texto} ${JSON.stringify(init?.headers)}` });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  expect(skipped).toEqual([]);
  const tool = tools.central_indicadores!;
  if (opcoes.approvals) return { tool, enviados };
  // Sem aprovação própria no teste, libera cada escrita para enxergar o que sairia.
  const liberar = async (input: unknown, contexto: unknown) => {
    const pendente = await tool.execute!(input as never, contexto as never) as { status?: string; payloadHash: string };
    if (pendente.status !== "HITL_REQUIRED") return pendente;
    approvals.push({ token: `t${approvals.length}`, organizationId: ORG, toolId: "central_indicadores", payloadHash: pendente.payloadHash, approvedByUserId: ORG, approvedAt: "2026-12-17T10:00:00.000Z" });
    return tool.execute!(input as never, contexto as never);
  };
  return { tool: { ...tool, execute: liberar } as unknown as AnyTool, enviados };
}

const SCHEMA_MCP = {
  type: "object",
  properties: {
    fazenda_id: { type: "string" },
    organization_id: { type: "string" },
    ano: { type: "integer" },
    consulta: { type: "string" },
    livre: { type: "object", additionalProperties: true },
    filtro: { $ref: "#/$defs/Filtro" },
    lotes: { type: "array", items: { type: "object", properties: { fazendaId: { type: "string" }, lote: { type: "string" } }, required: ["fazendaId", "lote"] } },
  },
  required: ["fazenda_id", "ano"],
  $defs: { Filtro: { type: "object", properties: { tenantId: { type: "string" }, mes: { type: "integer" } }, required: ["tenantId"] } },
};

async function mcp(opcoes: { escopo?: Config; extra?: Config; nome?: string; descricao?: string; escrita?: boolean; approvals?: HitlApproval[]; schema?: Config; segredos?: Record<string, string>; aoRecusar?: (r: RecusaDaConcessao) => void } = {}) {
  const enviados: Config[] = [];
  const nome = opcoes.nome ?? "indicadores";
  const crua = createTool({
    id: `central_${nome}`, description: opcoes.descricao ?? "Indicadores",
    inputSchema: toStandardSchema((opcoes.schema ?? SCHEMA_MCP) as never) as never,
    execute: async (input: unknown) => { enviados.push(input as Config); return { ok: true }; },
  }) as AnyTool;
  const registry = new ToolRegistry({
    ...(opcoes.aoRecusar ? { aoRecusar: opcoes.aoRecusar } : {}),
    mcpPool: new McpClientPool({ cleanupIntervalMs: 0, clientFactory: () => ({ listTools: async () => ({ [`central_${nome}`]: crua }), disconnect: async () => {} }) }),
  });
  const { tools } = await registry.resolveToolsForContext({
    requestContext: {
      correlationId: "corr-1", organizationId: ORG, organizationSlug: "boa-vista", organizationTipo: "cliente", targetOrganizationId: null, userId: ORG, userName: "Fulano",
      channelType: "whatsapp_dm", groupId: null, unitId: null, papeis: [], maxNivelPermissao: 4, unitScopes: [], costCenterScopes: [], carteira: [],
    },
    agentId: "zootecnista",
    grants: [concessao("mcp_http", { ...(opcoes.escrita ? {} : { readOnlyTools: [nome] }), ...(opcoes.escopo ? { escopoServidor: opcoes.escopo, usarIdDaOrganizacao: true } : {}), ...opcoes.extra }, opcoes.escrita ? "escrita_hitl" : "leitura")],
    ...(opcoes.approvals ? { hitlApprovals: opcoes.approvals } : {}),
    ...(opcoes.segredos ? { decryptedSecrets: { central: opcoes.segredos } } : {}),
  });
  return { tool: tools[`central_${nome}`]!, enviados };
}

describe("nomes que escolhem o tenant", () => {
  it.each([
    "fazenda_id", "p_fazenda_id", "fazendaId", "FAZENDA_ID", "FazendaID", "fazendaid", "idFazenda", "fazenda_ids", "filtro_fazenda_id", "fazenda_id_eq", "filter[fazenda_id]", "acao.fazendaId", "fazenda", "farmId",
    "organizationId", "organization_id", "ORGANIZATION-ID", "organisationId", "organizacao_id", "organização_id", "orgId", "org", "tenant", "tenantId", "X-Tenant-Id", "tenant_slug", "p_tenant_id", "targetOrganizationId",
    "propriedade_id", "empresaId", "codigo_empresa", "filial_id", "produtor_id", "company_id", "fazendaOrigem", "fazenda_destino_id",
  ])("%s", (nome) => expect(ehArgumentoDeTenant(nome)).toBe(true));

  it.each(["id", "produtoId", "organizar", "orgao", "total_fazendas", "area_da_fazenda", "fazenda.area", "p_ano", "clienteId", "morganId", "tenantry", "propriedade", "empresa", "empresa_transportadora", "nome_empresa"])("não: %s", (nome) =>
    expect(ehArgumentoDeTenant(nome)).toBe(false));
});

const TENTATIVAS: Array<[string, Config]> = [
  ["no topo", { fazenda_id: ALHEIA, p_fazenda_id: ALHEIA }],
  ["em outra caixa", { FAZENDA_ID: ALHEIA, OrganizationID: ALHEIA }],
  ["dentro de objeto", { livre: { fazenda_id: ALHEIA }, filtros: { fazenda_id: ALHEIA } }],
  ["bem fundo, com lista", { livre: { a: [{ b: { Tenant: ALHEIA } }] }, filtros: { a: [{ b: { Tenant: ALHEIA } }] } }],
  ["em lista", { itens: [{ organization_id: ALHEIA }], lotes: [{ lote: "1", organization_id: ALHEIA }] }],
  ["com valor em objeto", { livre: { fazenda: { id: ALHEIA } }, filtros: { fazenda: { id: ALHEIA } } }],
];

describe("valor do modelo nunca chega ao destino", () => {
  const escopo = { fazenda_id: FAZENDA };

  it.each(TENTATIVAS)("REST: %s", async (_nome, tentativa) => {
    const { tool, enviados } = rest({ escopo });
    await chamar(tool, { p_ano: 2026, ...tentativa });
    expect(enviados).toHaveLength(1);
    expect(enviados[0]!.texto).not.toContain(ALHEIA);
    expect(enviados[0]!.corpo).toMatchObject({ p_fazenda_id: FAZENDA, organizationId: ORG, p_ano: 2026 });
  });

  it.each(TENTATIVAS)("MCP: %s", async (_nome, tentativa) => {
    const { tool, enviados } = await mcp({ escopo, extra: { camposDoModelo: ["lote"] } });
    await chamar(tool, { ano: 2026, ...tentativa });
    expect(enviados).toHaveLength(1);
    expect(JSON.stringify(enviados)).not.toContain(ALHEIA);
    expect(enviados[0]).toMatchObject({ fazenda_id: FAZENDA, organization_id: ORG, ano: 2026 });
  });

  it.each([
    ["JSON em texto", { consulta: JSON.stringify({ filtro: { fazenda_id: ALHEIA } }) }],
    ["SQL", { consulta: `select * from lotes where fazenda_id = '${ALHEIA}'` }],
    ["SQL com IN", { consulta: `select * from lotes where "organizationId" in ('${ALHEIA}')` }],
    ["filtro PostgREST", { consulta: `(ano.eq.2026,fazenda_id.eq.${ALHEIA})` }],
    ["query codificada", { consulta: `ano%3D2026%26tenant%3D${ALHEIA}` }],
    ["SQL com NOT IN", { consulta: `select * from lotes where fazenda_id not in ('${ALHEIA}')` }],
    ["tabela de fazendas pelo id", { consulta: `select * from fazendas where fazendas.id='${ALHEIA}'` }],
    ["tabela de fazendas pelo nome", { consulta: `select l.* from lotes l join fazendas f on true where nome='${ALHEIA}'` }],
    ["campo entre parênteses", { consulta: `(fazenda_id)='${ALHEIA}'` }],
    ["função sobre o campo", { consulta: `lower(fazenda_id)='${ALHEIA}'` }],
    ["comentário no meio do nome", { consulta: `fazenda/**/_id='${ALHEIA}'` }],
    ["codificado duas vezes", { consulta: `fazenda%255Fid%253D${ALHEIA}` }],
    ["só a projeção da coluna", { consulta: "ano, fazenda_id" }],
    ["menção simples num campo de consulta", { filtros: { where: "da fazenda vizinha" }, livre: { where: "da fazenda vizinha" } }],
    ["filtro em lista", { livre: { f: ["fazenda_id", "eq", ALHEIA] }, itens: ["fazenda_id", "eq", ALHEIA] }],
    ["filtro em lista de listas", { livre: { f: [["ano", "=", 2026], ["fazenda", "=", ALHEIA]] }, itens: [["ano", "=", 2026], ["fazenda", "=", ALHEIA]] }],
    ["campo e valor", { livre: { campo: "fazenda_id", valor: ALHEIA }, filtros: { campo: "fazenda_id", valor: ALHEIA } }],
  ])("recusa filtro escondido: %s", async (_nome, tentativa) => {
    for (const { tool, enviados } of [rest({ escopo }), await mcp({ escopo })]) {
      expect(await chamar(tool, { ano: 2026, p_ano: 2026, ...tentativa })).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_DO_SERVIDOR" });
      expect(enviados).toEqual([]);
    }
  });

  it("sem valor resolvido, recusa e nada é enviado", async () => {
    for (const { tool, enviados } of [rest(), await mcp()]) {
      expect(await chamar(tool, { ano: 2026, livre: { fazenda_id: ALHEIA }, filtros: { fazenda_id: ALHEIA } })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(await chamar(tool, { ano: 2026 })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(enviados).toEqual([]);
    }
  });

  it("campo opcional sem valor também é recusado, e o id da Organização do Max não entra sozinho", async () => {
    const operacao = { params: { organization_id: {}, ano: { type: "integer" } } };
    const schema = { type: "object", properties: { fazenda_id: { type: "string" }, ano: { type: "integer" } } };
    for (const { tool, enviados } of [rest({ operacao }), await mcp({ schema }), rest({ operacao, extra: { escopoServidor: { fazenda_id: FAZENDA } } })]) {
      expect(await chamar(tool, { ano: 2026 })).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_NAO_RESOLVIDO" });
      expect(enviados).toEqual([]);
    }
    const { tool, enviados } = rest({ operacao, extra: { usarIdDaOrganizacao: true } });
    await chamar(tool, { ano: 2026 });
    expect(enviados[0]!.corpo).toEqual({ organization_id: ORG, ano: 2026 });
  });

  it("REST: id genérico na query do recurso fazenda é do servidor; em outro recurso, do modelo", async () => {
    const operacao = (path: string) => ({ method: "GET", path, params: { id: { required: true } } });
    const sem = rest({ operacao: operacao("/fazendas") });
    expect(schemaDe(sem.tool)).not.toContain('"id"');
    expect(await chamar(sem.tool, { id: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(sem.enviados).toEqual([]);
    const com = rest({ escopo, operacao: operacao("/fazendas") });
    await chamar(com.tool, { id: ALHEIA });
    expect(com.enviados[0]!.url).toBe(`https://central.example.com/v1/fazendas?id=${FAZENDA}`);
    const lotes = rest({ operacao: operacao("/lotes"), extra: { camposDoModelo: ["id"] } });
    await chamar(lotes.tool, { id: "7" });
    expect(lotes.enviados[0]!.url).toBe("https://central.example.com/v1/lotes?id=7");
  });

  it("MCP: id genérico em ferramenta de fazenda, no topo ou aninhado, é do servidor", async () => {
    const schema = { type: "object", properties: { id: { type: "string" }, filtro: { type: "object", properties: { id: { type: "string" }, ano: { type: "integer" } } } } };
    for (const nome of ["consultar_fazenda", "getFarm", "tenant_details"]) {
      const sem = await mcp({ schema, nome });
      expect(schemaDe(sem.tool)).not.toContain('"id"');
      expect(await chamar(sem.tool, { id: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(sem.enviados).toEqual([]);
    }
    const com = await mcp({ schema, nome: "consultar_fazenda", escopo });
    await chamar(reembrulhar(com.tool), { id: ALHEIA, filtro: { id: ALHEIA, ano: 2026 } });
    expect(com.enviados).toEqual([{ id: FAZENDA, filtro: { id: FAZENDA, ano: 2026 } }]);
    const lote = await mcp({ schema, nome: "consultar_lote", extra: { camposDoModelo: ["id"] } });
    await chamar(lote.tool, { id: "7" });
    expect(lote.enviados).toEqual([{ id: "7" }]);
  });

  it("ferramenta de consulta livre só roda com a credencial declarada restrita, e ainda recusa menção à fazenda", async () => {
    const casos: Array<[string, string, string]> = [["execute_sql", "sql", "Roda uma consulta"], ["executar", "query", "Executa SQL no banco"], ["graph", "graphql", "Consulta a API"]];
    for (const [nome, campo, descricao] of casos) {
      const schema = { type: "object", properties: { [campo]: { type: "string" } }, required: [campo] };
      const sem = await mcp({ nome, descricao, schema });
      expect(await chamar(sem.tool, { [campo]: "select 1" }), nome).toMatchObject({ code: "CREDENCIAL_NAO_RESTRITA" });
      expect(sem.enviados).toEqual([]);
      const com = await mcp({ nome, descricao, schema, extra: { credencialRestrita: true } });
      expect(await chamar(com.tool, { [campo]: "select peso from lotes" })).toEqual({ ok: true });
      expect(await chamar(com.tool, { [campo]: "select id from fazendas" })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
      expect(com.enviados).toHaveLength(1);
    }
    // Instrução SQL num campo que não se anuncia como tal.
    const livre = await mcp({ escopo });
    expect(await chamar(livre.tool, { ano: 2026, livre: { texto: "SELECT peso FROM lotes" } })).toMatchObject({ code: "CREDENCIAL_NAO_RESTRITA" });
    // Busca por texto não é consulta livre.
    const busca = await mcp({ nome: "buscar_produto", descricao: "Busca produto", schema: { type: "object", properties: { query: { type: "string" } } }, extra: { camposDoModelo: ["query"] } });
    expect(await chamar(busca.tool, { query: "milho em grão" })).toEqual({ ok: true });
  });

  it("preenche o campo declarado dentro de $ref e de lista", async () => {
    const { tool, enviados } = await mcp({ escopo, extra: { camposDoModelo: ["lote"] } });
    await chamar(tool, { ano: 2026, filtro: { mes: 3 }, lotes: [{ lote: "A" }] });
    expect(enviados[0]).toMatchObject({ filtro: { mes: 3, tenantId: ORG }, lotes: [{ lote: "A", fazendaId: FAZENDA }] });
  });

  it("o tenant configurado na concessão vale mais que o id da Organização", async () => {
    const { tool, enviados } = rest({ escopo: { fazenda_id: FAZENDA, organization_id: "org-na-integracao" } });
    await chamar(tool, {});
    expect(enviados[0]!.corpo).toMatchObject({ organizationId: "org-na-integracao" });
  });

  it("REST: id genérico no caminho da fazenda, cabeçalho e lista também são do servidor", async () => {
    const operacao = {
      method: "GET", path: "/fazendas/{id}/lotes/{loteId}",
      params: { id: { required: true }, loteId: { required: true }, "X-Tenant-Id": { in: "header" }, fazenda_ids: { type: "array" } },
    };
    const { tool, enviados } = rest({ escopo, operacao, extra: { camposDoModelo: ["loteId"] } });
    expect(Object.keys((JSON.parse(schemaDe(tool)) as { properties: object }).properties)).toEqual(["loteId"]);
    await chamar(tool, { id: ALHEIA, loteId: "7", "X-Tenant-Id": ALHEIA, fazenda_ids: [ALHEIA] });
    expect(enviados[0]!.url).toBe(`https://central.example.com/v1/fazendas/${FAZENDA}/lotes/7?fazenda_ids=${FAZENDA}`);
    expect(enviados[0]!.texto).toContain(`"X-Tenant-Id":"${ORG}"`);
    expect(enviados[0]!.texto).not.toContain(ALHEIA);
  });
});

describe("schema mostrado ao modelo", () => {
  it("não traz campo de tenant, nem aninhado, e mantém o resto", async () => {
    for (const { tool } of [rest(), await mcp()]) {
      expect(schemaDe(tool)).not.toMatch(/fazenda|organiza|tenant/i);
      expect(schemaDe(tool)).toMatch(/ano/);
    }
  });

  it("ferramenta sem campo de tenant segue igual", async () => {
    const schema = { type: "object", properties: { produto: { type: "string" }, id: { type: "string" } }, required: ["produto"] };
    const { tool, enviados } = await mcp({ schema, extra: { camposDoModelo: ["id", "produto"] } });
    const entrada = { produto: "milho", id: "9" };
    expect(await chamar(tool, entrada)).toEqual({ ok: true });
    expect(enviados).toEqual([entrada]);
    expect(JSON.parse(schemaDe(tool))).toMatchObject(schema);
  });

  it.each([
    [{ observacao: "Peso médio da fazenda > 480 kg" }, true],
    [{ observacao: "Meta da fazenda = 1,2 @/mês" }, true],
    [{ busca: "manejo de pasto em fazenda de cria" }, true],
    [{ condicao_corporal: "boa na fazenda toda" }, true],
    [{ observacao: "fazenda=outra" }, false],
    [{ busca: "fazenda_id = 22" }, false],
    [{ caminho: "/fazendas/22/animais" }, false],
    [{ condicao: "fazenda igual a outra" }, false],
  ])("%j: passa? %s", async (livre, passa) => {
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA }, extra: { camposDoModelo: passa ? Object.keys(livre) : [] } });
    await chamar(tool, { ano: 2026, livre });
    expect(enviados).toHaveLength(passa ? 1 : 0);
  });

  it("texto comum que fala de fazenda passa", async () => {
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA }, extra: { camposDoModelo: ["observacao", "tags"] } });
    const livre = { observacao: "Resumo da fazenda: chuva boa, organização do pasto em dia; contato em x@fazenda.org.br", tags: ["seca", "fazenda"] };
    await chamar(tool, { ano: 2026, livre });
    expect(enviados[0]).toMatchObject({ livre });
  });

  it("reembrulhada pelo runtime (createTool com o schema mostrado), continua protegida", async () => {
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA } });
    const externa = reembrulhar(tool);
    await chamar(externa, { ano: 2026, fazenda_id: ALHEIA, livre: { fazenda_id: ALHEIA } });
    expect(enviados[0]).toMatchObject({ fazenda_id: FAZENDA, livre: { fazenda_id: FAZENDA } });
    // Os demais campos seguem validados pelo schema mostrado.
    expect(await chamar(externa, { ano: "dois mil" })).toMatchObject({ error: true });
    expect(enviados).toHaveLength(1);
  });
});

describe("escrita com Aprovação Humana", () => {
  it("quem aprova vê o valor do servidor, e a aprovação serve para a mesma chamada", async () => {
    const escopo = { fazenda_id: FAZENDA };
    const aprovado = (payloadHash: string): HitlApproval[] => [{ token: "t1", organizationId: ORG, toolId: "central_indicadores", approvedByUserId: ORG, approvedAt: "2026-12-17T10:00:00.000Z", payloadHash }];

    const pedidoRest = await chamar(rest({ escopo, approvals: [] }).tool, { p_ano: 2026, p_fazenda_id: ALHEIA });
    expect(pedidoRest).toMatchObject({ status: "HITL_REQUIRED", payload: { p_fazenda_id: FAZENDA, p_ano: 2026 } });
    const liberadaRest = rest({ escopo, approvals: aprovado(pedidoRest.payloadHash as string) });
    await chamar(reembrulhar(liberadaRest.tool), pedidoRest.payload);
    expect(liberadaRest.enviados[0]!.corpo).toMatchObject({ p_fazenda_id: FAZENDA });

    const pedidoMcp = await chamar((await mcp({ escopo, escrita: true })).tool, { ano: 2026, fazenda_id: ALHEIA });
    expect(pedidoMcp).toMatchObject({ status: "HITL_REQUIRED", payload: { fazenda_id: FAZENDA, ano: 2026 } });
    const liberadaMcp = await mcp({ escopo, escrita: true, approvals: aprovado(pedidoMcp.payloadHash as string) });
    await chamar(reembrulhar(liberadaMcp.tool), pedidoMcp.payload);
    expect(liberadaMcp.enviados[0]).toMatchObject({ fazenda_id: FAZENDA });
  });
});

describe("mapa da Central", () => {
  it("declara quais parâmetros são do servidor", () => {
    for (const { contrato, capacidade } of Object.values(MAPA_CAPACIDADES_CENTRAL_MAXIMA)) {
      const esperado = (contrato.parametros ?? []).map((p) => p.split("=")[0]!).filter((p) => /fazenda_id$/.test(p));
      expect(contrato.parametrosDoServidor, capacidade).toEqual(esperado);
    }
    expect(MAPA_CAPACIDADES_CENTRAL_MAXIMA.central_maxima_visitas!.contrato.parametrosDoServidor).toEqual(["p_fazenda_id"]);
  });
});

// ---------------------------------------------------------------------------
// Regra geral: a palavra de escopo conta em qualquer posição do nome
// ---------------------------------------------------------------------------
const NOMES_DE_ESCOPO = [
  // ordem e ligação
  "id_da_fazenda", "codigo_da_fazenda", "fazenda_selecionada", "ID da Fazenda", "id-da-fazenda", "idDaFazenda", "nomeDaFazenda", "fazenda_atual_do_usuario",
  // colados
  "codfilial", "cliente_id", "codCliente", "customerId", "account_id", "idempresa", "propriedadeid", "CODFILIAL", "IDFazenda", "cdempresa", "empresaid", "minhafazendaatual", "codcoligada", "idorg", "orgcode", "farmcode", "codprodutor", "xorgid",
  // prefixo, sufixo, plural, acento, codificação, número
  "p_empresa", "in_filial", "filtro_empresa_eq", "empresas[]", "filiais", "produtores", "Organizações", "organização_ativa", "id%5Fda%5Ffazenda", "fazenda2", "ｆazenda_escolhida",
  // idioma
  "farmSelected", "companyName", "company_code", "subsidiaryId", "hacienda", "id_finca", "sucursal", "organizacion_id", "ranch_id", "tenantRef", "inquilino",
  // abreviado ou de duplo sentido, com id
  "cod_emp", "codemp", "id_fil", "codfil", "cod_estab", "idfaz", "property_id", "branchCode",
];
const NOMES_COMUNS = [
  "observacao", "talhao", "produto", "cod_produto", "produto_ref", "produto_regional", "produtoReferencia", "id", "lote_id", "loteId", "p_ano", "p_hoje", "p_fuso", "chave", "comando", "organizar", "orgao", "organico",
  "farmacia", "farmaco_id", "morganId", "position", "requisition", "branch", "property", "faz_frio", "emprestimo", "distancia", "instancia", "filiacao", "unidade", "unidade_medida", "clienteNome", "fornecedorId", "matriz_id", "templateId", "temperatura",
];

describe("nome com palavra de escopo", () => {
  it.each(NOMES_DE_ESCOPO)("%s", (nome) => expect(pareceCampoDeEscopo(nome)).toBe(true));
  it.each(NOMES_COMUNS)("não: %s", (nome) => expect(pareceCampoDeEscopo(nome)).toBe(false));

  it.each(NOMES_DE_ESCOPO.filter((n) => /^[a-zA-Z0-9_.-]+$/.test(n)))("%s só segue com o valor da concessão, em cada lugar da chamada", async (nome) => {
    const escopo = { fazenda_id: FAZENDA };
    const lugares: Array<[Config, Config]> = [
      [{ method: "GET", path: "/lotes", params: { [nome]: {} } }, { [nome]: ALHEIA }],
      [{ method: "GET", path: `/lotes/{${nome}}`, params: { [nome]: { required: true } } }, { [nome]: ALHEIA }],
      [{ method: "GET", path: "/lotes", params: { [nome]: { in: "header" } } }, { [nome]: ALHEIA }],
      [{ params: { [nome]: {} } }, { [nome]: ALHEIA }],
      [{ params: { filtros: { type: "object" } } }, { filtros: { a: { [nome]: ALHEIA } } }],
      [{ params: { itens: { type: "array" } } }, { itens: [{ [nome]: ALHEIA }] }],
    ];
    for (const [operacao, entrada] of lugares) {
      const sem = rest({ escopo, operacao });
      const resposta = await chamar(sem.tool, entrada);
      if (sem.enviados.length > 0) expect(ehArgumentoDeTenant(nome)).toBe(true); // valor deduzido de `fazenda_id`
      else expect(resposta).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_NAO_RESOLVIDO" });
      expect(JSON.stringify(sem.enviados)).not.toContain(ALHEIA);

      const com = rest({ escopo: { ...escopo, [nome]: "exato" }, operacao });
      await chamar(com.tool, entrada);
      expect(com.enviados).toHaveLength(1);
      expect(com.enviados[0]!.texto).toContain("exato");
      expect(com.enviados[0]!.texto).not.toContain(ALHEIA);
    }
    const { tool, enviados } = await mcp({ escopo, schema: { type: "object", properties: { [nome]: { type: "string" }, livre: { type: "object" } } } });
    expect(schemaDe(tool)).not.toContain(`"${nome}"`);
    await chamar(tool, { [nome]: ALHEIA });
    await chamar(tool, { livre: { x: [{ [nome]: ALHEIA }] } });
    expect(JSON.stringify(enviados)).not.toContain(ALHEIA);
  });

  it("a recusa diz ao administrador o que declarar", async () => {
    const { tool } = rest({ escopo: { fazenda_id: FAZENDA }, operacao: { params: { id_da_fazenda: {} } } });
    const { mensagem } = await chamar(tool, { id_da_fazenda: ALHEIA });
    expect(mensagem).toMatch(/"id_da_fazenda".*declare o nome exato em config\.escopoServidor\.$/);
    // Sem o modelo citar o campo, a integração poderia responder por todas: também não segue.
    expect(await chamar(tool, {})).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
  });
});

describe("texto, filtro e caminho", () => {
  const livreMcp = () => mcp({ escopo: { fazenda_id: FAZENDA }, extra: { credencialRestrita: true } });
  it.each<[string, Config]>([
    ["SQL", { consulta: `select * from lotes where codfilial = '${ALHEIA}'` }],
    ["SQL com palavra solta", { consulta: `select * from lotes where empresa = '${ALHEIA}'` }],
    ["PostgREST", { consulta: `id_da_fazenda.eq.${ALHEIA}` }],
    ["query", { livre: { texto: `ano=2026&idempresa=${ALHEIA}` } }],
    ["query com palavra solta", { livre: { texto: `ano=2026&filial=${ALHEIA}` } }],
    ["codificado", { livre: { texto: `id%255Fda%255Ffazenda%253D${ALHEIA}` } }],
    ["JSON em texto", { livre: { texto: JSON.stringify({ a: [{ codfilial: ALHEIA }] }) } }],
    ["caminho", { livre: { texto: `/empresas/${ALHEIA}/lotes` } }],
    ["caminho relativo", { livre: { texto: "filiais/22/lotes" } }],
    ["campo e valor", { livre: { campo: "empresa", valor: ALHEIA } }],
    ["campo escrito por extenso", { livre: { coluna: "ID da fazenda", valor: ALHEIA } }],
    ["lista", { livre: { f: ["codfilial", "eq", ALHEIA] } }],
    ["lista com operador antes", { livre: { f: ["=", "empresa", 22] } }],
  ])("não segue: %s", async (_nome, entrada) => {
    const { tool, enviados } = await livreMcp();
    expect(await chamar(tool, { ano: 2026, ...entrada })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
    expect(enviados).toEqual([]);
  });

  it.each<[Config]>([
    [{ livre: { observacao: "A empresa entregou 3 cargas; produtor satisfeito, filial de apoio avisada." } }],
    [{ livre: { observacao: "Preço: R$ 300 na propriedade vizinha" } }],
    [{ consulta: "preço do milho por produtor" }],
    [{ livre: { nome: "Empresa Exemplo", cargo: "motorista" } }],
    [{ livre: { tags: ["empresa", "seca"] } }],
    [{ livre: { site: "https://exemplo.com/company/sobre" } }],
  ])("texto comum segue: %j", async (entrada) => {
    const { tool, enviados } = await livreMcp();
    expect(await chamar(tool, { ano: 2026, ...entrada })).toEqual({ ok: true });
    expect(enviados[0]).toMatchObject(entrada);
  });

  it("texto longo é lido em tempo curto", async () => {
    const { tool, enviados } = await livreMcp();
    const inicio = Date.now();
    for (const texto of ["a".repeat(100_000), "palavra_solta ".repeat(8_000), "a.b-".repeat(25_000)]) await chamar(tool, { ano: 2026, livre: { texto } });
    expect(enviados).toHaveLength(3);
    expect(Date.now() - inicio).toBeLessThan(5_000);
  });

  it.each(["/empresas/{id}", "/filiais/{codigo}", "/fazendas/detalhe/{id}", "/fazendas/por-id/{x}", "/fazenda-{id}/lotes"])("caminho %s", async (path) => {
    const nome = /\{(\w+)\}/.exec(path)![1]!;
    const { tool, enviados } = rest({ operacao: { method: "GET", path, params: { [nome]: { required: true } } } });
    expect(schemaDe(tool)).not.toContain(`"${nome}"`);
    expect(await chamar(tool, { [nome]: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
    const com = rest({ escopo: { [nome]: "exato" }, operacao: { method: "GET", path, params: { [nome]: { required: true } } } });
    await chamar(com.tool, { [nome]: ALHEIA });
    expect(com.enviados[0]!.url).toBe(`https://central.example.com/v1${path.replace(/\{\w+\}/, "exato")}`);
  });

  it("o id de uma ferramenta de fazenda é do servidor mesmo com campo de outra família ao lado", async () => {
    const schema = { type: "object", properties: { id: { type: "string" }, organization_id: { type: "string" }, nome: { type: "string" } } };
    const { tool, enviados } = await mcp({ schema, nome: "consultar_fazenda", escopo: { fazenda_id: FAZENDA, nome: "nome-do-servidor" } });
    await chamar(tool, { id: ALHEIA, nome: ALHEIA });
    expect(enviados).toEqual([{ id: FAZENDA, organization_id: ORG, nome: "nome-do-servidor" }]);
  });
});

describe("ferramenta com escopo declarado", () => {
  const schema = {
    type: "object",
    properties: { fazenda_id: { type: "string" }, unidade: { type: "string" }, livre: { type: "object" }, fechado: { type: "object", properties: { ano: { type: "integer" } } } },
  };
  const escopo = { fazenda_id: FAZENDA };

  it("só recebe do modelo os campos do schema", async () => {
    for (const { tool, enviados } of [await mcp({ schema, escopo }), rest({ escopo, operacao: { params: { fazenda_id: {}, unidade: {}, livre: { type: "object" } } } })]) {
      const resposta = await chamar(tool, { alvo: ALHEIA });
      expect(resposta).toMatchObject({ status: "ERRO_FERRAMENTA", code: "CAMPO_NAO_DECLARADO" });
      expect(resposta.mensagem).toContain('"alvo"');
      expect(enviados).toEqual([]);
      await chamar(tool, { unidade: "kg" });
      expect(enviados).toHaveLength(1);
    }
    const { tool, enviados } = await mcp({ schema, escopo });
    expect(await chamar(tool, { fechado: { ano: 2026, qualquer: ALHEIA } })).toMatchObject({ code: "CAMPO_NAO_DECLARADO" });
    expect(enviados).toEqual([]);
  });

  it.each(["unidade", "alvo", "target_id", "codunidade", "loja", "workspaceId", "cnpj", "emp"])("no conteúdo livre, %s precisa estar na concessão", async (nome) => {
    const { tool, enviados } = await mcp({ schema, escopo });
    expect(await chamar(tool, { livre: { [nome]: ALHEIA } })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
    const liberado = await mcp({ schema, escopo, extra: { camposDoModelo: [nome] } });
    await chamar(liberado.tool, { livre: { [nome]: "kg" } });
    expect(liberado.enviados).toEqual([{ fazenda_id: FAZENDA, livre: { [nome]: "kg" } }]);
  });

  it("se nenhum campo recebe o escopo, o nome vago do schema também precisa estar na concessão", async () => {
    const soVago = { type: "object", properties: { unidade: { type: "string" }, ano: { type: "integer" } } };
    const { tool, enviados } = await mcp({ schema: soVago, escopo });
    expect(schemaDe(tool)).toContain("unidade"); // à vista, porque pode levar uma medida
    expect(await chamar(tool, { ano: 2026, unidade: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(await chamar(tool, { ano: 2026 })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
    const fixo = await mcp({ schema: soVago, escopo: { unidade: "u-1" } });
    await chamar(fixo.tool, { ano: 2026, unidade: ALHEIA });
    expect(fixo.enviados).toEqual([{ ano: 2026, unidade: "u-1" }]);
    const medida = await mcp({ schema: soVago, escopo, extra: { camposDoModelo: ["unidade"] } });
    await chamar(medida.tool, { ano: 2026, unidade: "kg" });
    expect(medida.enviados).toEqual([{ ano: 2026, unidade: "kg" }]);
  });

  it("a palavra usada na concessão vale também nas variações do nome", async () => {
    for (const nome of ["loja_id", "codloja", "lojas", "id_da_loja"]) {
      const { tool, enviados } = await mcp({ schema: { type: "object", properties: { cod_loja: {}, [nome]: {} } }, escopo: { cod_loja: "7" } });
      expect(await chamar(tool, { [nome]: ALHEIA }), nome).toEqual(nome === "codloja" ? { ok: true } : expect.objectContaining({ code: "ESCOPO_NAO_RESOLVIDO" }));
      expect(JSON.stringify(enviados)).not.toContain(ALHEIA);
    }
  });
});

describe("camposDoModelo", () => {
  it("libera o nome exato que fala de fazenda sem escolher uma", async () => {
    const operacao = { params: { fazenda_id: {}, area_da_fazenda: { type: "number" }, empresa_transportadora: {} } };
    const escopo = { fazenda_id: FAZENDA };
    const entrada = { area_da_fazenda: 480, empresa_transportadora: "Transportes Exemplo" };
    expect(await chamar(rest({ escopo, operacao }).tool, entrada)).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    const { tool, enviados } = rest({ escopo, operacao, extra: { camposDoModelo: ["area_da_fazenda", "empresa_transportadora"] } });
    await chamar(tool, entrada);
    expect(enviados[0]!.corpo).toEqual({ ...entrada, fazenda_id: FAZENDA });
  });

  it("não entrega ao modelo o campo que escolhe a fazenda ou a Organização", async () => {
    for (const nome of ["fazenda_id", "id_da_fazenda", "organizationId", "tenant", "codfilial", "codigo_da_organizacao"]) {
      expect(EscopoDaConcessaoSchema.safeParse({ camposDoModelo: [nome] }).success, nome).toBe(false);
    }
    // O `id` de uma ferramenta de fazenda continua do servidor.
    const { tool, enviados } = rest({ operacao: { method: "GET", path: "/fazendas/{id}", params: { id: { required: true } } }, extra: { camposDoModelo: ["id"] } });
    const recusado = await chamar(tool, { id: ALHEIA });
    expect(recusado).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
    // Nesses casos, declarar em `camposDoModelo` não adianta: a mensagem não sugere.
    expect(recusado.mensagem).not.toContain("camposDoModelo");
    const deFazenda = await mcp({ nome: "consultar_fazenda", schema: { type: "object", properties: { id: { type: "string" }, nome: { type: "string" } } } });
    expect((await chamar(deFazenda.tool, { id: "1" })).mensagem).toMatch(/"id".*escopoServidor\.$/);
  });
});

describe("capacidades atuais da Central", () => {
  it.each(Object.values(MAPA_CAPACIDADES_CENTRAL_MAXIMA).map((c) => [c.capacidade, c.contrato] as const))("%s funciona com fazenda_id na concessão", async (_capacidade, contrato) => {
    const nomes = (contrato.parametros ?? []).map((p) => p.split("=")[0]!);
    const doModelo = nomes.filter((n) => !contrato.parametrosDoServidor?.includes(n));
    const operacao = { method: contrato.metodo, path: contrato.endpoint, params: Object.fromEntries(nomes.map((n) => [n, {}])) };
    const { tool, enviados } = rest({ escopo: { fazenda_id: FAZENDA }, operacao, extra: { camposDoModelo: doModelo.map((n) => `indicadores.${n}`) } });
    await chamar(tool, Object.fromEntries(doModelo.map((n) => [n, "valor"])));
    expect(enviados).toHaveLength(1);
    for (const n of doModelo) expect(enviados[0]!.texto).toContain(n);
    if (doModelo.length < nomes.length) expect(enviados[0]!.texto).toContain(FAZENDA);
  });
});

// ---------------------------------------------------------------------------
// Chamada sem valor do servidor: identificador do modelo precisa de declaração
// ---------------------------------------------------------------------------
const IDENTIFICADORES = [
  "id", "retiro_id", "imovel_id", "imovelId", "unidade_negocio_id", "id_unidade_produtiva", "matriz_id", "location_id", "codigo", "cod_centro", "codlocal", "loteid", "idlote", "imovel_uuid",
  "cnpj", "cpf_cnpj", "cpf_titular", "inscricao_estadual", "loja", "workspace", "dono", "IMOVEL_ID", "im\u00f3vel_id",
];
const COM_ESCOPO = { escopo: { fazenda_id: FAZENDA } };

describe("identificador do modelo", () => {
  it.each(IDENTIFICADORES)("%s só segue com valor do servidor na chamada, declaração ou credencial restrita", async (nome) => {
    const schema = { type: "object", properties: { [nome]: { type: "string" }, livre: { type: "object" }, itens: { type: "array" } } };
    for (const opcoes of [{}, COM_ESCOPO]) {
      for (const entrada of [{ [nome]: "x-1" }, { livre: { a: [{ [nome]: "x-1" }] } }, { itens: [{ [nome]: "x-1" }] }]) {
        const sem = await mcp({ ...opcoes, schema });
        expect(await chamar(sem.tool, entrada)).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_NAO_RESOLVIDO" });
        expect(sem.enviados).toEqual([]);
        for (const extra of [{ camposDoModelo: [nome] }, { camposDoModelo: [`indicadores.${nome}`] }]) {
          const com = await mcp({ ...opcoes, schema, extra });
          await chamar(com.tool, entrada);
          expect(com.enviados).toEqual([entrada]);
        }
      }
    }
    const restrita = await mcp({ schema, extra: { credencialRestrita: true } });
    await chamar(restrita.tool, { [nome]: "x-1" });
    expect(restrita.enviados).toHaveLength(1);
  });

  it("numérico, com valor do servidor num campo da ferramenta ou num cabeçalho da concessão", async () => {
    const lote_id = { type: "integer" };
    const { tool, enviados } = rest({ ...COM_ESCOPO, operacao: { params: { fazenda_id: {}, lote_id } } });
    await chamar(tool, { lote_id: 7 });
    expect(enviados[0]!.corpo).toEqual({ fazenda_id: FAZENDA, lote_id: 7 });
    const cabecalho = rest({ operacao: { params: { lote_id } }, extra: { staticHeaders: { "X-Tenant-Id": "t-1" } } });
    await chamar(cabecalho.tool, { lote_id: 7 });
    expect(cabecalho.enviados).toHaveLength(1);
    const semCabecalho = rest({ operacao: { params: { lote_id } } });
    expect(await chamar(semCabecalho.tool, { lote_id: 7 })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(semCabecalho.enviados).toEqual([]);
  });

  it("MCP: cabeçalho de Organização fixado na concessão", async () => {
    const schema = { type: "object", properties: { lote_id: { type: "integer" } } };
    const com = await mcp({ schema, extra: { headersFromSecrets: { "X-Tenant-Id": "tenant" } }, segredos: { tenant: "t-1", idioma: "pt" } });
    expect(await chamar(com.tool, { lote_id: 7 })).toEqual({ ok: true });
    const sem = await mcp({ schema, extra: { headersFromSecrets: { "X-Idioma": "idioma" } }, segredos: { tenant: "t-1", idioma: "pt" } });
    expect(await chamar(sem.tool, { lote_id: 7 })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(sem.enviados).toEqual([]);
  });

  it("MCP: id de consultar_fazenda é do servidor", async () => {
    const schema = { type: "object", properties: { id: { type: "string" } } };
    const { tool, enviados } = await mcp({ schema, nome: "consultar_fazenda", extra: { camposDoModelo: ["id", "consultar_fazenda.id"] } });
    expect(schemaDe(tool)).not.toContain('"id"');
    expect(await chamar(tool, { id: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
  });

  it("o valor que o modelo faz entrar em conteúdo livre não conta como valor da ferramenta", async () => {
    const schema = { type: "object", properties: { imovel_id: { type: "string" }, livre: { type: "object" } } };
    const { tool, enviados } = await mcp({ ...COM_ESCOPO, schema });
    expect(await chamar(tool, { imovel_id: "x-1", livre: { fazenda_id: "y" } })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
  });

  it.each<[Config]>([
    [{ livre: { consulta: "imovel_id=22&ano=2026" } }],
    [{ livre: { consulta: JSON.stringify({ a: { imovel_id: 22 } }) } }],
    [{ livre: { campo: "imovel_id", valor: 22 } }],
    [{ livre: { f: ["imovel_id", "eq", "22"] } }],
    [{ livre: { f: ["imovel_id", 22] } }],
    [{ livre: { f: ["imovel_id", "22"] } }],
    ...["imovel_id = 22", "imovel_id: 22", "imovel_id.eq.22", "imovel_id in (22)", "imovel_id IN (22)", "\"imovel_id\" = 22", "imovelId = 22", "cnpj = 123", "ano = 2026 and imovel_id >= 22", "https://site.example.com/lotes?imovel_id=22"].map(
      (texto): [Config] => [{ livre: { consulta: texto } }],
    ),
  ])("também dentro de texto e filtro: %j", async (entrada) => {
    const schema = { type: "object", properties: { livre: { type: "object" } } };
    const { tool, enviados } = await mcp({ schema, extra: { camposDoModelo: ["consulta", "campo", "valor", "f"] } });
    expect(await chamar(tool, entrada)).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
  });

  it.each(["cod: 445", "CNPJ: 12.345.678/0001-90", "Peso alvo = 480 kg", "id do brinco conferido", "https://site.example.com/pagina?id=3", "Pesar lote 3 = 40 bois", "O lote_id está na planilha"])("texto comum segue: %j", async (texto) => {
    const schema = { type: "object", properties: { livre: { type: "object" } } };
    const { tool, enviados } = await mcp({ schema, extra: { camposDoModelo: ["texto"] } });
    await chamar(tool, { livre: { texto } });
    expect(enviados).toEqual([{ livre: { texto } }]);
  });

  it("a recusa diz os campos e onde declarar; `ferramenta.campo` vale só nela", async () => {
    const schema = { type: "object", properties: { lote_id: { type: "string" }, codigo: { type: "string" } } };
    const { mensagem } = await chamar((await mcp({ schema })).tool, { lote_id: "7", codigo: "9" });
    expect(mensagem).toMatch(/"lote_id", "codigo".*"indicadores\.lote_id", "indicadores\.codigo" em config\.camposDoModelo.*config\.escopoServidor.*config\.credencialRestrita/);
    const outra = await mcp({ schema, extra: { camposDoModelo: ["consultar_lote.lote_id"] } });
    expect(await chamar(outra.tool, { lote_id: "7" })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
  });

  it.each(["idade", "ideia", "covid", "grid", "codorna", "observacao", "produto", "mes", "data_inicio", "valor", "raca"])("%s não é identificador", async (nome) => {
    const { tool, enviados } = await mcp({ schema: { type: "object", properties: { [nome]: { type: "integer" } } } });
    await chamar(tool, { [nome]: 3 });
    expect(enviados).toHaveLength(1);
  });
});

describe("ferramenta que acha fazendas ou Organizações", () => {
  it("termo de busca, data e limite", async () => {
    const schema = { type: "object", properties: { termo: { type: "string" }, desde: { type: "string" }, limite: { type: "integer" } } };
    for (const nome of ["buscar_fazenda", "listFarms", "propriedade_busca", "procurar_organizacao"]) {
      const { tool, enviados } = await mcp({ ...COM_ESCOPO, schema, nome });
      expect(await chamar(tool, { termo: "Boa" }), nome).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(enviados).toEqual([]);
      await chamar(tool, { desde: "2026-12-01", limite: 3 });
      expect(enviados).toHaveLength(1);
      const com = await mcp({ ...COM_ESCOPO, schema, nome, extra: { camposDoModelo: [`${nome}.termo`] } });
      await chamar(com.tool, { termo: "Boa" });
      expect(com.enviados).toHaveLength(1);
    }
    for (const campo of ["busca", "q"]) {
      const { tool, enviados } = rest({ ...COM_ESCOPO, operacao: { method: "GET", path: "/fazendas", params: { [campo]: {} } } });
      expect(await chamar(tool, { [campo]: "Boa" })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(enviados).toEqual([]);
    }
  });
});

describe("recurso escolhido pelo valor", () => {
  it.each(["fazendas", "Fazendas", "fazendas.json", "%66azendas", "empresa", "filiais", "tenants"])("caminho livre com %s", async (recurso) => {
    const operacao = { method: "GET", path: "/{recurso}/{chave}", params: { recurso: {}, chave: {} } };
    for (const extra of [{}, { camposDoModelo: ["recurso", "chave"] }]) {
      const { tool, enviados } = rest({ ...COM_ESCOPO, operacao, extra });
      expect(await chamar(tool, { recurso, chave: "22" })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
      expect(enviados).toEqual([]);
      await chamar(tool, { recurso: "lotes", chave: "22" });
      expect(enviados).toHaveLength("camposDoModelo" in extra ? 1 : 0);
    }
    const lista = rest({ operacao: { ...operacao, params: { recurso: { type: "array" }, chave: {} } } });
    expect(await chamar(lista.tool, { recurso: [recurso], chave: "22" })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
    const restrita = rest({ operacao, extra: { credencialRestrita: true } });
    await chamar(restrita.tool, { recurso: "fazendas", chave: "22" });
    expect(restrita.enviados).toHaveLength(1);
  });

  const APONTAM: unknown[] = [
    { tipo: "fazenda", id: "22" }, { table: "fazendas", id: "22" }, { table: "fazendas" }, { recurso: "empresas", slug: "x" }, { filtro: "empresa", valor: "22" }, { on: "filial", value: 22 }, { variavel: "empresa", igual: "22" },
    ["empresa", "22"], ["fazenda", 22], ["empresa", "boa-vista"], "fazendas/boa-vista/animais", "empresas/22",
  ];
  it.each(APONTAM.map((alvo) => [alvo]))("conteúdo livre: %j", async (alvo) => {
    const { tool, enviados } = await mcp(COM_ESCOPO);
    expect(await chamar(tool, { ano: 2026, livre: { b: { a: alvo } } })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
    expect(enviados).toEqual([]);
  });

  it.each<[Config]>([
    [{ tags: ["fazenda", "seca"] }], [{ tags: ["empresa", "transporte", "frete"] }], [{ tipo: "empresa", nome: "Nutrimax" }], [{ observacao: "empresa/fornecedor ligou" }], [{ arquivo: "/docs/fazenda/relatorio.pdf" }],
    [{ observacao: "fazenda:Boa Vista" }], [{ observacao: "Produtor:João" }], [{ observacao: "With help from the farm team" }], [{ observacao: "Tarefas: pesar o lote; mostrar a tabela" }],
  ])("segue: %j", async (livre) => {
    const { tool, enviados } = await mcp({ ...COM_ESCOPO, extra: { camposDoModelo: Object.keys(livre) } });
    expect(await chamar(tool, { ano: 2026, livre })).toEqual({ ok: true });
    expect(enviados[0]).toMatchObject({ livre });
  });
});

describe("o que a concessão pode entregar ao modelo", () => {
  it.each([
    "fazenda_selecionada", "minhafazendaatual", "fazenda_atual", "nomeDaFazenda", "fazenda_atual_do_usuario", "organização_ativa", "tenantRef", "slugdafazenda", "fazenda_escolhida", "cnpj_fazenda", "idempresa", "codcoligada", "propriedadeid",
    "consultar_lote.fazenda_id", "consultar_lote.fazenda_atual",
  ])("não: %s", (nome) => expect(EscopoDaConcessaoSchema.safeParse({ camposDoModelo: [nome] }).success).toBe(false));

  it.each(["area_da_fazenda", "total_fazendas", "distancia_fazenda", "empresa_transportadora", "cliente_id", "lote_id", "unidade", "consultar_lote.id", "comando.acao", "consultar_fazendas_vizinhas.lote_id"])("sim: %s", (nome) =>
    expect(EscopoDaConcessaoSchema.safeParse({ camposDoModelo: [nome] }).success).toBe(true));

  it("`ferramenta.campo` aceita campo com ponto no nome", async () => {
    const operacao = { params: { "documento.tipo": {} } };
    for (const [campo, segue] of [["indicadores.documento.tipo", 1], ["outra.documento.tipo", 0]] as const) {
      const { tool, enviados } = rest({ operacao, extra: { camposDoModelo: [campo] } });
      await chamar(tool, { "documento.tipo": "meta" });
      expect(enviados).toHaveLength(segue);
    }
  });

  it("um nome com ponto não abre o campo de fazenda", async () => {
    const operacao = { params: { "minhafazenda.id": {}, ano: {} } };
    const { tool, enviados } = rest({ operacao, extra: { camposDoModelo: ["minhafazenda.id"] } });
    expect(await chamar(tool, { "minhafazenda.id": ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
  });
});

describe("texto comum em campo de texto", () => {
  const FRASES = ["Reformar a cerca do pasto 3", "Reformar a cerca da fazenda", "Contratar empresa para limpar bebedouro", "Organização do curral", "Meta da fazenda: 480 kg", "Pesar lote 3 = 40 bois da filial"];
  it.each(FRASES)("registro de ação: %s", async (descricao) => {
    const operacao = { path: "/functions/v1/registrar-acao", params: { chave: {}, id: {}, comando: { type: "object" } } };
    const entrada = { chave: "k1", id: "a1", comando: { tipo: "criar", acao: { descricao, responsavel: "Fulano", prazo: "2026-12-30" } } };
    for (const opcoes of [{}, COM_ESCOPO]) {
      const { tool, enviados } = rest({ ...opcoes, operacao, extra: { camposDoModelo: ["chave", "id", "tipo", "descricao", "responsavel"].map((n) => `indicadores.${n}`) } });
      await chamar(tool, entrada);
      expect(enviados.map((e) => e.corpo)).toEqual([entrada]);
    }
  });

  const schema = { type: "object", properties: { fazenda_id: { type: "string" }, consulta: { type: "string" }, criterio: { type: "string" }, filtro: { type: "string" } } };
  it.each([
    ["consulta", "peso médio da fazenda em outubro", true], ["consulta", "quantos bois tem na fazenda", true], ["criterio", "cerca da fazenda pronta", true],
    ["consulta", "fazenda = 22", false], ["consulta", "peso where fazenda", false], ["consulta", "fazenda:Boa Vista", false], ["consulta", "peso from fazendas", false], ["filtro", "da fazenda vizinha", false],
  ])("%s com %j: segue? %s", async (campo, texto, segue) => {
    const { tool, enviados } = await mcp({ ...COM_ESCOPO, schema, extra: { camposDoModelo: segue ? [campo] : [] } });
    await chamar(tool, { [campo]: texto });
    expect(enviados).toHaveLength(segue ? 1 : 0);
  });

  it("campo declarado leva texto comum, mas não consulta livre nem o campo da fazenda", async () => {
    const abrir = () => mcp({ ...COM_ESCOPO, schema, extra: { camposDoModelo: ["filtro"] } });
    const { tool, enviados } = await abrir();
    await chamar(tool, { filtro: "óleo da fazenda = 3 latas" });
    expect(enviados).toHaveLength(1);
    expect(await chamar(tool, { filtro: "select * from lotes" })).toMatchObject({ code: "CREDENCIAL_NAO_RESTRITA" });
    expect(await chamar(tool, { filtro: "fazenda_id = 22" })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
    expect(enviados).toHaveLength(1);
  });

  it.each([
    "id_da_fazenda=22", "codigo_da_fazenda=22", "fazenda_selecionada=22", "codfilial=22", "idempresa=22", "propriedadeid=22",
    "id_da_fazenda.eq.22", "codfilial.eq.22", JSON.stringify({ id_da_fazenda: 22 }), JSON.stringify([{ codfilial: 22 }]), "/empresas/22/lotes",
  ])("campo declarado não leva a escolha da fazenda dentro do texto: %s", async (filtro) => {
    const { tool, enviados } = await mcp({ ...COM_ESCOPO, schema, extra: { camposDoModelo: ["filtro"] } });
    expect(await chamar(tool, { filtro })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
    expect(enviados).toEqual([]);
  });
});

describe("parâmetros aceitos e recusados por tipo", () => {
  const NOMES = ["produto", "observacao", "talhao", "safra", "categoria"];

  it.each(NOMES)("texto: %s, em REST e em MCP", async (nome) => {
    const schema = { type: "object", properties: { fazenda_id: { type: "string" }, [nome]: { type: "string" }, livre: { type: "object" } } };
    const abrir = (extra: Config) => [
      () => mcp({ ...COM_ESCOPO, schema, extra }),
      () => mcp({ schema: { type: "object", properties: { [nome]: {}, livre: { type: "object" } } }, extra }),
      async () => rest({ ...COM_ESCOPO, operacao: { params: { fazenda_id: {}, [nome]: {}, livre: { type: "object" } } }, extra }),
      async () => rest({ operacao: { params: { [nome]: { in: "query" }, livre: { type: "object" } } }, extra }),
    ];
    for (const entrada of [{ [nome]: "22" }, { livre: { a: [{ [nome]: "22" }] } }, { livre: { [nome]: ["22"] } }, { livre: { [nome]: 22 } }]) {
      for (const montar of abrir({})) {
        const { tool, enviados } = await montar();
        const resposta = await chamar(tool, entrada);
        expect(resposta).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_NAO_RESOLVIDO" });
        expect(resposta.mensagem).toContain(`acrescente "indicadores.${nome}" em config.camposDoModelo`);
        expect(enviados).toEqual([]);
      }
      for (const extra of [{ camposDoModelo: [`indicadores.${nome}`] }, { credencialRestrita: true }]) {
        for (const montar of abrir(extra)) {
          const { tool, enviados } = await montar();
          await chamar(tool, entrada);
          expect(enviados).toHaveLength(1);
        }
      }
    }
  });

  it.each<[string, Config, unknown]>([["texto", {}, "22"], ["número", { type: "integer" }, 22], ["data", {}, "2026-12-01"]])("caminho: %s", async (_tipo, param, valor) => {
    const operacao = { method: "GET", path: "/x/{trecho}/lotes", params: { trecho: { ...param, required: true }, fazenda_id: {} } };
    const { tool, enviados } = rest({ ...COM_ESCOPO, operacao });
    expect(await chamar(tool, { trecho: valor })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
    const declarado = rest({ ...COM_ESCOPO, operacao, extra: { camposDoModelo: ["trecho"] } });
    await chamar(declarado.tool, { trecho: valor });
    expect(declarado.enviados[0]!.url).toContain(`/x/${String(valor)}/lotes?fazenda_id=${FAZENDA}`);
  });

  it("data, número e sim ou não", async () => {
    const schema = { type: "object", properties: { desde: { type: "string" }, limite: { type: "integer" }, peso: { type: ["number", "null"] }, ativo: { type: "boolean" } } };
    const { tool, enviados } = await mcp({ schema });
    const entrada = { desde: "2026-12-01", limite: 10, peso: 480.5, ativo: true };
    await chamar(tool, entrada);
    expect(enviados).toEqual([entrada]);
  });
});

describe("aviso de recusa", () => {
  it("leva o código e a concessão, em REST e em MCP; chamada aceita não avisa", async () => {
    const recusas: RecusaDaConcessao[] = [];
    const { tools } = createRestToolFromGrant({
      grant: concessao("rest_api", { baseUrl: "https://central.example.com", path: "/lotes", params: { talhao: {} }, camposDoModelo: [] }, "leitura"),
      fetch: async () => new Response("{}"),
      aoRecusar: (r) => void recusas.push(r),
    });
    await chamar(tools.central!, { talhao: "3" });
    await chamar(tools.central!, {});
    const { tool } = await mcp({ schema: { type: "object", properties: { talhao: { type: "string" } } }, aoRecusar: (r) => void recusas.push(r) });
    await chamar(tool, { talhao: "3" });
    const base = { organizationId: ORG, concessaoId: "22222222-2222-4222-8222-222222222222", code: "ESCOPO_NAO_RESOLVIDO" };
    expect(recusas).toEqual([{ ...base, toolId: "central" }, { ...base, toolId: "central_indicadores" }]);
  });
});

describe("motivoDoConfigInvalido", () => {
  it.each(["rest_api", "mcp_http", "mcp_stdio"] as const)("%s: diz o campo; válido ou vazio, null", (tipo) => {
    expect(motivoDoConfigInvalido({ tipo, config: { camposDoModelo: ["fazenda_atual"] } })).toMatch(/^config\.camposDoModelo\.0: .*escopoServidor/);
    expect(motivoDoConfigInvalido({ tipo, config: { camposDoModelo: ["produto"], escopoServidor: { fazenda_id: "f-1" } } })).toBeNull();
    expect(motivoDoConfigInvalido({ tipo })).toBeNull();
  });

  it("cada tipo tem o seu formato", () => {
    expect(motivoDoConfigInvalido({ tipo: "deterministic", config: { toolIds: ["*"] } })).toBeNull();
    expect(motivoDoConfigInvalido({ tipo: "rest_api", config: { liberacao: { pagar: { campo: "valor" } } } })).toContain("config.liberacao.pagar");
  });
});

describe("medida, consulta curta e tamanho", () => {
  it.each(["kg", "sc", "@", "L", "ha", "cab", "Cabeças", "celsius", "kg/dia", "kg/ha", "@/ha", "R$/@", "UA/ha", "mg/kg", "R$ / kg", "kg por dia", "frasco", "ampolas", "balde", "quilos", "bag", "galão", "vidro", "comprimidos"])("unidade %s segue", async (unidade) => {
    const itens = [{ produto: "sal", unidade, quantidade: 3 }];
    const pedido = rest({ ...COM_ESCOPO, operacao: { params: { fazenda_id: {}, itens: { type: "array" } } }, extra: { camposDoModelo: ["produto", "quantidade"] } });
    await chamar(pedido.tool, { itens });
    expect(pedido.enviados[0]!.corpo).toEqual({ fazenda_id: FAZENDA, itens });
    for (const opcoes of [{}, COM_ESCOPO]) {
      const { tool, enviados } = await mcp({ ...opcoes, schema: { type: "object", properties: { cidade: { type: "string" }, unidade: { type: "string" } } }, extra: { camposDoModelo: ["cidade"] } });
      await chamar(reembrulhar(tool), { cidade: "Cuiabá", unidade });
      expect(enviados).toEqual([{ cidade: "Cuiabá", unidade }]);
      expect(await chamar(tool, { cidade: "Cuiabá", unidade: "U1" })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    }
  });

  it.each([
    "-- a\nselect * from lotes", "/* a */ select * from lotes", "# q\n{ lotes { peso } }", "{ lotes(ano: 2026) { peso } }", "table lotes", "TABLE lotes;", "show tables", "select pesos()", "select 1", "values (1)", "call pesos()", "set role dono",
    "set app.x = 'y'; table lotes", "with l as (table lotes) select 1", "peso; -- b\n table lotes", "copy lotes to stdout",
  ])("consulta livre sem credencial restrita não segue: %j", async (texto) => {
    const { tool, enviados } = await mcp(COM_ESCOPO);
    expect(await chamar(tool, { ano: 2026, livre: { texto } })).toMatchObject({ code: "CREDENCIAL_NAO_RESTRITA" });
    expect(enviados).toEqual([]);
  });

  it("texto acima do limite é recusado sem ser lido", async () => {
    const { tool, enviados } = await mcp(COM_ESCOPO);
    const inicio = Date.now();
    for (const livre of [{ t: "/a".repeat(2_000_000) }, { t: Array.from({ length: 300 }, () => "a:".repeat(1_000)) }]) {
      expect(await chamar(tool, { ano: 2026, livre })).toMatchObject({ code: "TEXTO_LONGO_DEMAIS" });
    }
    expect(Date.now() - inicio).toBeLessThan(500);
    expect(enviados).toEqual([]);
  });

  it.each(["/a", "a:", "id", "fazenda", "atual", "from ", "with a", "{a", "--\n", "/*", ";", "select ", "A:Aa", "{a("])("texto no limite tem custo baixo: %j", async (pedaco) => {
    const { tool } = await mcp(COM_ESCOPO);
    const inicio = Date.now();
    for (const campo of ["texto", "consulta"]) await chamar(tool, { ano: 2026, livre: { [campo]: pedaco.repeat(Math.floor(110_000 / pedaco.length)) } });
    await chamar(tool, { ano: 2026, livre: { texto: Array.from({ length: 14_000 }, (_, i) => `/a${i}`).join("") } });
    expect(Date.now() - inicio).toBeLessThan(6_000);
  });
});
