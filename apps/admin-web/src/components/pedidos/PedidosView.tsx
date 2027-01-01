"use client";

import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import {
  Ban,
  Bot,
  Check,
  ChevronDown,
  Inbox,
  Layers,
  Loader2,
  MessageCircleWarning,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Store,
} from "lucide-react";
import type {
  AtualizarPedidoAgenteRequest,
  AtualizarPedidoAgenteResponse,
  EffectiveAgent,
  PedidoAgente,
  PedidoAgenteStatus,
} from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { api } from "@/lib/api";
import {
  ROTULOS_STATUS_PEDIDO,
  hrefAgenteNaCamada,
  hrefCriarAgenteDoPedido,
  pedidoAberto,
  protocoloPedido,
} from "@/lib/equipes";
import { formatarDataHora } from "@/lib/labels";
import type { ApiErrorInfo, StudioResult } from "@/lib/types";

const CRUMBS = [{ label: "Pedidos das fazendas" }] as const;

const ORDEM_STATUS: PedidoAgenteStatus[] = ["novo", "em_analise", "atendido", "recusado"];

const TITULO_GRUPO: Record<PedidoAgenteStatus, string> = {
  novo: "Novos",
  em_analise: "Em análise",
  atendido: "Atendidos",
  recusado: "Recusados",
};

const DOT_STATUS: Record<PedidoAgenteStatus, string> = {
  novo: "is-indigo",
  em_analise: "is-amber",
  atendido: "is-green",
  recusado: "is-gray",
};

type Filtro = "abertos" | "atendidos" | "recusados" | "todos";

const FILTROS: Array<{ id: Filtro; rotulo: string; status: PedidoAgenteStatus[] }> = [
  { id: "abertos", rotulo: "Abertos", status: ["novo", "em_analise"] },
  { id: "atendidos", rotulo: "Atendidos", status: ["atendido"] },
  { id: "recusados", rotulo: "Recusados", status: ["recusado"] },
  { id: "todos", rotulo: "Todos", status: ORDEM_STATUS },
];

const ROTULOS_CANAL: Record<PedidoAgente["canal"], string> = {
  whatsapp_dm: "WhatsApp · conversa",
  whatsapp_group: "WhatsApp · grupo",
  admin_web: "Admin",
};

const ASIDE_STYLE = { "--aside-width": "420px" } as CSSProperties;

type Acao = "em_analise" | "novo" | "atendido" | "recusado" | "avisar";

function dataCurta(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }).format(data);
}

function seletorPedido(id: string): string {
  return `[data-pedido-id="${typeof CSS !== "undefined" ? CSS.escape(id) : id}"]`;
}

function nomeSolicitante(pedido: PedidoAgente): string {
  return pedido.solicitanteNome ?? pedido.solicitanteTelefone ?? "Usuário da fazenda";
}

/** Aviso pendente: o pedido foi concluído e ainda não há confirmação de que quem pediu foi avisado. */
function avisoPendente(pedido: PedidoAgente): boolean {
  return !pedidoAberto(pedido.status) && pedido.avisoStatus === "pendente";
}

export function PedidosView({ pedidoInicial }: { pedidoInicial: string | null }) {
  const { organizacoes, setActiveOrgId, source } = useOrg();
  const toast = useToast();
  const router = useRouter();
  const offline = source !== "live";

  const [pedidos, setPedidos] = useState<PedidoAgente[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erroLista, setErroLista] = useState<ApiErrorInfo | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [filtro, setFiltro] = useState<Filtro>("abertos");
  const [recolhidos, setRecolhidos] = useState<Partial<Record<PedidoAgenteStatus, boolean>>>({});
  const [selecionadoId, setSelecionadoId] = useState<string | null>(pedidoInicial);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void api.listPedidosAgente().then((resposta) => {
      if (!ativo) return;
      setCarregando(false);
      if (!resposta.ok) {
        setErroLista(resposta.error);
        return;
      }
      setErroLista(null);
      setPedidos(resposta.data);
      setSelecionadoId((atual) => {
        if (atual && resposta.data.some((pedido) => pedido.id === atual)) return atual;
        return (resposta.data.find((pedido) => pedidoAberto(pedido.status)) ?? resposta.data[0])?.id ?? null;
      });
    });
    return () => {
      ativo = false;
    };
  }, [refreshKey]);

  // Pedido do link direto fora do filtro atual: mostra todos.
  useEffect(() => {
    if (!pedidoInicial) return;
    const pedido = pedidos.find((item) => item.id === pedidoInicial);
    if (pedido && !pedidoAberto(pedido.status)) setFiltro("todos");
  }, [pedidoInicial, pedidos]);

  const contagem = useMemo(() => {
    const mapa: Record<PedidoAgenteStatus, number> = { novo: 0, em_analise: 0, atendido: 0, recusado: 0 };
    for (const pedido of pedidos) mapa[pedido.status] += 1;
    return mapa;
  }, [pedidos]);

  const grupos = useMemo(() => {
    const statusVisiveis = FILTROS.find((item) => item.id === filtro)?.status ?? ORDEM_STATUS;
    return statusVisiveis
      .map((status) => ({
        status,
        itens: pedidos.filter((pedido) => pedido.status === status).sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)),
      }))
      .filter((grupo) => grupo.status === "novo" || grupo.itens.length > 0);
  }, [pedidos, filtro]);

  const visiveis = useMemo(
    () => grupos.flatMap((grupo) => (recolhidos[grupo.status] ? [] : grupo.itens)),
    [grupos, recolhidos],
  );

  const selecionado = pedidos.find((pedido) => pedido.id === selecionadoId) ?? null;
  const internaId = organizacoes.find((org) => org.tipo === "interna")?.id ?? null;

  function nomeFazenda(pedido: PedidoAgente): string {
    return pedido.organizacaoNome ?? organizacoes.find((org) => org.id === pedido.organizationId)?.nome ?? "Fazenda";
  }

  function selecionar(id: string) {
    if (id === selecionadoId) return;
    setSelecionadoId(id);
    router.replace(`/pedidos?id=${encodeURIComponent(id)}`, { scroll: false });
  }

  function navegar(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (visiveis.length === 0) return;
    event.preventDefault();
    const indice = visiveis.findIndex((pedido) => pedido.id === selecionadoId);
    const proximo =
      event.key === "ArrowDown" ? Math.min(visiveis.length - 1, indice + 1) : Math.max(0, indice === -1 ? 0 : indice - 1);
    const alvo = visiveis[proximo];
    if (!alvo) return;
    selecionar(alvo.id);
    document.querySelector<HTMLElement>(seletorPedido(alvo.id))?.focus();
  }

  /** Atualiza o pedido na fila e avisa o operador do resultado do aviso a quem pediu. */
  function aplicarResultado(resultado: AtualizarPedidoAgenteResponse, titulo: string) {
    const { pedido, aviso, avisoMotivo } = resultado;
    setPedidos((atual) => atual.map((item) => (item.id === pedido.id ? { ...item, ...pedido } : item)));
    if (aviso === "enviado") {
      toast.success(titulo, `O Max avisou ${nomeSolicitante(pedido)} no WhatsApp.`);
    } else if (aviso === "pendente") {
      toast.error(
        `${titulo} · aviso pendente`,
        `${avisoMotivo ?? "O Max não conseguiu enviar o aviso."} Avise ${nomeSolicitante(pedido)} manualmente${
          pedido.solicitanteTelefone ? ` (${pedido.solicitanteTelefone})` : ""
        }.`,
      );
    } else {
      toast.success(titulo);
    }
  }

  /** Abre o Studio já com o Arquiteto e a demanda do pedido, na camada escolhida. */
  function criarAgente(pedido: PedidoAgente, destino: "modelo" | "fazenda") {
    const orgDestino = destino === "modelo" ? internaId : pedido.organizationId;
    if (orgDestino) setActiveOrgId(orgDestino);
    router.push(hrefCriarAgenteDoPedido(destino, pedido.descricao, pedido.id));
  }

  /** Abre o agente que atendeu o pedido, na camada onde ele vive. */
  function abrirAgente(pedido: PedidoAgente) {
    if (!pedido.agenteId) return;
    if (pedido.agenteEscopo === "modelo_fazenda" && internaId) {
      setActiveOrgId(internaId);
      router.push(hrefAgenteNaCamada(pedido.agenteId, "modelo_fazenda"));
      return;
    }
    setActiveOrgId(pedido.organizationId);
    router.push(hrefAgenteNaCamada(pedido.agenteId, "organizacao"));
  }

  return (
    <>
      <Topbar
        crumbs={CRUMBS}
        actions={
          <button
            type="button"
            className="icon-btn"
            onClick={() => setRefreshKey((valor) => valor + 1)}
            disabled={carregando}
            title="Atualizar fila"
            aria-label="Atualizar fila"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
        }
      />
      <div className="view-bar">
        <div className="pill-tabs" role="group" aria-label="Filtrar pedidos">
          {FILTROS.map((item) => {
            const total = item.status.reduce((soma, status) => soma + contagem[status], 0);
            return (
              <button
                key={item.id}
                type="button"
                className={`pill-tab${filtro === item.id ? " is-active" : ""}`}
                aria-pressed={filtro === item.id}
                onClick={() => setFiltro(item.id)}
              >
                {item.rotulo}
                <span className="pill-count">{total}</span>
              </button>
            );
          })}
        </div>
        <span className="spacer" />
        <span className="text-sm text-3">Pedidos de agente novo feitos pelas fazendas ao Max.</span>
      </div>

      <div className="split tv-split pedidos-split" style={ASIDE_STYLE}>
        <div className="split-main">
          {erroLista ? (
            <div style={{ padding: 16 }}>
              <ErrorAlert erro={erroLista} titulo="Não foi possível carregar os pedidos" />
            </div>
          ) : carregando && pedidos.length === 0 ? (
            <div className="loading-row">
              <Loader2 size={14} className="spin" /> Carregando pedidos…
            </div>
          ) : pedidos.length === 0 ? (
            <div className="empty">
              <Inbox size={22} />
              <span className="empty-title">Nenhum pedido ainda</span>
              <span>
                Quando alguém de uma fazenda pedir ao Max um agente que não existe, o pedido aparece aqui, com quem pediu e o
                protocolo.
              </span>
            </div>
          ) : (
            <div className="list" onKeyDown={navegar} aria-label="Fila de pedidos das fazendas">
              {grupos.map((grupo) => {
                const recolhido = Boolean(recolhidos[grupo.status]);
                const titulo = TITULO_GRUPO[grupo.status];
                return (
                  <section className="list-group" key={grupo.status} aria-label={titulo}>
                    <div className="list-group-header">
                      <button
                        type="button"
                        className={`collapse-btn${recolhido ? " is-collapsed" : ""}`}
                        aria-expanded={!recolhido}
                        aria-label={recolhido ? `Expandir ${titulo}` : `Recolher ${titulo}`}
                        onClick={() => setRecolhidos((atual) => ({ ...atual, [grupo.status]: !atual[grupo.status] }))}
                      >
                        <ChevronDown size={14} />
                      </button>
                      <span className="list-group-title">
                        <span className={`dot ${DOT_STATUS[grupo.status]}`} aria-hidden="true" />
                        {titulo}
                      </span>
                      <span className="list-group-count">{grupo.itens.length}</span>
                    </div>
                    {recolhido ? null : grupo.itens.length === 0 ? (
                      <div className="list-empty">Nenhum pedido novo. Tudo em dia.</div>
                    ) : (
                      grupo.itens.map((pedido) => (
                        <LinhaPedido
                          key={pedido.id}
                          pedido={pedido}
                          fazenda={nomeFazenda(pedido)}
                          selecionado={pedido.id === selecionadoId}
                          onSelecionar={selecionar}
                        />
                      ))
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <aside className="split-aside" aria-label="Detalhe do pedido">
          {selecionado ? (
            <DetalhePedido
              key={selecionado.id}
              pedido={selecionado}
              fazenda={nomeFazenda(selecionado)}
              bloqueado={offline}
              temModelo={internaId !== null}
              onResultado={aplicarResultado}
              onCriarAgente={(destino) => criarAgente(selecionado, destino)}
              onAbrirAgente={() => abrirAgente(selecionado)}
            />
          ) : (
            <div className="empty">
              <Search size={20} />
              <span>Selecione um pedido para ver quem pediu e atender.</span>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function LinhaPedido({
  pedido,
  fazenda,
  selecionado,
  onSelecionar,
}: {
  pedido: PedidoAgente;
  fazenda: string;
  selecionado: boolean;
  onSelecionar: (id: string) => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      data-pedido-id={pedido.id}
      className={`list-row${selecionado ? " is-selected" : ""}`}
      aria-current={selecionado ? "true" : undefined}
      onClick={() => onSelecionar(pedido.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelecionar(pedido.id);
        }
      }}
    >
      <span className={`dot ${DOT_STATUS[pedido.status]}`} role="img" aria-label={ROTULOS_STATUS_PEDIDO[pedido.status]} />
      <span className="row-id" title={`Protocolo ${protocoloPedido(pedido.id)}`}>
        {protocoloPedido(pedido.id)}
      </span>
      <span
        className="row-title tv-row-title"
        title={`${fazenda} · ${pedido.descricao} (pedido por ${nomeSolicitante(pedido)})`}
      >
        {fazenda}
        <span className="tv-resumo">{pedido.descricao}</span>
      </span>
      {avisoPendente(pedido) ? (
        <span className="row-meta">
          <span className="badge is-amber" title="Ainda não há confirmação de que quem pediu foi avisado">
            Aviso pendente
          </span>
        </span>
      ) : null}
      <span className="row-date" title={formatarDataHora(pedido.criadoEm)}>
        {dataCurta(pedido.criadoEm)}
      </span>
    </div>
  );
}

function DetalhePedido({
  pedido,
  fazenda,
  bloqueado,
  temModelo,
  onResultado,
  onCriarAgente,
  onAbrirAgente,
}: {
  pedido: PedidoAgente;
  fazenda: string;
  bloqueado: boolean;
  /** O operador enxerga a Máxima (dona do Modelo Fazenda). */
  temModelo: boolean;
  onResultado: (resultado: AtualizarPedidoAgenteResponse, titulo: string) => void;
  onCriarAgente: (destino: "modelo" | "fazenda") => void;
  onAbrirAgente: () => void;
}) {
  const aberto = pedidoAberto(pedido.status);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [carregandoAgentes, setCarregandoAgentes] = useState(false);
  const [agenteId, setAgenteId] = useState(pedido.agenteId ?? "");
  const [motivo, setMotivo] = useState("");
  const [acao, setAcao] = useState<Acao | null>(null);
  const [erroLocal, setErroLocal] = useState<{ campo: "agente" | "motivo"; mensagem: string } | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);

  // Catálogo da fazenda (Modelo + exclusivos dela): para atender com um agente existente e,
  // no pedido já atendido, mostrar o nome do agente em vez do ID.
  const precisaAgentes = aberto || Boolean(pedido.agenteId);
  useEffect(() => {
    if (!precisaAgentes) return;
    let ativo = true;
    setCarregandoAgentes(true);
    void api.listAgentes(pedido.organizationId).then((resposta) => {
      if (!ativo) return;
      setAgentes(resposta.data.agentes.filter((agente) => !agente.isStructural));
      setCarregandoAgentes(false);
    });
    return () => {
      ativo = false;
    };
  }, [precisaAgentes, pedido.organizationId]);

  const agenteQueAtendeu = pedido.agenteId ? agentes.find((agente) => agente.id === pedido.agenteId) : undefined;
  const exclusivos = agentes.filter((agente) => agente.heranca?.estado === "exclusivo");
  const doModelo = agentes.filter((agente) => agente.heranca?.estado !== "exclusivo");
  const ocupado = acao !== null;

  async function executar(tipo: Acao, chamada: () => Promise<StudioResult<AtualizarPedidoAgenteResponse>>, titulo: string) {
    setErroApi(null);
    setAcao(tipo);
    const resultado = await chamada();
    setAcao(null);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      return;
    }
    onResultado(resultado.data, titulo);
  }

  function mudarStatus(input: AtualizarPedidoAgenteRequest, titulo: string) {
    return executar(input.status, () => api.atualizarPedidoAgente(pedido.organizationId, pedido.id, input), titulo);
  }

  function atender() {
    if (!agenteId) {
      setErroLocal({ campo: "agente", mensagem: "Escolha o agente que atende o pedido (ou crie um novo acima)." });
      return;
    }
    setErroLocal(null);
    void mudarStatus({ status: "atendido", agenteId }, "Pedido atendido");
  }

  function recusar() {
    if (motivo.trim().length < 3) {
      setErroLocal({ campo: "motivo", mensagem: "Informe o motivo da recusa (mínimo de 3 caracteres): ele vai para quem pediu." });
      return;
    }
    setErroLocal(null);
    void mudarStatus({ status: "recusado", motivo: motivo.trim() }, "Pedido recusado");
  }

  const tituloBloqueio = bloqueado ? "Backend offline: ações bloqueadas até a conexão voltar." : undefined;

  return (
    <>
      <div className="tv-detail-head">
        <div className="row">
          <span className={`dot ${DOT_STATUS[pedido.status]}`} aria-hidden="true" />
          <span className="text-sm text-2">{ROTULOS_STATUS_PEDIDO[pedido.status]}</span>
          <span className="spacer" />
          <span className="id-mono" title={pedido.id}>
            Protocolo {protocoloPedido(pedido.id)}
          </span>
        </div>
        <h2 className="tv-detail-title">{fazenda}</h2>
        <p className="pedido-desc">{pedido.descricao}</p>
      </div>

      <section className="aside-section" aria-label="Quem pediu">
        <div className="aside-title">Quem pediu</div>
        <div className="prop-row">
          <span className="prop-label">Nome</span>
          <span className="prop-value prop-static">
            <span className="truncate">{pedido.solicitanteNome ?? "Não identificado"}</span>
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Telefone</span>
          <span className="prop-value prop-static">
            <span className="mono truncate">{pedido.solicitanteTelefone ?? "—"}</span>
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Canal</span>
          <span className="prop-value prop-static">{ROTULOS_CANAL[pedido.canal]}</span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Recebido em</span>
          <span className="prop-value prop-static">{formatarDataHora(pedido.criadoEm)}</span>
        </div>
        {pedido.atualizadoEm !== pedido.criadoEm ? (
          <div className="prop-row">
            <span className="prop-label">Atualizado em</span>
            <span className="prop-value prop-static">{formatarDataHora(pedido.atualizadoEm)}</span>
          </div>
        ) : null}
      </section>

      {aberto ? (
        <>
          <section className="aside-section" aria-label="Análise">
            <div className="aside-title">Análise</div>
            <div className="tv-block stack-sm">
              <p className="text-2 text-sm" style={{ margin: 0 }}>
                {pedido.status === "novo"
                  ? "Marque “Em análise” para a equipe saber que alguém já está olhando este pedido."
                  : "Em análise pela equipe da Máxima."}
              </p>
              <div className="tv-actions" style={{ justifyContent: "flex-start" }}>
                {pedido.status === "novo" ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void mudarStatus({ status: "em_analise" }, "Pedido em análise")}
                    disabled={ocupado || bloqueado}
                    title={tituloBloqueio}
                  >
                    {acao === "em_analise" ? <Loader2 size={12} className="spin" /> : <Search size={12} />} Marcar em análise
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void mudarStatus({ status: "novo" }, "Pedido voltou para Novo")}
                    disabled={ocupado || bloqueado}
                    title={tituloBloqueio}
                  >
                    {acao === "novo" ? <Loader2 size={12} className="spin" /> : <RotateCcw size={12} />} Voltar para Novo
                  </button>
                )}
              </div>
            </div>
          </section>

          <section className="aside-section" aria-label="Criar o agente">
            <div className="aside-title">Criar o agente</div>
            <div className="tv-block stack-sm">
              <p className="text-2 text-sm" style={{ margin: 0 }}>
                Abre o Studio com o Arquiteto e a demanda já preenchida. Depois de criar e testar, volte aqui e marque o pedido
                como atendido.
              </p>
              <div className="stack-sm">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onCriarAgente("modelo")}
                  disabled={ocupado || bloqueado || !temModelo}
                  title={temModelo ? "Vale para todas as fazendas" : "Só a equipe com acesso à Máxima mantém o Modelo Fazenda."}
                >
                  <Layers size={12} /> Criar no Modelo Fazenda (todas as fazendas)
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => onCriarAgente("fazenda")}
                  disabled={ocupado || bloqueado}
                  title={`Só ${fazenda} usa este agente`}
                >
                  <Store size={12} /> Criar exclusivo de {fazenda}
                </button>
              </div>
            </div>
          </section>

          <section className="aside-section" aria-label="Concluir">
            <div className="aside-title">Concluir</div>
            <div className="tv-block stack-sm">
              <label htmlFor="pedido-agente" className="field-label">
                Agente que atende o pedido
              </label>
              <select
                id="pedido-agente"
                className={`select${erroLocal?.campo === "agente" ? " is-invalid" : ""}`}
                value={agenteId}
                onChange={(event) => {
                  setAgenteId(event.target.value);
                  if (erroLocal) setErroLocal(null);
                }}
                disabled={ocupado || bloqueado || carregandoAgentes}
              >
                <option value="">{carregandoAgentes ? "Carregando agentes da fazenda…" : "Escolha um agente"}</option>
                {exclusivos.length > 0 ? (
                  <optgroup label={`Exclusivos de ${fazenda}`}>
                    {exclusivos.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome}
                        {agente.status === "sandbox" ? " (Sandbox)" : ""}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {doModelo.length > 0 ? (
                  <optgroup label="Do Modelo Fazenda">
                    {doModelo.map((agente) => (
                      <option key={agente.id} value={agente.id}>
                        {agente.nome}
                        {agente.status === "sandbox" ? " (Sandbox)" : ""}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
              {erroLocal?.campo === "agente" ? (
                <p className="field-error">{erroLocal.mensagem}</p>
              ) : (
                <p className="field-hint">O Max avisa {nomeSolicitante(pedido)} no WhatsApp com o nome do agente.</p>
              )}
              <div className="tv-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={atender}
                  disabled={ocupado || bloqueado}
                  title={tituloBloqueio}
                >
                  {acao === "atendido" ? <Loader2 size={12} className="spin" /> : <Check size={12} />} Marcar como atendido
                </button>
              </div>

              <label htmlFor="pedido-motivo" className="field-label" style={{ marginTop: 10 }}>
                Ou recuse, com o motivo
              </label>
              <textarea
                id="pedido-motivo"
                className={`textarea${erroLocal?.campo === "motivo" ? " is-invalid" : ""}`}
                rows={3}
                value={motivo}
                onChange={(event) => {
                  setMotivo(event.target.value);
                  if (erroLocal) setErroLocal(null);
                }}
                placeholder="Ex.: o Gerente de Campo já faz isso; peça a ele o relatório de pastagem."
                disabled={ocupado || bloqueado}
              />
              {erroLocal?.campo === "motivo" ? (
                <p className="field-error">{erroLocal.mensagem}</p>
              ) : (
                <p className="field-hint">O Max avisa quem pediu com este motivo.</p>
              )}
              <div className="tv-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={recusar}
                  disabled={ocupado || bloqueado}
                  title={tituloBloqueio}
                >
                  {acao === "recusado" ? <Loader2 size={12} className="spin" /> : <Ban size={12} />} Recusar pedido
                </button>
              </div>
              {erroApi ? <ErrorAlert erro={erroApi} /> : null}
            </div>
          </section>
        </>
      ) : (
        <section className="aside-section" aria-label="Resultado">
          <div className="aside-title">Resultado</div>
          <div className="prop-row">
            <span className="prop-label">Status</span>
            <span className="prop-value prop-static">
              <span className={`dot ${DOT_STATUS[pedido.status]}`} aria-hidden="true" />
              {ROTULOS_STATUS_PEDIDO[pedido.status]}
            </span>
          </div>
          {pedido.agenteId ? (
            <div className="prop-row is-top">
              <span className="prop-label">Agente</span>
              <span className="prop-value prop-static pedido-agente">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={onAbrirAgente}
                  title={`Abrir ${agenteQueAtendeu?.nome ?? pedido.agenteId} no Studio`}
                >
                  <Bot size={12} /> <span className="truncate">{agenteQueAtendeu?.nome ?? pedido.agenteId}</span>
                </button>
                <span className="text-3 text-xs">
                  {pedido.agenteEscopo === "modelo_fazenda" ? "Do Modelo Fazenda" : `Exclusivo de ${fazenda}`}
                </span>
              </span>
            </div>
          ) : null}
          {pedido.motivo ? (
            <div className="prop-row is-top">
              <span className="prop-label">Motivo</span>
              <span className="prop-value prop-static" style={{ whiteSpace: "normal" }}>
                {pedido.motivo}
              </span>
            </div>
          ) : null}
          <div className="prop-row">
            <span className="prop-label">Aviso a quem pediu</span>
            <span className="prop-value prop-static">
              {pedido.avisoStatus === "enviado" ? (
                <span>Enviado pelo Max{pedido.avisoEm ? ` em ${formatarDataHora(pedido.avisoEm)}` : ""}</span>
              ) : pedido.avisoStatus === "pendente" ? (
                <span className="badge is-amber">Pendente</span>
              ) : (
                <span className="text-3">—</span>
              )}
            </span>
          </div>
          {avisoPendente(pedido) ? (
            <div className="tv-block stack-sm" style={{ marginTop: 8 }}>
              <div className="alert alert-warn">
                <MessageCircleWarning size={14} />
                <div className="alert-body">
                  <strong>Aviso ainda não confirmado.</strong> Use o botão abaixo para ver a situação: o Max não manda o mesmo
                  aviso duas vezes. Se ele não sair, fale com {nomeSolicitante(pedido)}
                  {pedido.solicitanteTelefone ? (
                    <>
                      {" "}
                      pelo <span className="mono">{pedido.solicitanteTelefone}</span>
                    </>
                  ) : null}{" "}
                  e informe o protocolo {protocoloPedido(pedido.id)}.
                </div>
              </div>
              <div className="tv-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void executar("avisar", () => api.avisarPedidoAgente(pedido.organizationId, pedido.id), "Aviso reenviado")
                  }
                  disabled={ocupado || bloqueado}
                  title={tituloBloqueio}
                >
                  {acao === "avisar" ? <Loader2 size={12} className="spin" /> : <Send size={12} />} Avisar de novo pelo Max
                </button>
              </div>
              {erroApi ? <ErrorAlert erro={erroApi} /> : null}
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}
