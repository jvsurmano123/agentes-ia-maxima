"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileAudio2,
  FileImage,
  FileText,
  FlaskConical,
  Loader2,
  MessageCircle,
  MessagesSquare,
  PanelRight,
  PauseCircle,
  PlayCircle,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  StickyNote,
  UserRound,
  Users,
  XCircle,
} from "lucide-react";
import type {
  EffectiveAgent,
  GrupoAreaResumo,
  PlaygroundChannel,
  PlaygroundTurnoSalvo,
  WhatsappConversaDetalhe,
  WhatsappConversaResumo,
  WhatsappConversasMetricas,
  WhatsappMensagemSalva,
} from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { PassosExecucao } from "@/components/studio/PassosExecucao";
import { RespostaMarkdown } from "@/components/studio/RespostaMarkdown";
import { ChipStatus, XRayPanel } from "@/components/studio/XRayPanel";
import { api } from "@/lib/api";
import {
  linkTelaVermelha,
  reconstruirExecucao,
  rotuloQuando,
  ROTULOS_STATUS_SIMULACAO,
  type ExecucaoAoVivo,
  type StatusSimulacao,
} from "@/lib/playground";
import { rotuloModelo } from "@/lib/studio";
import type { ApiErrorInfo, WahaSession } from "@/lib/types";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import { linkDetalheGrupo, rotulosAreas } from "@/lib/whatsapp-grupos";

/** Mensagem do grupo que não chamou o Max: só fica guardada como contexto. */
const STATUS_SEM_ACIONAMENTO = "sem_acionamento";

const TZ = "America/Sao_Paulo";

const METRICAS_VAZIAS: WhatsappConversasMetricas = {
  totalConversas: 0,
  totalMensagens: 0,
  totalTurnosAgente: 0,
  totalErros: 0,
  totalGuardrails: 0,
  totalPausadas: 0,
  latenciaMediaMs: null,
  taxaEntregaPct: null,
};

const ROTULOS_DIRECAO: Record<WhatsappMensagemSalva["direcao"], string> = {
  inbound: "Recebida (WhatsApp)",
  outbound_agente: "Agente IA",
  outbound_operador: "Operador (Manual)",
  outbound_rotina: "Rotina Agendada",
};

const ROTULOS_ENTREGA: Record<NonNullable<WhatsappMensagemSalva["statusEntrega"]>, string> = {
  recebida: "Recebida",
  enviada: "Entregue",
  falha: "Falha entrega",
  nao_enviada: "Não enviada",
};

const ROTULOS_RISK: Record<WhatsappConversaResumo["riskProfile"], string> = {
  internal: "Interna",
  farm: "Fazenda",
  commercial: "Comercial",
};

const STATUS_FILTRO_OPCOES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "", label: "Todos status" },
  { value: "respondido", label: "Respondido" },
  { value: "desambiguacao", label: "Desambiguação" },
  { value: "aguardando_aprovacao", label: "Pedido de liberação" },
  { value: "bloqueado", label: "Bloqueado" },
  { value: "negado", label: "Negado" },
  { value: "nao_autorizado", label: "Não autorizado" },
  { value: "erro", label: "Erro" },
];

function ehStatusSimulacao(valor: string | null): valor is StatusSimulacao {
  return valor !== null && valor in ROTULOS_STATUS_SIMULACAO;
}

function classeDotConversa(c: WhatsappConversaResumo): string {
  if (c.agentePausado) return "is-amber";
  if (c.ultimoStatus === "erro" || c.totalErros > 0) return "is-red";
  if (
    c.ultimoStatus === "bloqueado" ||
    c.ultimoStatus === "negado" ||
    c.ultimoStatus === "nao_autorizado" ||
    c.ultimoStatus === "aguardando_aprovacao"
  ) {
    return "is-amber";
  }
  if (c.ultimoStatus === "respondido") return "is-green";
  return "is-gray";
}

function horaMensagem(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: TZ }).format(d);
}

function dataCompleta(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: TZ,
  }).format(d);
}

function chaveDia(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: TZ }).format(d);
}

function rotuloDia(iso: string): string {
  const hoje = chaveDia(new Date().toISOString());
  const ontem = chaveDia(new Date(Date.now() - 86_400_000).toISOString());
  const dia = chaveDia(iso);
  if (dia === hoje) return "Hoje";
  if (dia === ontem) return "Ontem";
  const d = new Date(iso);
  return new Intl.DateTimeFormat("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: TZ,
  }).format(d);
}

function execucaoDaMensagem(msg: WhatsappMensagemSalva, canal: PlaygroundChannel): ExecucaoAoVivo | null {
  if (msg.direcao !== "outbound_agente") return null;
  if (!msg.raioX && msg.eventos.length === 0) return null;
  const turnoAdaptado: PlaygroundTurnoSalvo = {
    id: msg.id,
    ordem: msg.ordem,
    personaNome: msg.remetenteNome ?? "WhatsApp",
    canal,
    alvo: msg.raioX?.targetAgentId ?? msg.agenteId ?? "orquestrador",
    texto: msg.texto,
    enviadoEm: msg.enviadoEm,
    estado: msg.statusExecucao === "erro" && !msg.raioX ? "erro" : "ok",
    resposta: msg.raioX,
    erro: null,
    eventos: msg.eventos,
    duracaoMs: msg.latenciaMs,
  };
  return reconstruirExecucao(turnoAdaptado);
}

function IconeMidia({ kind }: { kind: "audio" | "image" | "document" }) {
  if (kind === "audio") return <FileAudio2 size={14} />;
  if (kind === "image") return <FileImage size={14} />;
  return <FileText size={14} />;
}

export function ConversasWhatsappView() {
  const { activeOrg, organizacoes, setActiveOrgId } = useOrg();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();

  // Filtros
  const [buscaInput, setBuscaInput] = useState("");
  const [busca, setBusca] = useState("");
  const [canalFiltro, setCanalFiltro] = useState<"" | PlaygroundChannel>("");
  const [sessaoFiltro, setSessaoFiltro] = useState("");
  const [statusFiltro, setStatusFiltro] = useState("");
  const [agenteFiltro, setAgenteFiltro] = useState("");
  const [somenteAlertas, setSomenteAlertas] = useState(false);
  const [somentePausadas, setSomentePausadas] = useState(false);

  // Dados auxiliares (sessões + catálogo de agentes para nomes bonitos no Raio-X e filtros)
  const [sessoes, setSessoes] = useState<WahaSession[]>([]);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  // Grupos de Área da Organização (Áreas e link do detalhe no cabeçalho de conversas de grupo)
  const [gruposArea, setGruposArea] = useState<GrupoAreaResumo[] | null>(null);

  // Lista & KPIs
  const [conversas, setConversas] = useState<WhatsappConversaResumo[]>([]);
  const [totalConversasFiltradas, setTotalConversasFiltradas] = useState(0);
  const [metricas, setMetricas] = useState<WhatsappConversasMetricas>(METRICAS_VAZIAS);
  const [carregandoLista, setCarregandoLista] = useState(true);
  const [erroLista, setErroLista] = useState<ApiErrorInfo | null>(null);

  // Conversa selecionada & detalhe
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<WhatsappConversaDetalhe | null>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [erroDetalhe, setErroDetalhe] = useState<ApiErrorInfo | null>(null);

  // Mensagem selecionada para o Raio-X
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [inspectorAberto, setInspectorAberto] = useState(true);
  const [aoVivoAtivo, setAoVivoAtivo] = useState(true);

  // Controles da conversa: pausa, observações, resposta manual
  const [salvandoPausa, setSalvandoPausa] = useState(false);
  const [notasAbertas, setNotasAbertas] = useState(false);
  const [notasTexto, setNotasTexto] = useState("");
  const [salvandoNotas, setSalvandoNotas] = useState(false);
  const [respostaTexto, setRespostaTexto] = useState("");
  const [enviandoResposta, setEnviandoResposta] = useState(false);
  const [copiadoChave, setCopiadoChave] = useState<string | null>(null);

  const streamRef = useRef<HTMLDivElement>(null);
  const ultimoTotalMensagensRef = useRef<number>(0);
  // Conversa pedida pela URL (`?conversa=`): fica selecionada mesmo fora da página atual da lista.
  const conversaPedidaRef = useRef<string | null>(null);

  // Debounce da busca textual
  useEffect(() => {
    const id = window.setTimeout(() => setBusca(buscaInput.trim()), 260);
    return () => window.clearTimeout(id);
  }, [buscaInput]);

  // Reset ao trocar de organização
  useEffect(() => {
    setSelectedId(null);
    setDetalhe(null);
    setSelectedMsgId(null);
    setNotasAbertas(false);
    setSessaoFiltro("");
    setAgenteFiltro("");
  }, [activeOrg.id]);

  // `?org=&conversa=` (link "Abrir em Conversas" do detalhe do grupo): ativa a Organização e abre a conversa.
  useEffect(() => {
    const conversa = params.get("conversa");
    const org = params.get("org");
    if (!conversa && !org) return;
    if (org && org !== activeOrg.id && organizacoes.some((item) => item.id === org)) {
      // Trocar a Organização remonta a página com os mesmos parâmetros; a próxima montagem abre a conversa.
      setActiveOrgId(org);
      return;
    }
    if (conversa) {
      conversaPedidaRef.current = conversa;
      setSelectedId(conversa);
    }
    router.replace("/conversas", { scroll: false });
  }, [params, activeOrg.id, organizacoes, setActiveOrgId, router]);

  // Carrega sessões + agentes para filtros e nomes legíveis
  useEffect(() => {
    let cancelado = false;
    void (async () => {
      const [resSessoes, resAgentes, resGrupos] = await Promise.all([
        api.listSessoesWaha(activeOrg.id),
        api.listAgentes(activeOrg.id),
        api.listGruposArea(activeOrg.id),
      ]);
      if (cancelado) return;
      setSessoes(resSessoes.data);
      setAgentes(resAgentes.data.agentes);
      setGruposArea(resGrupos.ok ? resGrupos.data : []);
    })();
    return () => {
      cancelado = true;
    };
  }, [activeOrg.id]);

  const mapaAgentes = useMemo(() => new Map(agentes.map((a) => [a.id, a.nome])), [agentes]);
  const nomeAgente = useCallback((id: string) => mapaAgentes.get(id) ?? null, [mapaAgentes]);
  const mapaOrgs = useMemo(() => new Map(organizacoes.map((o) => [o.id, o.nome])), [organizacoes]);
  const nomeOrganizacao = useCallback((id: string) => mapaOrgs.get(id) ?? null, [mapaOrgs]);

  const carregarLista = useCallback(
    async (silencioso = false) => {
      if (!silencioso) setCarregandoLista(true);
      const res = await api.listWhatsappConversas(activeOrg.id, {
        ...(busca ? { q: busca } : {}),
        ...(canalFiltro ? { canal: canalFiltro } : {}),
        ...(sessaoFiltro ? { sessionName: sessaoFiltro } : {}),
        ...(statusFiltro ? { status: statusFiltro } : {}),
        ...(agenteFiltro ? { agenteId: agenteFiltro } : {}),
        ...(somenteAlertas ? { somenteComAlerta: true } : {}),
        ...(somentePausadas ? { somentePausadas: true } : {}),
        limit: 100,
      });
      if (res.ok) {
        setConversas(res.data.conversas);
        setTotalConversasFiltradas(res.data.total);
        setMetricas(res.data.metricas);
        setErroLista(null);
        setSelectedId((atual) => {
          if (atual && (res.data.conversas.some((c) => c.id === atual) || atual === conversaPedidaRef.current)) return atual;
          return res.data.conversas[0]?.id ?? null;
        });
      } else if (!silencioso) {
        setErroLista(res.error);
      }
      if (!silencioso) setCarregandoLista(false);
    },
    [activeOrg.id, busca, canalFiltro, sessaoFiltro, statusFiltro, agenteFiltro, somenteAlertas, somentePausadas],
  );

  const carregarDetalhe = useCallback(
    async (conversaId: string, silencioso = false) => {
      if (!silencioso) setCarregandoDetalhe(true);
      const res = await api.getWhatsappConversa(activeOrg.id, conversaId);
      if (res.ok) {
        setDetalhe(res.data);
        setErroDetalhe(null);
        if (!silencioso) {
          setNotasTexto(res.data.observacoesOperador ?? "");
          // Seleciona automaticamente a última mensagem do agente para o Raio-X
          const ultimaAgente = [...res.data.mensagens].reverse().find((m) => m.direcao === "outbound_agente");
          setSelectedMsgId(ultimaAgente?.id ?? res.data.mensagens[res.data.mensagens.length - 1]?.id ?? null);
          ultimoTotalMensagensRef.current = res.data.mensagens.length;
        } else if (res.data.mensagens.length > ultimoTotalMensagensRef.current) {
          ultimoTotalMensagensRef.current = res.data.mensagens.length;
          const ultimaAgente = [...res.data.mensagens].reverse().find((m) => m.direcao === "outbound_agente");
          if (ultimaAgente) setSelectedMsgId(ultimaAgente.id);
        }
      } else if (!silencioso) {
        setErroDetalhe(res.error);
      }
      if (!silencioso) setCarregandoDetalhe(false);
    },
    [activeOrg.id],
  );

  useEffect(() => {
    void carregarLista(false);
  }, [carregarLista]);

  useEffect(() => {
    if (!selectedId) {
      setDetalhe(null);
      setSelectedMsgId(null);
      return;
    }
    void carregarDetalhe(selectedId, false);
  }, [selectedId, carregarDetalhe]);

  // Auto-scroll suave quando abre nova conversa ou chega nova mensagem
  useEffect(() => {
    if (!detalhe || !streamRef.current) return;
    streamRef.current.scrollTop = streamRef.current.scrollHeight;
  }, [detalhe?.id, detalhe?.mensagens.length]);

  // Polling ao vivo (5s) enquanto a aba está visível
  const atualizarTudoSilencioso = useCallback(async () => {
    await carregarLista(true);
    if (selectedId) await carregarDetalhe(selectedId, true);
  }, [carregarLista, carregarDetalhe, selectedId]);

  useAtualizacaoPeriodica(atualizarTudoSilencioso, 5_000, aoVivoAtivo);

  const mensagemSelecionada = useMemo(() => {
    if (!detalhe) return null;
    return detalhe.mensagens.find((m) => m.id === selectedMsgId) ?? null;
  }, [detalhe, selectedMsgId]);

  const execucaoSelecionada = useMemo(() => {
    if (!detalhe || !mensagemSelecionada) return null;
    return execucaoDaMensagem(mensagemSelecionada, detalhe.canal);
  }, [detalhe, mensagemSelecionada]);

  const ultimaInbound = useMemo(() => {
    if (!detalhe) return null;
    return [...detalhe.mensagens].reverse().find((m) => m.direcao === "inbound") ?? null;
  }, [detalhe]);

  const grupoDaConversa = useMemo(() => {
    if (!detalhe || detalhe.canal !== "whatsapp_group" || !gruposArea) return null;
    return (
      gruposArea.find((grupo) => (detalhe.grupoId && grupo.id === detalhe.grupoId) || grupo.wahaGroupId === detalhe.chatId) ??
      null
    );
  }, [detalhe, gruposArea]);

  const playgroundHref = useMemo(() => {
    if (!detalhe) return "/playground";
    const params = new URLSearchParams();
    params.set("canal", detalhe.canal);
    if (detalhe.contatoTelefone) params.set("telefone", detalhe.contatoTelefone);
    const textoExemplo = ultimaInbound?.textoTranscrito || ultimaInbound?.texto || "";
    if (textoExemplo) params.set("texto", textoExemplo.slice(0, 600));
    return `/playground?${params.toString()}`;
  }, [detalhe, ultimaInbound]);

  const copiarTexto = async (chave: string, valor: string) => {
    try {
      await navigator.clipboard.writeText(valor);
      setCopiadoChave(chave);
      window.setTimeout(() => setCopiadoChave((atual) => (atual === chave ? null : atual)), 1500);
    } catch {
      toast.error("Não foi possível copiar para a área de transferência.");
    }
  };

  const alternarPausa = async () => {
    if (!detalhe || salvandoPausa) return;
    setSalvandoPausa(true);
    const proximo = !detalhe.agentePausado;
    const res = await api.atualizarWhatsappConversa(activeOrg.id, detalhe.id, { agentePausado: proximo });
    setSalvandoPausa(false);
    if (res.ok) {
      setDetalhe((atual) => (atual ? { ...atual, agentePausado: res.data.agentePausado } : null));
      setConversas((lista) => lista.map((c) => (c.id === res.data.id ? { ...c, agentePausado: res.data.agentePausado } : c)));
      toast.success(
        proximo
          ? "Agente pausado nesta conversa (Human Takeover ativo)."
          : "Agente retomado nesta conversa.",
      );
      void carregarLista(true);
    } else {
      toast.error("Não foi possível atualizar a conversa", res.error.mensagem);
    }
  };

  const salvarObservacoes = async () => {
    if (!detalhe || salvandoNotas) return;
    setSalvandoNotas(true);
    const res = await api.atualizarWhatsappConversa(activeOrg.id, detalhe.id, {
      observacoesOperador: notasTexto.trim() || null,
    });
    setSalvandoNotas(false);
    if (res.ok) {
      setDetalhe((atual) => (atual ? { ...atual, observacoesOperador: res.data.observacoesOperador } : null));
      setConversas((lista) =>
        lista.map((c) => (c.id === res.data.id ? { ...c, observacoesOperador: res.data.observacoesOperador } : c)),
      );
      setNotasAbertas(false);
      toast.success("Observações salvas.");
    } else {
      toast.error("Não foi possível salvar observações", res.error.mensagem);
    }
  };

  const enviarRespostaManual = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!detalhe || enviandoResposta) return;
    const textoLimpo = respostaTexto.trim();
    if (!textoLimpo) return;
    setEnviandoResposta(true);
    const res = await api.responderWhatsappConversa(activeOrg.id, detalhe.id, { texto: textoLimpo });
    setEnviandoResposta(false);
    if (res.ok) {
      setRespostaTexto("");
      setDetalhe((atual) =>
        atual ? { ...res.data.conversa, mensagens: [...atual.mensagens, res.data.mensagem] } : null,
      );
      setSelectedMsgId(res.data.mensagem.id);
      toast.success("Mensagem enviada pelo WhatsApp.");
      void carregarLista(true);
    } else {
      toast.error("Falha ao enviar mensagem manual", res.error.mensagem);
      void carregarDetalhe(detalhe.id, true);
    }
  };

  const aoTeclarComposer = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void enviarRespostaManual();
    }
  };

  const totalAlertasOrg = metricas.totalErros + metricas.totalGuardrails;

  return (
    <div className="wa-page">
      <Topbar
        crumbs={[
          { label: "Operação" },
          {
            label: (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>Conversas WhatsApp</span>
                <span className="wa-pill">{totalConversasFiltradas}</span>
              </span>
            ),
          },
        ]}
        actions={
          <>
            <button
              type="button"
              className={`btn btn-sm${aoVivoAtivo ? " is-primary" : ""}`}
              onClick={() => setAoVivoAtivo((v) => !v)}
              title="Atualizar conversas automaticamente a cada 5 segundos"
            >
              <Radio size={13} className={aoVivoAtivo ? "spin" : ""} />
              {aoVivoAtivo ? "Ao vivo · 5s" : "Ao vivo pausado"}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                void carregarLista(false);
                if (selectedId) void carregarDetalhe(selectedId, false);
              }}
              title="Atualizar agora"
            >
              <RefreshCw size={13} /> Atualizar
            </button>
          </>
        }
      />

      {/* KPI Strip */}
      <div className="wa-kpis" aria-label="Métricas das conversas WhatsApp">
        <div className="wa-kpi">
          <span className="wa-kpi-label">Conversas</span>
          <span className="wa-kpi-val">{metricas.totalConversas.toLocaleString("pt-BR")}</span>
        </div>
        <div className="wa-kpi">
          <span className="wa-kpi-label">Mensagens</span>
          <span className="wa-kpi-val">{metricas.totalMensagens.toLocaleString("pt-BR")}</span>
        </div>
        <div className="wa-kpi">
          <span className="wa-kpi-label">Turnos IA</span>
          <span className="wa-kpi-val">{metricas.totalTurnosAgente.toLocaleString("pt-BR")}</span>
        </div>
        <div className={`wa-kpi${metricas.taxaEntregaPct !== null && metricas.taxaEntregaPct >= 95 ? " is-green" : ""}`}>
          <span className="wa-kpi-label">Entrega</span>
          <span className="wa-kpi-val">
            {metricas.taxaEntregaPct === null ? "—" : `${metricas.taxaEntregaPct.toLocaleString("pt-BR")}%`}
          </span>
        </div>
        <div className="wa-kpi">
          <span className="wa-kpi-label">Latência média</span>
          <span className="wa-kpi-val">
            {metricas.latenciaMediaMs === null ? "—" : `${metricas.latenciaMediaMs.toLocaleString("pt-BR")} ms`}
          </span>
        </div>
        <div className={`wa-kpi${totalAlertasOrg > 0 ? " is-danger" : ""}`}>
          <span className="wa-kpi-label">Alertas / Guardrails</span>
          <span className="wa-kpi-val">{totalAlertasOrg.toLocaleString("pt-BR")}</span>
        </div>
        <div className={`wa-kpi${metricas.totalPausadas > 0 ? " is-alert" : ""}`}>
          <span className="wa-kpi-label">Pausadas</span>
          <span className="wa-kpi-val">{metricas.totalPausadas.toLocaleString("pt-BR")}</span>
        </div>
      </div>

      {/* Barra de filtros */}
      <div className="wa-filters">
        <div className="wa-search">
          <Search size={13} />
          <input
            type="search"
            value={buscaInput}
            onChange={(e) => setBuscaInput(e.target.value)}
            placeholder="Buscar contato, telefone, grupo ou mensagem…"
            aria-label="Buscar conversas WhatsApp"
          />
        </div>

        <div className="pg-control" role="group" aria-label="Filtrar por canal">
          <div className="pg-seg">
            {(
              [
                { value: "", label: "Todos" },
                { value: "whatsapp_dm", label: "DM 1:1" },
                { value: "whatsapp_group", label: "Grupos" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value || "all"}
                type="button"
                className={`pg-seg-btn${canalFiltro === opt.value ? " is-active" : ""}`}
                onClick={() => setCanalFiltro(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="pg-control">
          <span className="pg-control-label">Sessão</span>
          <select
            className="prop-select"
            value={sessaoFiltro}
            onChange={(e) => setSessaoFiltro(e.target.value)}
            aria-label="Filtrar por sessão WhatsApp"
          >
            <option value="">Todas</option>
            {sessoes.map((s) => (
              <option key={s.id} value={s.sessionName}>
                {s.sessionName}
              </option>
            ))}
          </select>
        </div>

        <div className="pg-control">
          <span className="pg-control-label">Status</span>
          <select
            className="prop-select"
            value={statusFiltro}
            onChange={(e) => setStatusFiltro(e.target.value)}
            aria-label="Filtrar por status"
          >
            {STATUS_FILTRO_OPCOES.map((opt) => (
              <option key={opt.value || "all"} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="pg-control">
          <span className="pg-control-label">Agente</span>
          <select
            className="prop-select"
            value={agenteFiltro}
            onChange={(e) => setAgenteFiltro(e.target.value)}
            aria-label="Filtrar por agente"
          >
            <option value="">Todos</option>
            {agentes.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nome}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          className={`wa-filter-toggle is-alert${somenteAlertas ? " is-active" : ""}`}
          onClick={() => setSomenteAlertas((v) => !v)}
        >
          <ShieldAlert size={13} /> Só alertas
        </button>

        <button
          type="button"
          className={`wa-filter-toggle${somentePausadas ? " is-active" : ""}`}
          onClick={() => setSomentePausadas((v) => !v)}
        >
          <PauseCircle size={13} /> Pausadas
        </button>
      </div>

      {/* Workbench 3 colunas */}
      <div className="wa-workbench">
        {/* Coluna 1: Lista de conversas */}
        <aside className="wa-list-col" aria-label="Lista de conversas WhatsApp">
          {erroLista ? (
            <div style={{ padding: 10 }}>
              <ErrorAlert erro={erroLista} titulo="Não foi possível carregar o histórico" />
            </div>
          ) : null}

          <div className="wa-list-scroll">
            {carregandoLista && conversas.length === 0 ? (
              <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="skeleton" style={{ height: 54 }} />
                <div className="skeleton" style={{ height: 54 }} />
                <div className="skeleton" style={{ height: 54 }} />
              </div>
            ) : conversas.length === 0 ? (
              <div className="empty" style={{ padding: "32px 16px" }}>
                <MessagesSquare size={20} />
                <span className="empty-title">Nenhuma conversa encontrada</span>
                <span>
                  Assim que números ou grupos enviarem mensagens reais pelo WhatsApp, o histórico completo aparecerá aqui.
                </span>
                <Link href="/whatsapp" className="btn btn-sm" style={{ marginTop: 8 }}>
                  <MessageCircle size={13} /> Configurar o WhatsApp
                </Link>
              </div>
            ) : (
              conversas.map((c) => {
                const selecionada = c.id === selectedId;
                const alertas = c.totalErros + c.totalGuardrails;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`wa-thread-item${selecionada ? " is-selected" : ""}`}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <div className="wa-thread-top">
                      <span className={`dot ${classeDotConversa(c)}`} aria-hidden="true" />
                      {c.canal === "whatsapp_group" ? (
                        <Users size={13} className="text-3" style={{ flex: "0 0 auto" }} />
                      ) : (
                        <UserRound size={13} className="text-3" style={{ flex: "0 0 auto" }} />
                      )}
                      <span className="wa-thread-title truncate">{c.titulo}</span>
                      <span className="wa-thread-time">{rotuloQuando(c.atualizadoEm)}</span>
                    </div>
                    <div className="wa-thread-preview">{c.ultimaMensagemPreview || "Sem prévia de mensagem"}</div>
                    <div className="wa-thread-meta">
                      <span className="wa-pill is-mono">{c.sessionName}</span>
                      <span className="wa-pill">{c.totalMensagens} msg</span>
                      {c.agentePausado ? <span className="wa-pill is-amber">Pausado</span> : null}
                      {alertas > 0 ? (
                        <span className="wa-pill is-red">
                          {alertas} {alertas === 1 ? "alerta" : "alertas"}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Coluna 2: Timeline da conversa */}
        <section className="wa-chat-col" aria-label="Mensagens da conversa">
          {!selectedId ? (
            <div className="empty" style={{ margin: "auto", maxWidth: 380 }}>
              <MessagesSquare size={22} />
              <span className="empty-title">Selecione uma conversa</span>
              <span>
                Escolha uma conversa à esquerda para acompanhar cada mensagem, transcrições de áudio, decisões do agente,
                chamadas de ferramentas e responder manualmente se precisar.
              </span>
            </div>
          ) : carregandoDetalhe && !detalhe ? (
            <div className="empty" style={{ margin: "auto" }}>
              <Loader2 size={20} className="spin" />
              <span>Carregando histórico da conversa…</span>
            </div>
          ) : erroDetalhe ? (
            <div style={{ padding: 20 }}>
              <ErrorAlert erro={erroDetalhe} titulo="Erro ao abrir a conversa" />
            </div>
          ) : detalhe ? (
            <>
              {/* Cabeçalho da conversa */}
              <header className="wa-chat-header">
                <div className="wa-chat-identity">
                  <div className="wa-chat-title-row">
                    {detalhe.canal === "whatsapp_group" ? <Users size={15} /> : <UserRound size={15} />}
                    <h2 className="wa-chat-title truncate">{detalhe.titulo}</h2>
                    {detalhe.agentePausado ? <span className="wa-pill is-amber">Agente pausado</span> : null}
                  </div>
                  <div className="wa-chat-sub">
                    <span className="wa-pill is-mono">{detalhe.sessionName}</span>
                    <span className="wa-pill">{ROTULOS_RISK[detalhe.riskProfile]}</span>
                    <button
                      type="button"
                      className="wa-pill is-mono"
                      style={{ border: 0, cursor: "pointer" }}
                      onClick={() => void copiarTexto("chatId", detalhe.contatoTelefone || detalhe.chatId)}
                      title="Copiar identificador do chat"
                    >
                      {detalhe.contatoTelefone || detalhe.chatId}
                      {copiadoChave === "chatId" ? <Check size={10} /> : <Copy size={10} />}
                    </button>
                    <span>
                      {detalhe.totalMensagens} msg · {detalhe.totalTurnosAgente} turnos IA
                    </span>
                  </div>
                  {detalhe.canal === "whatsapp_group" && gruposArea ? (
                    <div className="wa-chat-areas">
                      {grupoDaConversa ? (
                        <>
                          {grupoDaConversa.configurado ? (
                            rotulosAreas(grupoDaConversa).map((area) => (
                              <span key={area} className={`wa-chip${grupoDaConversa.todasAreas ? " is-todas" : ""}`}>
                                {area}
                              </span>
                            ))
                          ) : (
                            <span className="wa-chip">Sem Áreas</span>
                          )}
                          {grupoDaConversa.configurado && !grupoDaConversa.ativo ? (
                            <span className="wa-pill is-amber">Max pausado no grupo</span>
                          ) : null}
                          <Link
                            className="link-btn text-sm"
                            href={linkDetalheGrupo(grupoDaConversa.id, grupoDaConversa.organizationId)}
                          >
                            Ver grupo
                          </Link>
                        </>
                      ) : (
                        <span className="text-3 text-sm">Grupo sem configuração de Área</span>
                      )}
                    </div>
                  ) : null}
                </div>

                <div className="wa-chat-actions">
                  <button
                    type="button"
                    className={`btn btn-sm${detalhe.agentePausado ? " is-primary" : ""}`}
                    onClick={() => void alternarPausa()}
                    disabled={salvandoPausa}
                    title={
                      detalhe.agentePausado
                        ? "Retomar respostas automáticas do agente nesta conversa"
                        : "Pausar agente nesta conversa (Human Takeover)"
                    }
                  >
                    {salvandoPausa ? (
                      <Loader2 size={13} className="spin" />
                    ) : detalhe.agentePausado ? (
                      <PlayCircle size={13} />
                    ) : (
                      <PauseCircle size={13} />
                    )}
                    {detalhe.agentePausado ? "Retomar agente" : "Pausar agente"}
                  </button>

                  <button
                    type="button"
                    className={`btn btn-sm${notasAbertas || detalhe.observacoesOperador ? " is-active" : ""}`}
                    onClick={() => {
                      setNotasTexto(detalhe.observacoesOperador ?? "");
                      setNotasAbertas((v) => !v);
                    }}
                    title="Anotações internas do operador sobre esta conversa"
                  >
                    <StickyNote size={13} />
                    Observações
                  </button>

                  <Link
                    href={playgroundHref}
                    className="btn btn-sm"
                    title="Abrir a última mensagem desta conversa no Playground para simular e depurar"
                  >
                    <FlaskConical size={13} /> Testar no Playground
                  </Link>

                  <a
                    href={api.exportWhatsappConversaUrl(activeOrg.id, detalhe.id, "md")}
                    download
                    className="btn btn-sm"
                    title="Baixar transcrição completa em Markdown"
                  >
                    <Download size={13} /> MD
                  </a>

                  <a
                    href={api.exportWhatsappConversaUrl(activeOrg.id, detalhe.id, "json")}
                    download
                    className="btn btn-sm"
                    title="Baixar histórico completo + Raio-X em JSON"
                  >
                    <Download size={13} /> JSON
                  </a>

                  <button
                    type="button"
                    className="icon-btn is-bordered"
                    onClick={() => setInspectorAberto((v) => !v)}
                    title={inspectorAberto ? "Ocultar Raio-X" : "Mostrar Raio-X"}
                    aria-label={inspectorAberto ? "Ocultar Raio-X" : "Mostrar Raio-X"}
                  >
                    <PanelRight size={14} />
                  </button>
                </div>
              </header>

              {/* Banner Human Takeover */}
              {detalhe.agentePausado ? (
                <div className="wa-banner-paused" role="status">
                  <PauseCircle size={15} />
                  <span>
                    <strong>Agente pausado (Human Takeover):</strong> novas mensagens recebidas continuam sendo gravadas no
                    histórico (inclusive transcrições de áudio), mas o agente não responde automaticamente até ser retomado.
                  </span>
                </div>
              ) : null}

              {/* Painel de observações internas */}
              {notasAbertas ? (
                <div className="wa-notes-panel">
                  <label htmlFor="wa-notes-input" className="text-sm text-2">
                    Observações internas do operador (não são enviadas ao cliente)
                  </label>
                  <textarea
                    id="wa-notes-input"
                    value={notasTexto}
                    onChange={(e) => setNotasTexto(e.target.value)}
                    placeholder="Ex.: Produtor aguardando fechamento do estoque no ERP; retomar amanhã."
                    maxLength={4000}
                  />
                  <div className="wa-notes-actions">
                    <button type="button" className="btn btn-sm" onClick={() => setNotasAbertas(false)}>
                      Cancelar
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm is-primary"
                      onClick={() => void salvarObservacoes()}
                      disabled={salvandoNotas}
                    >
                      {salvandoNotas ? <Loader2 size={13} className="spin" /> : null}
                      Salvar observações
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Stream cronológico */}
              <div className="wa-stream" ref={streamRef}>
                {detalhe.mensagens.map((msg, idx) => {
                  const anterior = idx > 0 ? detalhe.mensagens[idx - 1] : null;
                  const mostrarDia = !anterior || chaveDia(anterior.enviadoEm) !== chaveDia(msg.enviadoEm);
                  const isInbound = msg.direcao === "inbound";
                  const isAgente = msg.direcao === "outbound_agente";
                  const isOperador = msg.direcao === "outbound_operador";
                  const isRotina = msg.direcao === "outbound_rotina";
                  const isContexto = msg.statusExecucao === STATUS_SEM_ACIONAMENTO;
                  const selecionada = msg.id === selectedMsgId;
                  const exec = isAgente ? execucaoDaMensagem(msg, detalhe.canal) : null;
                  const autor = isInbound
                    ? msg.remetenteNome || msg.remetenteTelefone || "Contato"
                    : isAgente
                      ? (msg.agenteId && nomeAgente(msg.agenteId)) || msg.agenteId || "Agente IA"
                      : isOperador
                        ? "Operador (Manual)"
                        : (msg.agenteId && nomeAgente(msg.agenteId)) || "Rotina Agendada";

                  return (
                    <div key={msg.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {mostrarDia ? <div className="wa-day-sep">{rotuloDia(msg.enviadoEm)}</div> : null}

                      <div
                        className={`wa-msg-row ${isInbound ? "is-inbound" : "is-outbound"}${isOperador ? " is-operador" : ""}${isRotina ? " is-rotina" : ""}${isContexto ? " is-contexto" : ""}`}
                      >
                        <div
                          className={`wa-msg-bubble is-clickable${selecionada ? " is-selected" : ""}`}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedMsgId(msg.id);
                            if (isAgente && !inspectorAberto) setInspectorAberto(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedMsgId(msg.id);
                            }
                          }}
                        >
                          <div className="wa-msg-head">
                            {isAgente ? (
                              <Bot size={13} />
                            ) : isRotina ? (
                              <CalendarClock size={13} />
                            ) : (
                              <UserRound size={13} />
                            )}
                            <span className="wa-msg-author">{autor}</span>
                            {isInbound && msg.remetenteTelefone && msg.remetenteNome ? (
                              <span className="wa-pill is-mono">{msg.remetenteTelefone}</span>
                            ) : null}
                            {isOperador ? <span className="wa-pill is-accent">Manual</span> : null}
                            {isRotina ? <span className="wa-pill">Rotina</span> : null}
                            {isContexto ? (
                              <span className="wa-pill" title="Ninguém chamou o Max nesta mensagem: ela só alimenta o contexto do grupo.">
                                Conversa do grupo · guardada como contexto
                              </span>
                            ) : null}
                            <span className="spacer" />
                            <span>#{msg.ordem}</span>
                            <span>{horaMensagem(msg.enviadoEm)}</span>
                          </div>

                          {/* Anexo de mídia */}
                          {msg.midia ? (
                            <div className="wa-media-box">
                              <IconeMidia kind={msg.midia.kind} />
                              <span>
                                <strong>{msg.midia.kind === "audio" ? "Áudio" : msg.midia.kind === "image" ? "Imagem" : "Documento"}</strong>
                                {msg.midia.filename ? ` · ${msg.midia.filename}` : ""}
                                {msg.midia.summary ? ` — ${msg.midia.summary}` : ` (${msg.midia.mimeType})`}
                              </span>
                            </div>
                          ) : null}

                          {/* Transcrição Whisper */}
                          {msg.textoTranscrito ? (
                            <div className="wa-transcript-box">
                              <span className="wa-transcript-label">Transcrição Whisper</span>
                              <span>{msg.textoTranscrito}</span>
                            </div>
                          ) : null}

                          {/* Passos internos da execução do agente */}
                          {exec ? (
                            <PassosExecucao
                              execucao={exec}
                              nomeAgente={nomeAgente}
                              onSelecionarFerramenta={() => {
                                setSelectedMsgId(msg.id);
                                setInspectorAberto(true);
                              }}
                            />
                          ) : null}

                          {/* Corpo da mensagem */}
                          {msg.texto ? (
                            isAgente ? (
                              <RespostaMarkdown texto={msg.texto} />
                            ) : (
                              <div className="wa-msg-text">{msg.texto}</div>
                            )
                          ) : !msg.textoTranscrito && !msg.midia ? (
                            <span className="text-3 text-sm">(mensagem vazia)</span>
                          ) : null}

                          {/* Erro de entrega */}
                          {msg.erroEntrega ? (
                            <div className="wa-delivery-err">
                              <XCircle size={13} style={{ flex: "0 0 auto", marginTop: 1 }} />
                              <span>Falha na entrega WhatsApp: {msg.erroEntrega}</span>
                            </div>
                          ) : null}

                          {/* Rodapé de telemetria */}
                          {!isInbound ? (
                            <div className="wa-msg-foot">
                              {ehStatusSimulacao(msg.statusExecucao) ? <ChipStatus status={msg.statusExecucao} /> : null}
                              {msg.modeloUsado ? (
                                <span className="wa-pill is-mono" title={rotuloModelo(msg.modeloUsado)}>
                                  {msg.modeloUsado}
                                </span>
                              ) : null}
                              {msg.latenciaMs !== null ? (
                                <span className="wa-pill">{msg.latenciaMs.toLocaleString("pt-BR")} ms</span>
                              ) : null}
                              {msg.statusEntrega ? (
                                <span
                                  className={`wa-pill ${msg.statusEntrega === "enviada" ? "is-green" : msg.statusEntrega === "falha" ? "is-red" : ""}`}
                                >
                                  {msg.statusEntrega === "enviada" ? (
                                    <CheckCircle2 size={10} />
                                  ) : msg.statusEntrega === "falha" ? (
                                    <AlertTriangle size={10} />
                                  ) : null}
                                  {ROTULOS_ENTREGA[msg.statusEntrega]}
                                </span>
                              ) : null}
                              {msg.raioX?.telaVermelhaId ? (
                                <Link
                                  href={linkTelaVermelha(msg.raioX.telaVermelhaId)}
                                  className="wa-pill is-amber"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <ShieldAlert size={10} /> Pedido de liberação
                                </Link>
                              ) : null}
                              {isAgente ? (
                                <span className="spacer" />
                              ) : null}
                              {isAgente ? (
                                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                                  <Activity size={11} /> {selecionada ? "Inspecionando" : "Ver Raio-X"}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Composer manual do operador */}
              <form className="wa-composer" onSubmit={(e) => void enviarRespostaManual(e)}>
                <textarea
                  value={respostaTexto}
                  onChange={(e) => setRespostaTexto(e.target.value)}
                  onKeyDown={aoTeclarComposer}
                  placeholder={`Responder manualmente para ${detalhe.titulo} via sessão ${detalhe.sessionName}… (Enter envia)`}
                  rows={1}
                  disabled={enviandoResposta}
                />
                <button
                  type="submit"
                  className="btn is-primary"
                  disabled={enviandoResposta || !respostaTexto.trim()}
                >
                  {enviandoResposta ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
                  Enviar
                </button>
              </form>
            </>
          ) : null}
        </section>

        {/* Coluna 3: Inspetor de Transporte + Raio-X da Execução */}
        {inspectorAberto ? (
          <aside className="wa-inspector-col" aria-label="Raio-X da mensagem selecionada">
            {detalhe && mensagemSelecionada ? (
              <div className="wa-transport-card">
                <div className="wa-transport-title">
                  <MessageCircle size={13} />
                  <span>Transporte WhatsApp · #{mensagemSelecionada.ordem}</span>
                </div>
                <div className="wa-transport-grid">
                  <span className="wa-transport-k">Direção</span>
                  <span className="wa-transport-v">{ROTULOS_DIRECAO[mensagemSelecionada.direcao]}</span>
                  <span className="wa-transport-k">Horário</span>
                  <span className="wa-transport-v">{dataCompleta(mensagemSelecionada.enviadoEm)}</span>
                  <span className="wa-transport-k">Sessão</span>
                  <span className="wa-transport-v xr-mono">{detalhe.sessionName}</span>
                  <span className="wa-transport-k">Chat ID</span>
                  <span className="wa-transport-v xr-mono">{detalhe.chatId}</span>
                  {mensagemSelecionada.providerMessageId ? (
                    <>
                      <span className="wa-transport-k">Msg ID</span>
                      <span className="wa-transport-v xr-mono">{mensagemSelecionada.providerMessageId}</span>
                    </>
                  ) : null}
                  {mensagemSelecionada.statusEntrega ? (
                    <>
                      <span className="wa-transport-k">Entrega</span>
                      <span className="wa-transport-v">{ROTULOS_ENTREGA[mensagemSelecionada.statusEntrega]}</span>
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}

            <XRayPanel
              resposta={mensagemSelecionada?.raioX ?? null}
              estado={mensagemSelecionada?.raioX ? "ok" : "vazio"}
              aoVivo={execucaoSelecionada}
              nomeAgente={nomeAgente}
              nomeOrganizacao={nomeOrganizacao}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
