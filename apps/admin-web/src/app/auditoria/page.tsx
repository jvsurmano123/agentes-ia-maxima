"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Activity, Copy, Loader2, RefreshCw, ScrollText, Search, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { MetricasAuditoriaResponse } from "@maxima/shared-types";
import { Topbar } from "@/components/Topbar";
import { ErrorAlert } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { formatarDataHora } from "@/lib/labels";
import { agruparPorDia, categoriaEvento, resumoPayload, rotuloDia, type CategoriaEvento } from "@/lib/auditoria";
import type { ApiErrorInfo, AuditLogView } from "@/lib/types";

const CRUMBS = [{ label: "Auditoria & Logs" }] as const;
const LIMITE = 200;
const ASIDE_STYLE = { "--aside-width": "400px" } as CSSProperties;

const DOT_CATEGORIA: Record<CategoriaEvento, string> = {
  guardrail: "is-amber",
  tela_vermelha: "is-red",
  liberacao: "is-red",
  porteiro: "is-purple",
  erro: "is-red",
  execucao: "is-indigo",
  governanca: "is-blue",
  outro: "is-gray",
};

function horaCurta(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(
    data,
  );
}

function Sparkline({ dias }: { dias: MetricasAuditoriaResponse["ultimos7Dias"] }) {
  const maximo = Math.max(1, ...dias.map((dia) => dia.total));
  return (
    <div className="spark" role="img" aria-label={`Atividade dos últimos ${dias.length} dias`}>
      {dias.map((dia) => (
        <span
          key={dia.dia}
          className={`spark-bar${dia.total === 0 ? " is-empty" : ""}`}
          style={{ height: `${Math.max(6, Math.round((dia.total / maximo) * 100))}%` }}
          title={`${rotuloDia(dia.dia)}: ${dia.total} evento${dia.total === 1 ? "" : "s"}`}
        />
      ))}
    </div>
  );
}

export default function AuditoriaPage() {
  const { activeOrg } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;

  const [metricas, setMetricas] = useState<MetricasAuditoriaResponse | null>(null);
  const [erroMetricas, setErroMetricas] = useState<ApiErrorInfo | null>(null);
  const [logs, setLogs] = useState<AuditLogView[] | null>(null);
  const [erroLogs, setErroLogs] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [nomesAgentes, setNomesAgentes] = useState<Record<string, string>>({});

  const [agentId, setAgentId] = useState("");
  const [eventType, setEventType] = useState("");
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [selecionadoId, setSelecionadoId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // Busca textual aplicada no servidor com debounce.
  useEffect(() => {
    const timer = window.setTimeout(() => setBuscaAplicada(busca.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [busca]);

  useEffect(() => {
    let ativo = true;
    void api.listAgentes(orgId).then((resposta) => {
      if (!ativo) return;
      setNomesAgentes(Object.fromEntries(resposta.data.agentes.map((agente) => [agente.id, agente.nome])));
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  useEffect(() => {
    let ativo = true;
    void api.getMetricasAuditoria(orgId).then((resposta) => {
      if (!ativo) return;
      if (resposta.ok) {
        setMetricas(resposta.data);
        setErroMetricas(null);
      } else {
        setErroMetricas(resposta.error);
      }
    });
    return () => {
      ativo = false;
    };
  }, [orgId, refreshKey]);

  const carregarLogs = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.listAuditLogs(orgId, {
      limit: LIMITE,
      ...(agentId ? { agentId } : {}),
      ...(eventType ? { eventType } : {}),
      ...(buscaAplicada ? { q: buscaAplicada } : {}),
    });
    if (resposta.ok) {
      setLogs(resposta.data);
      setErroLogs(null);
      setSelecionadoId((atual) => (atual && resposta.data.some((log) => log.id === atual) ? atual : (resposta.data[0]?.id ?? null)));
    } else {
      setErroLogs(resposta.error);
    }
    setCarregando(false);
  }, [orgId, agentId, eventType, buscaAplicada]);

  useEffect(() => {
    void carregarLogs();
  }, [carregarLogs, refreshKey]);

  const opcoesEventType = useMemo(() => {
    const conjunto = new Set<string>();
    for (const item of metricas?.porEventType ?? []) conjunto.add(item.eventType);
    for (const log of logs ?? []) conjunto.add(log.eventType);
    if (eventType) conjunto.add(eventType);
    return [...conjunto].sort();
  }, [metricas, logs, eventType]);

  const opcoesAgente = useMemo(() => {
    const conjunto = new Set<string>(Object.keys(nomesAgentes));
    for (const item of metricas?.porAgente ?? []) conjunto.add(item.agentId);
    if (agentId) conjunto.add(agentId);
    return [...conjunto].sort((a, b) => (nomesAgentes[a] ?? a).localeCompare(nomesAgentes[b] ?? b, "pt-BR"));
  }, [nomesAgentes, metricas, agentId]);

  const dias = useMemo(() => agruparPorDia(logs ?? []), [logs]);
  const visiveis = useMemo(() => dias.flatMap((dia) => dia.itens), [dias]);
  const selecionado = (logs ?? []).find((log) => log.id === selecionadoId) ?? null;
  const filtrando = Boolean(agentId || eventType || buscaAplicada);

  function navegar(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (visiveis.length === 0) return;
    event.preventDefault();
    const indice = visiveis.findIndex((log) => log.id === selecionadoId);
    const proximo =
      event.key === "ArrowDown" ? Math.min(visiveis.length - 1, indice + 1) : Math.max(0, indice === -1 ? 0 : indice - 1);
    const alvo = visiveis[proximo];
    if (!alvo) return;
    setSelecionadoId(alvo.id);
    document.querySelector<HTMLElement>(`[data-log-id="${CSS.escape(alvo.id)}"]`)?.focus();
  }

  function limparFiltros() {
    setAgentId("");
    setEventType("");
    setBusca("");
    setBuscaAplicada("");
  }

  async function copiarPayload(log: AuditLogView) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(log.payload, null, 2));
      toast.success("Payload copiado");
    } catch {
      toast.error("Não foi possível copiar", "A área de transferência não está disponível.");
    }
  }

  const tv = metricas?.telasVermelhas;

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
            title="Atualizar auditoria"
            aria-label="Atualizar auditoria"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
        }
      />

      <section className="kpi-strip" aria-label="Indicadores de auditoria">
        <div className="kpi">
          <span className="kpi-label">
            <Activity size={13} /> Eventos registrados
          </span>
          <span className="kpi-value">{metricas ? metricas.totalEventos.toLocaleString("pt-BR") : "—"}</span>
          <span className="kpi-sub">{metricas ? `${metricas.porAgente.length} ${metricas.porAgente.length === 1 ? "agente" : "agentes"} com atividade` : " "}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">
            <ShieldCheck size={13} /> Guardrails acionados
          </span>
          <span className="kpi-value">{metricas ? metricas.guardrails.total.toLocaleString("pt-BR") : "—"}</span>
          <span className="kpi-sub" title={metricas?.guardrails.porTipo.map((item) => `${item.eventType}: ${item.total}`).join("\n")}>
            {metricas && metricas.guardrails.porTipo.length > 0
              ? metricas.guardrails.porTipo
                  .slice(0, 2)
                  .map((item) => `${item.eventType} ${item.total}`)
                  .join(" · ")
              : "Nenhum bloqueio registrado"}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">
            <ShieldAlert size={13} /> Pedidos de liberação
          </span>
          <span className="kpi-tv">
            <span title="Abertas">
              <span className="dot is-red" aria-hidden="true" />
              {tv ? tv.abertas : "—"}
            </span>
            <span title="Aprovadas">
              <span className="dot is-green" aria-hidden="true" />
              {tv ? tv.aprovadas : "—"}
            </span>
            <span title="Rejeitadas">
              <span className="dot is-gray" aria-hidden="true" />
              {tv ? tv.rejeitadas : "—"}
            </span>
          </span>
          <span className="kpi-sub">abertas · aprovadas · rejeitadas</span>
        </div>
        <div className="kpi" style={{ gridColumn: "span 2" }}>
          <span className="kpi-label">Atividade · últimos 7 dias</span>
          {metricas && metricas.ultimos7Dias.length > 0 ? (
            <Sparkline dias={metricas.ultimos7Dias} />
          ) : (
            <span className="kpi-sub">{erroMetricas ? "Métricas indisponíveis" : "Sem dados"}</span>
          )}
          <span className="kpi-sub">
            {metricas ? `Atualizado ${formatarDataHora(metricas.geradoEm)}` : erroMetricas ? erroMetricas.mensagem : "Carregando…"}
          </span>
        </div>
      </section>

      <div className="view-bar" role="group" aria-label="Filtrar eventos de auditoria">
        <select
          className="select input-sm"
          style={{ width: 210 }}
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
          aria-label="Filtrar por agente"
        >
          <option value="">Todos os agentes</option>
          {opcoesAgente.map((id) => (
            <option key={id} value={id}>
              {nomesAgentes[id] ?? id}
            </option>
          ))}
        </select>
        <select
          className="select input-sm"
          style={{ width: 220 }}
          value={eventType}
          onChange={(event) => setEventType(event.target.value)}
          aria-label="Filtrar por tipo de evento"
        >
          <option value="">Todos os tipos de evento</option>
          {opcoesEventType.map((tipo) => (
            <option key={tipo} value={tipo}>
              {tipo}
            </option>
          ))}
        </select>
        <label className="search-input">
          <Search size={13} />
          <input
            className="input"
            placeholder="Buscar no payload, correlationId…"
            value={busca}
            onChange={(event) => setBusca(event.target.value)}
            aria-label="Buscar nos eventos"
          />
        </label>
        {filtrando ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={limparFiltros}>
            <X size={12} /> Limpar filtros
          </button>
        ) : null}
        <span className="spacer" />
        <span className="text-sm text-3">
          {logs ? `${logs.length}${logs.length >= LIMITE ? "+" : ""} evento${logs.length === 1 ? "" : "s"}` : ""}
        </span>
      </div>

      <div className="split audit-split" style={ASIDE_STYLE}>
        <div className="split-main">
          {erroLogs ? (
            <div className="page-narrow">
              <div className="stack">
                <ErrorAlert erro={erroLogs} titulo="Não foi possível carregar os eventos de auditoria" />
                <div>
                  <button type="button" className="btn btn-sm" onClick={() => void carregarLogs()}>
                    <RefreshCw size={12} /> Tentar novamente
                  </button>
                </div>
              </div>
            </div>
          ) : logs === null ? (
            <div className="loading-row">
              <Loader2 size={14} className="spin" /> Carregando eventos de auditoria…
            </div>
          ) : logs.length === 0 ? (
            <div className="empty">
              <ScrollText size={20} />
              <span className="empty-title">{filtrando ? "Nenhum evento com estes filtros" : "Nenhum evento registrado"}</span>
              <span>
                {filtrando
                  ? "Ajuste o agente, o tipo de evento ou a busca."
                  : "Execuções de agentes, guardrails e decisões humanas aparecem aqui."}
              </span>
            </div>
          ) : (
            <div className="list" onKeyDown={navegar} aria-label="Linha do tempo de auditoria" style={{ opacity: carregando ? 0.6 : 1 }}>
              {dias.map((dia) => (
                <section key={dia.dia} aria-label={dia.rotulo}>
                  <div className="audit-day">
                    {dia.rotulo} <span className="text-3">· {dia.itens.length}</span>
                  </div>
                  {dia.itens.map((log) => {
                    const categoria = categoriaEvento(log.eventType);
                    const selecionado = log.id === selecionadoId;
                    return (
                      <div
                        key={log.id}
                        role="button"
                        tabIndex={0}
                        data-log-id={log.id}
                        className={`list-row${selecionado ? " is-selected" : ""}`}
                        aria-current={selecionado ? "true" : undefined}
                        onClick={() => setSelecionadoId(log.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelecionadoId(log.id);
                          }
                        }}
                      >
                        <span className={`dot ${DOT_CATEGORIA[categoria]}`} aria-hidden="true" />
                        <span className="chip is-mono audit-type" title={log.eventType}>
                          {log.eventType}
                        </span>
                        <span className="row-title" style={{ fontWeight: 450 }}>
                          {log.agentId ? (
                            <span className="text-1" style={{ fontWeight: 500 }}>
                              {nomesAgentes[log.agentId] ?? log.agentId}
                            </span>
                          ) : null}
                          <span className="text-2">
                            {log.agentId ? " · " : ""}
                            {resumoPayload(log.payload)}
                          </span>
                        </span>
                        <span className="row-date">{horaCurta(log.criadoEm)}</span>
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
        </div>

        <aside className="split-aside" aria-label="Payload do evento">
          {selecionado ? (
            <div className="stack">
              <div className="aside-title">
                <span className={`dot ${DOT_CATEGORIA[categoriaEvento(selecionado.eventType)]}`} aria-hidden="true" />
                <span className="mono truncate" style={{ color: "var(--text-1)" }}>
                  {selecionado.eventType}
                </span>
                <button
                  type="button"
                  className="icon-btn is-sm"
                  onClick={() => void copiarPayload(selecionado)}
                  title="Copiar payload JSON"
                  aria-label="Copiar payload JSON"
                >
                  <Copy size={13} />
                </button>
              </div>
              <dl className="kv" style={{ padding: "0 6px" }}>
                <dt>Quando</dt>
                <dd>{formatarDataHora(selecionado.criadoEm)}</dd>
                <dt>Agente</dt>
                <dd className="truncate">
                  {selecionado.agentId ? (
                    <>
                      {nomesAgentes[selecionado.agentId] ?? selecionado.agentId}{" "}
                      <span className="id-mono">{selecionado.agentId}</span>
                    </>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt>POP</dt>
                <dd className="mono">{selecionado.sopId ?? "—"}</dd>
                <dt>Usuário</dt>
                <dd className="mono truncate">{selecionado.userId ?? "—"}</dd>
                <dt>correlationId</dt>
                <dd className="mono truncate" title={selecionado.correlationId}>
                  {selecionado.correlationId || "—"}
                </dd>
              </dl>
              <div style={{ padding: "0 6px" }}>
                <div className="field-label" style={{ marginBottom: 6 }}>
                  Payload
                </div>
                <pre className="code-block audit-json">{JSON.stringify(selecionado.payload, null, 2)}</pre>
              </div>
            </div>
          ) : (
            <div className="empty">
              <ScrollText size={20} />
              <span>Selecione um evento para ver o payload JSON completo.</span>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
