/** Fazenda, Organização e tenant de uma integração externa vêm do servidor, em REST e em MCP. */
import { standardSchemaToJSONSchema, toStandardSchema } from "@mastra/core/schema";
import { createTool } from "@mastra/core/tools";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { describe, expect, it } from "vitest";
import {
  createRestToolFromGrant,
  ehArgumentoDeTenant,
  MAPA_CAPACIDADES_CENTRAL_MAXIMA,
  McpClientPool,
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

function rest(opcoes: { escopo?: Config; operacao?: Config; approvals?: HitlApproval[] } = {}) {
  const enviados: Array<{ url: string; corpo: Config; texto: string }> = [];
  const operacao = { id: "indicadores", description: "Consulta indicadores", method: "POST", path: "/rpc/indicadores", params: PARAMS, ...opcoes.operacao };
  const { tools, skipped } = createRestToolFromGrant({
    grant: concessao("rest_api", { baseUrl: "https://central.example.com/v1", operations: [operacao], ...(opcoes.escopo ? { escopoServidor: opcoes.escopo } : {}) }, "escrita_hitl"),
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

async function mcp(opcoes: { escopo?: Config; escrita?: boolean; approvals?: HitlApproval[]; schema?: Config } = {}) {
  const enviados: Config[] = [];
  const crua = createTool({
    id: "central_indicadores", description: "Indicadores",
    inputSchema: toStandardSchema((opcoes.schema ?? SCHEMA_MCP) as never) as never,
    execute: async (input: unknown) => { enviados.push(input as Config); return { ok: true }; },
  }) as AnyTool;
  const registry = new ToolRegistry({
    mcpPool: new McpClientPool({ cleanupIntervalMs: 0, clientFactory: () => ({ listTools: async () => ({ central_indicadores: crua }), disconnect: async () => {} }) }),
  });
  const { tools } = await registry.resolveToolsForContext({
    requestContext: {
      correlationId: "corr-1", organizationId: ORG, organizationSlug: "boa-vista", organizationTipo: "cliente", targetOrganizationId: null, userId: ORG, userName: "Fulano",
      channelType: "whatsapp_dm", groupId: null, unitId: null, papeis: [], maxNivelPermissao: 4, unitScopes: [], costCenterScopes: [], carteira: [],
    },
    agentId: "zootecnista",
    grants: [concessao("mcp_http", { ...(opcoes.escrita ? {} : { readOnlyTools: ["indicadores"] }), ...(opcoes.escopo ? { escopoServidor: opcoes.escopo } : {}) }, opcoes.escrita ? "escrita_hitl" : "leitura")],
    ...(opcoes.approvals ? { hitlApprovals: opcoes.approvals } : {}),
  });
  return { tool: tools.central_indicadores!, enviados };
}

describe("nomes que escolhem o tenant", () => {
  it.each([
    "fazenda_id", "p_fazenda_id", "fazendaId", "FAZENDA_ID", "FazendaID", "fazendaid", "idFazenda", "fazenda_ids", "filtro_fazenda_id", "fazenda_id_eq", "filter[fazenda_id]", "acao.fazendaId", "fazenda", "farmId",
    "organizationId", "organization_id", "ORGANIZATION-ID", "organisationId", "organizacao_id", "organização_id", "orgId", "org", "tenant", "tenantId", "X-Tenant-Id", "tenant_slug", "p_tenant_id", "targetOrganizationId",
  ])("%s", (nome) => expect(ehArgumentoDeTenant(nome)).toBe(true));

  it.each(["id", "produtoId", "organizar", "orgao", "total_fazendas", "area_da_fazenda", "fazenda.area", "p_ano", "clienteId", "morganId", "tenantry"])("não: %s", (nome) =>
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
    ["campo e valor", { livre: { campo: "fazenda_id", valor: ALHEIA }, filtros: { campo: "fazenda_id", valor: ALHEIA } }],
  ])("recusa filtro escondido: %s", async (_nome, tentativa) => {
    for (const { tool, enviados } of [rest({ escopo }), await mcp({ escopo })]) {
      expect(await chamar(tool, { ano: 2026, p_ano: 2026, ...tentativa })).toMatchObject({ status: "ERRO_FERRAMENTA", code: "ESCOPO_DO_SERVIDOR" });
      expect(enviados).toEqual([]);
    }
  });

  it("sem valor resolvido, recusa e nada é enviado", async () => {
    for (const { tool, enviados } of [rest(), await mcp()]) {
      expect(await chamar(tool, { ano: 2026, livre: { fazenda_id: ALHEIA }, filtros: { fazenda_id: ALHEIA } })).toMatchObject({ code: "ESCOPO_DO_SERVIDOR" });
      expect(await chamar(tool, { ano: 2026 })).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
      expect(enviados).toEqual([]);
    }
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

  it("texto comum que fala de fazenda passa", async () => {
    const { tool, enviados } = await mcp({ escopo: { fazenda_id: FAZENDA } });
    const consulta = "Resumo da fazenda: chuva boa; comparar com a organização do pasto e trazer as colunas ano, fazenda_id";
    await chamar(tool, { ano: 2026, consulta });
    expect(enviados[0]).toMatchObject({ consulta });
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
