import { createTool } from "@mastra/core/tools";
import {
  MissingToolSignalSchema,
  type ConcessaoFerramenta,
  type NivelPermissao,
  type RequestContextData,
} from "@maxima/shared-types";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";
import {
  createIngestionTools,
  createPluggyHttpClient,
  createPluggyTools,
  createRestToolFromGrant,
  DEFAULT_MCP_TIMEOUT_MS,
  hashPayload,
  McpClientPool,
  McpPoolCapacityError,
  parseExtratoCsv,
  parseExtratoOfx,
  parseNfeXml,
  parseValorMonetario,
  prepararMidiaCampo,
  ToolRegistry,
  validarChaveNfe,
  VERIFICAR_FERRAMENTA_TOOL_ID,
  type AnyTool,
  type FetchLike,
  type HitlApproval,
  type McpClientFactory,
  type McpClientLike,
  type PluggyClient,
} from "../index.js";

// ============================================================================ fixtures

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
let seq = 0;
const uuid = () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++seq).padStart(12, "0")}`;

function ctx(nivel: NivelPermissao, organizationId = ORG_A): RequestContextData {
  return {
    correlationId: "corr-1",
    organizationId,
    organizationSlug: "fazenda-boa-vista",
    organizationTipo: "cliente",
    targetOrganizationId: null,
    userId: USER,
    userName: "Fulano",
    channelType: "whatsapp_dm",
    groupId: null,
    unitId: null,
    papeis: [],
    maxNivelPermissao: nivel,
    unitScopes: [],
    costCenterScopes: [],
    carteira: [],
  };
}

function grant(partial: Partial<ConcessaoFerramenta> & Pick<ConcessaoFerramenta, "toolKey" | "tipo">): ConcessaoFerramenta {
  return {
    id: uuid(),
    organizationId: ORG_A,
    agentId: null,
    nome: partial.toolKey,
    modo: "leitura",
    minNivelPermissao: 0,
    capabilities: [],
    config: {},
    ativa: true,
    ...partial,
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(tool: AnyTool | undefined, input: unknown): Promise<any> {
  expect(tool, "tool deveria existir").toBeDefined();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return tool!.execute!(input as any, {} as any);
}

function approval(partial: Partial<HitlApproval> & Pick<HitlApproval, "toolId" | "payloadHash">): HitlApproval {
  return {
    token: `tok-${uuid()}`,
    organizationId: ORG_A,
    approvedByUserId: USER,
    approvedAt: "2026-12-17T10:00:00.000Z",
    ...partial,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

interface FakeMcp extends McpClientLike {
  disconnect: Mock<() => Promise<void>>;
  listTools: Mock<() => Promise<Record<string, AnyTool>>>;
  id: string;
}

function fakeMcpFactory(toolsFor: (args: { serverName: string }) => Record<string, AnyTool> = () => ({})) {
  const created: FakeMcp[] = [];
  const factory: McpClientFactory = (args) => {
    const client: FakeMcp = {
      id: args.id,
      listTools: vi.fn<() => Promise<Record<string, AnyTool>>>(async () => toolsFor(args)),
      disconnect: vi.fn<() => Promise<void>>(async () => {}),
    };
    created.push(client);
    return client;
  };
  return { factory, created };
}

const httpDef = (token = "t1") => ({
  url: new URL("https://mcp.example.com/mcp"),
  requestInit: { headers: { authorization: `Bearer ${token}` } },
});

// ============================================================================ McpClientPool

describe("McpClientPool", () => {
  it("usa 15s por padrão em cada requisição MCP (consultas reais por túnel passam de 3,5s)", async () => {
    const timeouts: Array<number | undefined> = [];
    const { factory } = fakeMcpFactory();
    const pool = new McpClientPool({
      clientFactory: (args) => {
        timeouts.push(args.timeoutMs);
        return factory(args);
      },
      cleanupIntervalMs: 0,
    });
    await pool.acquire(ORG_A, "maxsync_local", httpDef());
    await pool.acquire(ORG_A, "outro_mcp", httpDef(), { timeoutMs: 40_000 });
    expect(timeouts).toEqual([DEFAULT_MCP_TIMEOUT_MS, 40_000]);
    expect(DEFAULT_MCP_TIMEOUT_MS).toBe(15_000);
    await pool.disposeAll();
  });

  let clock = 0;
  const now = () => clock;
  beforeEach(() => {
    clock = 1_000;
  });

  it("reutiliza o cliente por organizationId:toolKey e isola Organizações", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, cleanupIntervalMs: 0 });
    const a1 = await pool.acquire(ORG_A, "central-maxima", httpDef());
    const a2 = await pool.acquire(ORG_A, "central-maxima", httpDef());
    const b1 = await pool.acquire(ORG_B, "central-maxima", httpDef());
    expect(a1).toBe(a2);
    expect(b1).not.toBe(a1);
    expect(created).toHaveLength(2);
    expect(pool.size).toBe(2);
    expect(pool.keys().sort()).toEqual([`${ORG_A}:central-maxima`, `${ORG_B}:central-maxima`].sort());
  });

  it("deduplica aquisições concorrentes para a mesma chave", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, cleanupIntervalMs: 0 });
    const [x, y] = await Promise.all([
      pool.acquire(ORG_A, "maxsync", httpDef()),
      pool.acquire(ORG_A, "maxsync", httpDef()),
    ]);
    expect(x).toBe(y);
    expect(created).toHaveLength(1);
  });

  it("expira clientes ociosos pelo TTL e recria na próxima aquisição", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, ttlMs: 1_000, cleanupIntervalMs: 0 });
    await pool.acquire(ORG_A, "erp-ob", httpDef());
    clock += 500;
    await pool.acquire(ORG_A, "erp-ob", httpDef()); // renova lastUsedAt
    clock += 900;
    expect(pool.has(ORG_A, "erp-ob")).toBe(true);
    clock += 200;
    expect(pool.has(ORG_A, "erp-ob")).toBe(false);
    const again = await pool.acquire(ORG_A, "erp-ob", httpDef());
    expect(created).toHaveLength(2);
    expect(created[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(again).toBe(created[1]);
  });

  it("evictExpired remove apenas os ociosos", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, ttlMs: 1_000, cleanupIntervalMs: 0 });
    await pool.acquire(ORG_A, "old", httpDef());
    clock += 800;
    await pool.acquire(ORG_A, "fresh", httpDef());
    clock += 300;
    expect(await pool.evictExpired()).toBe(1);
    expect(created[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(created[1]!.disconnect).not.toHaveBeenCalled();
    expect(pool.keys()).toEqual([`${ORG_A}:fresh`]);
  });

  it("evictOrganization desconecta somente a Organização alvo", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, cleanupIntervalMs: 0 });
    await pool.acquire(ORG_A, "a1", httpDef());
    await pool.acquire(ORG_A, "a2", httpDef());
    await pool.acquire(ORG_B, "b1", httpDef());
    expect(await pool.evictOrganization(ORG_A)).toBe(2);
    expect(created[0]!.disconnect).toHaveBeenCalled();
    expect(created[1]!.disconnect).toHaveBeenCalled();
    expect(created[2]!.disconnect).not.toHaveBeenCalled();
    expect(pool.keys()).toEqual([`${ORG_B}:b1`]);
  });

  it("recria o cliente quando a definição muda (rotação de segredo)", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, cleanupIntervalMs: 0 });
    await pool.acquire(ORG_A, "erp", httpDef("old"));
    await pool.acquire(ORG_A, "erp", httpDef("new"));
    expect(created).toHaveLength(2);
    expect(created[0]!.disconnect).toHaveBeenCalledTimes(1);
    expect(created[0]!.id).not.toBe(created[1]!.id);
    expect(created[1]!.id).toContain(`${ORG_A}:erp`);
  });

  it("respeita maxClients com evicção LRU ou erro", async () => {
    const { factory, created } = fakeMcpFactory();
    const lru = new McpClientPool({ clientFactory: factory, now, maxClients: 2, cleanupIntervalMs: 0 });
    await lru.acquire(ORG_A, "x", httpDef());
    clock += 10;
    await lru.acquire(ORG_A, "y", httpDef());
    clock += 10;
    await lru.acquire(ORG_A, "x", httpDef()); // x passa a ser o mais recente
    clock += 10;
    await lru.acquire(ORG_A, "z", httpDef());
    expect(lru.size).toBe(2);
    expect(lru.keys().sort()).toEqual([`${ORG_A}:x`, `${ORG_A}:z`]);
    expect(created[1]!.disconnect).toHaveBeenCalled();

    const strict = new McpClientPool({ clientFactory: factory, now, maxClients: 1, onCapacity: "throw", cleanupIntervalMs: 0 });
    await strict.acquire(ORG_A, "x", httpDef());
    await expect(strict.acquire(ORG_A, "y", httpDef())).rejects.toBeInstanceOf(McpPoolCapacityError);
  });

  it("disposeAll desconecta tudo e bloqueia novas aquisições", async () => {
    const { factory, created } = fakeMcpFactory();
    const pool = new McpClientPool({ clientFactory: factory, now, cleanupIntervalMs: 0 });
    await pool.acquire(ORG_A, "a", httpDef());
    await pool.acquire(ORG_B, "b", httpDef());
    await pool.disposeAll();
    expect(pool.size).toBe(0);
    expect(created.every((c) => c.disconnect.mock.calls.length === 1)).toBe(true);
    await expect(pool.acquire(ORG_A, "a", httpDef())).rejects.toThrow(/descartado/);
  });

  it("limpeza periódica remove expirados automaticamente", async () => {
    vi.useFakeTimers();
    try {
      const { factory, created } = fakeMcpFactory();
      let t = 0;
      const pool = new McpClientPool({ clientFactory: factory, now: () => t, ttlMs: 1_000, cleanupIntervalMs: 500 });
      await pool.acquire(ORG_A, "a", httpDef());
      t = 2_000;
      await vi.advanceTimersByTimeAsync(600);
      expect(pool.size).toBe(0);
      expect(created[0]!.disconnect).toHaveBeenCalled();
      await pool.disposeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("aplica backoff curto após falha de conexão e limpa ao expirar, evict ou trocar fingerprint", async () => {
    let t = 1_000;
    const pool = new McpClientPool({ now: () => t, failureBackoffMs: 5_000, cleanupIntervalMs: 0 });
    pool.markFailed(ORG_A, "maxsync", "fp-1", "ENOTFOUND");
    expect(pool.getRecentFailure(ORG_A, "maxsync", "fp-1")).toBe("ENOTFOUND");
    expect(pool.getRecentFailure(ORG_A, "maxsync", "fp-2")).toBeNull();
    pool.markFailed(ORG_A, "maxsync", "fp-1", "ENOTFOUND");
    t += 5_000;
    expect(pool.getRecentFailure(ORG_A, "maxsync", "fp-1")).toBeNull();
    pool.markFailed(ORG_A, "maxsync", "fp-1", "ENOTFOUND");
    await pool.evict(ORG_A, "maxsync");
    expect(pool.getRecentFailure(ORG_A, "maxsync", "fp-1")).toBeNull();
  });
});

// ============================================================================ ToolRegistry

function mcpTools(): Record<string, AnyTool> {
  return {
    central_maxima_consultar_lotes: createTool({
      id: "central_maxima_consultar_lotes",
      description: "Consulta lotes de confinamento",
      inputSchema: z.object({ unidade: z.string() }),
      mcp: { annotations: { readOnlyHint: true } },
      execute: async ({ unidade }) => ({ unidade, lotes: [{ id: "L1", cabecas: 120 }] }),
    }) as AnyTool,
    central_maxima_registrar_pesagem: createTool({
      id: "central_maxima_registrar_pesagem",
      description: "Registra pesagem de lote",
      inputSchema: z.object({ loteId: z.string(), pesoMedio: z.number() }),
      execute: async (input) => ({ registrado: true, ...input }),
    }) as AnyTool,
  };
}

describe("ToolRegistry — filtragem estrita e sinal de ferramenta ausente", () => {
  const detTools: Record<string, AnyTool> = {
    calcularGMD: createTool({
      id: "calcularGMD",
      description: "GMD",
      inputSchema: z.object({ pesoInicial: z.number(), pesoFinal: z.number(), dias: z.number() }),
      execute: async (i) => ({ gmd: (i.pesoFinal - i.pesoInicial) / i.dias }),
    }) as AnyTool,
    calcularMargem: createTool({
      id: "calcularMargem",
      description: "Margem",
      execute: async () => ({ margem: 0 }),
    }) as AnyTool,
  };

  function newRegistry() {
    const { factory, created } = fakeMcpFactory(() => mcpTools());
    const pool = new McpClientPool({ clientFactory: factory, cleanupIntervalMs: 0 });
    return { registry: new ToolRegistry({ mcpPool: pool }), pool, created };
  }

  it("sempre inclui verificar_ferramenta_disponivel, mesmo sem concessões", async () => {
    const { registry } = newRegistry();
    const res = await registry.resolveToolsForContext({ requestContext: ctx(4), agentId: "fazenda-confinamento", grants: [] });
    expect(Object.keys(res.tools)).toEqual([VERIFICAR_FERRAMENTA_TOOL_ID]);
    const out = await run(res.tools[VERIFICAR_FERRAMENTA_TOOL_ID], { capacidade: "extrato_bancario" });
    expect(out.code).toBe("FERRAMENTA_NAO_CONCEDIDA");
    expect(out.disponivel).toBe(false);
    expect(out.motivo).toBe("nao_concedida");
    expect(out.organizationId).toBe(ORG_A);
    expect(MissingToolSignalSchema.safeParse(out).success).toBe(true);
    expect(out.instrucaoAgente).toMatch(/NÃO invente/);
  });

  it("isola por organizationId: concessões de outra Organização nunca aparecem", async () => {
    const { registry } = newRegistry();
    const res = await registry.resolveToolsForContext({
      requestContext: ctx(4),
      agentId: "fazenda-confinamento",
      grants: [
        grant({ organizationId: ORG_B, toolKey: "ingestao", tipo: "ingestion_pipeline", capabilities: ["nfe"] }),
        grant({ organizationId: ORG_B, toolKey: "gmd", tipo: "deterministic", config: { toolIds: ["calcularGMD"] } }),
      ],
      deterministicTools: detTools,
    });
    expect(Object.keys(res.tools)).toEqual([VERIFICAR_FERRAMENTA_TOOL_ID]);
    expect(res.skipped).toEqual([]); // nenhum rastro da outra Organização
    expect(res.checkCapability("nfe").disponivel).toBe(false);
  });

  it("filtra por agentId (null = todos) e por concessão ativa", async () => {
    const { registry } = newRegistry();
    const grants = [
      grant({ toolKey: "ingestao", tipo: "ingestion_pipeline", agentId: null, config: { tools: ["ingerir_xml_nfe"] } }),
      grant({ toolKey: "gmd", tipo: "deterministic", agentId: "fazenda-confinamento", config: { toolIds: ["calcularGMD"] } }),
      grant({ toolKey: "margem", tipo: "deterministic", agentId: "max-proposta-margem", config: { toolIds: ["calcularMargem"] }, capabilities: ["margem"] }),
      grant({ toolKey: "extratos", tipo: "ingestion_pipeline", ativa: false, config: { tools: ["ingerir_extrato_csv_ofx"] }, capabilities: ["extrato"] }),
    ];
    const res = await registry.resolveToolsForContext({
      requestContext: ctx(2),
      agentId: "fazenda-confinamento",
      grants,
      deterministicTools: detTools,
    });
    expect(Object.keys(res.tools).sort()).toEqual(["calcularGMD", "ingerir_xml_nfe", VERIFICAR_FERRAMENTA_TOOL_ID].sort());
    expect(res.checkCapability("margem")).toMatchObject({ disponivel: false, motivo: "agente_nao_autorizado" });
    expect(res.checkCapability("extrato")).toMatchObject({ disponivel: false, motivo: "concessao_inativa" });
    expect(res.checkCapability("calcularGMD")).toMatchObject({ disponivel: true, ferramentas: ["calcularGMD"] });
    const gmd = await run(res.tools.calcularGMD, { pesoInicial: 300, pesoFinal: 390, dias: 60 });
    expect(gmd.gmd).toBeCloseTo(1.5);
  });

  it("Nível 0 não acessa ferramentas de escrita de Nível 3", async () => {
    const { registry } = newRegistry();
    const pluggyClient: PluggyClient = {
      listAccounts: vi.fn(async () => []),
      getRecipient: vi.fn(), getAccount: vi.fn(),
      listTransactions: vi.fn(),
      createPaymentRequest: vi.fn(),
    };
    const reg = new ToolRegistry({ pluggyClientFactory: () => pluggyClient });
    const grants = [
      grant({
        toolKey: "pluggy-pagamentos",
        tipo: "open_finance_pluggy",
        modo: "escrita_hitl",
        minNivelPermissao: 3,
        capabilities: ["pagamento_bancario"],
        config: { itemIds: ["item-1"] },
      }),
    ];
    const low = await reg.resolveToolsForContext({ requestContext: ctx(0), agentId: "max-caixa-orcamento", grants });
    expect(low.tools.pluggy_iniciar_pagamento).toBeUndefined();
    expect(low.tools.pluggy_listar_contas).toBeUndefined();
    const sig = await run(low.tools[VERIFICAR_FERRAMENTA_TOOL_ID], { capacidade: "pagamento_bancario" });
    expect(sig).toMatchObject({ code: "FERRAMENTA_NAO_CONCEDIDA", motivo: "nivel_insuficiente" });
    expect(low.skipped.map((s) => s.reason)).toContain("NIVEL_INSUFICIENTE");

    const high = await reg.resolveToolsForContext({ requestContext: ctx(3), agentId: "max-caixa-orcamento", grants });
    expect(high.tools.pluggy_iniciar_pagamento).toBeDefined();
    expect(high.meta.pluggy_iniciar_pagamento).toMatchObject({ operacao: "escrita", hitlGuarded: true, acaoIrreversivel: "pagamento_bancario" });
    expect(high.checkCapability("pagamento_bancario").disponivel).toBe(true);
    await registry.dispose();
  });

  it("requiredCapabilities ausentes viram MissingToolSignal", async () => {
    const { registry } = newRegistry();
    const res = await registry.resolveToolsForContext({
      requestContext: ctx(2),
      agentId: "fazenda-controladoria-matricial",
      grants: [grant({ toolKey: "ingestao", tipo: "ingestion_pipeline", capabilities: ["extrato_csv"] })],
      requiredCapabilities: ["extrato_csv", "erp_ob_custos"],
    });
    expect(res.missing).toHaveLength(1);
    expect(MissingToolSignalSchema.parse(res.missing[0])).toMatchObject({
      code: "FERRAMENTA_NAO_CONCEDIDA",
      requestedCapability: "erp_ob_custos",
      organizationId: ORG_A,
    });
  });

  it("rejeita RequestContext inválido (fail-closed)", async () => {
    const { registry } = newRegistry();
    await expect(
      registry.resolveToolsForContext({
        requestContext: { ...ctx(4), organizationId: "nao-e-uuid" },
        agentId: "x",
        grants: [],
      }),
    ).rejects.toThrow(/RequestContext inválido/);
  });

  it("concessão determinística sem tool registrada é sinalizada, não inventada", async () => {
    const { registry } = newRegistry();
    const res = await registry.resolveToolsForContext({
      requestContext: ctx(2),
      agentId: "a",
      grants: [grant({ toolKey: "farol", tipo: "deterministic", config: { toolIds: ["classificarFarolPasto"] } })],
      deterministicTools: detTools,
    });
    expect(res.tools.classificarFarolPasto).toBeUndefined();
    expect(res.skipped[0]!.reason).toBe("FERRAMENTA_DETERMINISTICA_NAO_REGISTRADA");
  });

  describe("MCP via pool", () => {
    const mcpGrant = (modo: "leitura" | "escrita_hitl") =>
      grant({
        toolKey: "central_maxima",
        tipo: "mcp_http",
        modo,
        endpointUrl: "https://central.maxima.example/mcp",
        capabilities: ["lotes"],
        config: { auth: { tipo: "bearer", secretKey: "token" }, camposDoModelo: ["consultar_lotes.unidade", "registrar_pesagem.loteId"] },
      });

    it("modo leitura expõe só tools readOnly e injeta o token no MCPClient", async () => {
      const definitions: unknown[] = [];
      const { factory } = fakeMcpFactory(() => mcpTools());
      const pool = new McpClientPool({
        clientFactory: (args) => {
          definitions.push(args.definition);
          return factory(args);
        },
        cleanupIntervalMs: 0,
      });
      const registry = new ToolRegistry({ mcpPool: pool });
      const g = mcpGrant("leitura");
      const res = await registry.resolveToolsForContext({
        requestContext: ctx(1),
        agentId: "fazenda-confinamento",
        grants: [g],
        decryptedSecrets: { [g.id]: { token: "segredo-123" } },
      });
      expect(res.tools.central_maxima_consultar_lotes).toBeDefined();
      expect(res.tools.central_maxima_registrar_pesagem).toBeUndefined();
      expect(res.checkCapability("central_maxima_registrar_pesagem")).toMatchObject({ motivo: "escrita_nao_concedida" });
      expect((definitions[0] as { requestInit: { headers: Record<string, string> } }).requestInit.headers.authorization).toBe(
        "Bearer segredo-123",
      );
      expect(pool.has(ORG_A, "central_maxima")).toBe(true);
      const out = await run(res.tools.central_maxima_consultar_lotes, { unidade: "U1" });
      expect(out.lotes).toHaveLength(1);
    });

    it("escrita_hitl devolve HITL_REQUIRED e só executa com token aprovado (uso único)", async () => {
      const { registry } = newRegistry();
      const g = mcpGrant("escrita_hitl");
      const secrets = { [g.id]: { token: "x" } };
      const base = { requestContext: ctx(3), agentId: "fazenda-confinamento", grants: [g], decryptedSecrets: secrets };

      const res = await registry.resolveToolsForContext(base);
      const payload = { loteId: "L1", pesoMedio: 412.5 };
      const pending = await run(res.tools.central_maxima_registrar_pesagem, payload);
      expect(pending).toMatchObject({ status: "HITL_REQUIRED", executado: false, toolId: "central_maxima_registrar_pesagem", payload });
      expect(pending.payloadHash).toBe(hashPayload(payload));

      const ok = approval({ toolId: "central_maxima_registrar_pesagem", payloadHash: pending.payloadHash });
      const approved = await registry.resolveToolsForContext({ ...base, hitlApprovals: [ok] });
      expect(await run(approved.tools.central_maxima_registrar_pesagem, { ...payload, pesoMedio: 999 })).toMatchObject({
        status: "HITL_REQUIRED",
      }); // payload diferente do aprovado
      expect(await run(approved.tools.central_maxima_registrar_pesagem, payload)).toMatchObject({ registrado: true });
      expect(await run(approved.tools.central_maxima_registrar_pesagem, payload)).toMatchObject({ status: "HITL_REQUIRED" });
    });

    it("aprovação de outra Organização ou expirada não libera escrita", async () => {
      const { registry } = newRegistry();
      const g = mcpGrant("escrita_hitl");
      const payload = { loteId: "L1", pesoMedio: 1 };
      const daPesagem = { toolId: "central_maxima_registrar_pesagem", payloadHash: hashPayload(payload) };
      const res = await registry.resolveToolsForContext({
        requestContext: ctx(3),
        agentId: "a",
        grants: [g],
        decryptedSecrets: { [g.id]: { token: "x" } },
        hitlApprovals: [approval({ ...daPesagem, organizationId: ORG_B }), approval({ ...daPesagem, expiresAt: "2000-01-01T00:00:00.000Z" })],
      });
      expect(await run(res.tools.central_maxima_registrar_pesagem, payload)).toMatchObject({
        status: "HITL_REQUIRED",
      });
    });

    it("servidor MCP fora do ar é sinalizado como indisponível e removido do pool", async () => {
      const pool = new McpClientPool({
        clientFactory: () => ({
          listTools: async () => {
            throw new Error("ECONNREFUSED");
          },
          disconnect: async () => {},
        }),
        cleanupIntervalMs: 0,
      });
      const registry = new ToolRegistry({ mcpPool: pool });
      const g = mcpGrant("leitura");
      const res = await registry.resolveToolsForContext({
        requestContext: ctx(1),
        agentId: "a",
        grants: [g],
        decryptedSecrets: { [g.id]: { token: "x" } },
      });
      expect(res.checkCapability("lotes")).toMatchObject({ code: "FERRAMENTA_NAO_CONCEDIDA", motivo: "indisponivel" });
      expect(pool.size).toBe(0);
    });

    it("segredo ausente no cofre impede a conexão (fail-closed)", async () => {
      const { registry, created } = newRegistry();
      const res = await registry.resolveToolsForContext({ requestContext: ctx(1), agentId: "a", grants: [mcpGrant("leitura")] });
      expect(created).toHaveLength(0);
      expect(res.skipped[0]!.reason).toBe("SEGREDO_AUSENTE");
    });
  });

  describe("verificar_ferramenta_disponivel — casamento por família (catálogo × concessão)", () => {
    const leitura = (id: string) =>
      createTool({
        id,
        description: id,
        mcp: { annotations: { readOnlyHint: true } },
        execute: async () => ({ ok: true }),
      }) as AnyTool;
    const maxsyncTools = () => ({
      maxsync_local_maxsync_contexto: leitura("maxsync_local_maxsync_contexto"),
      maxsync_local_pecuaria_pesagens_lote: leitura("maxsync_local_pecuaria_pesagens_lote"),
      maxsync_local_confinamento_leituras_cocho: leitura("maxsync_local_confinamento_leituras_cocho"),
    });
    const maxsyncGrant = (partial: Partial<ConcessaoFerramenta> = {}) =>
      grant({
        toolKey: "maxsync_local",
        tipo: "mcp_http",
        endpointUrl: "https://maxsync.example/mcp",
        capabilities: ["pesagens_gmd", "confinamento"],
        config: { auth: { tipo: "bearer", secretKey: "token" } },
        ...partial,
      });

    async function resolver(grants: ConcessaoFerramenta[], agentId = "max-integracoes-dados") {
      const { factory } = fakeMcpFactory(() => maxsyncTools());
      const registry = new ToolRegistry({ mcpPool: new McpClientPool({ clientFactory: factory, cleanupIntervalMs: 0 }) });
      return registry.resolveToolsForContext({
        requestContext: ctx(4),
        agentId,
        grants,
        decryptedSecrets: Object.fromEntries(grants.map((g) => [g.id, { token: "t" }])),
      });
    }

    it("nomes do catálogo/POPs casam com a concessão `maxsync_local` (caso real do Playground)", async () => {
      const res = await resolver([maxsyncGrant()]);
      for (const cap of ["maxsync", "MaxSync", "maxsync_rebanho_inventario", "maxsync_pesagens", "maxsync_confinamento_tratos"]) {
        expect(res.checkCapability(cap), cap).toMatchObject({ disponivel: true });
      }
      const pesagens = res.checkCapability("maxsync_pesagens");
      expect(pesagens.disponivel && pesagens.ferramentas[0]).toBe("maxsync_local_pecuaria_pesagens_lote");
      const tratos = res.checkCapability("maxsync_confinamento_tratos");
      expect(tratos.disponivel && tratos.ferramentas[0]).toBe("maxsync_local_confinamento_leituras_cocho");
      // A tool do agente devolve o mesmo resultado.
      const out = await run(res.tools[VERIFICAR_FERRAMENTA_TOOL_ID], { capacidade: "maxsync_pesagens" });
      expect(out.disponivel).toBe(true);
    });

    it("o nome exato continua valendo (toolKey, capacidade e id de ferramenta)", async () => {
      const res = await resolver([maxsyncGrant()]);
      expect(res.checkCapability("maxsync_local")).toMatchObject({ disponivel: true });
      expect(res.checkCapability("pesagens_gmd")).toMatchObject({ disponivel: true });
      expect(res.checkCapability("maxsync_local_maxsync_contexto")).toMatchObject({
        disponivel: true,
        ferramentas: ["maxsync_local_maxsync_contexto"],
      });
    });

    it("não cruza famílias e, na negativa, lista o que está concedido", async () => {
      const res = await resolver([maxsyncGrant()]);
      const out = res.checkCapability("erp_estoque_mp");
      expect(out).toMatchObject({ disponivel: false, motivo: "nao_concedida" });
      if (out.disponivel) throw new Error("deveria estar indisponível");
      expect(out.capacidadesDisponiveis).toEqual(expect.arrayContaining(["maxsync_local", "pesagens_gmd"]));
      expect(out.capacidadesDisponiveis).not.toContain(VERIFICAR_FERRAMENTA_TOOL_ID);
      expect(out.instrucaoAgente).toMatch(/NÃO invente/);
    });

    it("família de concessão bloqueada mantém o motivo do bloqueio", async () => {
      const inativa = await resolver([maxsyncGrant({ ativa: false })]);
      expect(inativa.checkCapability("maxsync_pesagens")).toMatchObject({ disponivel: false, motivo: "concessao_inativa" });
      const outroAgente = await resolver([maxsyncGrant({ agentId: "fazenda-confinamento" })]);
      expect(outroAgente.checkCapability("maxsync")).toMatchObject({ disponivel: false, motivo: "agente_nao_autorizado" });
    });

    it("concessões determinísticas não formam família", async () => {
      const { registry } = newRegistry();
      const res = await registry.resolveToolsForContext({
        requestContext: ctx(4),
        agentId: "a",
        grants: [grant({ toolKey: "gmd", tipo: "deterministic", config: { toolIds: ["calcularGMD"] } })],
        deterministicTools: detTools,
      });
      expect(res.checkCapability("calcularGMD")).toMatchObject({ disponivel: true });
      expect(res.checkCapability("gmd_projetado")).toMatchObject({ disponivel: false });
    });
  });
});

// ============================================================================ Pluggy

describe("Adapter Pluggy (Open Finance)", () => {
  function fakeClient(): PluggyClient & { createPaymentRequest: ReturnType<typeof vi.fn> } {
    return {
      listAccounts: vi.fn(async (itemId: string) => [
        { id: "acc-1", itemId, type: "BANK", subtype: "CHECKING_ACCOUNT", name: "Conta Corrente", number: "1234-5", balance: 15000.456, currencyCode: "BRL" },
      ]),
      getAccount: vi.fn(async (id: string) => ({ id, itemId: id === "acc-1" ? "item-1" : "item-de-outro" })),
      listTransactions: vi.fn(async () => ({
        results: [
          { id: "t1", date: "2026-12-01T00:00:00.000Z", description: "Venda de bois", amount: 50000, type: "CREDIT" },
          { id: "t2", date: "2026-12-02T00:00:00.000Z", description: "Diesel", amount: 1200.5, type: "DEBIT" },
        ],
        total: 2,
        page: 1,
        totalPages: 1,
      })),
      getRecipient: vi.fn(async () => ({ name: "Fornecedor Exemplo Ltda" })),
      createPaymentRequest: vi.fn(async () => ({ id: "pr-1", paymentUrl: "https://pay.pluggy.ai/pr-1", status: "CREATED" })),
    };
  }

  const pluggyGrant = (modo: "leitura" | "escrita_hitl" = "leitura", minNivelPermissao: NivelPermissao = 0) =>
    grant({ toolKey: "pluggy", tipo: "open_finance_pluggy", modo, minNivelPermissao, config: { itemIds: ["item-1"] } });

  it("lista contas e consulta extrato apenas das conexões concedidas", async () => {
    const client = fakeClient();
    const { tools, meta } = createPluggyTools({ grant: pluggyGrant(), client });
    expect(Object.keys(tools).sort()).toEqual(["pluggy_consultar_extrato", "pluggy_listar_contas"]);
    expect(meta.pluggy_listar_contas!.operacao).toBe("leitura");

    const contas = await run(tools.pluggy_listar_contas, {});
    expect(contas.contas[0]).toMatchObject({ id: "acc-1", saldo: 15000.46, moeda: "BRL" });
    expect(await run(tools.pluggy_listar_contas, { itemId: "item-x" })).toMatchObject({ code: "ITEM_NAO_CONCEDIDO" });

    const extrato = await run(tools.pluggy_consultar_extrato, { accountId: "acc-1", de: "2026-12-01", ate: "2026-12-31" });
    expect(extrato.transacoes.map((t: { valor: number }) => t.valor)).toEqual([50000, -1200.5]);
    expect(extrato.resumoPagina).toEqual({ totalCreditos: 50000, totalDebitos: -1200.5, saldoLiquido: 48799.5 });

    const alheia = await run(tools.pluggy_consultar_extrato, { accountId: "acc-9", de: "2026-12-01", ate: "2026-12-31" });
    expect(alheia).toMatchObject({ status: "ERRO_FERRAMENTA", code: "CONTA_NAO_CONCEDIDA" });
    expect(client.listTransactions).toHaveBeenCalledTimes(1);
  });

  it("não expõe pagamento em concessão de leitura ou com minNivelPermissao < 3", () => {
    expect(createPluggyTools({ grant: pluggyGrant("leitura", 4), client: fakeClient() }).tools.pluggy_iniciar_pagamento).toBeUndefined();
    const low = createPluggyTools({ grant: pluggyGrant("escrita_hitl", 2), client: fakeClient() });
    expect(low.tools.pluggy_iniciar_pagamento).toBeUndefined();
    expect(low.skipped[0]!.reason).toBe("NIVEL_CONCESSAO_INSUFICIENTE");
  });

  it("pagamento devolve HITL_REQUIRED sem aprovação e nunca chama a Pluggy", async () => {
    const client = fakeClient();
    const { tools, meta } = createPluggyTools({ grant: pluggyGrant("escrita_hitl", 3), client });
    expect(meta.pluggy_iniciar_pagamento).toMatchObject({ acaoIrreversivel: "pagamento_bancario", hitlGuarded: true });
    const out = await run(tools.pluggy_iniciar_pagamento, {
      valor: 25000,
      descricao: "Compra de bezerros",
      recipientId: "rec-1",
      justificativa: "Reposição do lote 7",
    });
    expect(out).toMatchObject({ status: "HITL_REQUIRED", acaoIrreversivel: "pagamento_bancario", executado: false, organizationId: ORG_A });
    expect(out).toMatchObject({ minNivelAprovador: 4, destino: "Fornecedor Exemplo Ltda" });
    expect(client.getRecipient).toHaveBeenCalledExactlyOnceWith("rec-1");
    expect(client.createPaymentRequest).not.toHaveBeenCalled();
  });

  it("sem o nome de quem recebe, não pede liberação e diz por quê", async () => {
    const payload = { valor: 10, descricao: "Compra", recipientId: "rec-1", justificativa: "Reposição" };
    for (const getRecipient of [async () => ({ name: null }), async () => ({ name: "123" }), async () => Promise.reject(new Error("fora do ar")), () => new Promise<never>(() => undefined)]) {
      const client = { ...fakeClient(), getRecipient };
      const { tools } = createPluggyTools({ grant: pluggyGrant("escrita_hitl", 3), client, prazoDoRecebedorMs: 5 });
      expect(await run(tools.pluggy_iniciar_pagamento, payload)).toMatchObject({ status: "ERRO_FERRAMENTA", code: "RECEBEDOR_SEM_NOME" });
      expect(client.createPaymentRequest).not.toHaveBeenCalled();
    }
  });

  it("com aprovação apenas cria a solicitação para confirmação no app do banco", async () => {
    const client = fakeClient();
    const payload = { valor: 25000, descricao: "Compra de bezerros", recipientId: "rec-1", justificativa: "Reposição do lote 7" };
    const ok = approval({ toolId: "pluggy_iniciar_pagamento", payloadHash: hashPayload(payload) });
    const consumed = new Set<string>();
    const { tools } = createPluggyTools({
      grant: pluggyGrant("escrita_hitl", 3),
      client,
      hitl: { approvals: [ok], consumedTokens: consumed },
    });
    const out = await run(tools.pluggy_iniciar_pagamento, payload);
    expect(out).toMatchObject({
      status: "AGUARDANDO_CONFIRMACAO_NO_BANCO",
      executadoPelaPlataforma: false,
      paymentUrl: "https://pay.pluggy.ai/pr-1",
    });
    expect(client.createPaymentRequest).toHaveBeenCalledWith({ amount: 25000, description: "Compra de bezerros", recipientId: "rec-1" });
    expect(consumed.has(ok.token)).toBe(true);
    expect((await run(tools.pluggy_iniciar_pagamento, payload)).status).toBe("HITL_REQUIRED");
  });

  it("cliente HTTP autentica e envia X-API-KEY sem credenciais reais", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFake: FetchLike = async (input, init) => {
      const url = String(input);
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.endsWith("/auth")) return jsonResponse({ apiKey: "api-key-fake" });
      return jsonResponse({ results: [{ id: "acc-1", itemId: "item-1", balance: 10 }] });
    };
    const client = createPluggyHttpClient({ clientId: "cid", clientSecret: "csecret", fetch: fetchFake, baseUrl: "https://pluggy.test" });
    const accounts = await client.listAccounts("item-1");
    await client.listAccounts("item-1");
    expect(accounts[0]!.id).toBe("acc-1");
    expect(calls.filter((c) => c.url.endsWith("/auth"))).toHaveLength(1); // token em cache
    expect(calls[1]!.url).toBe("https://pluggy.test/accounts?itemId=item-1");
    expect(calls[1]!.headers["X-API-KEY"]).toBe("api-key-fake");
    await client.getRecipient("rec/1");
    expect(calls.at(-1)!.url).toBe("https://pluggy.test/payments/recipients/rec%2F1");
  });

  it("sem credenciais no cofre a concessão não é exposta", () => {
    const res = createPluggyTools({ grant: pluggyGrant() });
    expect(Object.keys(res.tools)).toHaveLength(0);
    expect(res.skipped[0]!.reason).toBe("SEGREDO_AUSENTE");
  });
});

// ============================================================================ REST genérico

describe("Adapter REST/Webhook genérico", () => {
  const restConfig = {
    baseUrl: "https://erp-ob.example.com/api/v1",
    auth: { tipo: "bearer", secretKey: "token" },
    headersFromSecrets: { "X-Tenant-Id": "tenantId" },
    staticHeaders: { "X-Origem": "maxima-ia" },
    camposDoModelo: ["consultar_estoque.produtoId", "consultar_estoque.unidade", "lancar_pedido.fornecedorId"],
    operations: [
      {
        id: "consultar_estoque",
        description: "Consulta saldo de estoque por produto",
        method: "GET",
        path: "/estoque/{produtoId}",
        params: { produtoId: { type: "string", required: true }, unidade: { type: "string" } },
        responsePath: "data",
      },
      {
        id: "lancar_pedido",
        description: "Lança pedido de compra no ERP",
        method: "POST",
        path: "/pedidos",
        acaoIrreversivel: "fechamento_compra",
        params: { fornecedorId: { type: "string", required: true }, valor: { type: "number", required: true } },
      },
    ],
  };
  const secrets = { token: "tok-erp", tenantId: "fazenda-42" };

  function capture() {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }> = [];
    const fetchFake: FetchLike = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        ...(typeof init?.body === "string" ? { body: init.body } : {}),
      });
      return jsonResponse({ data: { saldo: 37, unidade: "sc" }, ok: true });
    };
    return { calls, fetchFake };
  }

  it("injeta cabeçalhos de autenticação do cofre e monta path/query", async () => {
    const { calls, fetchFake } = capture();
    const g = grant({ toolKey: "erp_ob", tipo: "rest_api", config: restConfig });
    const { tools, skipped } = createRestToolFromGrant({ grant: g, secrets, fetch: fetchFake });
    expect(Object.keys(tools)).toEqual(["erp_ob_consultar_estoque"]);
    expect(skipped[0]).toMatchObject({ reason: "OPERACAO_ESCRITA_EM_CONCESSAO_LEITURA", item: "erp_ob_lancar_pedido" });

    const out = await run(tools.erp_ob_consultar_estoque, { produtoId: "milho/grão", unidade: "U1" });
    expect(out).toMatchObject({ fonte: "erp_ob", operacao: "consultar_estoque", dados: { saldo: 37, unidade: "sc" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://erp-ob.example.com/api/v1/estoque/milho%2Fgr%C3%A3o?unidade=U1");
    expect(calls[0]!.headers.authorization).toBe("Bearer tok-erp");
    expect(calls[0]!.headers["X-Tenant-Id"]).toBe("fazenda-42");
    expect(calls[0]!.headers["X-Origem"]).toBe("maxima-ia");
    expect(JSON.stringify(out)).not.toContain("tok-erp");
  });

  it("escrita_hitl bloqueia POST até haver Aprovação Humana", async () => {
    const { calls, fetchFake } = capture();
    const g = grant({ toolKey: "erp_ob", tipo: "rest_api", modo: "escrita_hitl", minNivelPermissao: 3, config: restConfig });
    const payload = { fornecedorId: "F-1", valor: 18000 };

    const blocked = createRestToolFromGrant({ grant: g, secrets, fetch: fetchFake });
    expect(blocked.meta.erp_ob_lancar_pedido).toMatchObject({ operacao: "escrita", hitlGuarded: true, acaoIrreversivel: "fechamento_compra" });
    expect(blocked.meta.erp_ob_consultar_estoque!.hitlGuarded).toBe(false);
    const pending = await run(blocked.tools.erp_ob_lancar_pedido, payload);
    expect(pending).toMatchObject({ status: "HITL_REQUIRED", acaoIrreversivel: "fechamento_compra", payload });
    expect(calls).toHaveLength(0);

    const approved = createRestToolFromGrant({
      grant: g,
      secrets,
      fetch: fetchFake,
      hitl: { approvals: [approval({ toolId: "erp_ob_lancar_pedido", payloadHash: pending.payloadHash })], consumedTokens: new Set() },
    });
    const done = await run(approved.tools.erp_ob_lancar_pedido, payload);
    expect(done.httpStatus).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://erp-ob.example.com/api/v1/pedidos" });
    expect(JSON.parse(calls[0]!.body!)).toEqual(payload);
    expect(calls[0]!.headers.authorization).toBe("Bearer tok-erp");
  });

  it("segredo ausente impede a exposição (fail-closed)", () => {
    const g = grant({ toolKey: "erp_ob", tipo: "rest_api", config: restConfig });
    const res = createRestToolFromGrant({ grant: g, secrets: { token: "x" } });
    expect(Object.keys(res.tools)).toHaveLength(0);
    expect(res.skipped[0]!.reason).toBe("SEGREDO_AUSENTE");
  });

  it("suporta api_key_header, operação única e exige HTTPS", async () => {
    const { calls, fetchFake } = capture();
    const g = grant({
      toolKey: "maxsync-rebanho",
      tipo: "rest_api",
      endpointUrl: "https://maxsync.example.com",
      config: { auth: { tipo: "api_key_header", headerName: "X-API-Key", secretKey: "apiKey" }, path: "/rebanho", description: "Consulta rebanho atual" },
    });
    const { tools } = createRestToolFromGrant({ grant: g, secrets: { apiKey: "k-1" }, fetch: fetchFake });
    await run(tools["maxsync-rebanho"], {});
    expect(calls[0]!.headers["X-API-Key"]).toBe("k-1");
    expect(calls[0]!.url).toBe("https://maxsync.example.com/rebanho");

    const insecure = createRestToolFromGrant({
      grant: grant({ toolKey: "legado", tipo: "rest_api", config: { baseUrl: "http://legado.local", path: "/x" } }),
    });
    expect(insecure.skipped[0]!.reason).toBe("CONFIG_INVALIDA");
  });

  it("erros HTTP viram ERRO_FERRAMENTA estruturado (sem inventar dados)", async () => {
    const g = grant({ toolKey: "erp_ob", tipo: "rest_api", config: restConfig });
    const { tools } = createRestToolFromGrant({
      grant: g,
      secrets,
      fetch: async () => new Response("boom", { status: 503 }),
    });
    expect(await run(tools.erp_ob_consultar_estoque, { produtoId: "1" })).toEqual({
      status: "ERRO_FERRAMENTA",
      code: "HTTP_ERROR",
      mensagem: "A ferramenta externa respondeu com HTTP 503.",
      httpStatus: 503,
    });
  });

  it("ToolRegistry roteia rest_api com segredos por concessão", async () => {
    const { calls, fetchFake } = capture();
    const g = grant({ toolKey: "erp_ob", tipo: "rest_api", capabilities: ["estoque"], config: restConfig });
    const registry = new ToolRegistry({ fetch: fetchFake });
    const res = await registry.resolveToolsForContext({
      requestContext: ctx(1),
      agentId: "fazenda-estoque-recebimento",
      grants: [g],
      decryptedSecrets: { [g.id]: secrets },
    });
    expect(res.checkCapability("estoque")).toMatchObject({ disponivel: true, ferramentas: ["erp_ob_consultar_estoque"] });
    await run(res.tools.erp_ob_consultar_estoque, { produtoId: "1" });
    expect(calls[0]!.headers.authorization).toBe("Bearer tok-erp");
  });
});

// ============================================================================ Ingestão

const CHAVE = "35241212345678000195550010000012341123456781";
const NFE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${CHAVE}" versao="4.00">
      <ide><cUF>35</cUF><natOp>VENDA DE MERCADORIA</natOp><mod>55</mod><serie>1</serie><nNF>1234</nNF>
        <dhEmi>2024-12-10T08:30:00-03:00</dhEmi><tpNF>1</tpNF></ide>
      <emit><CNPJ>12345678000195</CNPJ><xNome>Máxima Nutrição Animal LTDA</xNome><xFant>Máxima</xFant>
        <enderEmit><xMun>Ribeirão Preto</xMun><UF>SP</UF></enderEmit><IE>123456789</IE></emit>
      <dest><CPF>12345678909</CPF><xNome>Fazenda Boa Vista &amp; Cia</xNome>
        <enderDest><xMun>Uberaba</xMun><UF>MG</UF></enderDest></dest>
      <det nItem="1"><prod><cProd>SAL-01</cProd><xProd>Sal mineral proteinado</xProd><NCM>23099090</NCM><CFOP>6101</CFOP>
        <uCom>SC</uCom><qCom>100.0000</qCom><vUnCom>95.5000</vUnCom><vProd>9550.00</vProd></prod></det>
      <det nItem="2"><prod><cProd>NUC-02</cProd><xProd><![CDATA[Núcleo <confinamento>]]></xProd><NCM>23099090</NCM><CFOP>6101</CFOP>
        <uCom>KG</uCom><qCom>500.0000</qCom><vUnCom>4.9000</vUnCom><vProd>2450.00</vProd></prod></det>
      <total><ICMSTot><vBC>0.00</vBC><vICMS>0.00</vICMS><vProd>12000.00</vProd><vFrete>350.00</vFrete>
        <vDesc>0.00</vDesc><vIPI>0.00</vIPI><vNF>12350.00</vNF></ICMSTot></total>
      <cobr><dup><nDup>001</nDup><dVenc>2025-01-10</dVenc><vDup>12350.00</vDup></dup></cobr>
    </infNFe>
  </NFe>
  <protNFe versao="4.00"><infProt><chNFe>${CHAVE}</chNFe><dhRecbto>2024-12-10T08:31:00-03:00</dhRecbto>
    <nProt>135240000000001</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>
</nfeProc>`;

describe("Ingestão em tempo real (sem persistência)", () => {
  it("extrai campos da NF-e: emitente, destinatário, número, data, total e itens", () => {
    expect(validarChaveNfe(CHAVE)).toBe(true);
    const nfe = parseNfeXml(NFE_XML);
    expect(nfe).toMatchObject({
      tipoDocumento: "NF-e",
      chaveAcesso: CHAVE,
      chaveValida: true,
      numero: "1234",
      serie: "1",
      dataEmissaoISO: "2024-12-10",
      tipoOperacao: "saida",
      valorTotal: 12350,
      emitente: { cnpj: "12345678000195", nome: "Máxima Nutrição Animal LTDA", uf: "SP" },
      destinatario: { cpf: "12345678909", nome: "Fazenda Boa Vista & Cia", municipio: "Uberaba" },
      protocolo: { status: "100", numero: "135240000000001" },
      persistido: false,
    });
    expect(nfe.itens).toHaveLength(2);
    expect(nfe.itens[1]).toMatchObject({ numeroItem: 2, descricao: "Núcleo <confinamento>", quantidade: 500, valorTotal: 2450 });
    expect(nfe.duplicatas).toEqual([{ numero: "001", vencimento: "2025-01-10", valor: 12350 }]);
    expect(nfe.inconsistencias).toEqual([]);
  });

  it("aponta inconsistências em vez de corrigir números silenciosamente", () => {
    const adulterada = NFE_XML.replace("<vProd>12000.00</vProd>", "<vProd>13000.00</vProd>").replace(`NFe${CHAVE}`, `NFe${CHAVE.slice(0, 43)}9`);
    const nfe = parseNfeXml(adulterada);
    expect(nfe.chaveValida).toBe(false);
    expect(nfe.inconsistencias.join(" ")).toMatch(/dígito verificador/);
    expect(nfe.inconsistencias.join(" ")).toMatch(/diverge/);
  });

  it("tool ingerir_xml_nfe aceita base64 e rejeita XML inválido/DOCTYPE", async () => {
    const { tools } = createIngestionTools({ grant: grant({ toolKey: "ingestao", tipo: "ingestion_pipeline" }) });
    expect(Object.keys(tools).sort()).toEqual(["ingerir_extrato_csv_ofx", "ingerir_xml_nfe", "preparar_midia_campo"]);
    const fromB64 = await run(tools.ingerir_xml_nfe, { xmlBase64: Buffer.from(NFE_XML).toString("base64") });
    expect(fromB64.numero).toBe("1234");
    expect(await run(tools.ingerir_xml_nfe, { xml: "<nada>sem nota</nada>" })).toMatchObject({ code: "XML_INVALIDO" });
    expect(await run(tools.ingerir_xml_nfe, { xml: '<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>' })).toMatchObject({ code: "XML_INVALIDO" });
  });

  it("converte valores monetários BR/US", () => {
    expect(parseValorMonetario("1.234,56")).toBe(1234.56);
    expect(parseValorMonetario("-R$ 1.234,56")).toBe(-1234.56);
    expect(parseValorMonetario("(500,00)")).toBe(-500);
    expect(parseValorMonetario("150,00 D")).toBe(-150);
    expect(parseValorMonetario("150,00-")).toBe(-150);
    expect(parseValorMonetario("1,234.56")).toBe(1234.56);
    expect(parseValorMonetario("1234.5")).toBe(1234.5);
    expect(parseValorMonetario("abc")).toBeNull();
  });

  it("normaliza extrato CSV de banco brasileiro (cabeçalho deslocado, ; e linhas de saldo)", () => {
    const csv = [
      "Banco Exemplo S.A.;;;",
      "Extrato de conta corrente;;;",
      "Data;Histórico;Documento;Valor (R$);Saldo (R$)",
      "01/12/2026;SALDO ANTERIOR;;;10.000,00",
      '02/12/2026;"PIX RECEBIDO; VENDA BEZERROS";123;45.000,00;55.000,00',
      "03/12/2026;COMPRA DIESEL;456;-1.250,75;53.749,25",
      "Total;;;;",
    ].join("\n");
    const ext = parseExtratoCsv(csv);
    expect(ext.transacoes).toHaveLength(2);
    expect(ext.transacoes[0]).toMatchObject({
      data: "2026-12-02",
      descricao: "PIX RECEBIDO; VENDA BEZERROS",
      valor: 45000,
      tipo: "credito",
      documento: "123",
      saldoApos: 55000,
      centroCusto: null,
      contaGerencial: null,
    });
    expect(ext.transacoes[1]).toMatchObject({ valor: -1250.75, tipo: "debito" });
    expect(ext.resumo).toEqual({
      quantidade: 2,
      totalCreditos: 45000,
      totalDebitos: -1250.75,
      saldoLiquido: 43749.25,
      periodo: { inicio: "2026-12-02", fim: "2026-12-03" },
    });
    expect(ext.avisos.join(" ")).toMatch(/saldo/);
    expect(ext.persistido).toBe(false);
  });

  it("CSV com colunas de débito/crédito separadas", () => {
    const csv = "data,descricao,debito,credito\n2026-12-05,Ração,\"2,500.00\",\n2026-12-06,Venda leite,,\"8,000.00\"";
    const ext = parseExtratoCsv(csv, { separadorDecimal: "." });
    expect(ext.transacoes.map((t) => t.valor)).toEqual([-2500, 8000]);
  });

  it("normaliza extrato OFX (SGML 1.x) com dedupe por FITID", async () => {
    const ofx = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL
<BANKACCTFROM><BANKID>341<BRANCHID>1234<ACCTID>56789-0<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261231
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261210120000[-3:BRT]<TRNAMT>30000.00<FITID>A1<MEMO>VENDA BOI GORDO</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261211<TRNAMT>-4500.50<FITID>A2<CHECKNUM>991<MEMO>FOLHA &amp; ENCARGOS</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261211<TRNAMT>-4500.50<FITID>A2<MEMO>FOLHA &amp; ENCARGOS</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>125499.50<DTASOF>20261231</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const ext = parseExtratoOfx(ofx);
    expect(ext.conta).toEqual({ banco: "341", agencia: "1234", conta: "56789-0", tipo: "CHECKING", moeda: "BRL" });
    expect(ext.transacoes).toHaveLength(2);
    expect(ext.transacoes[0]).toMatchObject({ data: "2026-12-10", valor: 30000, idExterno: "A1", tipoOrigem: "CREDIT" });
    expect(ext.transacoes[1]).toMatchObject({ valor: -4500.5, documento: "991", descricao: "FOLHA & ENCARGOS" });
    expect(ext.saldoFinalInformado).toEqual({ valor: 125499.5, data: "2026-12-31" });
    expect(ext.avisos.join(" ")).toMatch(/FITID duplicado/);

    const { tools } = createIngestionTools({ grant: grant({ toolKey: "i", tipo: "ingestion_pipeline" }) });
    const viaTool = await run(tools.ingerir_extrato_csv_ofx, { conteudo: Buffer.from(ofx).toString("base64"), base64: true });
    expect(viaTool.formato).toBe("ofx");
    expect(viaTool.resumo.quantidade).toBe(2);
    expect(await run(tools.ingerir_extrato_csv_ofx, { conteudo: "sem;colunas\n1;2" })).toMatchObject({ code: "EXTRATO_INVALIDO" });
  });

  it("prepara mídia de campo validando formato, assinatura e destino sem persistir", async () => {
    const ogg = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(60, 1)]).toString("base64");
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 2)]).toString("base64");
    const res = prepararMidiaCampo([
      { kind: "audio", mimeType: "audio/ogg; codecs=opus", base64: ogg, duracaoSegundos: 42, latitude: -20.1, longitude: -47.9 },
      { kind: "image", mimeType: "image/jpg", base64: jpeg, capturadoEm: "2026-12-17T09:00:00-03:00" },
      { kind: "image", mimeType: "image/png", base64: ogg }, // conteúdo não confere
      { kind: "audio", mimeType: "audio/ogg", url: "http://inseguro.example.com/a.ogg" },
      { kind: "document", mimeType: "application/pdf", url: "https://x.example.com/a.pdf" },
    ]);
    expect(res.status).toBe("PARCIAL");
    expect(res.persistido).toBe(false);
    expect(res.itens[0]).toMatchObject({ valido: true, mimeType: "audio/ogg", codec: "opus", pipelineDestino: "transcricao", tamanhoBytes: 64 });
    expect(res.itens[0]!.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(res.itens[0]!.metadados.geolocalizacao).toEqual({ latitude: -20.1, longitude: -47.9 });
    expect(res.itens[1]).toMatchObject({ valido: true, mimeType: "image/jpeg", pipelineDestino: "visao", extensao: "jpg" });
    expect(res.itens[1]!.metadados.capturadoEm).toBe("2026-12-17T12:00:00.000Z");
    expect(res.itens[2]!.valido).toBe(false);
    expect(res.itens[3]!.erros.join(" ")).toMatch(/HTTPS/);
    expect(res.itens[4]!.erros.join(" ")).toMatch(/ingerir_xml_nfe/);

    const { tools } = createIngestionTools({
      grant: grant({ toolKey: "midia", tipo: "ingestion_pipeline", config: { tools: ["preparar_midia_campo"] } }),
    });
    expect(Object.keys(tools)).toEqual(["preparar_midia_campo"]);
    const viaTool = await run(tools.preparar_midia_campo, { midias: [{ kind: "audio", mimeType: "audio/mpeg", url: "https://cdn.example.com/a.mp3" }] });
    expect(viaTool.status).toBe("PRONTO");
    expect(viaTool.itens[0].avisos.join(" ")).toMatch(/Tamanho desconhecido/);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
