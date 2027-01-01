import { describe, expect, it } from "vitest";
import {
  CATEGORIAS_COR_STATUS, MetadadosDoDocumentoPdfSchema, NOME_ARQUIVO_PDF_REGEX, NumeroComOrigemSchema,
  ORIGENS_DO_NUMERO, SeloDeStatusSchema, TIPOS_DE_DOCUMENTO_PDF, TIPOS_DE_ENTREGA_PDF,
  decidirGeracaoPdf, gerarNomeArquivoPdf, rotuloDaVersao,
} from "../index.js";

const origem = (tipo: string) => ({ tipo, fonte: "MaxSync, pesagem de 12/12/2026" });
describe("decidirGeracaoPdf", () => {
  it.each(["RelatorioExecutivo"] as const)("%s sempre gera PDF", (tipo) => {
    expect(decidirGeracaoPdf(tipo)).toMatchObject({ permitido: true, modo: "sempre", motivo: "SEMPRE_PDF" });
    expect(decidirGeracaoPdf(tipo, { solicitadoExplicitamente: false }).permitido).toBe(true);
  });
  it.each(["TelaVermelha", "ParecerTecnico", "PlanoAcao"] as const)("%s só gera quando pedido", (tipo) => {
    for (const opts of [undefined, {}, { solicitadoExplicitamente: false }]) {
      const r = decidirGeracaoPdf(tipo, opts);
      expect(r).toMatchObject({ permitido: false, modo: "quando_pedido", motivo: "NAO_SOLICITADO_EXPLICITAMENTE" });
      if (!r.permitido) expect(r.mensagem).toContain(tipo);
    }
    expect(decidirGeracaoPdf(tipo, { solicitadoExplicitamente: true }))
      .toMatchObject({ permitido: true, tipo, modo: "quando_pedido", motivo: "SOLICITADO_EXPLICITAMENTE" });
  });
  it.each(["Consulta", "Sondagem", "PerguntaMeta"] as const)("%s nunca gera PDF nem se pedido", (tipo) => {
    for (const opts of [undefined, { solicitadoExplicitamente: true }, { solicitadoExplicitamente: false }]) {
      const r = decidirGeracaoPdf(tipo, opts);
      expect(r).toMatchObject({ permitido: false, modo: "nunca", motivo: "TIPO_NUNCA_GERA_PDF" });
      if (!r.permitido) expect(r.mensagem).toMatch(/nunca gera PDF/i);
    }
  });
  it("recusa tipo desconhecido em runtime e cobre os 7 tipos", () => {
    expect(decidirGeracaoPdf("RelatorioQualquer")).toMatchObject({ permitido: false, motivo: "TIPO_DESCONHECIDO" });
    expect(TIPOS_DE_ENTREGA_PDF).toHaveLength(7);
    expect(TIPOS_DE_DOCUMENTO_PDF).toContain("AnexoConsulta");
  });
});
describe("gerarNomeArquivoPdf", () => {
  it("gera o nome canônico com o dia local", () => {
    expect(gerarNomeArquivoPdf({ tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: "2026-11-05", versao: 1 }))
      .toBe("Max_RelatorioExecutivo_SantaClara_20261105_v1.pdf");
    expect(gerarNomeArquivoPdf({ tipo: "DetalhesDoPedido", organizacao: "Fazenda São João", data: "2026-12-12", versao: 2 }))
      .toBe("Max_DetalhesDoPedido_FazendaSaoJoao_20261212_v2.pdf");
    const nome = gerarNomeArquivoPdf({ tipo: "PlanoAcao", organizacao: " Água  Bonita - Ltda. ", data: "2026-01-31", versao: 12 });
    expect(nome).toBe("Max_PlanoAcao_AguaBonitaLtda_20260131_v12.pdf");
    expect(nome).toMatch(NOME_ARQUIVO_PDF_REGEX);
    expect(nome).toMatch(/^[\x20-\x7E]+$/);
  });
  it.each([
    { tipo: "TelaVermelha", organizacao: "Santa Clara", data: "2026-12-12", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: new Date(0), versao: 1 },
    { tipo: "Consulta", organizacao: "Santa Clara", data: "2026-12-12", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: "2026-12-12", versao: 0 },
    { tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: "2026-12-12", versao: 1.5 },
    { tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: "2026-02-30", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "Santa Clara", data: "12/12/2026", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "../../etc/passwd", data: "2026-12-12", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "Fazenda\\Sede", data: "2026-12-12", versao: 1 },
    { tipo: "RelatorioExecutivo", organizacao: "***", data: "2026-12-12", versao: 1 },
  ])("rejeita entrada inválida %#", (entrada) => { expect(() => gerarNomeArquivoPdf(entrada as never)).toThrow(); });
});

describe("NumeroComOrigemSchema", () => {
  it("rejeita número sem origem ou com origem vazia", () => {
    expect(NumeroComOrigemSchema.safeParse({ valor: 1234.5, unidade: "kg" }).success).toBe(false);
    expect(NumeroComOrigemSchema.safeParse({ valor: 1234.5, origem: {} }).success).toBe(false);
    expect(NumeroComOrigemSchema.safeParse({ valor: 1234.5, origem: { tipo: "ferramenta_externa", fonte: "  " } }).success).toBe(false);
    expect([...ORIGENS_DO_NUMERO]).toEqual(["ferramenta_externa", "ferramenta_deterministica", "ficha_organizacao", "informado_pessoa", "sem_acesso"]);
  });
  it.each(["ferramenta_externa", "ferramenta_deterministica", "ficha_organizacao", "informado_pessoa"])("aceita a origem %s", (tipo) => {
    expect(NumeroComOrigemSchema.safeParse({ valor: 1234.5, unidade: "kg", origem: origem(tipo) }).success).toBe(true);
  });
  it("aceita sem_acesso sem valor e recusa número estimado", () => {
    expect(NumeroComOrigemSchema.safeParse({ valor: null, origem: { tipo: "sem_acesso", fonte: "estoque de silagem" } }).success).toBe(true);
    expect(NumeroComOrigemSchema.safeParse({ valor: 999, origem: origem("sem_acesso") }).success).toBe(false);
    expect(NumeroComOrigemSchema.safeParse({ valor: null, origem: origem("ferramenta_externa") }).success).toBe(false);
    expect(NumeroComOrigemSchema.safeParse({ valor: Number.POSITIVE_INFINITY, origem: origem("ferramenta_externa") }).success).toBe(false);
  });
});

describe("SeloDeStatusSchema", () => {
  it.each(["verde", "amarelo", "vermelho", "neutro"])("aceita categoria de cor %s com palavra legível", (cor) => {
    expect(SeloDeStatusSchema.safeParse({ palavra: "fora da tolerância", cor }).success).toBe(true);
    expect(CATEGORIAS_COR_STATUS).toContain(cor);
  });
  it.each([
    { palavra: "", cor: "verde" }, { palavra: "🔴 crítico", cor: "vermelho" }, { palavra: "123", cor: "verde" },
    { palavra: "🇧🇷 crítico", cor: "vermelho" }, { palavra: "1️⃣ meta", cor: "verde" }, { palavra: "👨‍👩‍👧 família", cor: "neutro" },
    { cor: "verde" }, { palavra: "na meta", cor: "azul" }, { palavra: "na meta", cor: "#3d6b35" },
  ])("rejeita selo inválido %#", (selo) => { expect(SeloDeStatusSchema.safeParse(selo).success).toBe(false); });
});

describe("MetadadosDoDocumentoPdfSchema e versão", () => {
  const valido = { organizacao: "Santa Clara", data: "2026-12-20", versao: 3, autor: "Max", status: { palavra: "Rascunho", cor: "neutro" } };
  it("aceita metadados completos e exige os campos obrigatórios", () => {
    expect(MetadadosDoDocumentoPdfSchema.safeParse(valido).success).toBe(true);
    expect(MetadadosDoDocumentoPdfSchema.safeParse({ ...valido, status: undefined }).success).toBe(true);
    for (const campo of ["organizacao", "data", "versao", "autor"] as const) {
      const { [campo]: _removido, ...sem } = valido;
      expect(MetadadosDoDocumentoPdfSchema.safeParse(sem).success).toBe(false);
    }
    expect(MetadadosDoDocumentoPdfSchema.safeParse({ ...valido, versao: 0 }).success).toBe(false);
    for (const data of ["20/12/2026", "2026-02-31", "2026-13-01", "2026-04-31"]) {
      expect(MetadadosDoDocumentoPdfSchema.safeParse({ ...valido, data }).success).toBe(false);
    }
    expect(NumeroComOrigemSchema.safeParse({ valor: 1, origem: { tipo: "ferramenta_externa", fonte: "MaxSync", data: "2026-02-31" } }).success).toBe(false);
  });
  it("formata versão como v{n}", () => {
    expect(rotuloDaVersao(3)).toBe("v3");
    expect(() => rotuloDaVersao(0)).toThrow();
    expect(() => rotuloDaVersao(1.5)).toThrow();
  });
});
