"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useRouter } from "next/navigation";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type ForceLink,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { Maximize, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { EffectiveAgent } from "@maxima/shared-types";
import {
  ID_MAX,
  ORDEM_DIRETORIAS,
  ROTULO_DIRETORIA,
  SLUG_DIRETORIA,
  caminhoAteMax,
  chaveEstrutural,
  construirGrafo,
  diffGrafo,
  posicaoDeEntrada,
  posicoesIniciais,
  type ArestaMapa,
  type NoMapa,
  type Ponto,
  type TipoAresta,
} from "@/lib/mapa-hierarquia";
import { filtroAtivo, type FiltroAgentes } from "@/lib/studio";

interface NoSim extends SimulationNodeDatum {
  id: string;
  tier: 0 | 1 | 2;
}
interface ArestaSim extends SimulationLinkDatum<NoSim> {
  id: string;
  tipo: TipoAresta;
}
interface Transformacao {
  x: number;
  y: number;
  k: number;
}
interface Fantasma {
  no: NoMapa;
  pos: Ponto;
}

const DURACAO_PULSO_MS = 3200;
const DURACAO_FADE_MS = 450;
const LIMIAR_CLIQUE_PX = 4;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 3;
const ZOOM_ROTULOS = 1.35;

function raioDo(no: { id: string; tier: number }): number {
  if (no.id === ID_MAX) return 22;
  if (no.tier === 0) return 13;
  if (no.tier === 1) return 15;
  return 7;
}

const DISTANCIA: Record<TipoAresta, number> = { diretor: 190, estrutural: 70, especialista: 75 };

function prefereMenosMovimento(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export function MapaHierarquia({
  agentes,
  filtro,
  hrefAgente = (agentId: string) => `/agentes/${encodeURIComponent(agentId)}`,
}: {
  agentes: readonly EffectiveAgent[];
  filtro: FiltroAgentes;
  /** Link do agente (preserva a camada do Studio, ex.: `?escopo=modelo_fazenda`). */
  hrefAgente?: (agentId: string) => string;
}) {
  const router = useRouter();
  const grafo = useMemo(() => construirGrafo(agentes, filtro), [agentes, filtro]);
  const chave = useMemo(() => chaveEstrutural(grafo), [grafo]);
  const porId = useMemo(() => new Map(grafo.nos.map((n) => [n.id, n])), [grafo]);
  const buscaAtiva = filtroAtivo(filtro);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const simRef = useRef<Simulation<NoSim, ArestaSim> | null>(null);
  const nosSimRef = useRef<Map<string, NoSim>>(new Map());
  const [arestasSim, setArestasSim] = useState<ArestaSim[]>([]);
  const [, setQuadro] = useState(0);
  const [tamanho, setTamanho] = useState({ w: 800, h: 600 });
  const [t, setT] = useState<Transformacao>({ x: 400, y: 300, k: 0.8 });
  const [hover, setHover] = useState<string | null>(null);
  const [novos, setNovos] = useState<Set<string>>(() => new Set());
  const [fantasmas, setFantasmas] = useState<Fantasma[]>([]);
  const grafoRef = useRef(grafo);
  grafoRef.current = grafo;
  const tRef = useRef(t);
  tRef.current = t;
  const tamanhoRef = useRef(tamanho);
  tamanhoRef.current = tamanho;
  const primeiraMontagem = useRef(true);
  const timers = useRef<number[]>([]);

  // Redesenho por quadro (no máx. 1 setState por frame).
  const rafRef = useRef<number | null>(null);
  const pedirQuadro = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setQuadro((q) => q + 1);
    });
  }, []);

  // Tamanho do contêiner.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const observar = new ResizeObserver(([entrada]) => {
      if (!entrada) return;
      const { width, height } = entrada.contentRect;
      if (width > 0 && height > 0) setTamanho({ w: width, h: height });
    });
    observar.observe(svg);
    return () => observar.disconnect();
  }, []);

  const ajustarATela = useCallback(() => {
    const nos = [...nosSimRef.current.values()];
    if (nos.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of nos) {
      minX = Math.min(minX, (n.x ?? 0) - 40);
      minY = Math.min(minY, (n.y ?? 0) - 30);
      maxX = Math.max(maxX, (n.x ?? 0) + 40);
      maxY = Math.max(maxY, (n.y ?? 0) + 40);
    }
    const { w, h } = tamanhoRef.current;
    const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(w / (maxX - minX), h / (maxY - minY)) * 0.92));
    setT({ k, x: w / 2 - ((minX + maxX) / 2) * k, y: h / 2 - ((minY + maxY) / 2) * k });
  }, []);

  // Cria a simulação uma única vez.
  useEffect(() => {
    const sim = forceSimulation<NoSim, ArestaSim>([])
      .force(
        "link",
        forceLink<NoSim, ArestaSim>([])
          .id((n) => n.id)
          .distance((a) => DISTANCIA[a.tipo])
          .strength((a) => (a.tipo === "especialista" ? 0.9 : 0.6)),
      )
      .force(
        "carga",
        forceManyBody<NoSim>().strength((n) => (n.id === ID_MAX ? -500 : n.tier === 1 ? -420 : n.tier === 0 ? -160 : -70)),
      )
      .force("colisao", forceCollide<NoSim>().radius((n) => raioDo(n) + (n.tier === 2 ? 5 : 14)))
      .force("x", forceX<NoSim>(0).strength(0.025))
      .force("y", forceY<NoSim>(0).strength(0.025))
      .alphaDecay(0.035)
      .on("tick", pedirQuadro)
      .stop();
    simRef.current = sim;
    const pendentes = timers.current;
    return () => {
      sim.stop();
      simRef.current = null;
      for (const id of pendentes) window.clearTimeout(id);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [pedirQuadro]);

  // Aplica mudanças estruturais (agentes que entram/saem, ligações) sem reembaralhar.
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    const g = grafoRef.current;
    const anteriores = nosSimRef.current;
    const diff = diffGrafo(anteriores.keys(), g.nos.map((n) => n.id));
    const inicial = primeiraMontagem.current;
    const iniciais = inicial ? posicoesIniciais(g) : null;
    const posAtuais = new Map<string, Ponto>([...anteriores].map(([id, n]) => [id, { x: n.x ?? 0, y: n.y ?? 0 }]));

    const proximos = new Map<string, NoSim>();
    for (const no of g.nos) {
      const existente = anteriores.get(no.id);
      if (existente) {
        existente.tier = no.tier;
        proximos.set(no.id, existente);
        continue;
      }
      const p = iniciais?.get(no.id) ?? posicaoDeEntrada(no.id, g, posAtuais);
      posAtuais.set(no.id, p);
      proximos.set(no.id, { id: no.id, tier: no.tier, x: p.x, y: p.y });
    }
    const max = proximos.get(ID_MAX);
    if (max) {
      max.fx = 0;
      max.fy = 0;
    }
    nosSimRef.current = proximos;

    const arestas: ArestaSim[] = g.arestas.map((a: ArestaMapa) => ({ id: a.id, tipo: a.tipo, source: a.origem, target: a.destino }));
    sim.nodes([...proximos.values()]);
    sim.force<ForceLink<NoSim, ArestaSim>>("link")?.links(arestas);
    setArestasSim(arestas);

    if (!inicial) {
      if (diff.entraram.length > 0) {
        setNovos((atual) => new Set([...atual, ...diff.entraram]));
        const id = window.setTimeout(() => {
          setNovos((atual) => {
            const resto = new Set(atual);
            for (const e of diff.entraram) resto.delete(e);
            return resto;
          });
        }, DURACAO_PULSO_MS);
        timers.current.push(id);
      }
      if (diff.sairam.length > 0) {
        const saindo: Fantasma[] = [];
        for (const sid of diff.sairam) {
          const n = anteriores.get(sid);
          const dados = ultimoNoRef.current.get(sid);
          if (n && dados) saindo.push({ no: dados, pos: { x: n.x ?? 0, y: n.y ?? 0 } });
        }
        setFantasmas((atual) => [...atual, ...saindo]);
        const id = window.setTimeout(() => {
          setFantasmas((atual) => atual.filter((f) => !diff.sairam.includes(f.no.id)));
        }, DURACAO_FADE_MS);
        timers.current.push(id);
      }
    }

    if (prefereMenosMovimento()) {
      sim.alpha(inicial ? 1 : 0.3);
      for (let i = 0; i < 300; i += 1) sim.tick();
      pedirQuadro();
    } else if (inicial) {
      // Pré-aquece para abrir já organizado e enquadrado; o resto acomoda animado.
      sim.alpha(1);
      for (let i = 0; i < 160; i += 1) sim.tick();
      sim.alpha(0.25).restart();
    } else {
      // Reajuste suave: quem já estava no mapa mantém o lugar.
      sim.alpha(0.3).restart();
    }
    if (inicial) {
      primeiraMontagem.current = false;
      ajustarATela();
    }
  }, [chave, pedirQuadro, ajustarATela]);

  // Guarda os dados do último render de cada nó (para desenhar quem está saindo).
  const ultimoNoRef = useRef<Map<string, NoMapa>>(new Map());
  useEffect(() => {
    ultimoNoRef.current = new Map(porId);
  }, [porId]);

  // Reenquadra quando o contêiner muda de tamanho, até o usuário mexer no zoom/pan.
  const usuarioMexeu = useRef(false);
  useEffect(() => {
    if (usuarioMexeu.current || nosSimRef.current.size === 0) return;
    ajustarATela();
  }, [tamanho, ajustarATela]);

  const reorganizar = useCallback(() => {
    const sim = simRef.current;
    if (!sim) return;
    const iniciais = posicoesIniciais(grafoRef.current);
    for (const n of nosSimRef.current.values()) {
      const p = iniciais.get(n.id);
      if (!p) continue;
      n.x = p.x;
      n.y = p.y;
      n.vx = 0;
      n.vy = 0;
      if (n.id !== ID_MAX) {
        n.fx = null;
        n.fy = null;
      }
    }
    sim.alpha(1);
    for (let i = 0; i < 160; i += 1) sim.tick();
    ajustarATela();
    if (prefereMenosMovimento()) {
      for (let i = 0; i < 140; i += 1) sim.tick();
      pedirQuadro();
    } else {
      sim.alpha(0.25).restart();
    }
  }, [ajustarATela, pedirQuadro]);

  const zoomEm = useCallback((fator: number, cx?: number, cy?: number) => {
    usuarioMexeu.current = true;
    setT((atual) => {
      const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, atual.k * fator));
      const px = cx ?? tamanhoRef.current.w / 2;
      const py = cy ?? tamanhoRef.current.h / 2;
      const r = k / atual.k;
      return { k, x: px - (px - atual.x) * r, y: py - (py - atual.y) * r };
    });
  }, []);

  // Zoom pela roda (listener não-passivo para poder impedir o scroll da página).
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const aoRolar = (evento: WheelEvent) => {
      evento.preventDefault();
      const rect = svg.getBoundingClientRect();
      zoomEm(Math.exp(-evento.deltaY * 0.0015), evento.clientX - rect.left, evento.clientY - rect.top);
    };
    svg.addEventListener("wheel", aoRolar, { passive: false });
    return () => svg.removeEventListener("wheel", aoRolar);
  }, [zoomEm]);

  // Arrastar nó / arrastar fundo (pan).
  const gesto = useRef<
    | { tipo: "no"; id: string; inicioX: number; inicioY: number; moveu: boolean }
    | { tipo: "pan"; inicioX: number; inicioY: number; t0: Transformacao }
    | null
  >(null);

  const paraMundo = (clientX: number, clientY: number): Ponto => {
    const rect = svgRef.current!.getBoundingClientRect();
    const { x, y, k } = tRef.current;
    return { x: (clientX - rect.left - x) / k, y: (clientY - rect.top - y) / k };
  };

  const aoPressionarNo = (evento: ReactPointerEvent, id: string) => {
    if (evento.button !== 0) return;
    evento.stopPropagation();
    (evento.currentTarget as Element).setPointerCapture?.(evento.pointerId);
    gesto.current = { tipo: "no", id, inicioX: evento.clientX, inicioY: evento.clientY, moveu: false };
  };

  const aoPressionarFundo = (evento: ReactPointerEvent) => {
    if (evento.button !== 0) return;
    (evento.currentTarget as Element).setPointerCapture?.(evento.pointerId);
    gesto.current = { tipo: "pan", inicioX: evento.clientX, inicioY: evento.clientY, t0: tRef.current };
  };

  const aoMover = (evento: ReactPointerEvent) => {
    const g = gesto.current;
    if (!g) return;
    if (g.tipo === "pan") {
      usuarioMexeu.current = true;
      setT({ ...g.t0, x: g.t0.x + evento.clientX - g.inicioX, y: g.t0.y + evento.clientY - g.inicioY });
      return;
    }
    if (!g.moveu && Math.hypot(evento.clientX - g.inicioX, evento.clientY - g.inicioY) < LIMIAR_CLIQUE_PX) return;
    g.moveu = true;
    const n = nosSimRef.current.get(g.id);
    if (!n || n.id === ID_MAX) return;
    const p = paraMundo(evento.clientX, evento.clientY);
    n.fx = p.x;
    n.fy = p.y;
    const sim = simRef.current;
    if (sim && !prefereMenosMovimento()) sim.alphaTarget(0.3).restart();
    else pedirQuadro();
  };

  const aoSoltar = () => {
    const g = gesto.current;
    gesto.current = null;
    if (!g || g.tipo !== "no") return;
    if (!g.moveu) {
      router.push(hrefAgente(g.id));
      return;
    }
    const n = nosSimRef.current.get(g.id);
    if (n && n.id !== ID_MAX) {
      n.fx = null;
      n.fy = null;
    }
    simRef.current?.alphaTarget(0);
  };

  const caminho = useMemo(() => (hover ? caminhoAteMax(hover, grafo) : null), [hover, grafo]);
  const mostrarRotulo = (no: NoMapa) =>
    no.tier <= 1 || t.k >= ZOOM_ROTULOS || (buscaAtiva && no.corresponde) || (caminho?.nos.has(no.id) ?? false) || novos.has(no.id);

  const nosSim = nosSimRef.current;
  const posDe = (id: string): Ponto => {
    const n = nosSim.get(id);
    return { x: n?.x ?? 0, y: n?.y ?? 0 };
  };

  const diretoriasPresentes = new Set(grafo.nos.map((n) => n.diretoria));
  const temOrfao = grafo.nos.some((n) => n.orfao);

  return (
    <div className="mapa-wrap">
      <svg
        ref={svgRef}
        className={`mapa-svg${hover ? " has-hover" : ""}`}
        role="img"
        aria-label={`Mapa da hierarquia com ${grafo.nos.length} agentes`}
        onPointerDown={aoPressionarFundo}
        onPointerMove={aoMover}
        onPointerUp={aoSoltar}
        onPointerCancel={aoSoltar}
      >
        <g transform={`translate(${t.x},${t.y}) scale(${t.k})`}>
          <g className="mapa-arestas">
            {arestasSim.map((a) => {
              const origem = typeof a.source === "object" ? a.source.id : String(a.source);
              const destino = typeof a.target === "object" ? a.target.id : String(a.target);
              const p1 = posDe(origem);
              const p2 = posDe(destino);
              const noDestino = porId.get(destino);
              const acesa = caminho?.arestas.has(a.id) ?? false;
              const apagada = (buscaAtiva && !(noDestino?.corresponde ?? true)) || (caminho !== null && !acesa);
              return (
                <line
                  key={a.id}
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  className={`mapa-aresta is-${a.tipo}${acesa ? " is-acesa" : ""}${apagada ? " is-apagada" : ""}`}
                />
              );
            })}
          </g>
          <g className="mapa-nos">
            {fantasmas.map(({ no, pos }) => (
              <g key={`fantasma-${no.id}`} className="mapa-no is-saindo" transform={`translate(${pos.x},${pos.y})`} aria-hidden="true">
                <circle r={raioDo(no)} className={`mapa-circulo mapa-cor-${SLUG_DIRETORIA[no.diretoria]}`} />
              </g>
            ))}
            {grafo.nos.map((no) => {
              const p = posDe(no.id);
              const r = raioDo(no);
              const noCaminho = caminho?.nos.has(no.id) ?? false;
              const classes = [
                "mapa-no",
                `is-tier-${no.tier}`,
                no.id === ID_MAX ? "is-max" : "",
                no.orfao ? "is-orfao" : "",
                no.status === "inativo" ? "is-inativo" : "",
                buscaAtiva && !no.corresponde ? "is-esmaecido" : "",
                caminho && !noCaminho ? "is-fora-do-caminho" : "",
                noCaminho ? "is-no-caminho" : "",
                novos.has(no.id) ? "is-novo" : "",
              ]
                .filter(Boolean)
                .join(" ");
              const rotuloAbaixo = no.tier <= 1;
              return (
                <g
                  key={no.id}
                  className={classes}
                  transform={`translate(${p.x},${p.y})`}
                  role="link"
                  tabIndex={0}
                  aria-label={`${no.nome} (${ROTULO_DIRETORIA[no.diretoria]}${no.orfao ? ", sem Diretor" : ""}) — abrir`}
                  onPointerDown={(evento) => aoPressionarNo(evento, no.id)}
                  onPointerEnter={() => setHover(no.id)}
                  onPointerLeave={() => setHover((atual) => (atual === no.id ? null : atual))}
                  onFocus={() => setHover(no.id)}
                  onBlur={() => setHover((atual) => (atual === no.id ? null : atual))}
                  onKeyDown={(evento: KeyboardEvent) => {
                    if (evento.key === "Enter") router.push(hrefAgente(no.id));
                  }}
                >
                  <title>{`${no.nome}\n${no.id}`}</title>
                  {novos.has(no.id) ? <circle r={r + 4} className="mapa-pulso" /> : null}
                  <circle r={r} className={`mapa-circulo mapa-cor-${SLUG_DIRETORIA[no.diretoria]}`} />
                  <circle
                    r={no.tier === 2 ? 2.6 : 3.4}
                    cx={r * 0.72}
                    cy={-r * 0.72}
                    className={`mapa-status is-${no.status}`}
                  />
                  {mostrarRotulo(no) ? (
                    <text
                      className="mapa-rotulo"
                      x={rotuloAbaixo ? 0 : r + 5}
                      y={rotuloAbaixo ? r + 14 : 4}
                      textAnchor={rotuloAbaixo ? "middle" : "start"}
                    >
                      {no.id === ID_MAX ? "Max" : no.nome}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      <div className="mapa-controles" role="toolbar" aria-label="Controles do mapa">
        <button type="button" className="icon-btn" title="Aproximar" aria-label="Aproximar" onClick={() => zoomEm(1.25)}>
          <ZoomIn size={14} />
        </button>
        <button type="button" className="icon-btn" title="Afastar" aria-label="Afastar" onClick={() => zoomEm(0.8)}>
          <ZoomOut size={14} />
        </button>
        <button type="button" className="icon-btn" title="Ajustar à tela" aria-label="Ajustar à tela" onClick={ajustarATela}>
          <Maximize size={14} />
        </button>
        <button type="button" className="btn" title="Voltar às posições iniciais" onClick={reorganizar}>
          <RotateCcw size={13} /> Reorganizar
        </button>
      </div>

      <div className="mapa-legenda" aria-label="Legenda">
        {ORDEM_DIRETORIAS.filter((d) => diretoriasPresentes.has(d)).map((d) => (
          <span key={d} className="mapa-legenda-item">
            <span className={`mapa-legenda-cor mapa-cor-${SLUG_DIRETORIA[d]}`} />
            {ROTULO_DIRETORIA[d]}
          </span>
        ))}
        {temOrfao ? (
          <span className="mapa-legenda-item">
            <span className="mapa-legenda-cor is-orfao" />
            Sem Diretor
          </span>
        ) : null}
      </div>
    </div>
  );
}
