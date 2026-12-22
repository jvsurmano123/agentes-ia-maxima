"use client";

import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Ban,
  Check,
  ChevronDown,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import type { TelaVermelha, TelaVermelhaStatus } from "@maxima/shared-types";
import { Topbar } from "@/components/Topbar";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import {
  ROTULOS_ACAO_IRREVERSIVEL,
  ROTULOS_MOTIVO_TELA,
  ROTULOS_NIVEL_CURTO,
  ROTULOS_STATUS_TELA,
  formatarDataHora,
} from "@/lib/labels";
import type { ApiErrorInfo, ApiSource } from "@/lib/types";

const CRUMBS = [{ label: "Telas Vermelhas" }] as const;

const ORDEM_STATUS: TelaVermelhaStatus[] = ["aberta", "aprovada", "rejeitada", "expirada"];

const TITULO_GRUPO: Record<TelaVermelhaStatus, string> = {
  aberta: "Abertas",
  aprovada: "Aprovadas",
  rejeitada: "Rejeitadas",
  expirada: "Expiradas",
};

const DOT_STATUS: Record<TelaVermelhaStatus, string> = {
  aberta: "is-red",
  aprovada: "is-green",
  rejeitada: "is-gray",
  expirada: "is-gray",
};

type Filtro = "todas" | "abertas" | "encerradas";

const FILTROS: Array<{ id: Filtro; rotulo: string; status: TelaVermelhaStatus[] }> = [
  { id: "todas", rotulo: "Todas", status: ORDEM_STATUS },
  { id: "abertas", rotulo: "Abertas", status: ["aberta"] },
  { id: "encerradas", rotulo: "Encerradas", status: ["aprovada", "rejeitada", "expirada"] },
];

const MOTIVO_OFFLINE =
  "Backend offline: o mastra-server não respondeu via /api/studio. Decisões ficam bloqueadas até a conexão voltar.";

const ASIDE_STYLE = { "--aside-width": "380px" } as CSSProperties;

function dataCurta(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
  }).format(data);
}

function contarAprovadas(tela: TelaVermelha): number {
  return tela.aprovacoes.filter((aprovacao) => aprovacao.decisao === "aprovada").length;
}

function seletorTela(id: string): string {
  return `[data-tela-id="${typeof CSS !== "undefined" ? CSS.escape(id) : id}"]`;
}

export default function TelasVermelhasPage() {
  return (
    <Suspense fallback={<TelasCarregando />}>
      <TelasVermelhasView />
    </Suspense>
  );
}

function TelasCarregando() {
  return (
    <>
      <Topbar crumbs={CRUMBS} />
      <div className="loading-row">
        <Loader2 size={14} className="spin" /> Carregando Telas Vermelhas…
      </div>
    </>
  );
}

function TelasVermelhasView() {
  const { activeOrg, organizacoes, refreshTelas } = useOrg();
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const orgId = activeOrg.id;

  const [telas, setTelas] = useState<TelaVermelha[]>([]);
  const [fonte, setFonte] = useState<ApiSource | null>(null);
  const [semAcesso, setSemAcesso] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [nomesAgentes, setNomesAgentes] = useState<Record<string, string>>({});
  const [filtro, setFiltro] = useState<Filtro>("todas");
  const [recolhidos, setRecolhidos] = useState<Partial<Record<TelaVermelhaStatus, boolean>>>({});
  // `?id=<telaId>` (Playground) e o legado `?tela=<telaId>` selecionam a Tela Vermelha.
  const [selecionadaId, setSelecionadaId] = useState<string | null>(
    () => searchParams.get("id") ?? searchParams.get("tela"),
  );
  const [justificativa, setJustificativa] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [decidindo, setDecidindo] = useState<"aprovada" | "rejeitada" | null>(null);
  const rolouRef = useRef(false);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void api.listTelasVermelhas(orgId).then((resposta) => {
      if (!ativo) return;
      setTelas(resposta.data);
      setFonte(resposta.source);
      setSemAcesso(resposta.source === "live" ? (resposta.fallbackReason ?? null) : null);
      setSelecionadaId((atual) => {
        if (atual && resposta.data.some((tela) => tela.id === atual)) return atual;
        return (resposta.data.find((tela) => tela.status === "aberta") ?? resposta.data[0])?.id ?? null;
      });
      setCarregando(false);
    });
    return () => {
      ativo = false;
    };
  }, [orgId, refreshKey]);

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

  // Rola até a Tela vinda do deep link na primeira carga.
  useEffect(() => {
    if (carregando || rolouRef.current || !selecionadaId) return;
    rolouRef.current = true;
    document.querySelector(seletorTela(selecionadaId))?.scrollIntoView({ block: "nearest" });
  }, [carregando, selecionadaId]);

  const contagem = useMemo(() => {
    const mapa: Record<TelaVermelhaStatus, number> = { aberta: 0, aprovada: 0, rejeitada: 0, expirada: 0 };
    for (const tela of telas) mapa[tela.status] += 1;
    return mapa;
  }, [telas]);

  const grupos = useMemo(() => {
    const statusVisiveis = FILTROS.find((item) => item.id === filtro)?.status ?? ORDEM_STATUS;
    return statusVisiveis
      .map((status) => ({
        status,
        itens: telas
          .filter((tela) => tela.status === status)
          .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)),
      }))
      .filter((grupo) => grupo.status === "aberta" || grupo.itens.length > 0);
  }, [telas, filtro]);

  const visiveis = useMemo(
    () => grupos.flatMap((grupo) => (recolhidos[grupo.status] ? [] : grupo.itens)),
    [grupos, recolhidos],
  );

  const selecionada = telas.find((tela) => tela.id === selecionadaId) ?? null;
  const bloqueado = fonte === "preview";

  function selecionar(id: string) {
    if (id === selecionadaId) return;
    setSelecionadaId(id);
    setJustificativa("");
    setErroLocal(null);
    setErroApi(null);
    router.replace(`/telas-vermelhas?id=${encodeURIComponent(id)}`, { scroll: false });
  }

  function navegar(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (visiveis.length === 0) return;
    event.preventDefault();
    const indice = visiveis.findIndex((tela) => tela.id === selecionadaId);
    const proximo =
      event.key === "ArrowDown"
        ? Math.min(visiveis.length - 1, indice + 1)
        : Math.max(0, indice === -1 ? 0 : indice - 1);
    const alvo = visiveis[proximo];
    if (!alvo) return;
    selecionar(alvo.id);
    document.querySelector<HTMLElement>(seletorTela(alvo.id))?.focus();
  }

  function alternarGrupo(status: TelaVermelhaStatus) {
    setRecolhidos((atual) => ({ ...atual, [status]: !atual[status] }));
  }

  function nomeOrganizacao(id: string): string {
    return organizacoes.find((org) => org.id === id)?.nome ?? `Organização ${id.slice(0, 8)}`;
  }

  async function decidir(decisao: "aprovada" | "rejeitada") {
    if (!selecionada || decidindo || bloqueado) return;
    const texto = justificativa.trim();
    if (decisao === "rejeitada" && texto.length < 5) {
      setErroLocal("Informe a justificativa da rejeição (mínimo de 5 caracteres).");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setDecidindo(decisao);
    const telaId = selecionada.id;
    const resultado = await api.decidirTela(orgId, telaId, {
      decisao,
      ...(texto ? { justificativa: texto } : {}),
    });
    setDecidindo(null);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      toast.error(
        decisao === "aprovada" ? "Não foi possível aprovar" : "Não foi possível rejeitar",
        resumoErro(resultado.error),
      );
      return;
    }
    const { status, aprovacoes } = resultado.data;
    if (decisao === "rejeitada") {
      toast.success("Tela Vermelha rejeitada", "A Ação Irreversível permanece bloqueada.");
    } else if (status === "aprovada") {
      toast.success("Tela Vermelha aprovada", "Bloqueio liberado com trilha de auditoria.");
    } else {
      toast.success("Aprovação registrada", "Aguardando a próxima aprovação exigida.");
    }
    setJustificativa("");
    setTelas((atual) =>
      atual.map((tela) =>
        tela.id === telaId
          ? { ...tela, status: status ?? tela.status, aprovacoes: aprovacoes ?? tela.aprovacoes }
          : tela,
      ),
    );
    setRefreshKey((valor) => valor + 1);
    void refreshTelas();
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
        <div className="pill-tabs" role="group" aria-label="Filtrar Telas Vermelhas">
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
        <span className="row text-sm text-3">
          <kbd>↑</kbd>
          <kbd>↓</kbd> para navegar
        </span>
      </div>

      <div className="split tv-split" style={ASIDE_STYLE}>
        <div className="split-main">
          {carregando && telas.length === 0 ? (
            <div className="loading-row">
              <Loader2 size={14} className="spin" /> Carregando Telas Vermelhas…
            </div>
          ) : semAcesso ? (
            <div className="empty" role="alert">
              <ShieldCheck size={22} />
              <span className="empty-title">Sem acesso às Telas Vermelhas desta Organização</span>
              <span>{semAcesso}</span>
            </div>
          ) : telas.length === 0 ? (
            <div className="empty">
              <ShieldCheck size={22} />
              <span className="empty-title">Nenhuma Tela Vermelha</span>
              <span>Quando o Auditor ou uma regra determinística bloquear uma ação, ela aparece aqui.</span>
            </div>
          ) : (
            <div className="list" onKeyDown={navegar} aria-label="Fila de Telas Vermelhas">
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
                        onClick={() => alternarGrupo(grupo.status)}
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
                      <div className="list-empty">Nenhuma Tela Vermelha aberta. Tudo em dia.</div>
                    ) : (
                      grupo.itens.map((tela) => (
                        <LinhaTela
                          key={tela.id}
                          tela={tela}
                          selecionada={tela.id === selecionadaId}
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

        <aside className="split-aside" aria-label="Detalhe da Tela Vermelha">
          {selecionada ? (
            <DetalheTela
              key={selecionada.id}
              tela={selecionada}
              nomeAgente={nomesAgentes[selecionada.agentId]}
              nomeOrganizacao={nomeOrganizacao}
              justificativa={justificativa}
              onJustificativa={(valor) => {
                setJustificativa(valor);
                if (erroLocal) setErroLocal(null);
              }}
              erroLocal={erroLocal}
              erroApi={erroApi}
              decidindo={decidindo}
              bloqueado={bloqueado}
              onDecidir={(decisao) => void decidir(decisao)}
            />
          ) : (
            <div className="empty">
              <ShieldAlert size={20} />
              <span>Selecione uma Tela Vermelha para revisar o payload e o parecer do Auditor.</span>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function LinhaTela({
  tela,
  selecionada,
  onSelecionar,
}: {
  tela: TelaVermelha;
  selecionada: boolean;
  onSelecionar: (id: string) => void;
}) {
  const motivo = ROTULOS_MOTIVO_TELA[tela.motivo];
  return (
    <div
      role="button"
      tabIndex={0}
      data-tela-id={tela.id}
      className={`list-row${selecionada ? " is-selected" : ""}`}
      aria-current={selecionada ? "true" : undefined}
      onClick={() => onSelecionar(tela.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelecionar(tela.id);
        }
      }}
    >
      <span
        className={`dot ${DOT_STATUS[tela.status]}`}
        role="img"
        aria-label={ROTULOS_STATUS_TELA[tela.status]}
      />
      <span className="row-id" title={tela.agentId}>
        {tela.agentId}
      </span>
      <span className="row-title tv-row-title" title={`${motivo} · ${tela.resumo}`}>
        {motivo}
        <span className="tv-resumo">{tela.resumo}</span>
      </span>
      <span className="row-meta">
        {tela.acaoIrreversivel ? (
          <span className="chip" title={ROTULOS_ACAO_IRREVERSIVEL[tela.acaoIrreversivel]}>
            <Lock size={11} /> Ação irreversível
          </span>
        ) : null}
        <span className="chip" title="Aprovações registradas / necessárias">
          <UserCheck size={12} />
          {contarAprovadas(tela)}/{tela.requiredApprovers}
        </span>
      </span>
      <span className="row-date" title={formatarDataHora(tela.criadoEm)}>
        {dataCurta(tela.criadoEm)}
      </span>
    </div>
  );
}

function DetalheTela({
  tela,
  nomeAgente,
  nomeOrganizacao,
  justificativa,
  onJustificativa,
  erroLocal,
  erroApi,
  decidindo,
  bloqueado,
  onDecidir,
}: {
  tela: TelaVermelha;
  nomeAgente: string | undefined;
  nomeOrganizacao: (id: string) => string;
  justificativa: string;
  onJustificativa: (valor: string) => void;
  erroLocal: string | null;
  erroApi: ApiErrorInfo | null;
  decidindo: "aprovada" | "rejeitada" | null;
  bloqueado: boolean;
  onDecidir: (decisao: "aprovada" | "rejeitada") => void;
}) {
  const aprovadas = contarAprovadas(tela);
  const ocupado = decidindo !== null;
  const tituloBloqueio = bloqueado ? MOTIVO_OFFLINE : undefined;

  return (
    <>
      <div className="tv-detail-head">
        <div className="row">
          <span className={`dot ${DOT_STATUS[tela.status]}`} aria-hidden="true" />
          <span className="text-sm text-2">{ROTULOS_STATUS_TELA[tela.status]}</span>
          <span className="spacer" />
          <span className="id-mono" title={tela.id}>
            {tela.id.slice(0, 8)}
          </span>
        </div>
        <h2 className="tv-detail-title">{tela.resumo}</h2>
      </div>

      <section className="aside-section" aria-label="Propriedades">
        <div className="aside-title">Propriedades</div>
        <div className="prop-row">
          <span className="prop-label">Status</span>
          <span className="prop-value prop-static">
            <span className={`dot ${DOT_STATUS[tela.status]}`} aria-hidden="true" />
            {ROTULOS_STATUS_TELA[tela.status]}
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Motivo</span>
          <span className="prop-value prop-static">
            <span className="truncate">{ROTULOS_MOTIVO_TELA[tela.motivo]}</span>
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Agente</span>
          <span className="prop-value prop-static" title={tela.agentId}>
            <span className="truncate">{nomeAgente ?? tela.agentId}</span>
            {nomeAgente ? <span className="id-mono truncate">{tela.agentId}</span> : null}
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">SOP</span>
          <span className="prop-value prop-static">
            {tela.sopId ? (
              <span className="mono truncate" title={tela.sopId}>
                {tela.sopId}
              </span>
            ) : (
              <span className="text-3">Sem POP vinculado</span>
            )}
          </span>
        </div>
        {tela.acaoIrreversivel ? (
          <div className="prop-row">
            <span className="prop-label">Ação irreversível</span>
            <span className="prop-value prop-static">
              <Lock size={12} className="text-3" />
              <span className="truncate">{ROTULOS_ACAO_IRREVERSIVEL[tela.acaoIrreversivel]}</span>
            </span>
          </div>
        ) : null}
        <div className="prop-row">
          <span className="prop-label">Nível mínimo do aprovador</span>
          <span className="prop-value prop-static">
            <span className="truncate">Nível {ROTULOS_NIVEL_CURTO[tela.minNivelAprovador]}</span>
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Aprovações necessárias</span>
          <span className="prop-value prop-static">
            {aprovadas} de {tela.requiredApprovers}
            {tela.requiredApprovers > 1 ? (
              <span className="text-3 text-sm truncate">· Organizações distintas</span>
            ) : null}
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Workflow run</span>
          <span className="prop-value prop-static">
            <span className="mono truncate" title={tela.workflowRunId}>
              {tela.workflowRunId}
            </span>
          </span>
        </div>
        <div className="prop-row">
          <span className="prop-label">Criada em</span>
          <span className="prop-value prop-static">{formatarDataHora(tela.criadoEm)}</span>
        </div>
      </section>

      <section className="aside-section" aria-label="Payload do Executor">
        <div className="aside-title">Payload do Executor</div>
        <div className="tv-block">
          <pre className="code-block">{JSON.stringify(tela.payloadExecutor ?? null, null, 2)}</pre>
        </div>
      </section>

      <section className="aside-section" aria-label="Parecer do Auditor">
        <div className="aside-title">Parecer do Auditor</div>
        {tela.parecerAuditor ? (
          <p className="tv-text">{tela.parecerAuditor}</p>
        ) : (
          <p className="tv-text text-3">Nenhum parecer de auditoria registrado.</p>
        )}
      </section>

      <section className="aside-section" aria-label="Histórico de aprovações">
        <div className="aside-title">
          Histórico de aprovações
          <span className="text-3">{tela.aprovacoes.length}</span>
        </div>
        {tela.aprovacoes.length === 0 ? (
          <p className="tv-text text-3">Nenhuma decisão registrada ainda.</p>
        ) : (
          <div>
            {tela.aprovacoes.map((aprovacao, indice) => {
              const aprovou = aprovacao.decisao === "aprovada";
              return (
                <div className="tv-approval" key={`${aprovacao.userId}-${indice}`}>
                  <span className={`tv-approval-icon ${aprovou ? "is-green" : "is-red"}`} aria-hidden="true">
                    {aprovou ? <Check size={12} /> : <Ban size={12} />}
                  </span>
                  <div className="grow">
                    <div className="row">
                      <span className="fw-500 truncate">
                        {aprovou ? "Aprovada" : "Rejeitada"} · {nomeOrganizacao(aprovacao.organizationId)}
                      </span>
                      <span className="spacer" />
                      <span className="text-3 text-sm">{formatarDataHora(aprovacao.decididoEm)}</span>
                    </div>
                    {aprovacao.justificativa ? (
                      <p className="text-2 text-sm">“{aprovacao.justificativa}”</p>
                    ) : (
                      <p className="text-3 text-sm">Sem justificativa.</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {tela.status === "aberta" ? (
        <section className="aside-section" aria-label="Decisão humana">
          <div className="aside-title">Decisão humana</div>
          <div className="tv-block stack-sm">
            <label htmlFor="tv-justificativa" className="field-label">
              Justificativa
            </label>
            <textarea
              id="tv-justificativa"
              className={`textarea${erroLocal ? " is-invalid" : ""}`}
              rows={3}
              value={justificativa}
              onChange={(event) => onJustificativa(event.target.value)}
              placeholder="Conferência realizada, documentos validados, ressalvas…"
              disabled={ocupado || bloqueado}
            />
            {erroLocal ? (
              <p className="field-error">{erroLocal}</p>
            ) : (
              <p className="field-hint">
                Obrigatória para rejeitar. O servidor valida o Nível {tela.minNivelAprovador} do aprovador e
                registra a decisão na trilha de auditoria.
              </p>
            )}
            {erroApi ? <ErrorAlert erro={erroApi} /> : null}
            <div className="tv-actions">
              <button
                type="button"
                className="btn"
                onClick={() => onDecidir("rejeitada")}
                disabled={ocupado || bloqueado}
                title={tituloBloqueio}
              >
                {decidindo === "rejeitada" ? <Loader2 size={14} className="spin" /> : <Ban size={14} />}
                Rejeitar
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onDecidir("aprovada")}
                disabled={ocupado || bloqueado}
                title={tituloBloqueio}
              >
                {decidindo === "aprovada" ? <Loader2 size={14} className="spin" /> : <Check size={14} />}
                Aprovar
              </button>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
