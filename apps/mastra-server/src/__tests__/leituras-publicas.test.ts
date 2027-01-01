/** O que cada leitura do servidor mostra a quem não edita: saúde sem o motivo do provedor, concessão sem endereço e pedido sem conteúdo. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InMemoryGovernanceStore } from "@maxima/governance-db";
import { criarInstancia, criarOperador, novoStore, pedir, semearOrganizacoes, type Instancia } from "./autorizacao-harness.js";

let store: InMemoryGovernanceStore;
let h: Instancia;
let orgs: { maxima: string; agua: string; luzia: string };
beforeEach(async () => {
  store = novoStore();
  h = await criarInstancia(store);
  orgs = await semearOrganizacoes(h, store);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h.runtime.stop();
});

it.each<[string, () => Promise<{ ok: boolean; detail: string }>]>([
  ["resposta de falha", async () => ({ ok: false, detail: "HTTP 401 em https://provedor.exemplo.com/i para 5500099990000" })],
  ["erro lançado", async () => { throw new Error("ECONNREFUSED provedor.exemplo.com 5500099990000"); }],
])("a verificação de saúde pública diz só a situação: %s", async (_caso, checkHealth) => {
  const registro = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  h.runtime.driver.checkHealth = checkHealth;
  const texto = await (await h.app.request("/health?probe=whatsapp")).text();
  expect(JSON.parse(texto)).toMatchObject({ status: "ok", services: { whatsapp: { status: "offline", detalhe: "WhatsApp não respondeu à verificação." } } });
  expect(texto).not.toMatch(/provedor\.exemplo|HTTP 401|ECONNREFUSED|99990000/);
  // O motivo continua no registro do servidor, sem o telefone inteiro.
  expect(registro.mock.calls.flat().join(" ")).toMatch(/provedor\.exemplo/);
  expect(registro.mock.calls.flat().join(" ")).not.toContain("5500099990000");

  h.runtime.driver.checkHealth = async () => ({ ok: true, detail: "3 instâncias em provedor.exemplo.com" });
  const bom = await (await h.app.request("/health?probe=whatsapp")).text();
  expect(JSON.parse(bom)).toMatchObject({ services: { whatsapp: { status: "ok" } } });
  expect(bom).not.toContain("provedor.exemplo");
});

it("concessão: endereço, capacidades e config só para quem edita; os outros veem o que ela é e se está ativa", async () => {
  const criada = await store.createConcessao(orgs.agua, {
    toolKey: "erp_teste", nome: "ERP de teste", tipo: "rest_api", modo: "leitura",
    endpointUrl: "https://erp.exemplo.com/v1", capabilities: ["consultar_estoque"], config: { empresa: "empresa-77" },
  });
  const ler = async (login: string) => {
    const r = await pedir(h.app, login, "GET", `/api/admin/organizacoes/${orgs.agua}/concessoes`);
    expect(r.status).toBe(200);
    return (r.body as { concessoes: Array<Record<string, unknown>> }).concessoes.find((c) => c.id === criada.id)!;
  };
  for (const nivel of [1, 2, 3] as const) {
    const vista = await ler((await criarOperador(store, orgs.maxima, 1, { [orgs.agua]: nivel })).login);
    expect(vista).toMatchObject({ nome: "ERP de teste", tipo: "rest_api", ativa: true });
    expect(Object.keys(vista).sort()).toEqual(["agentId", "ativa", "id", "minNivelPermissao", "modo", "nome", "organizationId", "tipo", "toolKey"]);
  }
  expect(await ler((await criarOperador(store, orgs.maxima, 4)).login)).toMatchObject({ endpointUrl: "https://erp.exemplo.com/v1", config: { empresa: "empresa-77" } });
});

it("pedido travado: lista e detalhe trazem o resumo, nunca o conteúdo da ação", async () => {
  const tela = await store.abrirTelaVermelha(orgs.agua, {
    workflowRunId: "run-1", agentId: "agente-teste", motivo: "violacao_regra_deterministica", resumo: "Pagar título de teste",
    payloadExecutor: { conta: "conta-secreta-9" },
  });
  const { login } = await criarOperador(store, orgs.maxima, 4);
  for (const sufixo of ["", `/${tela.id}`]) {
    const r = await pedir(h.app, login, "GET", `/api/admin/organizacoes/${orgs.agua}/telas-vermelhas${sufixo}`);
    expect(r.status).toBe(200);
    const texto = JSON.stringify(r.body);
    expect(texto).toContain("Pagar título de teste");
    expect(texto).not.toMatch(/conta-secreta-9|payloadExecutor|payloadHash/);
  }
});
