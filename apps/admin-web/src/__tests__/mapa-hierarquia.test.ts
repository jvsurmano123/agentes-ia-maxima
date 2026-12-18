import { describe, expect, it } from "vitest";
import type { EffectiveAgent } from "@maxima/shared-types";
import {
  ID_MAX,
  assinaturaAgentes,
  caminhoAteMax,
  chaveEstrutural,
  construirGrafo,
  diffGrafo,
  posicaoDeEntrada,
  posicoesIniciais,
} from "../lib/mapa-hierarquia";
import { getPreviewAgentesEfetivos, PREVIEW_ORG_MAXIMA_ID } from "../lib/preview-data";
import { FILTRO_AGENTES_PADRAO } from "../lib/studio";

const base = getPreviewAgentesEfetivos(PREVIEW_ORG_MAXIMA_ID)[0]!;

function agente(id: string, tier: 0 | 1 | 2, parentDirectorId: string | null, extra: Partial<EffectiveAgent> = {}): EffectiveAgent {
  return { ...base, id, nome: id, tier, parentDirectorId, subordinateIds: [], status: "ativo", diretoria: undefined, ...extra };
}

const AGENTES: EffectiveAgent[] = [
  agente(ID_MAX, 0, null, { diretoria: "Estrutural" }),
  agente("auditor-cross-model", 0, null, { diretoria: "Estrutural" }),
  agente("dir-a", 1, null, { diretoria: "Máxima — Diretoria de Operações" }),
  agente("esp-a1", 2, "dir-a", { diretoria: "Máxima — Diretoria de Operações", nome: "Caixa e Orçamento" }),
  agente("esp-custom", 2, "dir-a"),
  agente("dir-b", 1, null, { diretoria: "Fazenda" }),
  agente("esp-b1", 2, "dir-b", { diretoria: "Fazenda" }),
  agente("esp-orfao", 2, "dir-sumiu"),
];

describe("construirGrafo", () => {
  const grafo = construirGrafo(AGENTES, FILTRO_AGENTES_PADRAO);

  it("liga o Max a todos os Diretores e aos estruturais", () => {
    expect(grafo.arestas.filter((a) => a.origem === ID_MAX).map((a) => [a.destino, a.tipo])).toEqual([
      ["auditor-cross-model", "estrutural"],
      ["dir-a", "diretor"],
      ["dir-b", "diretor"],
    ]);
  });

  it("liga Diretor aos especialistas e deixa órfão solto", () => {
    expect(grafo.arestas.some((a) => a.origem === "dir-a" && a.destino === "esp-custom")).toBe(true);
    const orfao = grafo.nos.find((n) => n.id === "esp-orfao")!;
    expect(orfao.orfao).toBe(true);
    expect(grafo.arestas.some((a) => a.destino === "esp-orfao")).toBe(false);
  });

  it("especialista sem diretoria herda a do Diretor", () => {
    expect(grafo.nos.find((n) => n.id === "esp-custom")!.diretoria).toBe("Máxima — Diretoria de Operações");
    expect(grafo.nos.find((n) => n.id === "esp-orfao")!.diretoria).toBe("Outros");
  });

  it("filtro esmaece em vez de esconder", () => {
    const filtrado = construirGrafo(AGENTES, { ...FILTRO_AGENTES_PADRAO, busca: "orcamento" });
    expect(filtrado.nos).toHaveLength(AGENTES.length);
    expect(filtrado.nos.filter((n) => n.corresponde).map((n) => n.id)).toEqual(["esp-a1"]);
    expect(chaveEstrutural(filtrado)).toBe(chaveEstrutural(grafo));
  });
});

describe("posições", () => {
  const grafo = construirGrafo(AGENTES, FILTRO_AGENTES_PADRAO);

  it("são determinísticas e põem o Max no centro", () => {
    const a = posicoesIniciais(grafo);
    const b = posicoesIniciais(grafo);
    expect([...a.entries()]).toEqual([...b.entries()]);
    expect(a.get(ID_MAX)).toEqual({ x: 0, y: 0 });
    for (const n of grafo.nos) expect(a.has(n.id)).toBe(true);
  });

  it("agente novo nasce perto do seu Diretor", () => {
    const atuais = posicoesIniciais(grafo);
    const comNovo = construirGrafo([...AGENTES, agente("esp-novo", 2, "dir-b")], FILTRO_AGENTES_PADRAO);
    const p = posicaoDeEntrada("esp-novo", comNovo, atuais);
    const dir = atuais.get("dir-b")!;
    expect(Math.hypot(p.x - dir.x, p.y - dir.y)).toBeLessThan(80);
    expect(posicaoDeEntrada("esp-novo", comNovo, atuais)).toEqual(p);
  });
});

describe("caminhoAteMax", () => {
  it("sobe do especialista até o Max", () => {
    const grafo = construirGrafo(AGENTES, FILTRO_AGENTES_PADRAO);
    const caminho = caminhoAteMax("esp-a1", grafo);
    expect([...caminho.nos].sort()).toEqual(["dir-a", "esp-a1", ID_MAX].sort());
    expect([...caminho.arestas].sort()).toEqual(["dir-a->esp-a1", `${ID_MAX}->dir-a`].sort());
  });

  it("no Diretor acende também a equipe", () => {
    const grafo = construirGrafo(AGENTES, FILTRO_AGENTES_PADRAO);
    expect(caminhoAteMax("dir-a", grafo).nos).toEqual(new Set(["dir-a", ID_MAX, "esp-a1", "esp-custom"]));
  });
});

describe("diffGrafo e assinatura", () => {
  it("separa quem entrou, saiu e ficou", () => {
    expect(diffGrafo(["a", "b"], ["b", "c"])).toEqual({ entraram: ["c"], sairam: ["a"], mantidos: ["b"] });
  });

  it("assinatura ignora ordem e detecta mudança relevante", () => {
    expect(assinaturaAgentes([...AGENTES].reverse())).toBe(assinaturaAgentes(AGENTES));
    const mudou = AGENTES.map((a) => (a.id === "esp-b1" ? { ...a, status: "inativo" as const } : a));
    expect(assinaturaAgentes(mudou)).not.toBe(assinaturaAgentes(AGENTES));
  });
});
