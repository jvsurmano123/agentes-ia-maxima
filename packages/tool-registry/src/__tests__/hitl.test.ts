/** Trava das escritas: a aprovação vale para um conteúdo, uma vez, com a reserva do banco. */
import { createTool } from "@mastra/core/tools";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { camposDaLiberacaoQueFaltam, hashPayload, leituraDaEscrita, withHitlGuard, type AnyTool, type HitlApproval, type HitlGuardOptions } from "../index.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const PAGAMENTO = { valor: 6200, favorecido: "Fornecedor Exemplo" };

function guardada(options: Omit<HitlGuardOptions, "organizationId">) {
  const efeito = vi.fn(async () => ({ protocolo: "P1" }));
  const crua = createTool({ id: "pagar", description: "Paga", inputSchema: z.object({ valor: z.number(), favorecido: z.string() }), execute: efeito });
  const tool = withHitlGuard(crua as unknown as AnyTool, { toolId: "pagar", toolKey: "erp", acaoIrreversivel: "pagamento_bancario" }, { organizationId: ORG, ...options });
  return { efeito, chamar: (input: unknown) => tool.execute!(input as never, {} as never) as Promise<unknown> };
}

const aprovacao = (campos: Partial<HitlApproval> = {}): HitlApproval => ({
  token: "pedido-1",
  organizationId: ORG,
  toolId: "pagar",
  payloadHash: hashPayload(PAGAMENTO),
  approvedByUserId: "u",
  approvedAt: "2026-12-22T10:00:00.000Z",
  ...campos,
});

describe("trava das escritas", () => {
  it("caso:D06 chamada direta, sem aprovação, com outro conteúdo ou com aprovação sem impressão: nada executa", async () => {
    const semImpressao = { ...aprovacao(), payloadHash: undefined } as unknown as HitlApproval;
    for (const approvals of [[], [aprovacao({ payloadHash: hashPayload({ ...PAGAMENTO, valor: 6300 }) })], [semImpressao]]) {
      const { chamar, efeito } = guardada({ approvals });
      expect(await chamar(PAGAMENTO)).toMatchObject({ status: "HITL_REQUIRED", payload: PAGAMENTO });
      expect(efeito).not.toHaveBeenCalled();
    }
  });

  it("caso:G02 duas chamadas juntas com a mesma aprovação: uma executa, mesmo sem conjunto compartilhado", async () => {
    const { chamar, efeito } = guardada({ approvals: [aprovacao()], verifier: async () => true });
    const saidas = await Promise.all([chamar(PAGAMENTO), chamar(PAGAMENTO)]);
    expect(efeito).toHaveBeenCalledTimes(1);
    expect(saidas).toContainEqual(expect.objectContaining({ status: "HITL_REQUIRED" }));
  });

  it("caso:G12 reserva que não vale mais no banco segura a escrita, e a aprovação não volta a valer", async () => {
    for (const recusa of [{ verifier: async () => false }, { approvals: [aprovacao({ confirmarReserva: async () => false })] }]) {
      const { chamar, efeito } = guardada({ approvals: [aprovacao()], ...recusa });
      await chamar(PAGAMENTO);
      await chamar(PAGAMENTO);
      expect(efeito).not.toHaveBeenCalled();
    }
  });
});

describe("campos da liberação na concessão", () => {
  const concessao = (campos: Partial<ConcessaoFerramenta> = {}): ConcessaoFerramenta => ({
    id: "c1", organizationId: ORG, agentId: null, toolKey: "erp", nome: "ERP", tipo: "rest_api", modo: "escrita_hitl",
    minNivelPermissao: 0, capabilities: [], ativa: true, config: {}, ...campos,
  });
  const REGRA = { pagar: { campoValor: "titulo.valor", campoReferencia: "tituloId" } };
  const vazia = { campoValor: null, campoReferencia: null, campoDestino: null };

  it("lê pela operação ou pelo id completo da ferramenta", () => {
    const esperado = { fonte: "ERP", campoValor: "titulo.valor", campoReferencia: "tituloId", campoDestino: null };
    expect(leituraDaEscrita([concessao({ config: { liberacao: REGRA } })], "erp", "erp_pagar")).toEqual(esperado);
    expect(leituraDaEscrita([concessao({ config: { liberacao: { erp_pagar: REGRA.pagar } } })], "erp", "erp_pagar")).toEqual(esperado);
  });

  it("caso:F05 concessão antiga, mal escrita ou de outra operação: nenhum campo", () => {
    for (const config of [{}, { liberacao: "valor" }, { liberacao: { pagar: { campoValor: "a..b" } } }, { liberacao: { pagar: { campoVlor: "valor" } } }, { liberacao: { baixar: REGRA.pagar } }]) {
      expect(leituraDaEscrita([concessao({ config })], "erp", "erp_pagar"), JSON.stringify(config)).toMatchObject(vazia);
    }
  });

  it("concessões que discordam, inativas ou de leitura não valem", () => {
    const boa = concessao({ config: { liberacao: REGRA } });
    expect(leituraDaEscrita([boa, concessao()], "erp", "erp_pagar")).toEqual({ fonte: null, ...vazia });
    expect(leituraDaEscrita([{ ...boa, ativa: false }, { ...boa, modo: "leitura" }], "erp", "erp_pagar")).toEqual({ fonte: null, ...vazia });
  });

  it("Pluggy: valor e recebedor são os do próprio pagamento; os textos não distinguem um pedido de outro", () =>
    expect(leituraDaEscrita([concessao({ tipo: "open_finance_pluggy" })], "erp", "pluggy_iniciar_pagamento")).toMatchObject({
      campoValor: "valor", campoReferencia: "recipientId", destinoDaFerramenta: true, textosDoModelo: ["descricao", "justificativa"],
    }));

  it("diz quais campos faltam em cada escrita", () => {
    const op = (id: string, method: string) => ({ id, description: "Operação", method, path: `/${id}` });
    const rest = (liberacao: object, campos = {}) =>
      camposDaLiberacaoQueFaltam(concessao({ config: { baseUrl: "https://erp.test", operations: [op("pagar", "POST"), op("ver", "GET")], liberacao }, ...campos }));
    const TODOS = { campoValor: "valor", campoReferencia: "id", campoDestino: "nome" };
    expect(rest({})).toEqual(["erp_pagar sem campoValor, campoReferencia, campoDestino"]);
    expect(rest(REGRA)).toEqual(["erp_pagar sem campoDestino"]);
    expect(rest({ pagar: TODOS })).toEqual([]);
    expect(rest({}, { ativa: false })).toEqual([]);
    expect(rest({}, { modo: "leitura" })).toEqual([]);
    const mcp = (config: Record<string, unknown>) => camposDaLiberacaoQueFaltam(concessao({ tipo: "mcp_http", config }));
    expect(mcp({})).toEqual(["config.liberacao sem nenhuma ferramenta"]);
    expect(mcp({ acaoIrreversivel: { pagar: "pagamento_bancario" }, liberacao: { baixar: TODOS } })).toEqual(["erp_pagar sem campoValor, campoReferencia, campoDestino"]);
    expect(camposDaLiberacaoQueFaltam(concessao({ tipo: "open_finance_pluggy" }))).toEqual([]);
  });
});
