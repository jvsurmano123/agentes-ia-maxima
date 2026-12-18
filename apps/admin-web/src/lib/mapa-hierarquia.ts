/**
 * Modelo puro do Mapa da Hierarquia (visão "Mapa" da /hierarquia): nós, arestas, posições
 * iniciais determinísticas, caminho até o Max e diff entre duas versões da lista de agentes.
 * Sem React nem d3 aqui — o componente `MapaHierarquia` só desenha e anima.
 */
import type { AgentStatus, AgentTier, DiretoriaAgente, EffectiveAgent } from "@maxima/shared-types";
import { agenteCorrespondeFiltro, construirOrganograma, filtroAtivo, type FiltroAgentes } from "./studio";

export const ID_MAX = "orquestrador";

export type TipoAresta = "diretor" | "especialista" | "estrutural";

export interface NoMapa {
  id: string;
  nome: string;
  tier: AgentTier;
  diretoria: DiretoriaAgente;
  status: AgentStatus;
  /** Especialista sem Diretor vigente. */
  orfao: boolean;
  /** Bate com o filtro/busca atual (false = esmaecido). */
  corresponde: boolean;
}

export interface ArestaMapa {
  id: string;
  origem: string;
  destino: string;
  tipo: TipoAresta;
}

export interface GrafoMapa {
  nos: NoMapa[];
  arestas: ArestaMapa[];
  /** Filho → pai no desenho (especialista → Diretor → Max). */
  paiDe: Map<string, string>;
}

export interface Ponto {
  x: number;
  y: number;
}

export const ORDEM_DIRETORIAS: readonly DiretoriaAgente[] = [
  "Estrutural",
  "Máxima — Diretoria de Operações",
  "Máxima — Diretoria de Expansão",
  "Fazenda",
  "Ponte B2B",
  "Outros",
];

export const ROTULO_DIRETORIA: Record<DiretoriaAgente, string> = {
  Estrutural: "Estrutural",
  "Máxima — Diretoria de Operações": "Operações",
  "Máxima — Diretoria de Expansão": "Expansão",
  Fazenda: "Fazenda",
  "Ponte B2B": "Ponte B2B",
  Outros: "Outros",
};

/** Sufixo da classe CSS de cor (`mapa-cor-<slug>`). */
export const SLUG_DIRETORIA: Record<DiretoriaAgente, string> = {
  Estrutural: "estrutural",
  "Máxima — Diretoria de Operações": "operacoes",
  "Máxima — Diretoria de Expansão": "expansao",
  Fazenda: "fazenda",
  "Ponte B2B": "ponte",
  Outros: "outros",
};

function idAresta(origem: string, destino: string): string {
  return `${origem}->${destino}`;
}

/**
 * Monta o grafo de hierarquia. Max liga em todos os Diretores e nos demais estruturais;
 * cada Diretor liga nos seus especialistas (`parentDirectorId`). Órfãos ficam sem aresta.
 * Agentes sem `diretoria` (ex.: dados offline antigos) herdam a do Diretor ou caem em "Outros".
 */
export function construirGrafo(agentes: readonly EffectiveAgent[], filtro: FiltroAgentes): GrafoMapa {
  const organograma = construirOrganograma(agentes);
  const ativo = filtroAtivo(filtro);
  const corresponde = (agente: EffectiveAgent) => !ativo || agenteCorrespondeFiltro(agente, filtro);
  const temMax = organograma.estruturais.some((agente) => agente.id === ID_MAX);
  const diretoriaDe = (agente: EffectiveAgent, herdada?: DiretoriaAgente): DiretoriaAgente =>
    agente.diretoria && agente.diretoria !== "Outros" ? agente.diretoria : (herdada ?? agente.diretoria ?? "Outros");

  const nos: NoMapa[] = [];
  const arestas: ArestaMapa[] = [];
  const paiDe = new Map<string, string>();
  const no = (agente: EffectiveAgent, diretoria: DiretoriaAgente, orfao = false): NoMapa => ({
    id: agente.id,
    nome: agente.nome,
    tier: agente.tier,
    diretoria,
    status: agente.status,
    orfao,
    corresponde: corresponde(agente),
  });

  for (const agente of organograma.estruturais) {
    nos.push(no(agente, diretoriaDe(agente, "Estrutural")));
    if (temMax && agente.id !== ID_MAX) {
      arestas.push({ id: idAresta(ID_MAX, agente.id), origem: ID_MAX, destino: agente.id, tipo: "estrutural" });
      paiDe.set(agente.id, ID_MAX);
    }
  }
  for (const { diretor, subordinados } of organograma.diretores) {
    const diretoriaDiretor = diretoriaDe(diretor);
    nos.push(no(diretor, diretoriaDiretor));
    if (temMax) {
      arestas.push({ id: idAresta(ID_MAX, diretor.id), origem: ID_MAX, destino: diretor.id, tipo: "diretor" });
      paiDe.set(diretor.id, ID_MAX);
    }
    for (const especialista of subordinados) {
      nos.push(no(especialista, diretoriaDe(especialista, diretoriaDiretor)));
      arestas.push({ id: idAresta(diretor.id, especialista.id), origem: diretor.id, destino: especialista.id, tipo: "especialista" });
      paiDe.set(especialista.id, diretor.id);
    }
  }
  for (const orfao of organograma.orfaos) nos.push(no(orfao, diretoriaDe(orfao), true));
  return { nos, arestas, paiDe };
}

/** Chave estrutural do grafo: muda só quando nós ou ligações mudam (não com filtro/nome/status). */
export function chaveEstrutural(grafo: GrafoMapa): string {
  return [...grafo.nos.map((n) => n.id).sort(), "|", ...grafo.arestas.map((a) => a.id).sort()].join(",");
}

/** Hash determinístico (FNV-1a) de um texto em [0, 1). */
export function hashUnitario(texto: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

export const RAIO_DIRETORES = 240;
export const RAIO_ESPECIALISTAS = 400;
export const RAIO_ESTRUTURAIS = 80;
export const RAIO_ORFAOS = 560;

function polar(raio: number, angulo: number): Ponto {
  return { x: raio * Math.cos(angulo), y: raio * Math.sin(angulo) };
}

/**
 * Posições de partida determinísticas: Max no centro, estruturais colados a ele, Diretores
 * num anel (agrupados por Diretoria), especialistas num anel externo dentro da "fatia" do
 * seu Diretor e órfãos num anel mais externo. A física parte sempre daqui.
 */
export function posicoesIniciais(grafo: GrafoMapa): Map<string, Ponto> {
  const pos = new Map<string, Ponto>();
  const ordemDiretoria = (d: DiretoriaAgente) => ORDEM_DIRETORIAS.indexOf(d);
  const diretores = grafo.nos
    .filter((n) => n.tier === 1)
    .sort((a, b) => ordemDiretoria(a.diretoria) - ordemDiretoria(b.diretoria) || a.id.localeCompare(b.id));
  const estruturais = grafo.nos.filter((n) => n.tier === 0 && n.id !== ID_MAX).sort((a, b) => a.id.localeCompare(b.id));
  const filhos = new Map<string, NoMapa[]>();
  for (const n of grafo.nos) {
    const pai = grafo.paiDe.get(n.id);
    if (n.tier === 2 && pai) filhos.set(pai, [...(filhos.get(pai) ?? []), n]);
  }

  if (grafo.nos.some((n) => n.id === ID_MAX)) pos.set(ID_MAX, { x: 0, y: 0 });
  estruturais.forEach((n, i) => pos.set(n.id, polar(RAIO_ESTRUTURAIS, Math.PI / 2 + (i + 0.5) * (Math.PI / Math.max(estruturais.length, 1)))));

  const fatia = (2 * Math.PI) / Math.max(diretores.length, 1);
  diretores.forEach((diretor, i) => {
    const angulo = -Math.PI / 2 + i * fatia;
    pos.set(diretor.id, polar(RAIO_DIRETORES, angulo));
    const lista = (filhos.get(diretor.id) ?? []).sort((a, b) => a.id.localeCompare(b.id));
    const abertura = fatia * 0.8;
    lista.forEach((filho, j) => {
      const deslocamento = lista.length === 1 ? 0 : -abertura / 2 + (j * abertura) / (lista.length - 1);
      pos.set(filho.id, polar(RAIO_ESPECIALISTAS, angulo + deslocamento));
    });
  });

  const orfaos = grafo.nos.filter((n) => n.orfao).sort((a, b) => a.id.localeCompare(b.id));
  orfaos.forEach((n, i) => pos.set(n.id, polar(RAIO_ORFAOS, Math.PI / 2 + (i - (orfaos.length - 1) / 2) * 0.12)));

  // Qualquer nó restante (ex.: estrutural sem Max) recebe posição pelo hash do id.
  for (const n of grafo.nos) {
    if (!pos.has(n.id)) pos.set(n.id, polar(RAIO_DIRETORES, hashUnitario(n.id) * 2 * Math.PI));
  }
  return pos;
}

/**
 * Onde um agente que acabou de surgir deve nascer: ao lado do seu pai (Diretor ou Max), com
 * um deslocamento determinístico pelo id; sem pai posicionado, na posição inicial padrão.
 */
export function posicaoDeEntrada(id: string, grafo: GrafoMapa, posicoesAtuais: ReadonlyMap<string, Ponto>): Ponto {
  const pai = grafo.paiDe.get(id);
  const base = pai ? posicoesAtuais.get(pai) : undefined;
  if (!base) return posicoesIniciais(grafo).get(id) ?? { x: 0, y: 0 };
  // Afasta do centro, na direção do pai, para não nascer por cima do Max.
  const anguloPai = base.x === 0 && base.y === 0 ? 0 : Math.atan2(base.y, base.x);
  const angulo = anguloPai + (hashUnitario(id) - 0.5) * 1.2;
  const distancia = 45 + hashUnitario(`${id}#r`) * 20;
  return { x: base.x + distancia * Math.cos(angulo), y: base.y + distancia * Math.sin(angulo) };
}

/** Nós e arestas do caminho de um agente até o Max (para acender no hover). */
export function caminhoAteMax(id: string, grafo: GrafoMapa): { nos: Set<string>; arestas: Set<string> } {
  const nos = new Set<string>([id]);
  const arestas = new Set<string>();
  let atual = id;
  for (let guarda = 0; guarda < 10; guarda += 1) {
    const pai = grafo.paiDe.get(atual);
    if (!pai || nos.has(pai)) break;
    arestas.add(idAresta(pai, atual));
    nos.add(pai);
    atual = pai;
  }
  // Inclui os filhos diretos do nó em foco (ex.: hover num Diretor acende a sua equipe).
  for (const [filho, pai] of grafo.paiDe) {
    if (pai === id) {
      nos.add(filho);
      arestas.add(idAresta(id, filho));
    }
  }
  return { nos, arestas };
}

export interface DiffGrafo {
  entraram: string[];
  sairam: string[];
  mantidos: string[];
}

export function diffGrafo(idsAnteriores: Iterable<string>, idsAtuais: Iterable<string>): DiffGrafo {
  const antes = new Set(idsAnteriores);
  const agora = new Set(idsAtuais);
  return {
    entraram: [...agora].filter((id) => !antes.has(id)),
    sairam: [...antes].filter((id) => !agora.has(id)),
    mantidos: [...agora].filter((id) => antes.has(id)),
  };
}

/**
 * Assinatura da lista de agentes para decidir se uma busca periódica trouxe mudança real.
 * Ordem-independente; cobre o que aparece na Lista e no Mapa.
 */
export function assinaturaAgentes(agentes: readonly EffectiveAgent[]): string {
  return agentes
    .map((a) =>
      [a.id, a.nome, a.tier, a.status, a.parentDirectorId ?? "", a.front, a.source, a.diretoria ?? "", a.atualizadoEm ?? "",
        a.defaultModel, a.deterministicToolIds.length, a.skillIds.length].join("|"),
    )
    .sort()
    .join("\n");
}
