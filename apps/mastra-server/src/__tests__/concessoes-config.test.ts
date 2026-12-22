/** Concessões: `config` conferido antes de gravar e avisos para quem administra. */
import { beforeEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "@maxima/tool-registry";
import { avisosDasConcessoes, registrarRecusa } from "../admin/avisos-concessao.js";
import { HORA, montar } from "./liberacao-ambiente.js";

let a: Awaited<ReturnType<typeof montar>>;
beforeEach(async () => {
  a = await montar();
});

const CONFIG = { baseUrl: "https://erp.example.com", operations: [{ id: "consultar", description: "Consulta de lotes", path: "/lotes", params: { talhao: {} } }] };
const NOVA = { toolKey: "erp", nome: "ERP de teste", tipo: "rest_api", modo: "leitura", config: CONFIG };
const criar = async (config: Record<string, unknown> = CONFIG) => (await a.chamar(a.ana, "POST", "/concessoes", { ...NOVA, config })).corpo;
const avisos = async () => (await a.chamar(a.ana, "GET", "/concessoes/avisos")).corpo.avisos;

describe("config da concessão é conferido antes de gravar", () => {
  it.each<[string, Record<string, unknown>, string]>([
    ["nome não aceito", { camposDoModelo: ["fazenda_atual"] }, "config.camposDoModelo.0"],
    ["tipo errado", { credencialRestrita: "sim" }, "config.credencialRestrita"],
    ["leitura da liberação", { liberacao: { consultar: { campoValor: "a b" } } }, "config.liberacao.consultar.campoValor"],
  ])("%s: 400 com o motivo, ao criar e ao editar", async (_nome, extra, caminho) => {
    const recusada = await a.chamar(a.ana, "POST", "/concessoes", { ...NOVA, config: { ...CONFIG, ...extra } });
    expect(recusada).toMatchObject({ status: 400, corpo: { mensagem: expect.stringContaining(caminho) } });
    expect(await a.store.listConcessoes(a.fazenda)).toEqual([]);

    const { id } = await criar();
    const editada = await a.chamar(a.ana, "PUT", `/concessoes/${id}`, { nome: "Outro nome", config: { ...CONFIG, ...extra } });
    expect(editada).toMatchObject({ status: 400, corpo: { mensagem: expect.stringContaining(caminho) } });
    expect(await a.store.listConcessoes(a.fazenda)).toMatchObject([{ nome: NOVA.nome, config: CONFIG }]);
  });

  it("trocar só o tipo confere o config que já estava gravado", async () => {
    const { id } = await criar({ ...CONFIG, timeoutMs: 1000, command: 7 });
    expect((await a.chamar(a.ana, "PUT", `/concessoes/${id}`, { tipo: "mcp_stdio" })).status).toBe(400);
    expect((await a.chamar(a.ana, "PUT", `/concessoes/${id}`, { nome: "Outro nome" })).status).toBe(200);
  });

  it("dado antigo inválido aparece no aviso e não impede as outras concessões", async () => {
    const boa = await criar();
    const antiga = await a.store.createConcessao(a.fazenda, { ...NOVA, tipo: "rest_api", modo: "leitura", toolKey: "antiga", config: { ...CONFIG, camposDoModelo: ["fazenda_atual"] } });
    expect(await avisos()).toEqual([expect.objectContaining({ concessaoId: antiga.id, recusadas: 0, configInvalida: expect.stringContaining("camposDoModelo") })]);
    const { tools, skipped } = await resolver(new ToolRegistry());
    expect(Object.keys(tools)).toContain("erp_consultar");
    expect(skipped).toMatchObject([{ grantId: antiga.id, reason: "CONFIG_INVALIDA" }]);
    // Desligar continua possível.
    expect((await a.chamar(a.ana, "PUT", `/concessoes/${antiga.id}`, { ativa: false })).status).toBe(200);
    expect(boa.id).toBeTruthy();
  });
});

const resolver = async (registry: ToolRegistry) =>
  registry.resolveToolsForContext({
    requestContext: {
      correlationId: "corr-1", organizationId: a.fazenda, organizationSlug: "fazenda-teste", organizationTipo: "cliente", targetOrganizationId: null, userId: a.dono.usuarioId, userName: "Dona",
      channelType: "whatsapp_dm", groupId: null, unitId: null, papeis: [], maxNivelPermissao: 4, unitScopes: [], costCenterScopes: [], carteira: [],
    },
    agentId: "agente-teste",
    grants: await a.store.listConcessoes(a.fazenda),
  });

describe("chamada recusada aparece para quem administra", () => {
  it("um evento por recusa, sem o valor pedido, e a contagem das últimas 24 h na lista", async () => {
    const { id } = await criar();
    const { tools } = await resolver(new ToolRegistry({ aoRecusar: registrarRecusa(a.store), fetch: async () => new Response("{}") }));
    const chamar = (input: Record<string, unknown>) => tools.erp_consultar!.execute!(input as never, {} as never);
    await chamar({ talhao: "valor-pedido" });
    a.avancar(23 * HORA);
    await chamar({ talhao: "valor-pedido" });
    await chamar({ talhao: "/fazendas/valor-pedido/lotes" });
    await chamar({});
    const eventos = await a.store.listAuditLogs(a.fazenda, { eventType: "concessao.chamada_recusada" });
    expect(eventos).toHaveLength(3);
    expect(eventos[0]!.payload).toEqual({ concessaoId: id, toolId: "erp_consultar", code: "ESCOPO_DO_SERVIDOR" });
    expect(JSON.stringify(eventos)).not.toContain("valor-pedido");
    expect(await avisos()).toEqual([
      { concessaoId: id, recusadas: 3, parcial: false, motivos: [expect.stringContaining("camposDoModelo"), expect.stringContaining("tentou escolher")], configInvalida: null, liberacaoIncompleta: [] },
    ]);
    a.avancar(2 * HORA);
    expect(await avisos()).toMatchObject([{ recusadas: 2 }]);
    a.avancar(24 * HORA);
    expect(await avisos()).toEqual([]);
  });

  it("muitas recusas: a contagem para no teto e diz que há mais", async () => {
    const { id } = await criar();
    for (let i = 0; i < 501; i += 1) await registrarRecusa(a.store)({ organizationId: a.fazenda, concessaoId: id, toolId: "erp_consultar", code: "ESCOPO_NAO_RESOLVIDO" });
    expect(await avisosDasConcessoes(a.store, a.fazenda, a.relogio.agora)).toMatchObject([{ recusadas: 500, parcial: true }]);
  });

  it("escrita sem os campos da liberação aparece no aviso, mesmo sem recusa", async () => {
    const operations = [{ id: "pagar", description: "Paga um título", method: "POST", path: "/titulos" }];
    const { corpo } = await a.chamar(a.ana, "POST", "/concessoes", { ...NOVA, modo: "escrita_hitl", config: { ...CONFIG, operations, liberacao: { pagar: { campoValor: "valor" } } } });
    expect(await avisos()).toMatchObject([{ concessaoId: corpo.id, recusadas: 0, liberacaoIncompleta: ["erp_pagar sem campoReferencia, campoDestino"] }]);
  });

  it("falha ao registrar não muda a resposta", async () => {
    await criar();
    const { tools } = await resolver(new ToolRegistry({ aoRecusar: async () => { throw new Error("banco fora"); } }));
    expect(await tools.erp_consultar!.execute!({ talhao: "x" } as never, {} as never)).toMatchObject({ code: "ESCOPO_NAO_RESOLVIDO" });
  });
});
