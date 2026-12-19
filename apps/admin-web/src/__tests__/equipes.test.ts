import { describe, expect, it } from "vitest";
import type { AuthMeResponse, EffectiveAgent, ImpactoModelo, Organizacao, SkillCatalogEntry } from "@maxima/shared-types";
import { comEscopo } from "../lib/api";
import {
  acessoDoOperador,
  agentesDaConsultoria,
  descricaoHerancaPop,
  descricaoRestauracao,
  diretoriasDoCatalogo,
  equipeDaCamada,
  escopoDaUrl,
  frenteNaEquipe,
  frentesDaEquipe,
  hrefAgenteNaCamada,
  hrefCriarAgenteDoPedido,
  hrefStudio,
  ondeNaCamada,
  organizacoesDoOperador,
  partesAjustadas,
  partesDaFazenda,
  pedidoAberto,
  protocoloPedido,
  resumoImpacto,
  rotuloHeranca,
  rotuloVoltar,
  temAjuste,
} from "../lib/equipes";
import { getPreviewAgentesEfetivos, PREVIEW_ORG_MAXIMA_ID } from "../lib/preview-data";
import { guardaExclusaoAgente, guardaExclusaoSkill, rotuloOcultar } from "../lib/studio";
import type { OperadorSessao } from "../lib/types";

const base = getPreviewAgentesEfetivos(PREVIEW_ORG_MAXIMA_ID)[0]!;

function agente(id: string, extra: Partial<EffectiveAgent> = {}): EffectiveAgent {
  return { ...base, id, nome: id, tier: 2, parentDirectorId: "dir-x", subordinateIds: [], status: "ativo", isStructural: false, deletable: true, ...extra };
}

const MAXIMA_ID = "00000000-0000-4000-8000-000000000001";
const FAZENDA_A = "00000000-0000-4000-8000-00000000000a";
const FAZENDA_B = "00000000-0000-4000-8000-00000000000b";

function org(id: string, tipo: "interna" | "cliente", nome: string): Organizacao {
  return { id, slug: nome.toLowerCase().replace(/\s+/g, "-"), nome, tipo, ativa: true, parametrosMetodologia: {}, criadoEm: "2026-01-01T00:00:00.000Z" };
}

const ORGS = [org(MAXIMA_ID, "interna", "Máxima Agronegócios"), org(FAZENDA_A, "cliente", "Fazenda A"), org(FAZENDA_B, "cliente", "Fazenda B")];

function perfil(extra: Partial<AuthMeResponse>): AuthMeResponse {
  return {
    authUserId: "00000000-0000-4000-8000-0000000000ff",
    email: "operador@example.com",
    usuario: null,
    organizacoes: [],
    maxNivelPermissao: null,
    vinculadoAgora: false,
    acessoAdmin: false,
    ...extra,
  };
}

function operador(p: AuthMeResponse | null, authDesabilitada = false): OperadorSessao {
  return {
    authDesabilitada,
    authUserId: p?.authUserId ?? null,
    email: p?.email ?? null,
    emailConfirmado: true,
    nome: "Operador",
    perfil: p,
    perfilErro: null,
  };
}

const USUARIO_FAZENDA = {
  id: "00000000-0000-4000-8000-0000000000c1",
  organizationId: FAZENDA_A,
  nome: "Peão",
  telefoneWhatsapp: "+5565999990000",
  email: null,
  ativo: true,
  authUserId: null,
  criadoEm: "2026-01-01T00:00:00.000Z",
};

describe("camadas do Studio", () => {
  it("só a Máxima tem a aba Modelo Fazenda", () => {
    expect(equipeDaCamada("interna", "organizacao")).toBe("maxima");
    expect(equipeDaCamada("interna", "modelo_fazenda")).toBe("modelo_fazenda");
    expect(equipeDaCamada("cliente", "modelo_fazenda")).toBe("fazenda");
    expect(escopoDaUrl("?escopo=modelo_fazenda", "interna")).toBe("modelo_fazenda");
    expect(escopoDaUrl("?escopo=modelo_fazenda", "cliente")).toBe("organizacao");
    expect(escopoDaUrl(null, "interna")).toBe("organizacao");
  });

  it("links preservam a camada", () => {
    expect(hrefStudio("organizacao")).toBe("/hierarquia");
    expect(hrefStudio("modelo_fazenda")).toBe("/hierarquia?escopo=modelo_fazenda");
    expect(hrefAgenteNaCamada("esp a", "modelo_fazenda")).toBe("/agentes/esp%20a?escopo=modelo_fazenda");
    expect(comEscopo("/x/agentes", "organizacao")).toBe("/x/agentes");
    expect(comEscopo("/x/agentes")).toBe("/x/agentes");
    expect(comEscopo("/x/agentes", "modelo_fazenda")).toBe("/x/agentes?escopo=modelo_fazenda");
    expect(comEscopo("/x/agentes?a=1", "modelo_fazenda")).toBe("/x/agentes?a=1&escopo=modelo_fazenda");
  });

  it("frentes por equipe: Ponte B2B só nas fazendas", () => {
    expect(frentesDaEquipe("maxima")).toEqual(["interna"]);
    expect(frentesDaEquipe("modelo_fazenda")).toEqual(["cliente", "ponte_b2b"]);
    expect(frentesDaEquipe("fazenda")).toEqual(["cliente", "ponte_b2b"]);
    expect(frenteNaEquipe("ponte_b2b", "maxima")).toBe(false);
    expect(frenteNaEquipe("estrutural", "fazenda")).toBe(true);
  });

  it("Diretorias do catálogo na ordem do organograma, sem estruturais", () => {
    const lista = [
      agente("a", { diretoria: "Ponte B2B" }),
      agente("b", { diretoria: "Fazenda" }),
      agente("c", { diretoria: "Estrutural" }),
      agente("d", { diretoria: "Fazenda" }),
    ];
    expect(diretoriasDoCatalogo(lista)).toEqual(["Fazenda", "Ponte B2B"]);
  });

  it("Consultoria da Máxima = especialistas do dir-consultoria", () => {
    const lista = [agente("x", { parentDirectorId: "dir-consultoria" }), agente("y", { parentDirectorId: "dir-financeiro" })];
    expect(agentesDaConsultoria(lista).map((a) => a.id)).toEqual(["x"]);
  });
});

describe("selos de herança", () => {
  const ajustado = {
    origem: "modelo_fazenda" as const,
    estado: "ajustado" as const,
    camposAjustados: ["minNivelPermissao"],
    secoesAjustadas: ["toneRules"],
    statusAjustado: true,
    ajustadoNoModelo: false,
  };

  it("rótulos por equipe", () => {
    expect(rotuloHeranca("padrao", "fazenda")).toBe("Herdado do Modelo");
    expect(rotuloHeranca("ajustado", "fazenda")).toBe("Ajustado nesta fazenda");
    expect(rotuloHeranca("exclusivo", "fazenda")).toBe("Exclusivo desta fazenda");
    expect(rotuloHeranca("ajustado", "modelo_fazenda")).toBe("Ajustado no Modelo");
    expect(rotuloVoltar("fazenda")).toBe("Voltar ao Modelo");
    expect(rotuloVoltar("maxima")).toBe("Voltar ao padrão");
    expect(ondeNaCamada("modelo_fazenda")).toBe("no Modelo Fazenda");
  });

  it("partes ajustadas com rótulos legíveis", () => {
    expect(partesAjustadas(ajustado)).toEqual(["Nível de Permissão mínimo", "Tom de voz", "Status"]);
    expect(temAjuste(ajustado)).toBe(true);
    expect(temAjuste({ ...ajustado, estado: "padrao", camposAjustados: [], secoesAjustadas: [], statusAjustado: false })).toBe(false);
    expect(temAjuste(undefined)).toBe(false);
  });

  it("tooltip do POP diz de onde ele vem", () => {
    expect(descricaoHerancaPop("padrao", "fazenda", true)).toContain("versão do Modelo");
    expect(descricaoHerancaPop("ajustado", "fazenda")).toContain("Versão própria desta fazenda");
    expect(descricaoHerancaPop("exclusivo", "modelo_fazenda")).toContain("todas as fazendas");
  });
});

describe("restaurar agente oculto", () => {
  const heranca = (estado: "padrao" | "ajustado" | "exclusivo") => ({
    origem: "modelo_fazenda" as const,
    estado,
    camposAjustados: [],
    secoesAjustadas: [],
    statusAjustado: false,
    ajustadoNoModelo: false,
  });

  it("o aviso diz o que o agente volta a ser", () => {
    expect(descricaoRestauracao(heranca("padrao"), "fazenda")).toBe("Volta a atender, igual ao Modelo Fazenda.");
    expect(descricaoRestauracao(heranca("ajustado"), "fazenda")).toContain("com o ajuste que tinha antes");
    expect(descricaoRestauracao(heranca("exclusivo"), "fazenda")).toBe("Volta a atender nesta fazenda.");
    expect(descricaoRestauracao(heranca("padrao"), "maxima")).toContain("padrão do repositório");
    expect(descricaoRestauracao(undefined, "modelo_fazenda")).toContain("padrão do repositório");
  });
});

describe("ocultar e apagar por equipe", () => {
  it("herdado é ocultado só na camada; exclusivo é apagado", () => {
    const herdado = agente("h", { heranca: { origem: "modelo_fazenda", estado: "padrao", camposAjustados: [], secoesAjustadas: [], statusAjustado: false, ajustadoNoModelo: false } });
    const guardaHerdado = guardaExclusaoAgente(herdado, 0, "fazenda");
    expect(guardaHerdado).toMatchObject({ permitido: true, modo: "tombstone" });
    expect(guardaHerdado.motivo).toContain("só nesta fazenda");

    const exclusivo = agente("e", { heranca: { origem: "organizacao", estado: "exclusivo", camposAjustados: [], secoesAjustadas: [], statusAjustado: false, ajustadoNoModelo: false } });
    expect(guardaExclusaoAgente(exclusivo, 0, "fazenda")).toMatchObject({ permitido: true, modo: "hard_delete" });
    expect(guardaExclusaoAgente(herdado, 0, "modelo_fazenda").motivo).toContain("todas as fazendas");
    expect(rotuloOcultar("fazenda")).toBe("Ocultar nesta fazenda");
    expect(rotuloOcultar("modelo_fazenda")).toBe("Ocultar no Modelo");
  });

  it("estrutural nunca é apagado, em nenhuma camada", () => {
    const max = agente("orquestrador", { tier: 0, isStructural: true, parentDirectorId: null });
    expect(guardaExclusaoAgente(max, 0, "fazenda").permitido).toBe(false);
  });

  it("POP do Modelo não se apaga na fazenda; versão própria volta ao Modelo", () => {
    const doModelo: Pick<SkillCatalogEntry, "source" | "hasOverride" | "deletable"> = { source: "modelo_fazenda", hasOverride: false, deletable: true };
    expect(guardaExclusaoSkill(doModelo, "fazenda").permitido).toBe(false);
    const versaoPropria: Pick<SkillCatalogEntry, "source" | "hasOverride" | "deletable"> = { source: "organization_override", hasOverride: true, deletable: true };
    expect(guardaExclusaoSkill(versaoPropria, "fazenda")).toMatchObject({ permitido: true });
    expect(guardaExclusaoSkill(versaoPropria, "fazenda").motivo).toContain("Modelo Fazenda");
  });
});

describe("prévia de impacto", () => {
  const fazenda = (nome: string, extra: Partial<ImpactoModelo["recebem"][number]> = {}) => ({
    organizationId: `${nome}-id`,
    nome,
    slug: nome,
    campos: [],
    secoes: [],
    status: false,
    oculto: false,
    pop: false,
    ...extra,
  });

  it("resume quantas recebem na hora e quantas têm ajuste próprio", () => {
    const vazio: ImpactoModelo = { alvo: { tipo: "agente", id: "a" }, totalFazendas: 0, recebem: [], comAjusteProprio: [] };
    expect(resumoImpacto(vazio)).toContain("Nenhuma fazenda");
    expect(resumoImpacto({ ...vazio, totalFazendas: 1, recebem: [fazenda("A")] })).toBe("Vale na hora para a única fazenda.");
    expect(resumoImpacto({ ...vazio, totalFazendas: 3, recebem: [fazenda("A"), fazenda("B"), fazenda("C")] })).toBe(
      "Vale na hora para as 3 fazendas.",
    );
    expect(
      resumoImpacto({ ...vazio, totalFazendas: 3, recebem: [fazenda("A"), fazenda("B")], comAjusteProprio: [fazenda("C", { campos: ["front"] })] }),
    ).toBe("Vale na hora para 2 das 3 fazendas; 1 tem ajuste próprio nestas partes.");
  });

  it("explica o que cada fazenda com ajuste próprio deixa de receber", () => {
    expect(partesDaFazenda(fazenda("A", { oculto: true }))).toContain("ocultou");
    expect(partesDaFazenda(fazenda("A", { pop: true }))).toContain("versão própria deste POP");
    expect(partesDaFazenda(fazenda("A", { campos: ["front"], secoes: ["toneRules"], status: true }))).toBe(
      "ajuste próprio em: Frente, Tom de voz, Status",
    );
  });
});

describe("Pedidos das fazendas", () => {
  it("protocolo curto e fila aberta", () => {
    expect(protocoloPedido("3f2a9c1e-0000-4000-8000-000000000000")).toBe("3F2A9C1E");
    expect(pedidoAberto("novo")).toBe(true);
    expect(pedidoAberto("em_analise")).toBe(true);
    expect(pedidoAberto("atendido")).toBe(false);
  });

  it("Criar agente leva a demanda ao Arquiteto, no Modelo ou na fazenda", () => {
    const modelo = new URL(`http://x${hrefCriarAgenteDoPedido("modelo", "Agente de pastagem & cerca", "p1")}`);
    expect(modelo.pathname).toBe("/hierarquia");
    expect(modelo.searchParams.get("novo")).toBe("arquiteto");
    expect(modelo.searchParams.get("demanda")).toBe("Agente de pastagem & cerca");
    expect(modelo.searchParams.get("pedido")).toBe("p1");
    expect(modelo.searchParams.get("escopo")).toBe("modelo_fazenda");
    const fazenda = new URL(`http://x${hrefCriarAgenteDoPedido("fazenda", "x", "p2")}`);
    expect(fazenda.searchParams.get("escopo")).toBeNull();
  });
});

describe("acesso ao Admin", () => {
  it("libera dev, auth desabilitada e quem não tem perfil", () => {
    expect(acessoDoOperador(null)).toEqual({ tipo: "liberado" });
    expect(acessoDoOperador(operador(null, true))).toEqual({ tipo: "liberado" });
    expect(acessoDoOperador(operador(null))).toEqual({ tipo: "liberado" });
  });

  it("equipe Máxima entra; login de fazenda e conta sem vínculo veem acesso restrito", () => {
    expect(acessoDoOperador(operador(perfil({ acessoAdmin: true })))).toEqual({ tipo: "liberado" });
    expect(acessoDoOperador(operador(perfil({ usuario: USUARIO_FAZENDA })))).toMatchObject({ tipo: "restrito", motivo: "fazenda" });
    expect(acessoDoOperador(operador(perfil({})))).toMatchObject({ tipo: "restrito", motivo: "sem_vinculo" });
  });

  it("seletor: Nível 4 da Máxima vê todas; Carteira vê só as dela", () => {
    const n4 = perfil({
      acessoAdmin: true,
      organizacoes: [{ id: MAXIMA_ID, slug: "maxima", nome: "Máxima", tipo: "interna", nivelPermissao: 4, via: "propria" }],
    });
    expect(organizacoesDoOperador(ORGS, n4).map((o) => o.nome)).toEqual(["Máxima Agronegócios", "Fazenda A", "Fazenda B"]);

    const consultor = perfil({
      acessoAdmin: true,
      organizacoes: [
        { id: MAXIMA_ID, slug: "maxima", nome: "Máxima", tipo: "interna", nivelPermissao: 2, via: "propria" },
        { id: FAZENDA_B, slug: "fazenda-b", nome: "Fazenda B", tipo: "cliente", nivelPermissao: 2, via: "carteira" },
      ],
    });
    expect(organizacoesDoOperador(ORGS, consultor).map((o) => o.nome)).toEqual(["Máxima Agronegócios", "Fazenda B"]);
    expect(organizacoesDoOperador(ORGS, null)).toHaveLength(3);
  });
});
