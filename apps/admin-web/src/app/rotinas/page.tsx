"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  CalendarClock,
  ChevronDown,
  Clock,
  Eye,
  FileText,
  FlaskConical,
  Info,
  Loader2,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import {
  DESTINO_ROTINA_LABELS,
  ehRotinaCobranca,
  type AgendamentoResponse,
  type DestinatariosResposta,
  type EffectiveAgent,
  type ExecutarAgendamentoResponse,
  type GrupoAreaResumo,
  type SimularAgendamentoResponse,
  type SkillCatalogEntry,
} from "@maxima/shared-types";
import { PageFrame } from "@/components/Topbar";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { AvisoDestinatarios } from "@/components/rotinas/AvisoDestinatarios";
import { Alerta, PreviaRotinaDialog } from "@/components/rotinas/PreviaRotinaDialog";
import { api } from "@/lib/api";
import {
  FUSOS_COMUNS,
  FUSO_PADRAO,
  PRESETS_ROTINA,
  PRESET_PERSONALIZADO,
  descreverCron,
  fusoValido,
  normalizarCron,
  validarCron,
} from "@/lib/cron";
import { ROTULOS_TIER, formatarDataHora, formatarIntervaloMs } from "@/lib/labels";
import {
  FORM_INICIAL,
  aplicarTipoRotina,
  formDeAgendamento,
  montarCorpoRotina,
  resumoDestino,
  type DestinoForm,
  type FormRotina,
  type TipoRotina,
} from "@/lib/rotinas";
import {
  AVISO_TRAVA_GERAL,
  ESTADOS_ENVIO,
  avisoEnsaio,
  avisoExecucao,
  avisoModoEnvio,
  avisoOcorrencia,
  contarMensagens,
  efeitoNoHorario,
  quemRecebe,
  resumoContagens,
  situacaoExecucao,
  type ModoLiberavel,
} from "@/lib/rotinas-envio";
import type { ApiErrorInfo, StudioResult } from "@/lib/types";

const CRUMBS = [{ label: "Rotinas" }] as const;
const TIERS = [0, 1, 2] as const;
const MOTIVO_OFFLINE = "mastra-server indisponível — criar, editar e executar Rotinas fica bloqueado.";

type Agrupamento = "agente" | "status";

/** Pessoa que pode receber a Rotina no privado (cadastro ativo com WhatsApp). */
interface PessoaDestino {
  id: string;
  nome: string;
  telefone: string;
}

const ICONES_ENVIO = { bloqueada: Lock, simulacao: FlaskConical, real: Send } as const;

const TIPOS_DESTINO = ["grupo_da_area", "grupo", "privado"] as const;

function trecho(texto: string, limite = 4000): string {
  return texto.length > limite ? `${texto.slice(0, limite)}…` : texto;
}

export default function RotinasPage() {
  const { activeOrg, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [agendamentos, setAgendamentos] = useState<AgendamentoResponse[] | null>(null);
  const [erroLista, setErroLista] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>([]);
  const [gruposArea, setGruposArea] = useState<GrupoAreaResumo[]>([]);
  const [pessoas, setPessoas] = useState<PessoaDestino[]>([]);
  const [agrupamento, setAgrupamento] = useState<Agrupamento>("agente");
  const [recolhidos, setRecolhidos] = useState<Set<string>>(() => new Set());

  const [modal, setModal] = useState<{ modo: "criar" } | { modo: "editar"; agendamento: AgendamentoResponse } | null>(null);
  const [apagando, setApagando] = useState<AgendamentoResponse | null>(null);
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());
  const [executando, setExecutando] = useState<Set<string>>(() => new Set());
  const [resultado, setResultado] = useState<
    | { agendamento: AgendamentoResponse; ok: true; data: ExecutarAgendamentoResponse }
    | { agendamento: AgendamentoResponse; ok: false; erro: ApiErrorInfo }
    | null
  >(null);
  /** Só o id: a prévia lê a Rotina atual da lista e o texto fica dentro do diálogo. */
  const [previaId, setPreviaId] = useState<string | null>(null);
  const [confirmandoExecucao, setConfirmandoExecucao] = useState<AgendamentoResponse | null>(null);
  const [destinatarios, setDestinatarios] = useState<StudioResult<DestinatariosResposta> | null>(null);
  const [simulando, setSimulando] = useState<Set<string>>(() => new Set());
  const [bloqueando, setBloqueando] = useState<Set<string>>(() => new Set());
  const [simulacao, setSimulacao] = useState<{ agendamento: AgendamentoResponse; data: SimularAgendamentoResponse } | null>(null);

  const ultimoPedido = useRef(0);
  const carregar = useCallback(async () => {
    const pedido = ++ultimoPedido.current;
    setCarregando(true);
    const resposta = await api.listAgendamentos(orgId);
    // Trocou de Organização ou pediu de novo: a resposta antiga não vale mais.
    if (pedido !== ultimoPedido.current) return;
    if (resposta.ok) {
      setAgendamentos(resposta.data);
      setErroLista(null);
    } else {
      setErroLista(resposta.error);
    }
    setCarregando(false);
  }, [orgId]);

  useEffect(() => {
    // Trocar de Organização fecha o que estava aberto sobre uma Rotina da anterior.
    setPreviaId(null);
    setConfirmandoExecucao(null);
    setAgendamentos(null);
    void carregar();
  }, [carregar]);

  useEffect(() => {
    let ativo = true;
    void Promise.all([api.listAgentes(orgId), api.listSkills(orgId)]).then(([lista, catalogo]) => {
      if (!ativo) return;
      setAgentes(lista.data.agentes);
      setSkills(catalogo.data);
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  // Destinos possíveis das Rotinas (ADR-0015): Grupos de Área configurados e pessoas com WhatsApp.
  useEffect(() => {
    let ativo = true;
    void Promise.all([api.listGruposArea(orgId), api.listUsuarios(orgId)]).then(([gruposRes, usuariosRes]) => {
      if (!ativo) return;
      setGruposArea(gruposRes.ok ? gruposRes.data.filter((grupo) => grupo.configurado) : []);
      setPessoas(
        usuariosRes.ok
          ? usuariosRes.data
              .filter((usuario) => usuario.ativo && usuario.telefoneWhatsapp.trim().length > 0)
              .map((usuario) => ({ id: usuario.id, nome: usuario.nome, telefone: usuario.telefoneWhatsapp }))
              .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"))
          : [],
      );
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  // Relido a cada vez que a janela abre: a pessoa pode ter pedido para parar há um minuto.
  const execucaoId = confirmandoExecucao?.id ?? null;
  useEffect(() => {
    setDestinatarios(null);
    if (!execucaoId) return;
    let ativo = true;
    void api.destinatariosAgendamento(orgId, execucaoId).then((resposta) => {
      if (ativo) setDestinatarios(resposta);
    });
    return () => {
      ativo = false;
    };
  }, [orgId, execucaoId]);

  const nomeAgente = useMemo(() => new Map(agentes.map((agente) => [agente.id, agente.nome])), [agentes]);

  const grupos = useMemo(() => {
    const lista = [...(agendamentos ?? [])].sort(
      (a, b) => Number(b.ativo) - Number(a.ativo) || a.cronExpr.localeCompare(b.cronExpr),
    );
    if (agrupamento === "status") {
      return [
        { id: "ativas", titulo: "Ativas", sub: "", dot: "is-green", itens: lista.filter((item) => item.ativo) },
        { id: "pausadas", titulo: "Pausadas", sub: "", dot: "is-gray", itens: lista.filter((item) => !item.ativo) },
      ].filter((grupo) => grupo.itens.length > 0);
    }
    const porAgente = new Map<string, AgendamentoResponse[]>();
    for (const item of lista) porAgente.set(item.agentId, [...(porAgente.get(item.agentId) ?? []), item]);
    return [...porAgente.entries()]
      .map(([agentId, itens]) => ({
        id: agentId,
        titulo: nomeAgente.get(agentId) ?? agentId,
        sub: agentId,
        dot: itens.some((item) => item.ativo) ? "is-green" : "is-gray",
        itens,
      }))
      .sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));
  }, [agendamentos, agrupamento, nomeAgente]);

  const totalAtivas = (agendamentos ?? []).filter((item) => item.ativo).length;
  const total = agendamentos?.length ?? 0;

  function alternarGrupo(id: string) {
    setRecolhidos((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(id)) proximo.delete(id);
      else proximo.add(id);
      return proximo;
    });
  }

  function substituir(atualizado: AgendamentoResponse) {
    setAgendamentos((atual) => (atual ? atual.map((item) => (item.id === atualizado.id ? atualizado : item)) : atual));
  }

  function marcar(definir: typeof setExecutando, id: string, ligado: boolean) {
    definir((atual) => {
      const proximo = new Set(atual);
      if (ligado) proximo.add(id);
      else proximo.delete(id);
      return proximo;
    });
  }

  async function alternarAtivo(agendamento: AgendamentoResponse) {
    if (offline || alternando.has(agendamento.id)) return;
    marcar(setAlternando, agendamento.id, true);
    const resposta = await api.atualizarAgendamento(orgId, agendamento.id, { ativo: !agendamento.ativo });
    marcar(setAlternando, agendamento.id, false);
    if (!resposta.ok) {
      toast.error("Não foi possível alterar a Rotina", resumoErro(resposta.error));
      return;
    }
    if (resposta.data) substituir(resposta.data);
    else void carregar();
    toast.success(agendamento.ativo ? "Rotina pausada" : "Rotina ativada", descreverCron(agendamento.cronExpr));
  }

  /** Freio: um clique, sem confirmação, e disponível mesmo com a tela marcada como offline. */
  async function bloquear(agendamento: AgendamentoResponse) {
    if (bloqueando.has(agendamento.id)) return;
    marcar(setBloqueando, agendamento.id, true);
    const resposta = await api.mudarModoEnvioAgendamento(orgId, agendamento.id, { modoEnvio: "bloqueada" });
    marcar(setBloqueando, agendamento.id, false);
    if (!resposta.ok) {
      const aviso = avisoModoEnvio(resposta.error, "bloqueada");
      toast.error(aviso.titulo, aviso.mensagem);
      void carregar();
      return;
    }
    // O botão some quando a Rotina fica bloqueada: o foco vai para a prévia da mesma linha.
    document.getElementById(`previa-${agendamento.id}`)?.focus();
    if (resposta.data) substituir(resposta.data);
    else void carregar();
    toast.success("Envio bloqueado", "Esta rotina não envia mais sozinha até alguém liberar de novo.");
  }

  function aoLiberar(modo: ModoLiberavel, atualizada: AgendamentoResponse | null) {
    setPreviaId(null);
    if (atualizada?.modoEnvio !== modo) {
      toast.info("Confira o estado de envio", "O servidor aceitou o pedido, mas não confirmou o estado novo.");
      void carregar();
      return;
    }
    substituir(atualizada);
    if (modo === "real") toast.success("Envio liberado", "Só sai sozinha com a trava geral do servidor e a proteção de envio da Organização ligadas.");
    else toast.success("Rotina em simulação", "No horário, roda sem enviar, se a trava geral permitir.");
  }

  async function simular(agendamento: AgendamentoResponse) {
    if (offline || simulando.has(agendamento.id)) return;
    marcar(setSimulando, agendamento.id, true);
    toast.info("Simulando a rotina…", "Pode levar até 2 minutos. Nada é enviado.");
    const resposta = await api.simularAgendamento(orgId, agendamento.id);
    marcar(setSimulando, agendamento.id, false);
    if (!resposta.ok) {
      const aviso = avisoEnsaio(resposta.error, "simulacao");
      toast.error(aviso.titulo, aviso.mensagem);
      return;
    }
    setSimulacao({ agendamento, data: resposta.data });
  }

  async function executar(agendamento: AgendamentoResponse) {
    if (offline || executando.has(agendamento.id)) return;
    marcar(setExecutando, agendamento.id, true);
    toast.info("Executando Rotina…", `${nomeAgente.get(agendamento.agentId) ?? agendamento.agentId} · pode levar alguns minutos`);
    const resposta = await api.executarAgendamento(orgId, agendamento);
    marcar(setExecutando, agendamento.id, false);
    if (!resposta.ok) {
      setResultado({ agendamento, ok: false, erro: resposta.error });
      void carregar();
      return;
    }
    substituir(resposta.data.agendamento);
    setResultado({ agendamento, ok: true, data: resposta.data });
    if (resposta.data.ok) toast.success("Rotina executada", `${formatarIntervaloMs(resposta.data.latencyMs)} · ${resposta.data.correlationId}`);
    else toast.error(situacaoExecucao(resposta.data).rotulo, resposta.data.erro ?? "Veja o resultado.");
  }

  const destinoDe = (agendamento: AgendamentoResponse) => resumoDestino(agendamento.payload, { grupos: gruposArea, pessoas });
  const emPrevia = previaId ? agendamentos?.find((item) => item.id === previaId) : undefined;
  const algumaLiberada = (agendamentos ?? []).some((item) => item.modoEnvio !== "bloqueada");

  const linha = (agendamento: AgendamentoResponse) => {
    const rodando = executando.has(agendamento.id);
    const trocando = alternando.has(agendamento.id);
    const descricao = descreverCron(agendamento.cronExpr);
    const estado = ESTADOS_ENVIO[agendamento.modoEnvio];
    const IconeEnvio = ICONES_ENVIO[agendamento.modoEnvio];
    const emSimulacao = simulando.has(agendamento.id);
    const ocorrencia = avisoOcorrencia(agendamento.ultimaOcorrencia);
    const detalhes = [
      agendamento.cronExpr,
      agendamento.timezone,
      agendamento.sopId ? `POP ${agendamento.sopId}` : null,
      ehRotinaCobranca(agendamento.payload) ? "Cobrança de Planos de Ação" : null,
      destinoDe(agendamento),
      agrupamento === "status" ? (nomeAgente.get(agendamento.agentId) ?? agendamento.agentId) : null,
    ].filter(Boolean);
    return (
      <div
        key={agendamento.id}
        className={`list-row is-static is-tall rotina-row${agendamento.ativo ? "" : " is-dim"}`}
        data-agendamento-id={agendamento.id}
      >
        <span className={`dot ${agendamento.ativo ? "is-green" : "is-gray"}`} aria-hidden="true" />
        <span className="row-stack">
          <span className="row-title">{descricao}</span>
          <span className="row-sub mono">{detalhes.join(" · ")}</span>
        </span>
        <span
          className="row-when"
          title={agendamento.ultimaExecucaoEm ? `Última execução: ${formatarDataHora(agendamento.ultimaExecucaoEm)}` : undefined}
        >
          {agendamento.ultimaExecucaoEm ? `Última: ${formatarDataHora(agendamento.ultimaExecucaoEm)}` : "Nunca executada"}
        </span>
        <button
          type="button"
          role="switch"
          className="toggle"
          aria-checked={agendamento.ativo}
          aria-label={agendamento.ativo ? "Pausar Rotina" : "Ativar Rotina"}
          title={offline ? MOTIVO_OFFLINE : agendamento.ativo ? "Pausar" : "Ativar"}
          disabled={offline || trocando}
          onClick={() => void alternarAtivo(agendamento)}
        />
        <span className="row-actions-fixed">
          <button
            type="button"
            className="icon-btn is-sm"
            title="Editar"
            aria-label={`Editar Rotina ${descricao}`}
            disabled={offline}
            onClick={() => setModal({ modo: "editar", agendamento })}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="icon-btn is-sm"
            title="Apagar"
            aria-label={`Apagar Rotina ${descricao}`}
            disabled={offline}
            onClick={() => setApagando(agendamento)}
          >
            <Trash2 size={13} />
          </button>
        </span>
        {ocorrencia ? (
          <span className="rotina-envio">
            <span className={`badge ${ocorrencia.tom}`}>{ocorrencia.rotulo}</span>
            <span className="rotina-efeito">
              {formatarDataHora(agendamento.ultimaOcorrencia!.em)}
              {ocorrencia.detalhe ? ` · ${ocorrencia.detalhe}` : null}
            </span>
          </span>
        ) : null}
        <span className="rotina-envio">
          <span className={`badge ${agendamento.ativo ? estado.tom : ""}`}>
            <IconeEnvio size={12} aria-hidden="true" /> {estado.rotulo}
          </span>
          <span className="rotina-efeito">{efeitoNoHorario(agendamento)}</span>
          {agendamento.modoEnvio !== "bloqueada" ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void bloquear(agendamento)}
              disabled={bloqueando.has(agendamento.id)}
              aria-label={`Bloquear envio da Rotina ${descricao}`}
            >
              {bloqueando.has(agendamento.id) ? <Loader2 size={12} className="spin" /> : <Lock size={12} />}
              Bloquear
            </button>
          ) : null}
          <button
            type="button"
            id={`previa-${agendamento.id}`}
            className="btn btn-sm"
            onClick={() => setPreviaId(agendamento.id)}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : "Ver as mensagens antes de liberar"}
            aria-label={`Ver prévia da Rotina ${descricao}`}
          >
            <Eye size={12} /> Ver prévia
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void simular(agendamento)}
            disabled={offline || emSimulacao}
            title={offline ? MOTIVO_OFFLINE : "Rodar sem enviar e ver só as contagens"}
            aria-label={`${emSimulacao ? "Simulando" : "Simular"} a Rotina ${descricao}`}
          >
            {emSimulacao ? <Loader2 size={12} className="spin" /> : <FlaskConical size={12} />}
            {emSimulacao ? "Simulando…" : "Simular"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setConfirmandoExecucao(agendamento)}
            disabled={offline || rodando}
            title={offline ? MOTIVO_OFFLINE : "Envia de verdade, agora"}
            aria-label={`${rodando ? "Executando" : "Executar agora"} a Rotina ${descricao}`}
          >
            {rodando ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
            {rodando ? "Executando…" : "Executar agora"}
          </button>
        </span>
      </div>
    );
  };

  return (
    <PageFrame
      crumbs={CRUMBS}
      actions={
        <>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void carregar()}
            disabled={carregando}
            title="Atualizar Rotinas"
            aria-label="Atualizar Rotinas"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
            aria-label="Nova rotina"
          >
            <Plus size={14} /> <span className="rotinas-nova-rotulo">Nova rotina</span>
          </button>
        </>
      }
      bar={
        <>
          <div className="pill-tabs" role="tablist" aria-label="Agrupar Rotinas">
            {(
              [
                { id: "agente", rotulo: "Por agente" },
                { id: "status", rotulo: "Por status" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={agrupamento === item.id}
                className={`pill-tab${agrupamento === item.id ? " is-active" : ""}`}
                onClick={() => setAgrupamento(item.id)}
              >
                {item.rotulo}
              </button>
            ))}
          </div>
          <span className="spacer" />
          <span className="text-sm text-2">
            {agendamentos === null ? "—" : `${totalAtivas} ativa${totalAtivas === 1 ? "" : "s"} de ${total}`} · fuso padrão{" "}
            <span className="mono">{FUSO_PADRAO}</span>
          </span>
        </>
      }
    >
      {erroLista ? (
        <div className="page-narrow">
          <div className="stack">
            <ErrorAlert erro={erroLista} titulo="Não foi possível carregar as Rotinas" />
            <div>
              <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
                <RefreshCw size={12} /> Tentar novamente
              </button>
            </div>
          </div>
        </div>
      ) : agendamentos === null ? (
        <div className="list" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton" style={{ height: i === 0 ? 34 : 30, margin: "8px 10px" }} />
          ))}
        </div>
      ) : agendamentos.length === 0 ? (
        <div className="empty">
          <CalendarClock size={20} />
          <span className="empty-title">Nenhuma Rotina agendada</span>
          <span>Agende um agente (e um POP) para rodar sozinho — ex.: briefing diário às 07:00.</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={13} /> Nova rotina
          </button>
        </div>
      ) : (
        <div className="list">
          {algumaLiberada ? (
            <div className="alert alert-info rotinas-aviso">
              <Info size={15} aria-hidden="true" />
              <div className="alert-body">{AVISO_TRAVA_GERAL}</div>
            </div>
          ) : null}
          {grupos.map((grupo) => {
            const recolhido = recolhidos.has(grupo.id);
            return (
              <section className="list-group" key={grupo.id} aria-label={grupo.titulo}>
                <div className="list-group-header">
                  <button
                    type="button"
                    className={`collapse-btn${recolhido ? " is-collapsed" : ""}`}
                    aria-label={recolhido ? "Expandir grupo" : "Recolher grupo"}
                    aria-expanded={!recolhido}
                    onClick={() => alternarGrupo(grupo.id)}
                  >
                    <ChevronDown size={14} />
                  </button>
                  <span className={`dot ${grupo.dot}`} aria-hidden="true" />
                  <span className="list-group-title truncate">{grupo.titulo}</span>
                  <span className="list-group-count">{grupo.itens.length}</span>
                  {grupo.sub && grupo.sub !== grupo.titulo ? (
                    <span className="id-mono" style={{ fontSize: 11.5 }}>
                      {grupo.sub}
                    </span>
                  ) : null}
                </div>
                {!recolhido ? grupo.itens.map(linha) : null}
              </section>
            );
          })}
        </div>
      )}

      <RotinaModal
        estado={modal}
        orgId={orgId}
        agentes={agentes}
        skills={skills}
        gruposArea={gruposArea}
        pessoas={pessoas}
        offline={offline}
        onClose={() => setModal(null)}
        onSalvo={(mensagem) => {
          setModal(null);
          toast.success(mensagem.titulo, mensagem.descricao);
          void carregar();
        }}
      />

      <ConfirmDialog
        open={apagando !== null}
        titulo={apagando ? `Apagar a Rotina “${descreverCron(apagando.cronExpr)}”?` : "Apagar Rotina"}
        descricao={
          apagando
            ? `${nomeAgente.get(apagando.agentId) ?? apagando.agentId} deixa de rodar automaticamente. O histórico de auditoria é mantido.`
            : undefined
        }
        rotuloConfirmar="Apagar rotina"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setApagando(null)}
        onConfirmar={() => api.apagarAgendamento(orgId, apagando!.id)}
        onConcluido={() => {
          const alvo = apagando;
          setApagando(null);
          if (alvo) setAgendamentos((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
          toast.success("Rotina apagada");
        }}
      />

      {emPrevia ? (
        <PreviaRotinaDialog
          key={emPrevia.id}
          orgId={orgId}
          rotina={emPrevia}
          agente={nomeAgente.get(emPrevia.agentId) ?? emPrevia.agentId}
          destino={destinoDe(emPrevia)}
          onClose={() => setPreviaId(null)}
          onRecarregar={carregar}
          onLiberada={aoLiberar}
        />
      ) : null}

      <ConfirmDialog
        open={confirmandoExecucao !== null}
        titulo="Executar e enviar agora?"
        descricao={
          confirmandoExecucao
            ? `${nomeAgente.get(confirmandoExecucao.agentId) ?? confirmandoExecucao.agentId} · ${descreverCron(confirmandoExecucao.cronExpr)}`
            : undefined
        }
        rotuloConfirmar="Executar e enviar"
        icone={<Send size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        bloqueado={offline || destinatarios === null}
        motivoBloqueio={offline ? MOTIVO_OFFLINE : "Conferindo quem pediu para parar."}
        onClose={() => setConfirmandoExecucao(null)}
        onConfirmar={async () => ({ ok: true, data: confirmandoExecucao, source: "live" })}
        onConcluido={(alvo) => {
          setConfirmandoExecucao(null);
          if (alvo) void executar(alvo);
        }}
      >
        <p>
          <strong>As mensagens saem de verdade pelo WhatsApp.</strong> Vale mesmo com a rotina pausada, com o envio bloqueado ou com
          a trava geral desligada.
        </p>
        {confirmandoExecucao ? (
          <dl className="kv">
            <dt>Quem recebe</dt>
            <dd>{quemRecebe(confirmandoExecucao, destinoDe(confirmandoExecucao))}</dd>
          </dl>
        ) : null}
        <AvisoDestinatarios consulta={destinatarios} />
        <p className="text-sm text-2">Para conferir sem enviar, use “Ver prévia” ou “Simular”.</p>
      </ConfirmDialog>

      <Modal
        open={simulacao !== null}
        title="Resultado da simulação"
        subtitle={
          simulacao
            ? `${nomeAgente.get(simulacao.agendamento.agentId) ?? simulacao.agendamento.agentId} · ${descreverCron(simulacao.agendamento.cronExpr)}`
            : undefined
        }
        size="sm"
        onClose={() => setSimulacao(null)}
        footer={
          <button type="button" className="btn" onClick={() => setSimulacao(null)} data-autofocus>
            Fechar
          </button>
        }
      >
        {simulacao ? (
          <div className="stack">
            {simulacao.data.ok ? null : (
              <Alerta erro titulo="A simulação terminou com erro" texto={simulacao.data.erro ?? "A rotina parou antes de terminar."} />
            )}
            <dl className="kv">
              <dt>Sairiam</dt>
              <dd>{contarMensagens(simulacao.data.mensagens)}</dd>
              <dt>Tamanho total</dt>
              <dd>{simulacao.data.caracteres.toLocaleString("pt-BR")} caracteres</dd>
            </dl>
            <p className="text-sm text-2">Nada foi enviado. Para ler as mensagens, use “Ver prévia”.</p>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={resultado !== null}
        title="Resultado da execução"
        subtitle={
          resultado
            ? `${nomeAgente.get(resultado.agendamento.agentId) ?? resultado.agendamento.agentId} · ${descreverCron(resultado.agendamento.cronExpr)}`
            : undefined
        }
        size="lg"
        onClose={() => setResultado(null)}
        footer={
          <button type="button" className="btn" onClick={() => setResultado(null)}>
            Fechar
          </button>
        }
      >
        {resultado ? (
          resultado.ok ? (
            <div className="stack">
              <dl className="kv">
                <dt>Status</dt>
                <dd>
                  <span className={`badge ${situacaoExecucao(resultado.data).tom}`}>{situacaoExecucao(resultado.data).rotulo}</span>
                </dd>
                {resultado.data.contagens ? (
                  <>
                    <dt>Mensagens</dt>
                    <dd>{resumoContagens(resultado.data.contagens)}</dd>
                  </>
                ) : null}
                <dt>Latência</dt>
                <dd className="mono">{formatarIntervaloMs(resultado.data.latencyMs)}</dd>
                <dt>Executada em</dt>
                <dd>{formatarDataHora(resultado.data.executadoEm)}</dd>
                <dt>correlationId</dt>
                <dd className="mono truncate" title={resultado.data.correlationId}>
                  {resultado.data.correlationId}
                </dd>
              </dl>
              {resultado.data.ok ? null : (
                <p className="text-sm text-2">Parte das mensagens pode ter saído. Confira a Auditoria antes de executar de novo.</p>
              )}
              {resultado.data.erro ? (
                <ErrorAlert
                  erro={{ status: null, code: "EXECUCAO_FALHOU", offline: false, mensagem: resultado.data.erro }}
                  titulo="O agente reportou um erro"
                />
              ) : null}
              {resultado.data.texto ? (
                <div className="field">
                  <span className="field-label">
                    <FileText size={12} /> Resposta do agente
                  </span>
                  <pre className="code-block exec-output">{trecho(resultado.data.texto)}</pre>
                </div>
              ) : (
                <p className="text-sm text-3">O agente não devolveu texto.</p>
              )}
            </div>
          ) : (
            <ErrorAlert
              erro={{ ...resultado.erro, mensagem: avisoExecucao(resultado.erro).mensagem }}
              titulo={avisoExecucao(resultado.erro).titulo}
            />
          )
        ) : null}
      </Modal>
    </PageFrame>
  );
}

function RotinaModal({
  estado,
  orgId,
  agentes,
  skills,
  gruposArea,
  pessoas,
  offline,
  onClose,
  onSalvo,
}: {
  estado: { modo: "criar" } | { modo: "editar"; agendamento: AgendamentoResponse } | null;
  orgId: string;
  agentes: EffectiveAgent[];
  skills: SkillCatalogEntry[];
  gruposArea: GrupoAreaResumo[];
  pessoas: PessoaDestino[];
  offline: boolean;
  onClose: () => void;
  onSalvo: (mensagem: { titulo: string; descricao?: string }) => void;
}) {
  const { activeOrg } = useOrg();
  const [form, setForm] = useState<FormRotina>(FORM_INICIAL);
  /** Destino antigo `{ sessionId, chatId }` da Rotina em edição (para desfazer a troca). */
  const [destinoAntigo, setDestinoAntigo] = useState<Extract<DestinoForm, { tipo: "legado" }> | null>(null);
  const [erroCampo, setErroCampo] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!estado) return;
    setErroCampo(null);
    setErroApi(null);
    const inicial = estado.modo === "editar" ? formDeAgendamento(estado.agendamento) : FORM_INICIAL;
    setForm(inicial);
    setDestinoAntigo(inicial.destino.tipo === "legado" ? inicial.destino : null);
  }, [estado]);

  function escolherDestino(tipo: (typeof TIPOS_DESTINO)[number]) {
    setErroCampo(null);
    setForm((atual) => {
      if (atual.destino.tipo === tipo) return atual;
      const destino: DestinoForm =
        tipo === "grupo"
          ? { tipo, grupoId: gruposArea.find((grupo) => grupo.ativo)?.id ?? "" }
          : tipo === "privado"
            ? { tipo, usuarioId: "" }
            : { tipo };
      return { ...atual, destino };
    });
  }

  const popsDoAgente = useMemo(
    () => skills.filter((skill) => skill.agentId === form.agentId && skill.status !== "inativo"),
    [skills, form.agentId],
  );
  const erroCron = validarCron(form.cronExpr);
  const fusoOk = fusoValido(form.timezone.trim());

  function atualizar<K extends keyof FormRotina>(campo: K, valor: FormRotina[K]) {
    setForm((atual) => ({ ...atual, [campo]: valor }));
    setErroCampo(null);
  }

  function escolherTipo(tipo: TipoRotina) {
    setErroCampo(null);
    setForm((atual) =>
      aplicarTipoRotina(atual, tipo, { orgTipo: activeOrg.tipo, agentesDisponiveis: agentes.map((agente) => agente.id) }),
    );
  }

  function escolherPreset(id: string) {
    const preset = PRESETS_ROTINA.find((item) => item.id === id);
    setForm((atual) => ({ ...atual, preset: id, cronExpr: preset ? preset.cron : atual.cronExpr }));
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estado || enviando || offline) return;
    if (!form.agentId) {
      setErroCampo("Escolha o agente que executa a Rotina.");
      return;
    }
    if (erroCron) {
      setErroCampo(erroCron);
      return;
    }
    if (!fusoOk) {
      setErroCampo("Fuso horário inválido. Use um identificador IANA, ex.: America/Sao_Paulo.");
      return;
    }
    const montado = montarCorpoRotina(form, estado.modo === "editar" ? estado.agendamento : null);
    if (!montado.ok) {
      setErroCampo(montado.erro);
      return;
    }
    const { corpo } = montado;
    setErroApi(null);
    setEnviando(true);
    const resposta =
      estado.modo === "editar"
        ? await api.atualizarAgendamento(orgId, estado.agendamento.id, corpo)
        : await api.criarAgendamento(orgId, corpo);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo({
      titulo: estado.modo === "editar" ? "Rotina atualizada" : "Rotina criada",
      descricao: descreverCron(corpo.cronExpr),
    });
  }

  const personalizado = form.preset === PRESET_PERSONALIZADO;

  return (
    <Modal
      open={estado !== null}
      title={estado?.modo === "editar" ? "Editar rotina" : "Nova rotina"}
      subtitle="O agente roda sozinho no horário definido, com as mesmas regras de governança do chat."
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-rotina"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {estado?.modo === "editar" ? "Salvar alterações" : "Criar rotina"}
          </button>
        </>
      }
    >
      <form id="form-rotina" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        {estado?.modo === "editar" && estado.agendamento.modoEnvio !== "bloqueada" ? (
          <div className="alert alert-warn">
            <Lock size={15} aria-hidden="true" />
            <div className="alert-body">Mudar agente, conteúdo, horário ou destino bloqueia o envio até alguém liberar de novo.</div>
          </div>
        ) : null}
        <div className="form-grid">
          <div className="field span-2">
            <span className="field-label">Tipo de rotina</span>
            <div className="preset-grid" role="radiogroup" aria-label="Tipo de rotina">
              {(
                [
                  { id: "agente", rotulo: "Agente executa (POP opcional)" },
                  { id: "cobranca", rotulo: "Cobrança de Planos de Ação" },
                ] as const
              ).map((opcao) => (
                <button
                  key={opcao.id}
                  type="button"
                  role="radio"
                  aria-checked={form.tipo === opcao.id}
                  className={`pill-tab${form.tipo === opcao.id ? " is-active" : ""}`}
                  onClick={() => escolherTipo(opcao.id)}
                  disabled={enviando}
                >
                  {opcao.rotulo}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="rotina-agente" className="field-label">
              Agente <span className="req">*</span>
            </label>
            <select
              id="rotina-agente"
              className="select"
              value={form.agentId}
              onChange={(event) => setForm((atual) => ({ ...atual, agentId: event.target.value, sopId: "" }))}
              disabled={enviando}
              data-autofocus
            >
              <option value="">Selecione um agente…</option>
              {TIERS.map((tier) => {
                const doTier = agentes.filter((agente) => agente.tier === tier && agente.status !== "inativo");
                if (doTier.length === 0) return null;
                return (
                  <optgroup key={tier} label={ROTULOS_TIER[tier]}>
                    {doTier.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </div>
          {form.tipo === "agente" ? (
            <div className="field">
              <label htmlFor="rotina-pop" className="field-label">
                POP
              </label>
              <select
                id="rotina-pop"
                className="select"
                value={form.sopId}
                onChange={(event) => atualizar("sopId", event.target.value)}
                disabled={enviando || !form.agentId}
              >
                <option value="">{form.agentId ? "Nenhum — instruções gerais do agente" : "Escolha o agente primeiro"}</option>
                {popsDoAgente.map((skill) => (
                  <option key={skill.name} value={skill.name}>
                    {skill.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="field">
              <span className="field-label">POP</span>
              <p className="field-hint">Não se aplica: a cobrança é uma regra fixa, sem LLM. O agente escolhido assina os envios no audit log.</p>
            </div>
          )}

          <div className="field span-2">
            <span className="field-label">Quando</span>
            <div className="preset-grid" role="radiogroup" aria-label="Agenda da Rotina">
              {[...PRESETS_ROTINA, { id: PRESET_PERSONALIZADO, rotulo: "Personalizado (cron)", cron: "" }].map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={form.preset === preset.id}
                  className={`pill-tab${form.preset === preset.id ? " is-active" : ""}`}
                  onClick={() => escolherPreset(preset.id)}
                  disabled={enviando}
                >
                  {preset.rotulo}
                </button>
              ))}
            </div>
          </div>

          {personalizado ? (
            <div className="field span-2">
              <label htmlFor="rotina-cron" className="field-label">
                Expressão cron <span className="req">*</span>
              </label>
              <input
                id="rotina-cron"
                className={`input input-mono${erroCron ? " is-invalid" : ""}`}
                value={form.cronExpr}
                onChange={(event) => atualizar("cronExpr", event.target.value)}
                placeholder="0 7 * * 1-5"
                spellCheck={false}
                autoComplete="off"
                disabled={enviando}
              />
              <p className={erroCron ? "field-error" : "field-hint"}>
                {erroCron ?? "5 campos: minuto hora dia-do-mês mês dia-da-semana (0 = domingo)."}
              </p>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="rotina-fuso" className="field-label">
              Fuso horário
            </label>
            <input
              id="rotina-fuso"
              className={`input input-mono${fusoOk ? "" : " is-invalid"}`}
              list="rotina-fusos"
              value={form.timezone}
              onChange={(event) => atualizar("timezone", event.target.value)}
              spellCheck={false}
              autoComplete="off"
              disabled={enviando}
            />
            <datalist id="rotina-fusos">
              {FUSOS_COMUNS.map((fuso) => (
                <option key={fuso} value={fuso} />
              ))}
            </datalist>
          </div>
          <div className="field">
            <span className="field-label">Status</span>
            <span className="row" style={{ gap: 8, minHeight: 32 }}>
              <button
                type="button"
                role="switch"
                className="toggle"
                aria-checked={form.ativo}
                aria-label="Rotina ativa"
                onClick={() => atualizar("ativo", !form.ativo)}
                disabled={enviando}
              />
              <span className="text-sm text-2">{form.ativo ? "Ativa" : "Pausada"}</span>
            </span>
          </div>

          <div className="field span-2">
            <div className="cron-preview" aria-live="polite">
              <Clock size={13} />
              <span>
                <strong>{erroCron ? "Agenda inválida" : descreverCron(form.cronExpr)}</strong>
                <span className="text-3">
                  {" "}
                  · <span className="mono">{normalizarCron(form.cronExpr) || "—"}</span> · {form.timezone || "—"}
                </span>
              </span>
            </div>
          </div>

          {form.tipo === "cobranca" ? (
            <div className="field span-2">
              <div className="alert alert-info">
                <Info size={15} />
                <div className="alert-body">
                  <div className="alert-title">Cobrança Ativa dos Planos de Ação</div>
                  <div>
                    A cada execução, cada ação que vence hoje ou está atrasada é enviada pelo WhatsApp ao responsável (no máximo
                    uma vez por dia). A partir da 3ª cobrança sem conclusão, o superior no organograma da Ficha também recebe;
                    quem não conversa com a IA é cobrado pelo superior. Requer sessão de WhatsApp ativa e telefone do responsável.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="field span-2">
              <span className="field-label">Destino da mensagem</span>
              <div className="preset-grid" role="radiogroup" aria-label="Destino da mensagem">
                {TIPOS_DESTINO.map((tipo) => (
                  <button
                    key={tipo}
                    type="button"
                    role="radio"
                    aria-checked={form.destino.tipo === tipo}
                    className={`pill-tab${form.destino.tipo === tipo ? " is-active" : ""}`}
                    onClick={() => escolherDestino(tipo)}
                    disabled={enviando}
                  >
                    {DESTINO_ROTINA_LABELS[tipo]}
                  </button>
                ))}
              </div>
              {form.destino.tipo === "legado" ? (
                <div className="alert alert-warn" style={{ marginTop: 8 }}>
                  <Info size={15} />
                  <div className="alert-body">
                    <div className="alert-title">
                      Destino antigo: sessão <span className="mono">{form.destino.sessionId}</span>, conversa{" "}
                      <span className="mono">{form.destino.chatId}</span>
                    </div>
                    <div>Continua valendo até você escolher um dos destinos acima (o padrão agora é o Número da Máxima).</div>
                  </div>
                </div>
              ) : null}
              {form.destino.tipo === "grupo_da_area" ? (
                <p className="field-hint">
                  Vai para o Grupo de Área que atende a área do agente. Sem grupo para a área, a execução falha e diz o motivo.
                  {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                </p>
              ) : null}
              {form.destino.tipo === "grupo" ? (
                <>
                  <select
                    id="rotina-destino-grupo"
                    className="select"
                    aria-label="Grupo que recebe a mensagem"
                    value={form.destino.grupoId}
                    onChange={(event) => atualizar("destino", { tipo: "grupo", grupoId: event.target.value })}
                    disabled={enviando}
                    style={{ marginTop: 8 }}
                  >
                    <option value="">{gruposArea.length === 0 ? "Nenhum Grupo de Área configurado" : "Escolha o grupo…"}</option>
                    {gruposArea.map((grupo) => (
                      <option key={grupo.id} value={grupo.id} disabled={!grupo.ativo}>
                        {grupo.nome}
                        {grupo.unidadeNome ? ` · ${grupo.unidadeNome}` : ""}
                        {grupo.ativo ? "" : " · Max pausado"}
                      </option>
                    ))}
                  </select>
                  <p className="field-hint">
                    Só Grupos de Área configurados e com o Max ativo recebem a mensagem.
                    {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                  </p>
                </>
              ) : null}
              {form.destino.tipo === "privado" ? (
                <>
                  <select
                    id="rotina-destino-pessoa"
                    className="select"
                    aria-label="Pessoa que recebe a mensagem"
                    value={form.destino.usuarioId}
                    onChange={(event) => atualizar("destino", { tipo: "privado", usuarioId: event.target.value })}
                    disabled={enviando}
                    style={{ marginTop: 8 }}
                  >
                    <option value="">{pessoas.length === 0 ? "Ninguém com WhatsApp cadastrado" : "Escolha a pessoa…"}</option>
                    {pessoas.map((pessoa) => (
                      <option key={pessoa.id} value={pessoa.id}>
                        {pessoa.nome} · {pessoa.telefone}
                      </option>
                    ))}
                  </select>
                  <p className="field-hint">
                    O Número da Máxima manda a mensagem no privado da pessoa (cadastro ativo com WhatsApp).
                    {destinoAntigo ? <BotaoDestinoAntigo onClick={() => atualizar("destino", destinoAntigo)} /> : null}
                  </p>
                </>
              ) : null}
            </div>
          )}

          {form.tipo === "agente" ? (
            <div className="field span-2">
              <label htmlFor="rotina-payload" className="field-label">
                Payload (JSON, opcional)
              </label>
              <textarea
                id="rotina-payload"
                className="textarea input-mono"
                rows={3}
                value={form.payload}
                onChange={(event) => atualizar("payload", event.target.value)}
                placeholder={'{ "foco": "estoque de núcleo" }'}
                spellCheck={false}
                disabled={enviando}
              />
              <p className="field-hint">Contexto extra entregue ao agente a cada execução. O destino fica no campo acima.</p>
            </div>
          ) : null}
        </div>
        {erroCampo ? <p className="field-error">{erroCampo}</p> : null}
      </form>
    </Modal>
  );
}

function BotaoDestinoAntigo({ onClick }: { onClick: () => void }) {
  return (
    <>
      {" "}
      <button type="button" className="link-btn" onClick={onClick}>
        Voltar ao destino antigo
      </button>
    </>
  );
}
