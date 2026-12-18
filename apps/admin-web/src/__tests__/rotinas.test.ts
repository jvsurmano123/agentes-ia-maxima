import { describe, expect, it } from "vitest";
import { ROTINA_COBRANCA_PLANO_ACAO, type AgendamentoResponse } from "@maxima/shared-types";
import { FORM_INICIAL, aplicarTipoRotina, formDeAgendamento, lerPayload, montarCorpoRotina } from "../lib/rotinas";

function agendamento(parcial: Partial<AgendamentoResponse> = {}): AgendamentoResponse {
  return {
    id: "6f1c3f0e-1d2a-4b7e-9c1a-2f3e4d5c6b7a",
    organizationId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    agentId: "fazenda-pdca-resultado",
    sopId: null,
    cronExpr: "0 8 * * *",
    timezone: "America/Sao_Paulo",
    payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO },
    ativo: true,
    ultimaExecucaoEm: null,
    ...parcial,
  };
}

describe("Rotinas — formulário de edição", () => {
  it("reconhece a Cobrança de Planos de Ação pelo payload e não mostra o payload fixo como JSON", () => {
    const form = formDeAgendamento(agendamento());
    expect(form).toMatchObject({ tipo: "cobranca", agentId: "fazenda-pdca-resultado", sopId: "", payload: "" });
  });

  it("Rotina de agente mantém POP e payload livre como JSON editável", () => {
    const form = formDeAgendamento(agendamento({ sopId: "fechamento-mensal-pdca", payload: { foco: "estoque" } }));
    expect(form.tipo).toBe("agente");
    expect(form.sopId).toBe("fechamento-mensal-pdca");
    expect(JSON.parse(form.payload)).toEqual({ foco: "estoque" });
  });
});

describe("Rotinas — troca de tipo", () => {
  const agentes = ["fazenda-pdca-resultado", "max-pdca-carteira", "fazenda-confinamento"];

  it("na fazenda, a Cobrança pré-seleciona o especialista de PDCA e tira o POP", () => {
    const form = aplicarTipoRotina({ ...FORM_INICIAL, sopId: "algum-pop" }, "cobranca", { orgTipo: "cliente", agentesDisponiveis: agentes });
    expect(form).toMatchObject({ tipo: "cobranca", agentId: "fazenda-pdca-resultado", sopId: "" });
  });

  it("na Máxima, pré-seleciona o PDCA da carteira; agente já escolhido é mantido", () => {
    expect(aplicarTipoRotina(FORM_INICIAL, "cobranca", { orgTipo: "interna", agentesDisponiveis: agentes }).agentId).toBe("max-pdca-carteira");
    const escolhido = aplicarTipoRotina({ ...FORM_INICIAL, agentId: "fazenda-confinamento" }, "cobranca", {
      orgTipo: "cliente",
      agentesDisponiveis: agentes,
    });
    expect(escolhido.agentId).toBe("fazenda-confinamento");
  });

  it("sem o agente padrão na Organização, deixa o agente em branco para o usuário escolher", () => {
    expect(aplicarTipoRotina(FORM_INICIAL, "cobranca", { orgTipo: "cliente", agentesDisponiveis: [] }).agentId).toBe("");
  });
});

describe("Rotinas — corpo enviado à API", () => {
  it("nova Cobrança: payload fixo, sem POP, cron normalizado e fuso sem espaços", () => {
    const r = montarCorpoRotina(
      { ...FORM_INICIAL, tipo: "cobranca", agentId: "fazenda-pdca-resultado", sopId: "x", cronExpr: " 0  8 * * * ", timezone: " America/Cuiaba " },
      null,
    );
    expect(r).toEqual({
      ok: true,
      corpo: {
        agentId: "fazenda-pdca-resultado",
        sopId: null,
        cronExpr: "0 8 * * *",
        timezone: "America/Cuiaba",
        ativo: true,
        payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO },
      },
    });
  });

  it("editar uma Cobrança preserva as outras chaves gravadas pela API (ex.: sessão do WhatsApp)", () => {
    const original = agendamento({ payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO, sessionId: "agua-chapada-principal" } });
    const r = montarCorpoRotina({ ...formDeAgendamento(original), cronExpr: "30 7 * * 1-5" }, original);
    expect(r.ok && r.corpo.payload).toEqual({ rotina: ROTINA_COBRANCA_PLANO_ACAO, sessionId: "agua-chapada-principal" });
    expect(r.ok && r.corpo.cronExpr).toBe("30 7 * * 1-5");
  });

  it("Rotina de agente virando Cobrança não carrega o payload do agente", () => {
    const original = agendamento({ sopId: "fechamento-mensal-pdca", payload: { foco: "estoque" } });
    const form = aplicarTipoRotina(formDeAgendamento(original), "cobranca", { orgTipo: "cliente", agentesDisponiveis: [] });
    const r = montarCorpoRotina(form, original);
    expect(r.ok && r.corpo).toMatchObject({ sopId: null, payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO } });
    expect(r.ok && Object.keys(r.corpo.payload ?? {})).toEqual(["rotina"]);
  });

  it("Cobrança virando Rotina de agente limpa o payload na edição", () => {
    const original = agendamento();
    const form = { ...aplicarTipoRotina(formDeAgendamento(original), "agente", { orgTipo: "cliente", agentesDisponiveis: [] }), sopId: "fechamento-mensal-pdca" };
    const r = montarCorpoRotina(form, original);
    expect(r.ok && r.corpo).toMatchObject({ sopId: "fechamento-mensal-pdca", payload: {} });
  });

  it("nova Rotina de agente sem payload não envia o campo", () => {
    const r = montarCorpoRotina({ ...FORM_INICIAL, agentId: "fazenda-confinamento" }, null);
    expect(r.ok && "payload" in r.corpo).toBe(false);
  });

  it("payload inválido volta como erro de campo", () => {
    expect(montarCorpoRotina({ ...FORM_INICIAL, agentId: "a1", payload: "{ foco: " }, null)).toEqual({ ok: false, erro: "JSON inválido no payload." });
    expect(lerPayload("[1, 2]")).toMatchObject({ ok: false, erro: expect.stringContaining("objeto JSON") });
  });
});
