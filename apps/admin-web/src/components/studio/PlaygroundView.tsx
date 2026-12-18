"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  Calculator,
  CircleStop,
  Loader2,
  MessagesSquare,
  PanelRight,
  RotateCcw,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Square,
  Trash2,
  UserRound,
  Users,
  Workflow,
} from "lucide-react";
import type {
  EffectiveAgent,
  PlaygroundChannel,
  PlaygroundPersona,
  PlaygroundSimulateResponse,
} from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { api, CODIGO_EXECUCAO_INTERROMPIDA } from "@/lib/api";
import {
  ALVO_ORQUESTRADOR,
  CENARIOS_RAPIDOS,
  aplicarCenario,
  aplicarEventoStream,
  encerrarExecucao,
  etapaAtual,
  execucaoInicial,
  montarRequisicaoSimulacao,
  personaTemGrupo,
  rotuloNivel,
  type CenarioRapidoId,
  type ExecucaoAoVivo,
} from "@/lib/playground";
import type { ApiErrorInfo, ApiSource } from "@/lib/types";
import { PassosExecucao } from "./PassosExecucao";
import { ChipStatus, XRayPanel } from "./XRayPanel";

interface Turno {
  id: string;
  personaNome: string;
  canal: PlaygroundChannel;
  alvo: string;
  texto: string;
  enviadoEm: string;
  /** `streaming`: execução ao vivo em andamento (timeline + texto parcial). */
  estado: "streaming" | "ok" | "erro";
  resposta?: PlaygroundSimulateResponse;
  fonte?: ApiSource;
  erro?: ApiErrorInfo;
  /** Timeline da execução — mantida após o `final` para revisão. */
  aoVivo?: ExecucaoAoVivo;
}

/** Distância (px) do fim do chat abaixo da qual o auto-scroll acompanha o conteúdo. */
const LIMIAR_AUTO_SCROLL = 96;

function ehInterrompido(erro: ApiErrorInfo | undefined): boolean {
  return erro?.code === CODIGO_EXECUCAO_INTERROMPIDA;
}

const ICONES_CENARIO: Record<CenarioRapidoId, typeof Calculator> = {
  "calcular-gmd": Calculator,
  desambiguacao: Building2,
  "bloqueio-rbac": ShieldBan,
  "tela-vermelha": ShieldAlert,
};

const ROTULO_CURTO_CENARIO: Record<CenarioRapidoId, string> = {
  "calcular-gmd": "Calcular GMD",
  desambiguacao: "Desambiguação de fazenda",
  "bloqueio-rbac": "Bloqueio RBAC no grupo",
  "tela-vermelha": "Tela Vermelha",
};

const ROTULO_CANAL_CURTO: Record<PlaygroundChannel, string> = {
  whatsapp_dm: "DM 1:1",
  whatsapp_group: "Grupo",
};

const ROTULO_TIER: Record<number, string> = {
  0: "Nível 0 · Estruturais",
  1: "Nível 1 · Diretores",
  2: "Nível 2 · Especialistas",
};

function horaCurta(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(
    data,
  );
}

function latenciaMs(ms: number): string {
  return Number.isFinite(ms) ? `${Math.round(ms).toLocaleString("pt-BR")} ms` : "—";
}

function novoThreadId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `pg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function PlaygroundView() {
  const searchParams = useSearchParams();
  const agentIdParam = searchParams.get("agentId") ?? searchParams.get("agente");
  const { activeOrg, organizacoes } = useOrg();
  const toast = useToast();

  const [personas, setPersonas] = useState<PlaygroundPersona[]>([]);
  const [carregandoPersonas, setCarregandoPersonas] = useState(true);
  const [fontePersonas, setFontePersonas] = useState<ApiSource | null>(null);
  const [motivoPersonas, setMotivoPersonas] = useState<string | undefined>(undefined);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [personaId, setPersonaId] = useState<string>("");
  const [canal, setCanal] = useState<PlaygroundChannel>("whatsapp_dm");
  const [alvo, setAlvo] = useState<string>(agentIdParam || ALVO_ORQUESTRADOR);
  const [orgAlvoCarteira, setOrgAlvoCarteira] = useState<string>("");
  const [texto, setTexto] = useState("");
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [selecionadoId, setSelecionadoId] = useState<string | null>(null);
  const [avisoCenario, setAvisoCenario] = useState<string | null>(null);
  const [erroForm, setErroForm] = useState<string | null>(null);
  const [sessoes, setSessoes] = useState<Record<string, string>>({});
  const [threadId, setThreadId] = useState<string>(() => novoThreadId());
  const [anuncio, setAnuncio] = useState("");
  const streamRef = useRef<HTMLDivElement | null>(null);
  const pertoDoFimRef = useRef(true);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const execucaoRef = useRef<AbortController | null>(null);

  // Sair da página cancela a execução em andamento.
  useEffect(() => () => execucaoRef.current?.abort(), []);

  useEffect(() => {
    if (agentIdParam) setAlvo(agentIdParam);
  }, [agentIdParam]);

  // Personas reais da Organização ativa (GET /api/admin/organizacoes/:orgId/personas).
  useEffect(() => {
    let ativo = true;
    setCarregandoPersonas(true);
    void (async () => {
      const resultado = await api.listPersonas(activeOrg.id);
      if (!ativo) return;
      setPersonas(resultado.data);
      setFontePersonas(resultado.source);
      setMotivoPersonas(resultado.fallbackReason);
      setCarregandoPersonas(false);
    })();
    return () => {
      ativo = false;
    };
  }, [activeOrg.id]);

  // Agentes efetivos para o seletor de Alvo.
  useEffect(() => {
    let ativo = true;
    void (async () => {
      const resposta = await api.listAgentes(activeOrg.id);
      if (ativo) setAgentes(resposta.data.agentes);
    })();
    return () => {
      ativo = false;
    };
  }, [activeOrg.id]);

  const persona = personas.find((item) => item.userId === personaId) ?? null;
  const grupoDisponivel = personaTemGrupo(persona);

  // Mantém uma persona válida selecionada.
  useEffect(() => {
    if (personas.length === 0) {
      if (personaId) setPersonaId("");
      return;
    }
    if (!personas.some((item) => item.userId === personaId)) setPersonaId(personas[0]?.userId ?? "");
  }, [personas, personaId]);

  useEffect(() => {
    if (canal === "whatsapp_group" && !grupoDisponivel) setCanal("whatsapp_dm");
  }, [canal, grupoDisponivel]);

  useEffect(() => {
    if (orgAlvoCarteira && !persona?.carteira.some((entrada) => entrada.targetOrganizationId === orgAlvoCarteira)) {
      setOrgAlvoCarteira("");
    }
  }, [persona, orgAlvoCarteira]);

  // Auto-scroll só quando o operador já está perto do fim (não "puxa" quem está lendo acima).
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (el && pertoDoFimRef.current) el.scrollTop = el.scrollHeight;
  }, [turnos]);

  function onStreamScroll() {
    const el = streamRef.current;
    if (!el) return;
    pertoDoFimRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < LIMIAR_AUTO_SCROLL;
  }

  // Textarea que cresce com o conteúdo.
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [texto]);

  const agentesPorId = useMemo(() => new Map(agentes.map((agente) => [agente.id, agente])), [agentes]);
  const nomeAgente = useCallback((id: string) => agentesPorId.get(id)?.nome ?? null, [agentesPorId]);
  const nomeOrganizacao = useCallback(
    (id: string) => {
      const org = organizacoes.find((item) => item.id === id);
      if (org) return org.nome;
      for (const item of personas) {
        const entrada = item.carteira.find((c) => c.targetOrganizationId === id);
        if (entrada) return entrada.targetOrganizationNome;
      }
      return null;
    },
    [organizacoes, personas],
  );

  const alvosPorTier = useMemo(() => {
    const grupos = new Map<number, EffectiveAgent[]>();
    for (const agente of agentes) {
      if (agente.id === ALVO_ORQUESTRADOR) continue;
      const lista = grupos.get(agente.tier) ?? [];
      lista.push(agente);
      grupos.set(agente.tier, lista);
    }
    return [...grupos.entries()].sort(([a], [b]) => a - b);
  }, [agentes]);
  const alvoForaDaLista = alvo !== ALVO_ORQUESTRADOR && agentes.length > 0 && !agentesPorId.has(alvo);
  const rotuloAlvo = alvo === ALVO_ORQUESTRADOR ? "Orquestrador" : (nomeAgente(alvo) ?? alvo);

  const turnoSelecionado =
    turnos.find((turno) => turno.id === selecionadoId) ?? [...turnos].reverse().find((turno) => turno.resposta) ?? null;
  const enviando = turnos.some((turno) => turno.estado === "streaming");

  function aplicar(cenarioId: CenarioRapidoId) {
    const aplicacao = aplicarCenario(cenarioId, personas, organizacoes);
    if (aplicacao.persona) setPersonaId(aplicacao.persona.userId);
    setCanal(aplicacao.canal);
    setAlvo(aplicacao.alvo);
    setOrgAlvoCarteira("");
    setTexto(aplicacao.texto);
    setAvisoCenario(aplicacao.aviso);
    setErroForm(null);
    composerRef.current?.focus();
  }

  async function enviar(event?: FormEvent<HTMLFormElement>, textoForcado?: string) {
    event?.preventDefault();
    if (enviando) return;
    const conteudo = textoForcado ?? texto;
    const chaveSessao = `${personaId}:${canal}`;
    let requisicao;
    try {
      requisicao = montarRequisicaoSimulacao({
        persona,
        canal,
        alvo,
        texto: conteudo,
        targetOrganizationId: orgAlvoCarteira || null,
        sessionThreadId: threadId,
        ...(sessoes[chaveSessao] ? { sessionId: sessoes[chaveSessao] } : {}),
      });
    } catch (erro) {
      setErroForm(erro instanceof Error ? erro.message : "Configuração inválida.");
      return;
    }
    setErroForm(null);
    setAvisoCenario(null);
    const id = `turno-${Date.now()}-${turnos.length}`;
    const controller = new AbortController();
    execucaoRef.current = controller;
    const novo: Turno = {
      id,
      personaNome: persona?.nome ?? "",
      canal,
      alvo,
      texto: requisicao.text,
      enviadoEm: new Date().toISOString(),
      estado: "streaming",
      aoVivo: execucaoInicial(Date.now(), { targetAgentId: requisicao.targetAgentId ?? null }),
    };
    pertoDoFimRef.current = true;
    setTurnos((atual) => [...atual, novo]);
    setSelecionadoId(id);
    if (textoForcado === undefined) setTexto("");

    const atualizarAoVivo = (aplicar: (estado: ExecucaoAoVivo) => ExecucaoAoVivo) =>
      setTurnos((atual) =>
        atual.map((turno) => (turno.id === id && turno.aoVivo ? { ...turno, aoVivo: aplicar(turno.aoVivo) } : turno)),
      );
    const resultado = await api.simularChatStream(requisicao, {
      signal: controller.signal,
      onEvent: (evento) => atualizarAoVivo((estado) => aplicarEventoStream(estado, evento)),
    });
    if (execucaoRef.current === controller) execucaoRef.current = null;
    const agora = Date.now();
    setTurnos((atual) =>
      atual.map((turno) => {
        if (turno.id !== id) return turno;
        if (resultado.ok) {
          return {
            ...turno,
            estado: "ok",
            resposta: resultado.data,
            fonte: resultado.source,
            ...(turno.aoVivo
              ? { aoVivo: aplicarEventoStream(turno.aoVivo, { type: "final", response: resultado.data }, agora) }
              : {}),
          };
        }
        const fase = ehInterrompido(resultado.error) ? "interrompido" : "erro";
        return {
          ...turno,
          estado: "erro",
          erro: resultado.error,
          ...(turno.aoVivo
            ? {
                aoVivo: encerrarExecucao(turno.aoVivo, fase, agora, {
                  code: resultado.error.code,
                  message: resultado.error.mensagem,
                }),
              }
            : {}),
        };
      }),
    );
    if (resultado.ok) {
      if (resultado.data.sessionId) setSessoes((atual) => ({ ...atual, [chaveSessao]: resultado.data.sessionId }));
      const agenteFinal = resultado.data.trail[resultado.data.trail.length - 1] ?? resultado.data.targetAgentId;
      setAnuncio(`Resposta de ${nomeAgente(agenteFinal) ?? agenteFinal}: ${resultado.data.resposta || "sem texto"}`);
    } else if (ehInterrompido(resultado.error)) {
      setAnuncio("Execução interrompida.");
    } else {
      setAnuncio(`A simulação falhou: ${resultado.error.mensagem}`);
      toast.error("A simulação falhou", resumoErro(resultado.error));
      // Devolve o texto ao composer para nova tentativa.
      setTexto((atual) => (atual.trim() ? atual : requisicao.text));
    }
  }

  function parar() {
    execucaoRef.current?.abort();
  }

  function tentarNovamente(turno: Turno) {
    setTurnos((atual) => atual.filter((item) => item.id !== turno.id));
    setTexto((atual) => (atual.trim() === turno.texto.trim() ? "" : atual));
    void enviar(undefined, turno.texto);
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void enviar();
    }
  }

  function limpar() {
    execucaoRef.current?.abort();
    execucaoRef.current = null;
    setTurnos([]);
    setSelecionadoId(null);
    setSessoes({});
    setThreadId(novoThreadId());
  }

  const podeEnviar = Boolean(persona) && texto.trim().length > 0 && !enviando;

  return (
    <>
      <Topbar
        crumbs={[{ label: "Playground" }]}
        actions={
          <>
            {fontePersonas ? (
              <span className="chip" title={motivoPersonas}>
                <span className={`dot ${fontePersonas === "live" ? "is-green" : "is-amber"}`} aria-hidden="true" />
                {fontePersonas === "live" ? "Personas ao vivo" : "Personas de demonstração"}
              </span>
            ) : null}
            {turnos.length > 0 ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={limpar}>
                <Trash2 size={12} /> Limpar conversa
              </button>
            ) : null}
          </>
        }
      />

      <div className="split is-wide-aside pg-split">
        <div className="split-main pg-main">
          {/* Configuração da simulação */}
          <div className="view-bar pg-config" role="group" aria-label="Configuração da simulação">
            <label className={`pg-control is-persona${personas.length === 0 ? " is-disabled" : ""}`}>
              <span className="pg-control-label">
                <UserRound size={12} /> Persona
              </span>
              <select
                className="prop-select"
                value={personaId}
                onChange={(event) => setPersonaId(event.target.value)}
                disabled={personas.length === 0}
              >
                {carregandoPersonas ? <option value="">Carregando…</option> : null}
                {!carregandoPersonas && personas.length === 0 ? <option value="">Nenhuma persona</option> : null}
                {personas.map((item) => (
                  <option key={item.userId} value={item.userId}>
                    {item.nome} · {rotuloNivel(item.maxNivelPermissao)}
                  </option>
                ))}
              </select>
            </label>

            <div className="pg-control" role="radiogroup" aria-label="Canal">
              <span className="pg-control-label">
                <MessagesSquare size={12} /> Canal
              </span>
              <span className="pg-seg">
                {(["whatsapp_dm", "whatsapp_group"] as const).map((opcao) => {
                  const bloqueado = opcao === "whatsapp_group" && !grupoDisponivel;
                  return (
                    <button
                      key={opcao}
                      type="button"
                      role="radio"
                      aria-checked={canal === opcao}
                      className={`pg-seg-btn${canal === opcao ? " is-active" : ""}`}
                      onClick={() => setCanal(opcao)}
                      disabled={bloqueado}
                      title={
                        bloqueado
                          ? "A persona não participa de nenhum grupo WhatsApp registrado"
                          : opcao === "whatsapp_group" && persona?.grupos[0]
                            ? `Grupo ${persona.grupos[0].nome} · menção ao bot incluída`
                            : undefined
                      }
                    >
                      {opcao === "whatsapp_dm" ? <UserRound size={11} /> : <Users size={11} />}
                      {ROTULO_CANAL_CURTO[opcao]}
                    </button>
                  );
                })}
              </span>
            </div>

            <label className="pg-control is-alvo">
              <span className="pg-control-label">
                <Workflow size={12} /> Alvo
              </span>
              <select className="prop-select" value={alvo} onChange={(event) => setAlvo(event.target.value)}>
                <option value={ALVO_ORQUESTRADOR}>Orquestrador · Ponto Único</option>
                {alvoForaDaLista ? <option value={alvo}>{alvo} (teste direto)</option> : null}
                {alvosPorTier.map(([tier, lista]) => (
                  <optgroup key={tier} label={ROTULO_TIER[tier] ?? `Nível ${tier}`}>
                    {lista.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome} — {agente.id}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>

            <label
              className={`pg-control is-org${!persona || persona.carteira.length === 0 ? " is-disabled" : ""}`}
              title={
                persona && persona.carteira.length === 0
                  ? "A persona não tem Carteira — a Organização é resolvida automaticamente"
                  : "Organização cliente alvo da Carteira (pula a desambiguação)"
              }
            >
              <span className="pg-control-label">
                <Building2 size={12} /> Organização alvo
              </span>
              <select
                className="prop-select"
                value={orgAlvoCarteira}
                onChange={(event) => setOrgAlvoCarteira(event.target.value)}
                disabled={!persona || persona.carteira.length === 0}
              >
                <option value="">Automática</option>
                {persona?.carteira.map((entrada) => (
                  <option key={entrada.targetOrganizationId} value={entrada.targetOrganizationId}>
                    {entrada.targetOrganizationNome} · {rotuloNivel(entrada.nivelPermissao)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Cenários rápidos */}
          <div className="pg-scenarios" aria-label="Cenários rápidos">
            <span className="pg-scenarios-label">Cenários</span>
            {CENARIOS_RAPIDOS.map((cenario) => {
              const Icone = ICONES_CENARIO[cenario.id];
              return (
                <button
                  key={cenario.id}
                  type="button"
                  className="btn btn-sm btn-pill pg-scenario"
                  onClick={() => aplicar(cenario.id)}
                  title={`${cenario.titulo}\n${cenario.descricao}`}
                  disabled={carregandoPersonas || personas.length === 0}
                >
                  <Icone size={12} />
                  {ROTULO_CURTO_CENARIO[cenario.id]}
                </button>
              );
            })}
          </div>

          {/* Stream */}
          <div className="pg-stream" ref={streamRef} onScroll={onStreamScroll}>
            {/* Leitores de tela: anuncia só a resposta final (nunca token a token). */}
            <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
              {anuncio}
            </div>
            <div className="pg-stream-inner">
              {fontePersonas === "preview" ? (
                <div className="alert alert-warn">
                  <AlertTriangle size={14} />
                  <div className="alert-body">
                    <div className="alert-title">Personas de demonstração</div>
                    <div>
                      Não foi possível carregar as personas reais desta Organização
                      {motivoPersonas ? ` (${motivoPersonas})` : ""}. A simulação pode ser recusada pelo servidor.
                    </div>
                  </div>
                </div>
              ) : null}

              {turnos.length === 0 ? (
                <EstadoVazio
                  persona={persona}
                  carregando={carregandoPersonas}
                  nomeOrganizacao={nomeOrganizacao}
                  onCenario={aplicar}
                  desabilitado={carregandoPersonas || personas.length === 0}
                />
              ) : (
                turnos.map((turno) => (
                  <MensagemTurno
                    key={turno.id}
                    turno={turno}
                    selecionado={turnoSelecionado?.id === turno.id}
                    onSelecionar={() => setSelecionadoId(turno.id)}
                    onTentarNovamente={() => tentarNovamente(turno)}
                    nomeAgente={nomeAgente}
                    bloqueado={enviando}
                  />
                ))
              )}
            </div>
          </div>

          {/* Composer */}
          <div className="pg-composer-wrap">
            {avisoCenario ? (
              <div className="alert alert-warn pg-composer-error" style={{ marginBottom: 8, marginTop: 0 }}>
                <AlertTriangle size={14} />
                <div className="alert-body">{avisoCenario}</div>
              </div>
            ) : null}
            <form className="pg-composer" onSubmit={(event) => void enviar(event)}>
              <textarea
                ref={composerRef}
                rows={1}
                value={texto}
                onChange={(event) => setTexto(event.target.value)}
                onKeyDown={onComposerKeyDown}
                placeholder={
                  persona
                    ? `Mensagem como ${persona.nome}…`
                    : carregandoPersonas
                      ? "Carregando personas…"
                      : "Selecione uma persona para simular"
                }
                disabled={!persona}
                aria-label="Mensagem"
              />
              <div className="pg-composer-foot">
                <span className="pg-composer-context truncate">
                  {persona ? (
                    <>
                      <strong>{persona.nome}</strong>
                      <span>·</span>
                      <span>{ROTULO_CANAL_CURTO[canal]}</span>
                      <ArrowRight size={11} aria-hidden="true" />
                      <span className="truncate">{rotuloAlvo}</span>
                    </>
                  ) : null}
                </span>
                <span className="spacer" />
                <span className="pg-kbd-hint">
                  <span className="kbd">⇧</span>
                  <span className="kbd">↵</span> nova linha
                </span>
                {enviando ? (
                  <button
                    type="button"
                    className="btn pg-stop"
                    onClick={parar}
                    title="Interromper a execução em andamento"
                  >
                    <Square size={11} fill="currentColor" aria-hidden="true" /> Parar
                  </button>
                ) : (
                  <button type="submit" className="btn btn-primary pg-send" disabled={!podeEnviar}>
                    Enviar <span className="kbd">↵</span>
                  </button>
                )}
              </div>
            </form>
            {erroForm ? <p className="field-error pg-composer-error">{erroForm}</p> : null}
          </div>
        </div>

        <aside className="split-aside" aria-label="Raio-X da Execução">
          <XRayPanel
            resposta={turnoSelecionado?.resposta ?? null}
            estado={turnoSelecionado ? turnoSelecionado.estado : "vazio"}
            erro={turnoSelecionado?.erro}
            aoVivo={turnoSelecionado?.aoVivo ?? null}
            nomeAgente={nomeAgente}
            nomeOrganizacao={nomeOrganizacao}
          />
        </aside>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Subcomponentes
// ---------------------------------------------------------------------------

function EstadoVazio({
  persona,
  carregando,
  nomeOrganizacao,
  onCenario,
  desabilitado,
}: {
  persona: PlaygroundPersona | null;
  carregando: boolean;
  nomeOrganizacao: (id: string) => string | null;
  onCenario: (id: CenarioRapidoId) => void;
  desabilitado: boolean;
}) {
  return (
    <div className="pg-empty">
      <span className="pg-empty-icon">
        <MessagesSquare size={18} />
      </span>
      <h2 className="pg-empty-title">Simule uma conversa de WhatsApp</h2>
      <p className="pg-empty-desc">
        Mesma identidade, Carteira, RBAC e guardrails da produção — nada é enviado ao WhatsApp. Clique em uma resposta
        para inspecionar o Raio-X ao lado.
      </p>

      {carregando ? (
        <div className="pg-persona-card" aria-busy="true">
          <span className="skeleton" style={{ width: 28, height: 28, borderRadius: "50%" }} />
          <span className="stack-sm grow">
            <span className="skeleton" style={{ width: "40%", height: 10 }} />
            <span className="skeleton" style={{ width: "70%", height: 10 }} />
          </span>
        </div>
      ) : persona ? (
        <div className="pg-persona-card">
          <span className="pg-avatar" aria-hidden="true">
            {persona.nome.slice(0, 1).toUpperCase()}
          </span>
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="row">
              <strong className="fw-500 truncate">{persona.nome}</strong>
              <span className="badge">{rotuloNivel(persona.maxNivelPermissao)}</span>
            </span>
            <span className="text-sm text-3 truncate" style={{ display: "block" }}>
              {nomeOrganizacao(persona.organizationId) ?? persona.organizationId} ·{" "}
              {persona.papeis.join(", ") || "sem Papel"} · Carteira {persona.carteira.length} · Grupos{" "}
              {persona.grupos.length} · +{persona.telefoneWhatsapp}
            </span>
          </span>
        </div>
      ) : null}

      <div className="pg-hints">
        {CENARIOS_RAPIDOS.map((cenario) => {
          const Icone = ICONES_CENARIO[cenario.id];
          return (
            <button
              key={cenario.id}
              type="button"
              className="pg-hint"
              onClick={() => onCenario(cenario.id)}
              disabled={desabilitado}
            >
              <span className="card-row-icon">
                <Icone size={13} />
              </span>
              <span className="grow">
                <strong>{ROTULO_CURTO_CENARIO[cenario.id]}</strong>
                <span className="text-3"> — {cenario.descricao}</span>
              </span>
            </button>
          );
        })}
        <div className="pg-hint">
          <span className="pg-kbd-hint">
            <span className="kbd">↵</span> envia
          </span>
          <span className="pg-kbd-hint">
            <span className="kbd">⇧</span>
            <span className="kbd">↵</span> quebra linha
          </span>
        </div>
      </div>
    </div>
  );
}

function MensagemTurno({
  turno,
  selecionado,
  onSelecionar,
  onTentarNovamente,
  nomeAgente,
  bloqueado,
}: {
  turno: Turno;
  selecionado: boolean;
  onSelecionar: () => void;
  onTentarNovamente: () => void;
  nomeAgente: (id: string) => string | null;
  bloqueado: boolean;
}) {
  const resposta = turno.resposta;
  const aoVivo = turno.aoVivo;
  const trilhaViva = aoVivo?.trilha ?? [];
  const agenteFinal = resposta
    ? (resposta.trail[resposta.trail.length - 1] ?? resposta.targetAgentId)
    : (trilhaViva[trilhaViva.length - 1] ?? turno.alvo);
  const nomeFinal = agenteFinal === ALVO_ORQUESTRADOR && !nomeAgente(agenteFinal) ? "Orquestrador" : (nomeAgente(agenteFinal) ?? agenteFinal);
  const modo = resposta?.mode ?? aoVivo?.modo ?? null;
  const viaOrquestrador = modo === "orquestrador" && agenteFinal !== ALVO_ORQUESTRADOR;

  const timeline = aoVivo ? (
    <PassosExecucao execucao={aoVivo} nomeAgente={nomeAgente} onSelecionarFerramenta={onSelecionar} />
  ) : null;

  const botaoRaioX = (
    <button
      type="button"
      className={`icon-btn is-sm pg-xray-btn${selecionado ? " is-active" : ""}`}
      aria-pressed={selecionado}
      aria-label={`Ver Raio-X da resposta de ${nomeFinal}`}
      title="Ver no Raio-X"
      onClick={(event) => {
        event.stopPropagation();
        onSelecionar();
      }}
    >
      <PanelRight size={12} />
    </button>
  );

  let corpo: ReactNode = null;
  if (turno.estado === "streaming" && aoVivo) {
    const etapa = etapaAtual(aoVivo);
    corpo = (
      <div className="pg-agent is-live" aria-busy="true" onClick={onSelecionar}>
        <span className="agent-icon is-sm pg-agent-icon">
          <Bot size={12} />
        </span>
        <div className="pg-agent-body">
          <div className="pg-agent-head">
            <span className="pg-agent-name">{nomeFinal}</span>
            {viaOrquestrador ? <span>via Orquestrador</span> : null}
            {aoVivo.critico ? (
              <span className="chip">
                <ShieldCheck size={11} /> Workflow Crítico
              </span>
            ) : null}
            <span className="spacer" />
            {aoVivo.modelo ? <span className="pg-agent-meta mono">{aoVivo.modelo}</span> : null}
            {botaoRaioX}
          </div>
          {timeline}
          {aoVivo.critico ? (
            <p className="pg-auditing">
              <span className="pp-shimmer">
                {etapa === "aprovacao_humana" ? "Aguardando Aprovação Humana…" : "Auditando resposta…"}
              </span>
            </p>
          ) : aoVivo.texto ? (
            <p className="pg-agent-text">
              {aoVivo.texto}
              <span className="pg-caret" aria-hidden="true" />
            </p>
          ) : null}
        </div>
      </div>
    );
  } else if (turno.estado === "erro" && turno.erro) {
    const interrompido = ehInterrompido(turno.erro);
    const textoParcial = aoVivo && !aoVivo.critico ? aoVivo.texto : "";
    corpo = (
      <div className="pg-agent is-static" onClick={aoVivo && aoVivo.passos.length > 0 ? onSelecionar : undefined}>
        <span className="agent-icon is-sm pg-agent-icon">
          <Bot size={12} />
        </span>
        <div className="pg-agent-body">
          {timeline}
          {textoParcial ? <p className="pg-agent-text is-partial">{textoParcial}</p> : null}
          {interrompido ? (
            <div className="pg-interrupted">
              <CircleStop size={13} aria-hidden="true" />
              <span>Execução interrompida</span>
              <span className="text-3">· nenhuma resposta foi entregue.</span>
            </div>
          ) : (
            <ErrorAlert erro={turno.erro} titulo="A simulação falhou" />
          )}
          <div className="pg-retry">
            <button type="button" className="btn btn-sm" onClick={onTentarNovamente} disabled={bloqueado}>
              <RotateCcw size={12} /> Tentar novamente
            </button>
            {!interrompido ? (
              <span className="text-sm text-3">O texto também voltou para o campo de mensagem.</span>
            ) : null}
          </div>
        </div>
      </div>
    );
  } else if (resposta) {
    corpo = (
      <div className="pg-agent" onClick={onSelecionar}>
        <span className={`agent-icon is-sm pg-agent-icon${resposta.telaVermelhaId ? " is-alert" : ""}`}>
          {resposta.telaVermelhaId ? <ShieldAlert size={12} /> : <Bot size={12} />}
        </span>
        <div className="pg-agent-body">
          <div className="pg-agent-head">
            <span className="pg-agent-name">{nomeFinal}</span>
            {viaOrquestrador ? <span>via Orquestrador</span> : null}
            <ChipStatus status={resposta.status} />
            {resposta.telaVermelhaId ? (
              <span className="chip is-red">
                <ShieldAlert size={11} /> Tela Vermelha
              </span>
            ) : null}
            <span className="spacer" />
            <span className="pg-agent-meta">{latenciaMs(resposta.latencyMs)}</span>
            {resposta.modelUsed ? (
              <>
                <span className="pg-agent-sep">·</span>
                <span className="pg-agent-meta mono">{resposta.modelUsed}</span>
              </>
            ) : null}
            {botaoRaioX}
          </div>
          {timeline}
          <p className={`pg-agent-text${resposta.resposta ? "" : " is-empty"}`}>
            {resposta.resposta || "Sem texto de resposta."}
          </p>
          {resposta.trail.length > 1 ? (
            <div className="pg-agent-trail" aria-label="Trilha de delegação">
              {resposta.trail.map((passo, indice) => (
                <span key={`${passo}-${indice}`} className="row" style={{ gap: 4 }}>
                  {indice > 0 ? <ArrowRight size={10} aria-hidden="true" /> : null}
                  {passo}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  } else if (turno.estado === "streaming") {
    corpo = (
      <div className="pg-agent is-static" aria-busy="true">
        <span className="agent-icon is-sm pg-agent-icon">
          <Loader2 size={12} className="spin" />
        </span>
        <div className="pg-agent-body">
          <div className="pg-agent-head">
            <span className="pg-agent-name">{nomeFinal}</span>
            <span>Processando no Ponto Único…</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`pg-turn${selecionado ? " is-selected" : ""}`}>
      <div className="pg-user">
        <span className="pg-user-meta">
          <strong>{turno.personaNome}</strong>
          <span>· {ROTULO_CANAL_CURTO[turno.canal]}</span>
          <span>· {horaCurta(turno.enviadoEm)}</span>
        </span>
        <div className="pg-bubble" onClick={onSelecionar}>
          {turno.texto}
        </div>
      </div>
      {corpo}
    </div>
  );
}
