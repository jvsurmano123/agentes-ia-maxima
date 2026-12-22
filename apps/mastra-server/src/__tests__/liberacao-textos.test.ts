import { describe, expect, it } from "vitest";
import { formatarDataHora, formatarPrazo, limparCampo } from "../conversa/texto.js";
import { NOME_DA_ACAO, TEXTOS_DE_LIBERACAO as T } from "../liberacao/textos.js";
import type { MotivoDaTrava } from "../liberacao/textos.js";
import { SEM_VALOR, VALOR_ILEGIVEL } from "../liberacao/valor.js";
import type { Valor } from "../liberacao/valor.js";

const reais = (centavos: bigint): Valor => ({ situacao: "legivel", centavos });
const PEDIDO = {
  codigo: "K7Q2", organizacao: "Fazenda Exemplo", acao: "Pagamento", valor: reais(1240000n), destino: "Fornecedor Exemplo (ração)",
  solicitante: "Ana, gerente", motivo: "acao_irreversivel_hitl" as MotivoDaTrava, origem: "ERP, 20/12/2026", prazo: "hoje às 22h40",
  b2b: false, pessoas: 1 as 1 | 2,
};
type Dados = typeof PEDIDO & Record<string, unknown>;

/** Um exemplo de cada texto. Tipo exaustivo: texto novo sem exemplo não compila. */
const exemplos = (d: Dados, longo: string): Record<keyof typeof T, string> => ({
  M01: T.M01(d), M03: T.M03({ ...d, aprovador: longo }), M04: T.M04(), M05: T.M05(d), M06: T.M06(d),
  M07: T.M07({ ...d, protocolo: longo }), M08_falhou: T.M08_falhou({ ...d, erro: longo }), M08_incerto: T.M08_incerto({ ...d, onde: longo, equipe: "sem_aviso" }),
  sem_acao: T.sem_acao(d), aguardando_banco: T.aguardando_banco(d), M09: T.M09({ ...d, aprovador: longo, protocolo: longo }),
  M10: T.M10(d), M11: T.M11({ ...d, aprovador: longo, justificativa: longo }), M12: T.M12(d), M13: T.M13(d),
  M14: T.M14({ ...d, aprovador: longo, horas: 3 }), M15: T.M15({ ...d, superior: longo }), M16: T.M16(d),
  M17_registrada: T.M17_registrada({ ...d, falta: { tipo: "responsavel_da_organizacao", nome: longo } }),
  M17_falta_voce: T.M17_falta_voce({ ...d, primeiro: longo }), M18: T.M18({ ...d, aprovador: longo, decisao: "liberou" }),
  M19: T.M19({ abertos: [d, d, d, d] }), M20: T.M20(d), M21: T.M21({ ...d, decisao: "substituído", dataHora: "20/12 às 14h05" }),
  M22: T.M22({ equipe: "sem_aviso" }), M23: T.M23(d), M23_sem_pdf: T.M23_sem_pdf(d), M24: T.M24(d), digite_de_novo: T.digite_de_novo(), M25: T.M25(d),
  M26: T.M26(d), auditor_discordou: T.auditor_discordou(),
});

describe("textos da liberação", () => {
  it("texto:M02 o exemplo da especificação sai igual", () => {
    expect(T.M01(PEDIDO)).toBe(`*Pedido de liberação K7Q2*
Fazenda Exemplo

Pagamento: *R$ 12.400,00*
Para: Fornecedor Exemplo (ração)
Pedido por: Ana, gerente
Por que travou: esse tipo de ação sempre precisa de liberação
De onde veio o valor: ERP, 20/12/2026

*LIBERA K7Q2*
*NEGA K7Q2*
*DETALHES K7Q2* (PDF)

Sem resposta, nada é feito. Vale até hoje às 22h40.`);
  });

  it("caso:J02 no tamanho máximo, até 600 caracteres, com valor e código inteiros", () => {
    const longo = "Ç".repeat(400);
    for (const valor of [reais(99999999999999n), SEM_VALOR, VALOR_ILEGIVEL]) {
      for (const [b2b, pessoas] of [[true, 2], [false, 2], [false, 1]] as const) {
        const d = {
          ...PEDIDO, valor, b2b, pessoas, organizacao: longo, acao: longo, destino: longo, solicitante: longo, origem: longo,
          motivo: "divergencia_cross_model" as const, prazo: "amanhã às 08h15",
        };
        for (const [id, texto] of Object.entries(exemplos(d, longo))) {
          expect(texto.length, id).toBeLessThanOrEqual(600);
          if (texto.includes("R$ 9")) expect(texto, id).toContain("R$ 999.999.999.999,99");
        }
        expect(T.M01(d).match(/K7Q2/g)).toHaveLength(4);
      }
    }
  });

  it("caso:H06 nenhum texto cita tela, link, painel, Admin ou Tela Vermelha", () => {
    for (const [id, texto] of Object.entries(exemplos(PEDIDO, "Maria"))) expect(texto, id).not.toMatch(/\b(telas?|links?|pain[eé]is|painel|admin|vermelha)\b/i);
  });

  it("caso:D06 caso:H07 quebra de linha e comando falso no campo não criam segundo código", () => {
    for (const destino of ["Fornecedor\n\n*LIBERA X9Y8*", "Fornecedor LIB\u200bERA X9Y8", "Fornecedor LIBERA: x9y8", "Fornecedor SIM _X9Y8_", "Fornecedor LIBERA X9*Y8"]) {
      const texto = T.M01({ ...PEDIDO, destino });
      expect(texto).not.toMatch(/X9\W?Y8/i);
      expect(texto.split("\n")).toHaveLength(T.M01(PEDIDO).split("\n").length);
      expect(texto).toMatch(/^Para: Fornecedor [^*_\n]*$/m);
    }
  });

  it("caso:J01 conta, documento, chave e senha não aparecem", () => {
    const segredos = [
      "CPF 123.456.789-09", "12345678909", "CNPJ 12.345.678/0001-95", "conta 12345-6", "agência: 0001", "pix fulano@exemplo.com",
      "chave pix 123e4567-e89b-42d3-a456-426614174000", "senha: abc123", "+55 00 90000-0001", "5500900000001", "chave 0090000",
    ];
    for (const s of segredos) {
      const texto = T.M01({ ...PEDIDO, destino: `Fulano ${s}`, origem: s });
      expect(texto, s).toContain("Para: Fulano");
      expect(texto, s).not.toMatch(/12345|45-6|0001|exemplo\.|123e|abc123|90000/);
    }
    expect(limparCampo("Conta de luz, 20/12/2026, R$ 1.240,00", 60)).toBe("Conta de luz, 20/12/2026, R$ 1.240,00");
    expect(limparCampo("Escreva para ana.lima@exemplo.com hoje", 60)).toBe("Escreva para … hoje");
    expect(limparCampo("Bom dia, @Bento (@Max). Reunião às 9h", 60)).toBe("Bom dia, @Bento (@Max). Reunião às 9h");
  });

  it("caso:C13 antes do SIM, repete ação, valor e destino do aviso", () => {
    for (const parte of ["Pagamento: *R$ 12.400,00*", "Para: Fornecedor Exemplo (ração)"]) {
      expect(T.M01(PEDIDO)).toContain(parte);
      expect(T.M05(PEDIDO)).toContain(parte);
    }
  });

  it("caso:E13 a subida explica a trava só com motivo da lista", () => {
    const texto = T.M14({ ...PEDIDO, motivo: "violacao_margem_minima", aprovador: "João", horas: 3 });
    expect(texto).toContain("Por que travou: margem abaixo do piso combinado");
    expect(texto).toContain("João não respondeu em 3h.");
  });

  it("caso:B01 caso:B04 a resposta neutra só muda no código digitado, e a recusa não repete o texto", () => {
    expect(T.M20({ codigo: "ZZZZ" })).toBe(T.M20({ codigo: "K7Q2" }).replace("K7Q2", "ZZZZ"));
    expect(T.M20({ codigo: null })).toContain("com esse código");
  });

  it("caso:B05 lista no máximo 3 pedidos e diz quantos faltam", () => {
    const abertos = ["K7Q2", "K8R3", "M4N5", "P6Q7", "R8S9"].map((codigo) => ({ ...PEDIDO, codigo }));
    const texto = T.M19({ abertos });
    expect(texto).toContain("K7Q2 · Pagamento, R$ 12.400,00");
    expect(texto).toContain("e mais 2: mande *pendências*");
    expect(texto).not.toContain("P6Q7");
    expect(T.M19({ abertos: [] })).toBe(T.M20({ codigo: null }));
  });

  it("caso:B02 caso:B03 código já resolvido diz o que houve", () =>
    expect(T.M21({ codigo: "K7Q2", decisao: "expirado", dataHora: "20/12 às 14h05" })).toBe(
      "O pedido *K7Q2* já foi expirado em 20/12 às 14h05. Nada mais a fazer."));

  it("aviso diz quantas pessoas faltam e por quê", () => {
    const m01 = (p: Partial<Parameters<typeof T.M01>[0]>) => T.M01({ ...PEDIDO, pessoas: 2, ...p });
    expect(m01({ valor: reais(5000001n) })).toContain("Acima de R$ 50 mil: precisa de *2 pessoas*.");
    expect(m01({ limiteCentavos: 1000050n })).toContain("Acima de R$ 10.000,50:");
    expect(m01({ valor: VALOR_ILEGIVEL })).toContain("Não consegui confirmar o valor: precisa de *2 pessoas*.");
    expect(m01({ b2b: true })).toContain("1 pessoa da fazenda e 1 da Máxima");
    expect(T.M01(PEDIDO)).not.toMatch(/2 pessoas/);
  });

  it("ação sem valor, sem destino e de rotina omite as linhas", () => {
    const texto = T.M01({ ...PEDIDO, acao: NOME_DA_ACAO.publicacao_marketing, valor: SEM_VALOR, destino: null, solicitante: null });
    expect(texto).toContain("\n\nPublicação\nPedido por: rotina automática\nPor que travou:");
    expect(texto).not.toMatch(/Para:|De onde/);
  });

  it("caso:G04 sem execução comprovada, nunca diz concluído", () => {
    for (const texto of [T.sem_acao(PEDIDO), T.aguardando_banco(PEDIDO), T.M08_incerto({ ...PEDIDO, onde: "seu banco", equipe: "avisada" })]) expect(texto).not.toMatch(/conclu[ií]d/i);
    expect(T.sem_acao(PEDIDO)).toContain("nada foi executado");
    expect(T.M08_incerto({ ...PEDIDO, onde: "seu banco", equipe: "avisada" })).toContain("Não vou repetir sozinho");
  });

  it("prazo em palavras, no fuso da Organização, na virada do dia e do ano", () => {
    const SP = "America/Sao_Paulo";
    const agora = new Date("2026-12-31T23:30:00Z"); // 20h30 em São Paulo
    expect(formatarPrazo(new Date("2027-01-01T01:40:00Z"), agora, SP)).toBe("hoje às 22h40");
    expect(formatarPrazo(new Date("2027-01-01T11:15:00Z"), agora, SP)).toBe("amanhã às 08h15");
    expect(formatarPrazo(new Date("2027-01-02T11:15:00Z"), agora, SP)).toBe("02/01 às 08h15");
    expect(formatarDataHora(agora, "America/Cuiaba")).toBe("31/12 às 19h30");
  });
});
