/** O plano antigo continua visível, alterável e cobrável por mais que o histórico cresça (SAA-257, item 23). */
import { randomBytes } from "node:crypto";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { describe, expect, it, vi } from "vitest";
import { executarCobrancaPlanos } from "../metodologia/cobranca.js";
import { acoesParaCobrar, atualizarAcao, criarPlano, listarPlanos, obterPlano, registrarCobrancas, PLANO_ACAO_EVENT_TYPE } from "../metodologia/plano-acao.js";
import { portaDeTeste } from "./cobranca-porta.js";

const AGORA = new Date("2026-12-18T12:00:00Z");
const autor = { correlationId: "t", userId: null, agentId: null, nome: "Teste" };

async function cenario() {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: () => AGORA });
  const org = (await store.createOrganizacao({ slug: "sem-teto", nome: "Fazenda Teste", tipo: "cliente" })).id;
  const criar = (titulo: string, quem: { nome: string; usuarioId?: string } = { nome: "Dudu" }) =>
    criarPlano(
      store,
      org,
      { titulo, problema: "Desvio de teste", acoes: [{ oQue: "Lavar os bebedouros", quem, quando: "2026-12-18", prioridade: "alta" }] },
      autor,
      AGORA,
    );
  return { store, org, criar };
}

describe("planos sem teto de leitura", () => {
  it("com 1.500 eventos de outro plano, o antigo é lido, alterado e cobrado", async () => {
    const { store, org, criar } = await cenario();
    const antigo = await criar("Plano antigo");
    const { versao: _versao, ...outro } = await criar("Plano movimentado");
    for (let versao = 2; versao <= 1500; versao += 1) {
      await store.appendAuditLog(org, { correlationId: "t", eventType: PLANO_ACAO_EVENT_TYPE, payload: { tipo: "acao_atualizada", planoId: outro.id, versao, plano: outro } });
    }
    expect((await listarPlanos(store, org)).map((p) => p.id).sort()).toEqual([antigo.id, outro.id].sort());
    expect(acoesParaCobrar(await listarPlanos(store, org), "2026-12-18").map((a) => a.plano.id)).toContain(antigo.id);
    await atualizarAcao(store, org, antigo.id, "a1", { evidencia: "feito" }, autor, AGORA);
    await registrarCobrancas(store, org, [{ planoId: antigo.id, acaoId: "A1", escalada: false }], { para: "Dudu", resultado: "enviada" }, autor, AGORA);
    const lido = await obterPlano(store, org, antigo.id);
    expect(lido.versao).toBe(3);
    expect(lido.acoes[0]).toMatchObject({ evidencias: [{ descricao: "feito" }], cobrancas: [{ para: "Dudu", escalada: false }] });
  });

  it("o evento gravado tem a forma que a versão publicada lê", async () => {
    const { store, org, criar } = await cenario();
    const plano = await criar("Plano novo");
    const { versao, ...retrato } = plano;
    const [evento] = await store.listAuditLogs(org, { eventType: PLANO_ACAO_EVENT_TYPE });
    expect(evento!.payload).toEqual({ tipo: "plano_criado", planoId: plano.id, versao, por: "Teste", plano: retrato });
  });

  it("falha em um dos planos da cobrança não grava os outros", async () => {
    const { store, org, criar } = await cenario();
    const plano = await criar("Plano novo");
    const itens = [plano.id, "00000000-0000-4000-8000-000000000001"].map((planoId) => ({ planoId, acaoId: "A1", escalada: false }));
    await expect(registrarCobrancas(store, org, itens, { para: "Dudu", resultado: "enviada" }, autor, AGORA)).rejects.toMatchObject({ code: "PLANO_NAO_ENCONTRADO" });
    expect((await obterPlano(store, org, plano.id)).versao).toBe(1);
  });

  it("sem conseguir gravar a cobrança, a mensagem não sai", async () => {
    const { store, org, criar } = await cenario();
    const { id: usuarioId } = await store.createUsuario(org, { nome: "Dudu", telefoneWhatsapp: "55000900000102" });
    await criar("Plano novo", { nome: "Dudu", usuarioId });
    let saiu = false;
    const porta = await portaDeTeste(store, {
      agora: () => AGORA,
      canal: () => {
        saiu = true;
      },
    });
    await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, usuarioId);
    const cobrar = () =>
      executarCobrancaPlanos(
        { store, porteiro: porta.porteiro },
        {
          organizationId: org, correlationId: "t", userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado",
          agora: AGORA, sessionId: "s", origem: "cobranca:teste",
        },
      );
    const banco = vi.spyOn(store.acoes, "reservarCobranca").mockRejectedValue(new Error("banco fora do ar"));
    const r = await cobrar();
    expect([saiu, r.mensagens, r.falhas.length]).toEqual([false, 0, 1]);
    banco.mockRestore();
    await cobrar();
    expect(saiu).toBe(true);
  });
});
