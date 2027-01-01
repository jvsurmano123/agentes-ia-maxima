import { type EscritorioAtendimento, EscritorioAtendimentoSchema } from "@maxima/shared-types";
import { describe, expect, it } from "vitest";
import { atendimentosDeDemonstracao } from "../lib/escritorio/demo";
import { juntarAtendimentos, linhaDoPasso, nomeDoCampo, passosDoAtendimento, resumoDoDado } from "../lib/escritorio/roteiro";
import { getPreviewAgentesEfetivos, PREVIEW_ORG_MAXIMA_ID } from "../lib/preview-data";

const agentes = getPreviewAgentesEfetivos(PREVIEW_ORG_MAXIMA_ID);
const completo = atendimentosDeDemonstracao(agentes, Date.parse("2026-12-31T12:00:00Z"))[0]!;
const linhas = (a: EscritorioAtendimento) => passosDoAtendimento(a).flatMap((p) => linhaDoPasso(p, a) ?? []);

describe("Roteiro do escritório", () => {
  it("conta a história inteira: pedido, delegação com a fala, dados, conferência e resposta", () => {
    expect(passosDoAtendimento(completo).map((p) => p.tipo)).toEqual([
      "pedido",
      "inicio",
      "rota",
      "inicio",
      "inicio",
      "consulta",
      "retorno",
      "consulta",
      "retorno",
      "fim",
      "auditoria",
      "auditoria",
      "fim",
      "resposta",
    ]);
    const falas = linhas(completo).filter((l) => l.tipo === "fala");
    expect(falas.map((l) => [l.de, l.para])).toEqual([
      [completo.solicitante, "orquestrador"],
      ["orquestrador", "dir-negocios-pecuaria"],
      ["dir-negocios-pecuaria", "fazenda-confinamento"],
      ["fazenda-confinamento", "dir-negocios-pecuaria"],
      ["dir-negocios-pecuaria", "orquestrador"],
      ["orquestrador", completo.solicitante],
    ]);
  });

  it("ao vivo, os passos só crescem no fim", () => {
    const todos = passosDoAtendimento(completo);
    for (let n = 0; n <= completo.eventos.length; n += 1) {
      const parcial = passosDoAtendimento({
        ...completo,
        estado: "em_andamento",
        resposta: null,
        duracaoMs: null,
        eventos: completo.eventos.slice(0, n),
      });
      expect(parcial).toEqual(todos.slice(0, parcial.length));
    }
  });

  it("registro antigo, sem a fala gravada, mostra a ação e não inventa texto", () => {
    const antigo = {
      ...completo,
      eventos: [
        {
          t: 1,
          tipo: "agente" as const,
          agenteId: "dir-marketing",
          fase: "inicio" as const,
          de: null,
          texto: null,
        },
      ],
    };
    expect(linhas(antigo)[1]).toMatchObject({
      tipo: "acao",
      de: "orquestrador",
      para: "dir-marketing",
      texto: "passou a tarefa",
    });
    const direto = { ...antigo, origem: "playground" as const };
    expect(passosDoAtendimento(direto)[1]).toMatchObject({
      tipo: "inicio",
      de: null,
    });
  });

  it("junta o que chega por id e solta o que ficou parado", () => {
    const parado = {
      ...completo,
      id: "parado",
      estado: "em_andamento" as const,
      iniciadoEm: "2026-12-31T11:00:00.000Z",
    };
    const vivo = { ...completo, id: "vivo", estado: "em_andamento" as const };
    const resposta = {
      geradoEm: "2026-12-31T12:00:10.000Z",
      atendimentos: [{ ...vivo, estado: "concluido" as const }],
      rotinas: [],
      aprovacoes: [],
    };
    expect(juntarAtendimentos([parado, vivo], resposta).map((a) => [a.id, a.estado])).toEqual([["vivo", "concluido"]]);
  });

  it("escreve o dado de um jeito legível", () => {
    expect(nomeDoCampo("custoPorArroba")).toBe("custo por arroba");
    expect(resumoDoDado([{ campo: "peso_final_kg", valor: "452" }], "x")).toBe("peso final kg: 452");
    expect(resumoDoDado([], "calcularGMD")).toBe("Calcular GMD");
  });

  it("a demonstração usa o contrato do servidor e só agentes que existem, em qualquer equipe", () => {
    const ids = new Set(agentes.map((a) => a.id));
    for (const a of atendimentosDeDemonstracao(agentes)) {
      expect(EscritorioAtendimentoSchema.parse(a)).toEqual(a);
      for (const e of a.eventos) if ("agenteId" in e) expect(ids.has(e.agenteId), e.agenteId).toBe(true);
    }
    expect(atendimentosDeDemonstracao(agentes).length).toBe(6);
    const enxuta = agentes.filter((a) => a.tier < 2 || a.parentDirectorId === "dir-marketing");
    expect(atendimentosDeDemonstracao(enxuta)).toHaveLength(2);
  });
});
