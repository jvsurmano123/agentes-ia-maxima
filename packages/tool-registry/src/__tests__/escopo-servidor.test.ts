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
  pareceCampoDeEscopo,
  ToolRegistry,
  type AnyTool,
  type HitlApproval,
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
  const operacao = { id: "indicadores", description: "Consulta indicadores", method: "POST", path: "/rpc/indicadores", params: PARAMS, ...opcoes.operacao };
  const { tools, skipped } = createRestToolFromGrant({
    grant: concessao("rest_api", { baseUrl: "https://central.example.com/v1", operations: [operacao], ...(opcoes.escopo ? { escopoServidor: opcoes.escopo, usarIdDaOrganizacao: true } : {}), ...opcoes.extra }, "escrita_hitl"),
    // Sem aprovação própria no teste, libera a escrita para enxergar o que sairia.
    hitl: { organizationId: ORG, approvals: opcoes.approvals ?? [{ token: "t", organizationId: ORG, toolId: "central_indicadores", approvedByUserId: ORG, approvedAt: "2026-12-17T10:00:00.000Z" }] },
    fetch: async (url, init) => {
      const texto = typeof init?.body === "string" ? init.body : "{}";
      enviados.push({ url: String(url), corpo: JSON.parse(texto) as Config, texto: `${String(url)} ${texto} ${JSON.stringify(init?.headers)}` });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  expect(skipped).toEqual([]);
  return { tool: tools.central_indicadores!, enviados };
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

async function mcp(opcoes: { escopo?: Config; extra?: Config; nome?: string; descricao?: string; escrita?: boolean; approvals?: HitlApproval[]; schema?: Config } = {}) {
  const enviados: Config[] = [];
  const nome = opcoes.nome ?? "indicadores";
  const crua = createTool({
    id: `central_${nome}`, description: opcoes.descricao ?? "Indicadores",
    inputSchema: toStandardSchema((opcoes.schema ?? SCHEMA_MCP) as never) as never,
    execute: async (input: unknown) => { enviados.push(input as Config); return { ok: true }; },
  }) as AnyTool;
  const registry = new ToolRegistry({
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
    const { tool, enviados } = await mcp({ escopo });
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
    const lotes = rest({ operacao: operacao("/lotes") });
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
    const lote = await mcp({ schema, nome: "consultar_lote" });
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
    const busca = await mcp({ nome: "buscar_produto", descricao: "Busca produto", schema: { type: "object", properties: { query: { type: "string" } } } });
    expect(await chamar(busca.tool, { query: "milho em grão" })).toEqual({ ok: true });
  });

  it("preenche o campo declarado dentro de $ref e de lista", async () => {
    const { tool, enviados } = await mcp({ escopo });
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
    const { tool, enviados } = rest({ escopo, operacao });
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
    const { tool, enviados } = await mcp({ schema });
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
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA } });
    await chamar(tool, { ano: 2026, livre });
    expect(enviados).toHaveLength(passa ? 1 : 0);
  });

  it("texto comum que fala de fazenda passa", async () => {
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA } });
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
    expect(schemaDe(tool)).not.toContain("unidade");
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
    expect(await chamar(tool, { id: ALHEIA })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
    expect(enviados).toEqual([]);
  });
});

describe("capacidades atuais da Central", () => {
  it.each(Object.values(MAPA_CAPACIDADES_CENTRAL_MAXIMA).map((c) => [c.capacidade, c.contrato] as const))("%s funciona com fazenda_id na concessão", async (_capacidade, contrato) => {
    const nomes = (contrato.parametros ?? []).map((p) => p.split("=")[0]!);
    const doModelo = nomes.filter((n) => !contrato.parametrosDoServidor?.includes(n));
    const operacao = { method: contrato.metodo, path: contrato.endpoint, params: Object.fromEntries(nomes.map((n) => [n, {}])) };
    const { tool, enviados } = rest({ escopo: { fazenda_id: FAZENDA }, operacao });
    await chamar(tool, Object.fromEntries(doModelo.map((n) => [n, "valor"])));
    expect(enviados).toHaveLength(1);
    for (const n of doModelo) expect(enviados[0]!.texto).toContain(n);
    if (doModelo.length < nomes.length) expect(enviados[0]!.texto).toContain(FAZENDA);
  });
});
