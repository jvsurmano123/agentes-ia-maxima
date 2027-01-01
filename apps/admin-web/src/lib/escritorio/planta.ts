/**
 * Planta do Escritório 3D: do catálogo de agentes da Organização para salas, mesas e cadeiras. Sem Three.js
 * aqui: a planta é pura e determinística, e a cena só desenha o que ela diz. Medidas em metros; `x` cresce
 * para a direita, `z` para a frente, e o centro do escritório é (0, 0).
 */
import type { DiretoriaAgente, EffectiveAgent } from "@maxima/shared-types";

export const ID_MAX = "orquestrador";
export const ID_AUDITOR = "auditor-cross-model";
export const ID_ARQUITETO = "arquiteto-agentes";

export interface Ponto {
  x: number;
  z: number;
}
export interface Retangulo extends Ponto {
  /** Largura em `x` e profundidade em `z`; `x`/`z` são o centro. */
  w: number;
  d: number;
}

export type TipoSala = "setor" | "comando" | "servidores" | "calculo" | "reuniao" | "cafe" | "recepcao";

export interface Sala extends Retangulo {
  id: string;
  tipo: TipoSala;
  nome: string;
  diretoria: DiretoriaAgente;
}

export interface Lugar extends Ponto {
  agenteId: string;
  nome: string;
  papel: "max" | "auditor" | "arquiteto" | "diretor" | "especialista";
  salaId: string;
  /** Para onde a pessoa olha sentada (radianos em torno de `y`; 0 = para a frente, `+z`). */
  rot: number;
  /** Atrás da cadeira: por onde se chega e onde quem visita fica. */
  acesso: Ponto;
  ativo: boolean;
}

export type TipoMovel =
  | "mesa"
  | "mesa-diretor"
  | "mesa-max"
  | "rack"
  | "console"
  | "mesa-reuniao"
  | "balcao-cafe"
  | "mesa-cafe"
  | "puff"
  | "arcade"
  | "bebedouro"
  | "balcao-recepcao"
  | "totem"
  | "planta"
  | "estante"
  | "quadro-pe"
  | "carrinho"
  | "caixas"
  | "impressora"
  | "maquina"
  | "sofa"
  | "mesa-centro"
  | "quadro"
  | "telao"
  | "parede"
  | "vidro";

export interface Movel extends Retangulo {
  tipo: TipoMovel;
  rot: number;
  salaId: string | null;
  /** Agente dono da mesa. */
  agenteId?: string;
  /** Não entra no mapa de obstáculos (está na parede ou é decorativo). */
  atravessavel?: boolean;
}

export interface Planta {
  largura: number;
  profundidade: number;
  salas: Sala[];
  lugares: Lugar[];
  moveis: Movel[];
  pontos: {
    /** Onde um agente para para usar cada lugar comum. */
    servidores: Ponto;
    calculo: Ponto;
    reuniao: Ponto;
    recepcao: Ponto;
    descanso: Ponto[];
  };
}

const PASSO_MESA = 1.55;
const FUNDO_MESA = 0.78;
/** Do centro da mesa até quem senta: as mãos alcançam o teclado. */
const SENTA_A = 0.62;
const PROF_SALA = 5.2;
const CORREDOR = 1.5;
const BORDA = 0.9;

type Bloco = {
  id: string;
  tipo: TipoSala;
  nome: string;
  diretoria: DiretoriaAgente;
  w: number;
  diretor?: EffectiveAgent;
  equipe?: EffectiveAgent[];
};

/** Nome curto para a placa do setor: sem "(Máxima)" nem explicação entre parênteses. */
export function nomeCurto(nome: string): string {
  return nome
    .replace(/\s*\([^)]*\)/g, "")
    .replace(/^(.+?) — .+$/, "$1")
    .trim();
}

const larguraDoSetor = (especialistas: number) => 4.6 + Math.max(1, Math.ceil(especialistas / 2)) * PASSO_MESA;

function blocosDeSetor(agentes: readonly EffectiveAgent[]): Bloco[] {
  const diretores = agentes.filter((a) => a.tier === 1);
  const ids = new Set(diretores.map((d) => d.id));
  const blocos = diretores.map((diretor): Bloco => {
    const equipe = agentes.filter((a) => a.tier === 2 && a.parentDirectorId === diretor.id);
    return {
      id: diretor.id,
      tipo: "setor",
      nome: nomeCurto(diretor.nome),
      diretoria: diretor.diretoria ?? "Outros",
      w: larguraDoSetor(equipe.length),
      diretor,
      equipe,
    };
  });
  const soltos = agentes.filter((a) => a.tier === 2 && !(a.parentDirectorId && ids.has(a.parentDirectorId)));
  if (soltos.length > 0) {
    blocos.push({
      id: "sem-diretor",
      tipo: "setor",
      nome: "Sem Diretor",
      diretoria: "Outros",
      w: larguraDoSetor(soltos.length),
      equipe: soltos,
    });
  }
  return blocos;
}

/** Enfileira os blocos em linhas que cabem em `largura`. */
function empilhar(blocos: readonly Bloco[], largura: number): Bloco[][] {
  const linhas: Bloco[][] = [];
  let atual: Bloco[] = [];
  let usado = 0;
  for (const b of blocos) {
    const precisa = b.w + (atual.length ? CORREDOR * 0.8 : 0);
    if (atual.length && usado + precisa > largura) {
      linhas.push(atual);
      atual = [];
      usado = 0;
    }
    atual.push(b);
    usado += b.w + (atual.length > 1 ? CORREDOR * 0.8 : 0);
  }
  if (atual.length) linhas.push(atual);
  return linhas;
}

const fixo = (id: TipoSala, nome: string, w: number): Bloco => ({
  id,
  tipo: id,
  nome,
  diretoria: "Estrutural",
  w,
});

export function montarPlanta(agentes: readonly EffectiveAgent[]): Planta {
  const fundo = [
    fixo("servidores", "Dados & Integrações", 7),
    fixo("calculo", "Cálculo", 5.4),
    fixo("reuniao", "Sala de Reunião", 7),
    fixo("cafe", "Café", 8.4),
  ];
  const setores = blocosDeSetor(agentes);
  const meio = Math.ceil(setores.length / 2);
  const corpo = [
    ...setores.slice(0, meio),
    fixo("comando", "Comando do Max", 9),
    ...setores.slice(meio),
    fixo("recepcao", "Recepção · WhatsApp", 7.6),
  ];

  // Entre as larguras possíveis, a que deixa o escritório mais próximo de um quadrado e sem buracos.
  const larguraFundo = fundo.reduce((s, b) => s + b.w, 0) + 3 * CORREDOR * 0.5;
  let melhor: { util: number; linhas: Bloco[][]; nota: number } | null = null;
  for (let util = larguraFundo; util <= larguraFundo + 16; util += 0.5) {
    const linhas = empilhar(corpo, util);
    const prof = (linhas.length + 1) * (PROF_SALA + CORREDOR);
    const sobra = linhas.reduce((s, l) => s + util - l.reduce((t, b) => t + b.w, 0), 0) / linhas.length;
    const nota = Math.abs(util - prof * 1.15) + sobra * 0.9;
    if (!melhor || nota < melhor.nota - 1e-9) melhor = { util, linhas, nota };
  }
  const { util, linhas } = melhor!;
  const largura = util + 2 * BORDA;
  const profundidade = (linhas.length + 1) * PROF_SALA + linhas.length * CORREDOR + 0.35 + BORDA;

  const salas: Sala[] = [];
  const lugares: Lugar[] = [];
  const moveis: Movel[] = [];
  [fundo, ...linhas].forEach((linha, i) => {
    const z = -profundidade / 2 + 0.35 + PROF_SALA / 2 + i * (PROF_SALA + CORREDOR);
    const ocupado = linha.reduce((s, b) => s + b.w, 0);
    const vao = linha.length > 1 ? (util - ocupado) / (linha.length - 1) : 0;
    // Linha curta não se espalha: o que sobra vira área livre à direita.
    const espaco = Math.min(vao, CORREDOR * 1.6);
    let x = -util / 2;
    for (const bloco of linha) {
      const sala: Sala = {
        id: bloco.id,
        tipo: bloco.tipo,
        nome: bloco.nome,
        diretoria: bloco.diretoria,
        x: x + bloco.w / 2,
        z,
        w: bloco.w,
        d: PROF_SALA,
      };
      salas.push(sala);
      mobiliar(sala, bloco, agentes, lugares, moveis);
      // As salas do fundo são fechadas: parede no meio do vão entre elas.
      if (i === 0 && bloco !== linha.at(-1))
        moveis.push(movel("parede", x + bloco.w + espaco / 2, z - 0.4, 0.12, PROF_SALA - 0.8));
      x += bloco.w + espaco;
    }
    const livre = util / 2 - (x - espaco);
    if (livre > 2.2)
      moveis.push(movel("planta", util / 2 - 0.6, z - 1.6, 0.6, 0.6), movel("planta", util / 2 - 0.6, z + 1.6, 0.6, 0.6));
  });

  const sala = (tipo: TipoSala) => salas.find((s) => s.tipo === tipo)!;
  const cafe = sala("cafe");
  const servidores = sala("servidores");
  const calculo = sala("calculo");
  const reuniao = sala("reuniao");
  const recepcao = sala("recepcao");
  return {
    largura,
    profundidade,
    salas,
    lugares,
    moveis,
    pontos: {
      servidores: { x: servidores.x, z: servidores.z + 0.5 },
      calculo: { x: calculo.x, z: calculo.z + 0.9 },
      reuniao: { x: reuniao.x, z: reuniao.z + 1.9 },
      recepcao: { x: recepcao.x - 0.4, z: recepcao.z + 1.7 },
      descanso: [
        { x: cafe.x - 2.4, z: cafe.z - 1 },
        { x: cafe.x - 0.9, z: cafe.z - 1 },
        { x: cafe.x + 0.7, z: cafe.z - 1 },
        { x: cafe.x + 2.9, z: cafe.z - 0.7 },
        { x: cafe.x - 0.2, z: cafe.z + 1.9 },
      ],
    },
  };
}

function movel(tipo: TipoMovel, x: number, z: number, w: number, d: number, extra: Partial<Movel> = {}): Movel {
  return { tipo, x, z, w, d, rot: 0, salaId: null, ...extra };
}

function mobiliar(sala: Sala, bloco: Bloco, agentes: readonly EffectiveAgent[], lugares: Lugar[], moveis: Movel[]): void {
  const { x, z } = sala;
  const esquerda = x - sala.w / 2;
  const direita = x + sala.w / 2;
  const por = (tipo: TipoMovel, px: number, pz: number, w: number, d: number, extra: Partial<Movel> = {}) =>
    moveis.push(movel(tipo, px, pz, w, d, { salaId: sala.id, ...extra }));
  const sentar = (agente: EffectiveAgent, papel: Lugar["papel"], px: number, pz: number, rot: number) =>
    lugares.push({
      agenteId: agente.id,
      nome: nomeCurto(agente.nome),
      papel,
      salaId: sala.id,
      x: px,
      z: pz,
      rot,
      acesso: { x: px - Math.sin(rot) * 0.95, z: pz - Math.cos(rot) * 0.95 },
      ativo: agente.status === "ativo",
    });

  if (sala.tipo === "setor") {
    let inicio = esquerda + 1;
    if (bloco.diretor) {
      por("mesa-diretor", esquerda + 1.95, z, FUNDO_MESA, 1.9, {
        agenteId: bloco.diretor.id,
      });
      sentar(bloco.diretor, "diretor", esquerda + 1.95 - SENTA_A, z, Math.PI / 2);
      inicio = esquerda + 3.55;
      por("estante", esquerda + 1.2, z - 2.36, 1.5, 0.34);
      por("quadro-pe", esquerda + 2.75, z - 2.28, 1.4, 0.5);
      // Um detalhe diferente na frente de cada setor: o escritório não parece carimbado.
      const canto = lugares.length % 3;
      if (canto === 0) por("carrinho", esquerda + 1.9, z + 2.1, 0.95, 0.62, { rot: Math.PI / 2 });
      else if (canto === 1) por("impressora", esquerda + 1.9, z + 2.1, 0.62, 0.52);
      else por("caixas", esquerda + 1.9, z + 2.1, 1, 0.45);
    }
    (bloco.equipe ?? []).forEach((agente, i) => {
      const px = inicio + PASSO_MESA * (Math.floor(i / 2) + 0.5);
      const tras = i % 2 === 0;
      por("mesa", px, z + (tras ? -1 : 1) * (FUNDO_MESA / 2), PASSO_MESA, FUNDO_MESA, {
        rot: tras ? 0 : Math.PI,
        agenteId: agente.id,
      });
      sentar(agente, "especialista", px, z + (tras ? -1 : 1) * (FUNDO_MESA / 2 + SENTA_A), tras ? 0 : Math.PI);
    });
    por("planta", direita - 0.4, z - sala.d / 2 + 0.45, 0.5, 0.5);
    if (sala.w > 8) por("planta", esquerda + 0.45, z + sala.d / 2 - 0.5, 0.5, 0.5);
    return;
  }

  const estrutural = (id: string) => agentes.find((a) => a.id === id);
  switch (sala.tipo) {
    case "comando": {
      const max = estrutural(ID_MAX);
      const auditor = estrutural(ID_AUDITOR);
      const arquiteto = estrutural(ID_ARQUITETO);
      por("telao", x, z - 2.2, 3.4, 0.25);
      por("mesa-max", x, z + 0.35, 2.6, 0.95, max ? { agenteId: max.id } : {});
      if (max) sentar(max, "max", x, z + 0.35 - SENTA_A, 0);
      if (auditor) {
        por("mesa-diretor", esquerda + 1.35, z + 0.9, 1.9, FUNDO_MESA, {
          agenteId: auditor.id,
        });
        sentar(auditor, "auditor", esquerda + 1.35, z + 0.9 - SENTA_A, 0);
      }
      if (arquiteto) {
        por("mesa-diretor", direita - 1.35, z + 0.9, 1.9, FUNDO_MESA, {
          agenteId: arquiteto.id,
        });
        sentar(arquiteto, "arquiteto", direita - 1.35, z + 0.9 - SENTA_A, 0);
      }
      por("planta", esquerda + 0.5, z - 2.1, 0.5, 0.5);
      por("planta", direita - 0.5, z - 2.1, 0.5, 0.5);
      por("estante", x - 2.65, z - 2.3, 1.5, 0.34);
      por("estante", x + 2.65, z - 2.3, 1.5, 0.34);
      break;
    }
    case "servidores":
      for (let i = 0; i < 6; i += 1) por("rack", esquerda + 0.95 + i * 1.02, z - 1.75, 0.92, 0.95);
      por("vidro", x, z + 2.5, sala.w, 0.06, { atravessavel: true });
      por("console", direita - 0.7, z + 1.1, 0.7, 1.3);
      por("carrinho", esquerda + 0.75, z + 1.3, 0.62, 0.95);
      break;
    case "calculo":
      por("quadro", x, z - 2.5, 3.4, 0.1, { atravessavel: true });
      for (const dx of [-1.5, 0, 1.5]) por("console", x + dx, z - 1.2, 1.1, 0.7);
      break;
    case "reuniao":
      por("mesa-reuniao", x, z - 0.1, 3.4, 1.5);
      por("telao", x, z - 2.5, 2.8, 0.1, { atravessavel: true });
      por("vidro", esquerda, z, 0.06, sala.d);
      por("vidro", direita, z, 0.06, sala.d);
      por("vidro", x - 2.1, z + 2.55, 2.8, 0.06);
      por("vidro", x + 2.1, z + 2.55, 2.8, 0.06);
      break;
    case "cafe":
      por("balcao-cafe", x - 0.9, z - 2.1, 5, 0.75);
      por("bebedouro", x + 2.1, z - 2.15, 0.5, 0.5);
      por("maquina", x + 2.87, z - 2, 0.95, 0.8);
      por("arcade", x + 3.77, z - 2, 0.75, 0.8);
      por("mesa-cafe", x - 2.4, z + 0.7, 1.1, 1.1);
      por("mesa-cafe", x + 0.1, z + 0.7, 1.1, 1.1);
      por("puff", x + 2.3, z + 1.2, 0.95, 0.95);
      por("puff", x + 3.5, z + 0.6, 0.95, 0.95);
      por("mesa-centro", x + 3.05, z + 2.06, 0.7, 0.7);
      por("planta", x + 3.8, z + 2, 0.5, 0.5);
      break;
    case "recepcao":
      por("telao", x, z - 2.2, 3.2, 0.25);
      por("balcao-recepcao", x, z - 0.2, 3.6, 1);
      por("totem", x + 2.6, z + 1.2, 0.8, 0.45);
      por("sofa", esquerda + 0.75, z + 1.1, 0.85, 2.1, { rot: Math.PI / 2 });
      por("mesa-centro", esquerda + 1.85, z + 1.2, 0.7, 0.7);
      por("planta", esquerda + 0.5, z - 1.9, 0.6, 0.6);
      por("planta", direita - 0.5, z - 1.9, 0.6, 0.6);
      break;
  }
}

/** O que os agentes contornam ao andar: móveis e cadeiras ocupadas. */
export function obstaculos(planta: Planta): Retangulo[] {
  return [
    ...planta.moveis.filter((m) => !m.atravessavel).map(({ x, z, w, d }) => ({ x, z, w, d })),
    ...planta.lugares.map(({ x, z }) => ({ x, z, w: 0.45, d: 0.45 })),
  ];
}
