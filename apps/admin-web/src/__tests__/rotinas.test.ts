import { describe, expect, it } from "vitest";
import { ROTINA_COBRANCA_PLANO_ACAO, type AgendamentoResponse } from "@maxima/shared-types";
import { FORM_INICIAL, aplicarTipoRotina, formDeAgendamento, lerPayload, montarCorpoRotina, resumoDestino } from "../lib/rotinas";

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
    modoEnvio: "bloqueada",
    ultimaExecucaoEm: null,
    versao: "v-1",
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

  it("nova Rotina de agente grava o destino padrão (grupo da área) explícito", () => {
    const r = montarCorpoRotina({ ...FORM_INICIAL, agentId: "fazenda-confinamento" }, null);
    expect(r.ok && r.corpo.payload).toEqual({ destino: { tipo: "grupo_da_area" } });
  });

  it("payload inválido volta como erro de campo", () => {
    expect(montarCorpoRotina({ ...FORM_INICIAL, agentId: "a1", payload: "{ foco: " }, null)).toEqual({ ok: false, erro: "JSON inválido no payload." });
    expect(lerPayload("[1, 2]")).toMatchObject({ ok: false, erro: expect.stringContaining("objeto JSON") });
  });
});

describe("Rotinas — destino da mensagem (ADR-0015)", () => {
  const GRUPO_ID = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const USUARIO_ID = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";

  it("formDeAgendamento lê o destino gravado e tira as chaves do destino do JSON livre", () => {
    const form = formDeAgendamento(
      agendamento({ payload: { foco: "estoque", destino: { tipo: "grupo", grupoId: GRUPO_ID } } }),
    );
    expect(form.destino).toEqual({ tipo: "grupo", grupoId: GRUPO_ID });
    expect(JSON.parse(form.payload)).toEqual({ foco: "estoque" });
    expect(formDeAgendamento(agendamento({ payload: { destino: { tipo: "outro" } } })).destino).toEqual({ tipo: "grupo_da_area" });
  });

  it("destino nulo é lido como ausente", () => {
    expect(formDeAgendamento(agendamento({ payload: { destino: null } })).destino).toEqual({ tipo: "grupo_da_area" });
    const comEndereco = { destino: null, sessionId: "agua-chapada", chatId: "123@g.us" };
    expect(formDeAgendamento(agendamento({ payload: comEndereco })).destino).toEqual({ tipo: "legado", sessionId: "agua-chapada", chatId: "123@g.us" });
    expect(resumoDestino({ destino: null })).toBe(resumoDestino({}));
  });

  it("o formato antigo { sessionId, chatId } é preservado ao editar", () => {
    const original = agendamento({ payload: { foco: "estoque", sessionId: "agua-chapada", chatId: "123@g.us" } });
    const form = formDeAgendamento(original);
    expect(form.destino).toEqual({ tipo: "legado", sessionId: "agua-chapada", chatId: "123@g.us" });
    const r = montarCorpoRotina({ ...form, cronExpr: "0 9 * * *" }, original);
    expect(r.ok && r.corpo.payload).toEqual({ foco: "estoque", sessionId: "agua-chapada", chatId: "123@g.us" });
  });

  it("grupo ou pessoa sem escolha dão erro; escolhidos vão no payload", () => {
    const base = { ...FORM_INICIAL, agentId: "fazenda-confinamento" };
    expect(montarCorpoRotina({ ...base, destino: { tipo: "grupo", grupoId: "" } }, null)).toEqual({
      ok: false,
      erro: "Escolha o grupo que recebe a mensagem.",
    });
    expect(montarCorpoRotina({ ...base, destino: { tipo: "privado", usuarioId: "" } }, null)).toEqual({
      ok: false,
      erro: "Escolha a pessoa que recebe a mensagem.",
    });
    const privado = montarCorpoRotina({ ...base, destino: { tipo: "privado", usuarioId: USUARIO_ID } }, null);
    expect(privado.ok && privado.corpo.payload).toEqual({ destino: { tipo: "privado", usuarioId: USUARIO_ID } });
  });

  it("chave do destino no JSON livre dá erro", () => {
    const base = { ...FORM_INICIAL, agentId: "fazenda-confinamento" };
    for (const chave of ["destino", "sessionId", "chatId"]) {
      const r = montarCorpoRotina({ ...base, payload: JSON.stringify({ [chave]: "x" }) }, null);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.erro).toContain(`“${chave}”`);
    }
  });

  it("resumo do destino na lista de Rotinas", () => {
    expect(resumoDestino({ rotina: ROTINA_COBRANCA_PLANO_ACAO })).toBeNull();
    expect(resumoDestino({})).toBe("Grupo da área");
    expect(resumoDestino({ destino: { tipo: "grupo", grupoId: GRUPO_ID } }, { grupos: [{ id: GRUPO_ID, nome: "Pecuária" }] })).toBe(
      "Grupo Pecuária",
    );
    expect(resumoDestino({ sessionId: "s1", chatId: "c1" })).toBe("Destino antigo: sessão s1, conversa c1");
    expect(resumoDestino({ destino: { tipo: "grupo" } })).toBe("Destino inválido");
  });
});
