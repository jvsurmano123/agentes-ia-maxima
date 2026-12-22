import { describe, expect, it } from "vitest";
import { lerComandoDeAcao, lerData } from "../acoes/comandos.js";
import { TEXTOS_DE_ACAO as T } from "../acoes/textos.js";
import { lerComandoDeLiberacao } from "../liberacao/gramatica.js";

describe("comandos de ação", () => {
  it.each<[string, object]>([
    ["pendências", { tipo: "pendencias", filtro: null }],
    ["Pendencias.", { tipo: "pendencias", filtro: null }],
    ["minhas ações", { tipo: "pendencias", filtro: null }],
    ["o que falta?", { tipo: "pendencias", filtro: null }],
    ["pendências fazer", { tipo: "pendencias", filtro: "fazer" }],
    ["mostrar", { tipo: "mostrar" }],
    ["a17", { tipo: "codigo", acao: 17 }],
    ["Feito", { tipo: "feito", acao: null, prova: null }],
    ["feito a17", { tipo: "feito", acao: 17, prova: null }],
    ["FEITO A17!", { tipo: "feito", acao: 17, prova: null }],
    ["feito A17, 32 kg no cocho", { tipo: "feito", acao: 17, prova: "32 kg no cocho" }],
    ["feito A17\n32 kg", { tipo: "feito", acao: 17, prova: "32 kg" }],
    ["prazo A17 25/12", { tipo: "prazo", acao: 17, quando: "25/12" }],
    ["prazo A17 para o dia 25/12", { tipo: "prazo", acao: 17, quando: "25/12" }],
    ["prazo A17 até amanhã", { tipo: "prazo", acao: 17, quando: "amanhã" }],
    ["prazo A17", { tipo: "prazo", acao: 17, quando: null }],
    ["passar A17 Maria", { tipo: "passar", acao: 17, para: "Maria" }],
    ["passar A17 para a Maria José", { tipo: "passar", acao: 17, para: "Maria José" }],
    ["ACEITA P9", { tipo: "aceita", pedido: 9 }],
    ["aceita p9.", { tipo: "aceita", pedido: 9 }],
    ["RECUSA P9", { tipo: "recusa", pedido: 9, motivo: null }],
    ["RECUSA P9 *falta* gente", { tipo: "recusa", pedido: 9, motivo: "falta gente" }],
  ])("%j", (t, esperado) => expect(lerComandoDeAcao(t)).toEqual(esperado));

  it.each(["feito A17 e A18", "feito A17, A18", "ACEITA P9 e P10", "ACEITA P9 mas só até sexta", "RECUSA P9 P10"])(
    "dois códigos ou sobra não mudam nada: %j", (t) => expect(lerComandoDeAcao(t)).toEqual({ tipo: "um_por_vez" }));

  it.each([
    "feito?", "feito o serviço do lote 3", "prazo do boleto", "passar o gado para o pasto 4", "aceita sim", "ACEITA A17", "feito P9",
    "feito A0", "feito A\u200b17", "ACEITA \u04209", "aceita P9\u200b", "não feito A17", "mostrar o lote 3", "minhas ações da bolsa",
    "1", "sim", "",
  ])("segue para o agente: %j", (t) => expect(lerComandoDeAcao(t)).toBeNull());

  it("nenhum comando de ação é também comando de liberação", () => {
    for (const t of ["feito A234", "prazo A234 25/12", "ACEITA P234", "RECUSA P234", "A234", "pendências"]) expect(lerComandoDeLiberacao(t)).toBeNull();
  });
});

describe("data pedida", () => {
  const HOJE = "2026-12-22";
  it.each([
    ["hoje", "2026-12-22"], ["Amanhã", "2026-12-23"], ["25/12", "2026-12-25"], ["5/1", "2027-01-05"], ["25/12/26", "2026-12-25"],
    ["01/03/2027", "2027-03-01"], ["22/12", "2026-12-22"],
  ])("%s = %s", (t, dia) => expect(lerData(t, HOJE)).toEqual({ ok: true, dia }));
  it.each([["20/12", "passada"], ["21/12/2026", "passada"], ["31/02", "invalida"], ["25/13", "invalida"], ["semana que vem", "invalida"], ["", "invalida"]])(
    "%s é recusada (%s)", (t, motivo) => expect(lerData(t, HOJE)).toEqual({ ok: false, motivo }));
  it("29/02 vale só em ano bissexto", () => {
    expect(lerData("29/02", "2027-12-22")).toEqual({ ok: true, dia: "2028-02-29" });
    expect(lerData("29/02", HOJE)).toEqual({ ok: false, motivo: "invalida" });
  });
});

describe("textos de ação", () => {
  const SP = "America/Sao_Paulo";
  const agora = new Date("2026-12-22T15:00:00Z");
  const valor = { situacao: "legivel", centavos: 1240000n } as const;
  const liberacao = (codigo: string, iso: string) => ({ codigo, acao: "Pagamento", valor, expiraEm: new Date(iso) });
  const vazio = { liberacoes: [], confirmacoes: [], acoes: [], filtro: null, agora, fuso: SP } as const;

  it("lista nos três blocos, com o mais urgente primeiro", () => {
    expect(T.pendencias({
      ...vazio,
      liberacoes: [liberacao("M4N5", "2026-12-23T11:15:00Z"), liberacao("K7Q2", "2026-12-23T01:40:00Z")],
      confirmacoes: [{ resumo: "Chuva de 32 mm (seu áudio)" }],
      acoes: [{ codigo: 2, descricao: "Enviar cotação de sal", prazo: "2026-12-22" }, { codigo: 1, descricao: "Ajustar o cocho", prazo: "2026-12-18" }],
    })).toBe(`*Esperando você* (5)

*Liberar*
K7Q2 · Pagamento R$ 12.400,00, até 22h40
M4N5 · Pagamento R$ 12.400,00, até 23/12 08h15
Responda *LIBERA K7Q2* ou *DETALHES K7Q2*

*Confirmar*
Chuva de 32 mm (seu áudio)
Responda *mostrar*

*Fazer*
A1 · Ajustar o cocho, venceu 18/12
A2 · Enviar cotação de sal, até 22/12
Responda *feito A1* quando terminar`);
  });

  it("nada pendente", () => {
    expect(T.pendencias(vazio)).toBe("Nada pendente com você agora.");
    expect(T.pendencias({ ...vazio, filtro: "fazer", confirmacoes: [{ resumo: "x" }] })).toBe("Nada pendente com você agora.");
  });

  it("muita coisa cabe em 600 caracteres e diz quanto falta", () => {
    const longo = "Ç".repeat(300);
    const muitos = <V>(v: V) => Array.from({ length: 30 }, () => v);
    const cheio = {
      ...vazio,
      liberacoes: muitos({ ...liberacao("K7Q2", "2026-12-23T11:15:00Z"), acao: longo, valor: { situacao: "legivel", centavos: 999999999n } as const }),
      confirmacoes: muitos({ resumo: longo }), acoes: muitos({ codigo: 99999, descricao: longo, prazo: "2026-12-18" }),
    };
    const geral = T.pendencias(cheio);
    for (const parte of ["e mais 27: mande *pendências liberar*", "e mais 28: mande *pendências confirmar*", "e mais 27: mande *pendências fazer*"]) expect(geral).toContain(parte);
    for (const filtro of [null, "liberar", "confirmar", "fazer"] as const) expect(T.pendencias({ ...cheio, filtro }).length, String(filtro)).toBeLessThanOrEqual(600);
  });

  it("todo texto cabe em 600 caracteres e não cita lugar que a pessoa não usa", () => {
    const n = "Ç".repeat(400);
    const mudanca = { tipo: "passar", para: n } as const;
    const aviso = { tipo: "incerto" } as const;
    const todos: Record<keyof typeof T, string> = {
      pendencias: T.pendencias(vazio), pendencias_no_grupo: T.pendencias_no_grupo(), nada_para_mostrar: T.nada_para_mostrar(),
      acao_nao_encontrada: T.acao_nao_encontrada({ acao: 17 }),
      qual_acao: T.qual_acao({ acoes: Array.from({ length: 9 }, () => ({ codigo: 17, descricao: n })) }), um_por_vez: T.um_por_vez(),
      pedir_prova: T.pedir_prova({ acao: 17, descricao: n, prova: n }), confirmar_prova: T.confirmar_prova({ acao: 17, descricao: n }),
      concluida: T.concluida({ acao: 17, descricao: n }), prova_em_analise: T.prova_em_analise({ acao: 17, gestor: n, aviso }),
      pedir_data: T.pedir_data({ acao: 17 }), data_passada: T.data_passada({ acao: 17 }), pedir_pessoa: T.pedir_pessoa({ acao: 17 }),
      pessoa_nao_encontrada: T.pessoa_nao_encontrada({ acao: 17, nome: n }), qual_pessoa: T.qual_pessoa({ opcoes: Array.from({ length: 9 }, () => n) }),
      prazo_mudou: T.prazo_mudou({ acao: 17, novoPrazo: "2026-12-25" }), passada_adiante: T.passada_adiante({ acao: 17, para: n, aviso }),
      recebeu_acao: T.recebeu_acao({ acao: 17, de: n, descricao: n, prazo: "2026-12-25" }),
      pedido_enviado: T.pedido_enviado({ acao: 17, gestor: n, mudanca, aviso }), pedido_sem_gestor: T.pedido_sem_gestor({ acao: 17, aviso }),
      pedido_para_a_maxima: T.pedido_para_a_maxima({ fazenda: n, pedido: T.pedido_ao_gestor({ acao: 17, pedido: 9, solicitante: n, descricao: n, mudanca, duvida: n }) }),
      pedido_ao_gestor: T.pedido_ao_gestor({ acao: 17, pedido: 9, solicitante: n, descricao: n, mudanca, duvida: n }),
      pedido_nao_encontrado: T.pedido_nao_encontrado({ pedido: 9 }), pedido_ja_respondido: T.pedido_ja_respondido({ pedido: 9 }),
      decisao_registrada: T.decisao_registrada({ pedido: 9, aceito: true, solicitante: n, aviso }),
      pedido_aceito: T.pedido_aceito({ acao: 17, gestor: n, mudanca: { tipo: "prova" } }),
      pedido_recusado: T.pedido_recusado({ acao: 17, gestor: n, motivo: n }), previa_do_aviso: T.previa_do_aviso({ para: n, texto: n }),
      aviso: T.aviso({ de: n, texto: n }), descartado: T.descartado(), resposta_invalida: T.resposta_invalida({ referencia: "A17" }),
    };
    for (const [id, texto] of Object.entries(todos)) {
      expect(texto.length, id).toBeLessThanOrEqual(600);
      expect(texto, id).not.toMatch(/\b(tela|link|painel|admin|gps)\b/i);
    }
  });
});
