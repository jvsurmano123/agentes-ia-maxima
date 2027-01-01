"use client";

import type { EffectiveAgent, EscritorioAtendimento, EscritorioResponse } from "@maxima/shared-types";
import { ArrowLeft, Crosshair, Maximize2, Minus, Play, Plus, Square } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { PageFrame } from "@/components/Topbar";
import { api } from "@/lib/api";
import { atendimentosDeDemonstracao } from "@/lib/escritorio/demo";
import { ID_MAX, nomeCurto } from "@/lib/escritorio/planta";
import {
  juntarAtendimentos,
  type Linha,
  linhaDoPasso,
  nomeDoCampo,
  passosDoAtendimento,
  ROTULO_ESTADO,
} from "@/lib/escritorio/roteiro";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import type { EstadoMaestro } from "./cena/maestro";
import type { Tema } from "./cena/visual";
import { type ControlePalco, Palco } from "./Palco";

const INTERVALO_MS = 3000;
const SEM_CENA: EstadoMaestro = {
  atividades: new Map(),
  emCena: new Map(),
  tocando: new Map(),
};
type Aba = "conversas" | "dados" | "tarefas" | "equipe";

const hora = (ms: number) =>
  new Date(ms).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** Tema da página: segue o botão de tema do topo sem recarregar. */
function useTemaDaPagina(): Tema {
  const [tema, setTema] = useState<Tema>("light");
  useEffect(() => {
    const raiz = document.documentElement;
    const ler = () => setTema(raiz.dataset.theme === "dark" ? "dark" : "light");
    ler();
    const obs = new MutationObserver(ler);
    obs.observe(raiz, { attributes: true, attributeFilter: ["data-theme"] });
    return () => obs.disconnect();
  }, []);
  return tema;
}

function usePoucoMovimento(): boolean {
  const [calmo, setCalmo] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    const ler = () => setCalmo(m.matches);
    ler();
    m.addEventListener("change", ler);
    return () => m.removeEventListener("change", ler);
  }, []);
  return calmo;
}

export function EscritorioView() {
  const { activeOrg, activeOrgId, source } = useOrg();
  // A troca de Organização recomeça a tela: nada de uma aparece na outra.
  return (
    <Escritorio key={`${activeOrgId}:${source}`} orgId={activeOrgId} orgNome={activeOrg.nome} conectado={source === "live"} />
  );
}

function Escritorio({ orgId, orgNome, conectado }: { orgId: string; orgNome: string; conectado: boolean }) {
  const tema = useTemaDaPagina();
  const calmo = usePoucoMovimento();
  const palco = useRef<ControlePalco>(null);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [reais, setReais] = useState<EscritorioAtendimento[] | null>(null);
  const [dia, setDia] = useState<Pick<EscritorioResponse, "rotinas" | "aprovacoes">>({ rotinas: [], aprovacoes: [] });
  const [erro, setErro] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [seguir, setSeguir] = useState(false);
  const [reprisar, setReprisar] = useState(true);
  const [aba, setAba] = useState<Aba>("conversas");
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [cena, setCena] = useState<EstadoMaestro>(SEM_CENA);
  const geradoEm = useRef<string | null>(null);

  useEffect(() => {
    let vale = true;
    void api.listarAgentes(orgId).then((r) => {
      if (vale) setAgentes(r.data.agentes);
    });
    return () => {
      vale = false;
    };
  }, [orgId]);

  const buscar = useCallback(async () => {
    // Folga de 15 s: um atendimento gravado enquanto a consulta anterior rodava não se perde.
    const desde = geradoEm.current ? new Date(Date.parse(geradoEm.current) - 15_000).toISOString() : undefined;
    const r = await api.lerEscritorio(orgId, desde);
    if (!r.ok) {
      setErro(r.error.mensagem);
      setReais((atual) => atual ?? []);
      return;
    }
    setErro(null);
    geradoEm.current = r.data.geradoEm;
    setReais((atual) => juntarAtendimentos(atual ?? [], r.data));
    setDia((atual) => {
      const rotinas = new Map([...atual.rotinas, ...r.data.rotinas].map((x) => [x.id, x]));
      return {
        rotinas: [...rotinas.values()].slice(-20),
        aprovacoes: r.data.aprovacoes,
      };
    });
  }, [orgId]);
  useEffect(() => {
    if (conectado) void buscar();
    else setReais([]);
  }, [buscar, conectado]);
  useAtualizacaoPeriodica(buscar, INTERVALO_MS, conectado);

  const porId = useMemo(() => new Map(agentes.map((a) => [a.id, a])), [agentes]);
  const nomeDe = useCallback(
    (id: string) => {
      const a = porId.get(id);
      return a ? nomeCurto(a.nome) : id;
    },
    [porId],
  );

  const exemplos = useMemo(() => atendimentosDeDemonstracao(agentes), [agentes]);

  // Demonstração em rodízio; sem ela e sem movimento, o escritório reconta os atendimentos do dia.
  const vez = useRef(0);
  const emCurso = cena.tocando.size;
  useEffect(() => {
    const roteiro = demo
      ? exemplos
      : reprisar
        ? (reais ?? []).filter((a) => a.estado !== "em_andamento" && a.eventos.length > 1)
        : [];
    if (!roteiro.length) return;
    let espera: number;
    const proxima = () => {
      espera = window.setTimeout(proxima, demo ? 5000 : 6000);
      const p = palco.current;
      if (!p || document.visibilityState !== "visible") return;
      if (!p.pronto()) {
        // A cena ainda está montando: tenta de novo logo.
        window.clearTimeout(espera);
        espera = window.setTimeout(proxima, 400);
        return;
      }
      if (demo ? emCurso >= 2 : !p.livre()) return;
      const a = demo ? roteiro[vez.current % roteiro.length]! : roteiro[roteiro.length - 1 - (vez.current % roteiro.length)]!;
      vez.current += 1;
      p.tocar(a, demo ? "demo" : "reprise");
    };
    espera = window.setTimeout(proxima, demo ? (emCurso ? 5000 : 300) : 2500);
    return () => window.clearTimeout(espera);
  }, [demo, reprisar, reais, exemplos, emCurso]);

  const alternarDemo = () => {
    vez.current = 0;
    setCena(SEM_CENA);
    setDemo((d) => !d);
  };

  const emDemo = (id: string) => cena.tocando.get(id) === "demo";
  const atendimentos = useMemo(
    () => (demo ? exemplos.filter((a) => cena.tocando.get(a.id) === "demo") : (reais ?? [])),
    [demo, exemplos, reais, cena.tocando],
  );

  /** O que já aconteceu em cena. Enquanto um atendimento novo é encenado, o painel anda junto com ele. */
  const linhas = useMemo(
    () =>
      atendimentos
        .flatMap((a) => {
          const passos = passosDoAtendimento(a);
          const modo = cena.tocando.get(a.id);
          const ate = modo && modo !== "reprise" ? passos.findIndex((p) => p.chave === cena.emCena.get(a.id)) + 1 : passos.length;
          return passos.slice(0, ate).flatMap((p) => linhaDoPasso(p, a) ?? []);
        })
        .sort((a, b) => b.quando - a.quando || (a.chave < b.chave ? 1 : -1))
        .slice(0, 150),
    [atendimentos, cena],
  );
  const agora = new Set(cena.emCena.values());

  const escolher = useCallback((id: string | null) => {
    setEscolhido(id);
    if (id) palco.current?.focar(id);
  }, []);

  const modos = [...cena.tocando.values()];
  const reprise = [...cena.tocando].find(([, m]) => m === "reprise");
  const daReprise = reprise ? reais?.find((a) => a.id === reprise[0]) : undefined;
  const selo = demo
    ? { classe: "is-amber", texto: "Demonstração · dados fictícios" }
    : modos.includes("vivo")
      ? { classe: "is-green", texto: "Ao vivo · atendendo agora" }
      : daReprise
        ? {
            classe: "is-accent",
            texto: `Reprise · ${hora(Date.parse(daReprise.iniciadoEm))}`,
          }
        : conectado && !erro
          ? { classe: "is-green", texto: "Ao vivo · sem atendimento agora" }
          : { classe: "is-amber", texto: "Sem conexão com os agentes" };
  const ocupados = cena.atividades.size;
  const semMovimento = !demo && reais !== null && reais.length === 0;

  return (
    <PageFrame
      crumbs={[{ label: "Escritório 3D" }]}
      actions={
        <button type="button" className="btn" onClick={alternarDemo} aria-pressed={demo}>
          {demo ? <Square size={13} /> : <Play size={13} />}
          {demo ? "Parar" : "Demonstração"}
        </button>
      }
    >
      <div className="esc">
        <section className="esc-cena" aria-label="Escritório">
          {/* Demonstração e vida real são cenas separadas: nenhuma fala inventada sobra quando ela para. */}
          <Palco
            key={demo ? "demo" : "real"}
            ref={palco}
            agentes={agentes}
            atendimentos={demo ? null : reais}
            tema={tema}
            calmo={calmo}
            seguir={seguir}
            escolhido={escolhido}
            nomeDe={nomeDe}
            aoEscolher={escolher}
            aoMudar={setCena}
          />
          <div className="esc-topo">
            <span className={`badge ${selo.classe}`} role="status">
              {selo.texto}
            </span>
            <span className="esc-contagem">
              {agentes.length} agentes · {ocupados === 0 ? "todos livres" : `${ocupados} em atividade`}
            </span>
          </div>
          <div className="esc-controles" role="group" aria-label="Câmera">
            <button
              type="button"
              className="icon-btn is-bordered"
              aria-label="Aproximar"
              onClick={() => palco.current?.aproximar(0.75)}
            >
              <Plus size={15} />
            </button>
            <button
              type="button"
              className="icon-btn is-bordered"
              aria-label="Afastar"
              onClick={() => palco.current?.aproximar(1.33)}
            >
              <Minus size={15} />
            </button>
            <button
              type="button"
              className="icon-btn is-bordered"
              aria-label="Ver o escritório inteiro"
              onClick={() => palco.current?.enquadrar()}
            >
              <Maximize2 size={14} />
            </button>
            <button
              type="button"
              className="icon-btn is-bordered"
              aria-label="Seguir a conversa com a câmera"
              aria-pressed={seguir}
              onClick={() => setSeguir((s) => !s)}
            >
              <Crosshair size={15} />
            </button>
          </div>
          {semMovimento && !erro ? (
            <div className="esc-convite">
              <strong>Nenhum atendimento nas últimas 24 horas.</strong>
              <span>Quando alguém chamar o Max, a conversa aparece aqui na hora.</span>
              <button type="button" className="btn btn-primary" onClick={alternarDemo}>
                <Play size={13} /> Ver demonstração
              </button>
            </div>
          ) : null}
        </section>

        <aside className="esc-painel" aria-label="O que está acontecendo">
          {erro && !demo ? (
            <p className="esc-erro" role="alert">
              {erro}
            </p>
          ) : null}
          {escolhido && porId.has(escolhido) ? (
            <PainelAgente
              agente={porId.get(escolhido)!}
              chefe={porId.get(escolhido)?.parentDirectorId ? nomeDe(porId.get(escolhido)!.parentDirectorId!) : null}
              atividade={cena.atividades.get(escolhido)?.tarefa ?? null}
              linhas={linhas.filter((l) => l.de === escolhido || l.para === escolhido)}
              nomeDe={nomeDe}
              agora={agora}
              rotinas={dia.rotinas.filter((r) => r.agenteId === escolhido)}
              aoVoltar={() => setEscolhido(null)}
            />
          ) : (
            <>
              <Tabs
                ariaLabel="Painel do escritório"
                active={aba}
                onChange={setAba}
                tabs={[
                  { id: "conversas", label: "Conversas" },
                  { id: "dados", label: "Dados" },
                  { id: "tarefas", label: "Tarefas" },
                  { id: "equipe", label: "Equipe" },
                ]}
              />
              <div className="esc-lista" role="tabpanel" id={`tabpanel-${aba}`} aria-labelledby={`tab-${aba}`}>
                {aba === "conversas" ? (
                  <Linhas
                    linhas={linhas.filter((l) => l.tipo !== "dado")}
                    nomeDe={nomeDe}
                    agora={agora}
                    vazio="As conversas entre os agentes aparecem aqui."
                    aoEscolher={escolher}
                    conhecidos={porId}
                  />
                ) : null}
                {aba === "dados" ? (
                  <Linhas
                    linhas={linhas.filter((l) => l.tipo === "dado")}
                    nomeDe={nomeDe}
                    agora={agora}
                    vazio="Os dados que os agentes consultam e recebem aparecem aqui."
                    aoEscolher={escolher}
                    conhecidos={porId}
                  />
                ) : null}
                {aba === "tarefas" ? (
                  <>
                    {!demo ? (
                      <label className="esc-opcao">
                        <input type="checkbox" checked={reprisar} onChange={(e) => setReprisar(e.target.checked)} />
                        Recontar os atendimentos do dia quando não houver movimento
                      </label>
                    ) : null}
                    {dia.aprovacoes.length && !demo ? (
                      <p className="esc-aprovacoes">
                        {dia.aprovacoes.length === 1 ? "1 decisão espera" : `${dia.aprovacoes.length} decisões esperam`} por uma
                        pessoa em <Link href="/telas-vermelhas">Telas Vermelhas</Link>.
                      </p>
                    ) : null}
                    {[...atendimentos].reverse().map((a) => (
                      <article key={a.id} className="esc-tarefa">
                        <header>
                          <span
                            className={`badge ${emDemo(a.id) ? "is-amber" : a.estado === "concluido" ? "is-green" : a.estado === "em_andamento" ? "is-accent" : a.estado === "erro" ? "is-red" : "is-amber"}`}
                          >
                            {emDemo(a.id) ? "Demonstração" : ROTULO_ESTADO[a.estado]}
                          </span>
                          <time>{hora(Date.parse(a.iniciadoEm))}</time>
                        </header>
                        <p>{a.pedido || "Mensagem sem texto"}</p>
                        <small>
                          {a.solicitante} · {a.origem === "whatsapp" ? "WhatsApp" : "Playground"}
                          {a.agenteId ? ` · ${nomeDe(a.agenteId)}` : ""}
                        </small>
                        {!demo && a.estado !== "em_andamento" ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={cena.tocando.has(a.id)}
                            onClick={() => palco.current?.tocar(a, "reprise")}
                          >
                            <Play size={11} /> {cena.tocando.has(a.id) ? "Em cena" : "Ver no escritório"}
                          </button>
                        ) : null}
                      </article>
                    ))}
                    {!demo
                      ? [...dia.rotinas].reverse().map((r) => (
                          <article key={r.id} className="esc-tarefa">
                            <header>
                              <span
                                className={`badge ${r.status === "falhou" || r.status === "interrompida" ? "is-red" : r.status === "reservada" ? "is-accent" : "is-green"}`}
                              >
                                {r.status === "reservada"
                                  ? "Rotina em andamento"
                                  : r.status === "falhou"
                                    ? "Rotina falhou"
                                    : r.status === "interrompida"
                                      ? "Rotina interrompida"
                                      : r.status === "simulada"
                                        ? "Rotina simulada"
                                        : "Rotina concluída"}
                              </span>
                              <time>{hora(Date.parse(r.iniciadaEm))}</time>
                            </header>
                            <p>{r.nome}</p>
                            <small>
                              {nomeDe(r.agenteId)} · {r.envios === 1 ? "1 envio" : `${r.envios} envios`}
                            </small>
                          </article>
                        ))
                      : null}
                    {atendimentos.length === 0 && dia.rotinas.length === 0 ? (
                      <p className="esc-vazio">Nenhuma tarefa nas últimas 24 horas.</p>
                    ) : null}
                  </>
                ) : null}
                {aba === "equipe" ? <Equipe agentes={agentes} cena={cena} nomeDe={nomeDe} aoEscolher={escolher} /> : null}
              </div>
            </>
          )}
          <p className="esc-rodape">
            {demo
              ? "Exemplos inventados para mostrar o escritório. Nada aqui foi enviado a ninguém."
              : `${orgNome}. Telefones aparecem mascarados.`}
          </p>
        </aside>
      </div>
    </PageFrame>
  );
}

function Linhas({
  linhas,
  nomeDe,
  agora,
  vazio,
  aoEscolher,
  conhecidos,
}: {
  linhas: readonly Linha[];
  nomeDe: (id: string) => string;
  agora: ReadonlySet<string>;
  vazio: string;
  aoEscolher?: (id: string) => void;
  conhecidos?: ReadonlyMap<string, EffectiveAgent>;
}) {
  if (!linhas.length) return <p className="esc-vazio">{vazio}</p>;
  const quem = (id: string) =>
    aoEscolher && conhecidos?.has(id) ? (
      <button type="button" className="esc-quem" onClick={() => aoEscolher(id)}>
        {nomeDe(id)}
      </button>
    ) : (
      <b>{nomeDe(id)}</b>
    );
  return (
    <ol className="esc-linhas">
      {linhas.map((l) => (
        <li
          key={l.chave}
          className={`esc-linha is-${l.tipo} tom-${l.tom}${agora.has(l.chave) ? " is-agora" : ""}${l.de === ID_MAX ? " do-max" : ""}`}
        >
          <div className="esc-linha-topo">
            <span>
              {quem(l.de)}
              {l.para ? <> para {quem(l.para)}</> : null}
            </span>
            <time>{hora(l.quando)}</time>
          </div>
          <p>{l.texto}</p>
          {l.dados.length ? (
            <dl>
              {l.dados.map((d) => (
                <div key={d.campo}>
                  <dt>{nomeDoCampo(d.campo)}</dt>
                  <dd>{d.valor}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

const ROTULO_ATIVIDADE = {
  livre: "Livre",
  trabalhando: "Trabalhando",
  conversando: "Conversando",
  consultando: "Consultando dados",
  conferindo: "Conferindo",
  aguardando: "Aguardando",
} as const;

function Equipe({
  agentes,
  cena,
  nomeDe,
  aoEscolher,
}: {
  agentes: readonly EffectiveAgent[];
  cena: EstadoMaestro;
  nomeDe: (id: string) => string;
  aoEscolher: (id: string) => void;
}) {
  const grupos = [
    {
      id: "comando",
      nome: "Comando do Max",
      membros: agentes.filter((a) => a.tier === 0),
    },
    ...agentes
      .filter((a) => a.tier === 1)
      .map((d) => ({
        id: d.id,
        nome: nomeDe(d.id),
        membros: [d, ...agentes.filter((a) => a.parentDirectorId === d.id)],
      })),
  ];
  return (
    <>
      {grupos.map((g) => (
        <section key={g.id} className="esc-setor">
          <h3>{g.nome}</h3>
          <ul>
            {g.membros.map((a) => {
              const estado = cena.atividades.get(a.id)?.estado ?? "livre";
              return (
                <li key={a.id}>
                  <button type="button" onClick={() => aoEscolher(a.id)}>
                    <span className="truncate">{a.tier === 1 ? `Diretor · ${nomeDe(a.id)}` : nomeDe(a.id)}</span>
                    <small className={`is-${estado}`}>{a.status === "ativo" ? ROTULO_ATIVIDADE[estado] : "Inativo"}</small>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </>
  );
}

function PainelAgente({
  agente,
  chefe,
  atividade,
  linhas,
  nomeDe,
  agora,
  rotinas,
  aoVoltar,
}: {
  agente: EffectiveAgent;
  chefe: string | null;
  atividade: string | null;
  linhas: readonly Linha[];
  nomeDe: (id: string) => string;
  agora: ReadonlySet<string>;
  rotinas: EscritorioResponse["rotinas"];
  aoVoltar: () => void;
}) {
  return (
    <div className="esc-agente">
      <button type="button" className="btn btn-ghost btn-sm" onClick={aoVoltar}>
        <ArrowLeft size={13} /> Voltar
      </button>
      <h2>{nomeDe(agente.id)}</h2>
      {chefe ? <p className="esc-chefe">Setor: {chefe}</p> : null}
      <p>{agente.descricao}</p>
      <h3>Tarefa agora</h3>
      <p>{atividade ?? "Livre. Andar pelo escritório é só ambientação."}</p>
      {rotinas.length ? <p>Rotinas hoje: {rotinas.length}</p> : null}
      <h3>Conversas e dados</h3>
      <div className="esc-lista">
        <Linhas linhas={linhas} nomeDe={nomeDe} agora={agora} vazio="Nada com este agente nas últimas 24 horas." />
      </div>
      <Link className="btn btn-sm" href={`/agentes/${encodeURIComponent(agente.id)}`}>
        Abrir no Studio
      </Link>
    </div>
  );
}
