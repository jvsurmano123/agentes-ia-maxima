"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  Copy,
  FileText,
  Loader2,
  Plug,
  ShieldAlert,
  ShieldCheck,
  Sigma,
} from "lucide-react";
import type {
  PlaygroundGuardrailEvent,
  PlaygroundLoadedSkill,
  PlaygroundSimulateResponse,
} from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { rotuloFerramenta } from "@/lib/deterministic-tools";
import {
  formatarDuracaoCurta,
  formatarJson,
  linkTelaVermelha,
  montarRaioX,
  raioXParcial,
  ROTULOS_STATUS_SIMULACAO,
  type CapacidadeFaltante,
  type ChamadaFerramentaXRay,
  type EtapaRaioX,
  type ExecucaoAoVivo,
  type StatusSimulacao,
} from "@/lib/playground";
import { rotuloModelo } from "@/lib/studio";
import type { ApiErrorInfo } from "@/lib/types";

// ---------------------------------------------------------------------------
// Helpers visuais compartilhados com o PlaygroundView
// ---------------------------------------------------------------------------

/** Cor do ponto de status (Linear): vermelho reservado para erro. */
export function classeDotStatus(status: StatusSimulacao): string {
  switch (status) {
    case "respondido":
      return "is-green";
    case "desambiguacao":
      return "is-blue";
    case "aguardando_aprovacao":
      return "is-yellow";
    case "negado":
    case "bloqueado":
    case "nao_autorizado":
      return "is-amber";
    case "erro":
      return "is-red";
    default:
      return "is-gray";
  }
}

export function ChipStatus({ status }: { status: StatusSimulacao }) {
  return (
    <span className="chip">
      <span className={`dot ${classeDotStatus(status)}`} aria-hidden="true" />
      {ROTULOS_STATUS_SIMULACAO[status]}
    </span>
  );
}

const ROTULOS_ORIGEM_POP: Record<PlaygroundLoadedSkill["source"], string> = {
  canonical_git: "Canônico · Git",
  organization_override: "Override da Organização",
  architect_sandbox: "Arquiteto · sandbox",
};

const CLASSE_ORIGEM_POP: Record<PlaygroundLoadedSkill["source"], string> = {
  canonical_git: "badge",
  organization_override: "badge is-green",
  architect_sandbox: "badge is-amber",
};

// ---------------------------------------------------------------------------
// Seção colapsável "Título ▾"
// ---------------------------------------------------------------------------

type SecaoId = "resumo" | "workflow" | "trilha" | "pops" | "ferramentas" | "capacidades" | "guardrails";

function Secao({
  id,
  titulo,
  contagem,
  aberta,
  onToggle,
  children,
}: {
  id: SecaoId;
  titulo: string;
  contagem?: number;
  aberta: boolean;
  onToggle: (id: SecaoId) => void;
  children: ReactNode;
}) {
  const corpoId = `xr-secao-${id}`;
  return (
    <section className="aside-section">
      <button
        type="button"
        className="aside-title xr-toggle"
        aria-expanded={aberta}
        aria-controls={corpoId}
        onClick={() => onToggle(id)}
      >
        {titulo}
        {contagem !== undefined ? <span className="xr-count">{contagem}</span> : null}
        <ChevronDown size={12} className="xr-caret" aria-hidden="true" />
      </button>
      {aberta ? (
        <div className="xr-section-body" id={corpoId}>
          {children}
        </div>
      ) : null}
    </section>
  );
}

function Propriedade({ rotulo, children, topo }: { rotulo: string; children: ReactNode; topo?: boolean }) {
  return (
    <div className={`prop-row${topo ? " is-top" : ""}`}>
      <span className="prop-label">{rotulo}</span>
      <div className="prop-value prop-static">{children}</div>
    </div>
  );
}

function BotaoCopiar({ valor, rotulo }: { valor: string; rotulo: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn is-sm xr-copy"
      aria-label={`Copiar ${rotulo}`}
      title={copiado ? "Copiado" : `Copiar ${rotulo}`}
      onClick={() => {
        void navigator.clipboard?.writeText(valor).then(() => {
          setCopiado(true);
          window.setTimeout(() => setCopiado(false), 1400);
        });
      }}
    >
      {copiado ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

function ChamadaFerramenta({ chamada }: { chamada: ChamadaFerramentaXRay }) {
  const deterministica = chamada.tipo === "deterministica";
  const Icone = deterministica ? Sigma : Plug;
  return (
    <details className={`xr-tool${chamada.erro ? " has-error" : ""}`}>
      <summary title={deterministica ? rotuloFerramenta(chamada.toolId) : chamada.toolId}>
        <ChevronRight size={12} className="xr-tool-chevron" aria-hidden="true" />
        <Icone size={13} className="text-3" aria-hidden="true" />
        <span className="xr-mono">{chamada.toolId}</span>
        {chamada.erro ? <span className="badge is-red">Erro</span> : null}
        <span className="xr-tool-agent">{chamada.agentId}</span>
        {chamada.durationMs !== undefined && chamada.durationMs !== null ? (
          <span className="xr-tool-time">{formatarDuracaoCurta(chamada.durationMs)}</span>
        ) : null}
        {chamada.estado === "running" ? (
          <Loader2 size={12} className="spin xr-tool-state" aria-label="Em execução" />
        ) : chamada.estado === "ok" ? (
          <Check size={12} className="xr-tool-state is-ok" aria-label="Concluída" />
        ) : null}
      </summary>
      <div className="xr-tool-body">
        {deterministica ? <span className="text-sm text-2">{rotuloFerramenta(chamada.toolId)}</span> : null}
        <span className="xr-io-label">Input</span>
        <pre className="code-block">{formatarJson(chamada.input)}</pre>
        <span className="xr-io-label">Output</span>
        {chamada.estado === "running" ? (
          <p className="xr-muted">Aguardando retorno…</p>
        ) : (
          <pre className="code-block">{formatarJson(chamada.output)}</pre>
        )}
        {chamada.erro ? (
          <div className="xr-tool-error" role="alert">
            <AlertCircle size={13} />
            <span>{chamada.erro}</span>
          </div>
        ) : null}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Painel
// ---------------------------------------------------------------------------

export interface XRayPanelProps {
  resposta: PlaygroundSimulateResponse | null;
  /** Estado do turno selecionado (para execução ao vivo, skeleton e erro). */
  estado?: "vazio" | "enviando" | "streaming" | "ok" | "erro";
  erro?: ApiErrorInfo;
  /** Execução ao vivo (NDJSON): renderiza o Raio-X progressivamente enquanto roda. */
  aoVivo?: ExecucaoAoVivo | null;
  nomeAgente?: (agentId: string) => string | null;
  nomeOrganizacao?: (orgId: string) => string | null;
}

/** Modelo único que o painel renderiza — vindo da resposta final ou da execução em andamento. */
interface VisaoRaioX {
  emExecucao: boolean;
  status: StatusSimulacao | null;
  modo: PlaygroundSimulateResponse["mode"] | null;
  targetAgentId: string | null;
  effectiveOrganizationId: string | null;
  modelo: string | null;
  latenciaMs: number | null;
  correlationId: string | null;
  workflowRunId: string | null;
  telaVermelhaId: string | null;
  trilha: string[];
  roteamento: PlaygroundSimulateResponse["routing"];
  skills: PlaygroundLoadedSkill[];
  ferramentasDeterministicas: ChamadaFerramentaXRay[];
  ferramentasExternas: ChamadaFerramentaXRay[];
  capacidadesFaltantes: CapacidadeFaltante[];
  guardrails: PlaygroundGuardrailEvent[];
  etapas: EtapaRaioX[];
}

function visaoDaResposta(resposta: PlaygroundSimulateResponse, aoVivo: ExecucaoAoVivo | null | undefined): VisaoRaioX {
  const raioX = montarRaioX(resposta);
  return {
    emExecucao: false,
    status: raioX.status,
    modo: raioX.modo,
    targetAgentId: resposta.targetAgentId,
    effectiveOrganizationId: resposta.effectiveOrganizationId,
    modelo: resposta.modelUsed,
    latenciaMs: Number.isFinite(resposta.latencyMs) ? Math.round(resposta.latencyMs) : null,
    correlationId: raioX.correlationId,
    workflowRunId: raioX.workflowRunId,
    telaVermelhaId: raioX.telaVermelhaId,
    trilha: raioX.trilha,
    roteamento: raioX.roteamento,
    skills: raioX.skills,
    ferramentasDeterministicas: raioX.ferramentasDeterministicas,
    ferramentasExternas: raioX.ferramentasExternas,
    capacidadesFaltantes: raioX.capacidadesFaltantes,
    guardrails: raioX.guardrails,
    etapas: aoVivo ? raioXParcial(aoVivo).etapas : [],
  };
}

function visaoAoVivo(aoVivo: ExecucaoAoVivo): VisaoRaioX {
  const parcial = raioXParcial(aoVivo);
  return {
    emExecucao: parcial.fase === "executando",
    status: null,
    modo: parcial.modo,
    targetAgentId: parcial.targetAgentId,
    effectiveOrganizationId: null,
    modelo: parcial.modelo,
    latenciaMs: null,
    correlationId: parcial.correlationId,
    workflowRunId: null,
    telaVermelhaId: null,
    trilha: parcial.trilha,
    roteamento: parcial.roteamento,
    skills: parcial.skills,
    ferramentasDeterministicas: parcial.ferramentasDeterministicas,
    ferramentasExternas: parcial.ferramentasExternas,
    capacidadesFaltantes: parcial.capacidadesFaltantes,
    guardrails: parcial.guardrails,
    etapas: parcial.etapas,
  };
}

function Cabecalho({ children }: { children?: ReactNode }) {
  return (
    <div className="xr-head">
      <span className="xr-head-title">
        <Activity size={14} /> Raio-X da Execução
      </span>
      <span className="spacer" />
      {children}
    </div>
  );
}

function ChipEmExecucao() {
  return (
    <span className="chip">
      <span className="dot is-green is-pulse" aria-hidden="true" /> Em execução
    </span>
  );
}

function IconeEtapa({ estado }: { estado: EtapaRaioX["estado"] }) {
  if (estado === "running") return <Loader2 size={12} className="spin" aria-label="Em andamento" />;
  if (estado === "ok") return <Check size={12} className="xr-etapa-ok" aria-label="Concluída" />;
  if (estado === "pendente") return <span className="xr-etapa-pendente" aria-label="Pendente" />;
  return <CircleSlash size={12} className="text-3" aria-label="Não concluída" />;
}

export function XRayPanel({ resposta, estado = "vazio", erro, aoVivo, nomeAgente, nomeOrganizacao }: XRayPanelProps) {
  const [fechadas, setFechadas] = useState<Partial<Record<SecaoId, boolean>>>({});
  const alternar = (id: SecaoId) => setFechadas((atual) => ({ ...atual, [id]: !atual[id] }));
  const aberta = (id: SecaoId) => !fechadas[id];

  if (estado === "enviando" || (estado === "streaming" && !aoVivo)) {
    return (
      <>
        <Cabecalho>
          <ChipEmExecucao />
        </Cabecalho>
        <div className="xr-loading" aria-busy="true" aria-label="Carregando Raio-X">
          <div className="skeleton" style={{ width: "62%" }} />
          <div className="skeleton" style={{ width: "84%" }} />
          <div className="skeleton" style={{ width: "48%" }} />
          <div className="skeleton" style={{ width: "72%" }} />
        </div>
      </>
    );
  }

  const parcialComPassos = aoVivo && aoVivo.passos.length > 0 ? aoVivo : null;

  if (estado === "erro" && erro) {
    const interrompido = erro.code === "INTERROMPIDO";
    return (
      <>
        <Cabecalho>
          <span className="chip">
            <span className={`dot ${interrompido ? "is-gray" : "is-red"}`} aria-hidden="true" />
            {interrompido ? "Interrompida" : "Falhou"}
          </span>
        </Cabecalho>
        <div style={{ padding: "4px" }}>
          {interrompido ? (
            <p className="xr-muted">Execução interrompida pelo operador — o Raio-X abaixo mostra o que chegou a rodar.</p>
          ) : (
            <ErrorAlert erro={erro} titulo="A simulação não retornou Raio-X" />
          )}
        </div>
        {parcialComPassos ? (
          <CorpoRaioX
            visao={visaoAoVivo(parcialComPassos)}
            aberta={aberta}
            alternar={alternar}
            nomeAgente={nomeAgente}
            nomeOrganizacao={nomeOrganizacao}
          />
        ) : null}
      </>
    );
  }

  const visao = resposta ? visaoDaResposta(resposta, aoVivo) : estado === "streaming" && aoVivo ? visaoAoVivo(aoVivo) : null;

  if (!visao) {
    return (
      <>
        <Cabecalho />
        <div className="empty">
          <Activity size={20} />
          <span className="empty-title">Nenhuma execução selecionada</span>
          <span>
            Envie uma mensagem ou clique em uma resposta do chat para ver status, trilha de delegação, POPs, ferramentas e
            guardrails.
          </span>
        </div>
      </>
    );
  }

  return (
    <>
      <Cabecalho>{visao.status ? <ChipStatus status={visao.status} /> : <ChipEmExecucao />}</Cabecalho>
      <CorpoRaioX
        visao={visao}
        aberta={aberta}
        alternar={alternar}
        nomeAgente={nomeAgente}
        nomeOrganizacao={nomeOrganizacao}
      />
    </>
  );
}

function CorpoRaioX({
  visao,
  aberta,
  alternar,
  nomeAgente,
  nomeOrganizacao,
}: {
  visao: VisaoRaioX;
  aberta: (id: SecaoId) => boolean;
  alternar: (id: SecaoId) => void;
  nomeAgente?: (agentId: string) => string | null;
  nomeOrganizacao?: (orgId: string) => string | null;
}) {
  const nomeOrgEfetiva = visao.effectiveOrganizationId
    ? (nomeOrganizacao?.(visao.effectiveOrganizationId) ?? null)
    : null;
  const nomeAlvo = visao.targetAgentId ? (nomeAgente?.(visao.targetAgentId) ?? null) : null;
  const totalFerramentas = visao.ferramentasDeterministicas.length + visao.ferramentasExternas.length;
  const ms = visao.latenciaMs;
  const pendente = <span className="text-3">{visao.emExecucao ? "Aguardando…" : "—"}</span>;

  return (
    <>
      {visao.telaVermelhaId ? (
        <div className="alert alert-error xr-tela" role="alert">
          <ShieldAlert size={15} />
          <div className="alert-body">
            <div className="alert-title">Pedido de liberação aberto</div>
            <div>
              Execução pausada para Aprovação Humana — nenhuma Ação Irreversível foi executada.
              {visao.workflowRunId ? (
                <>
                  {" "}
                  Workflow <code>{visao.workflowRunId}</code>.
                </>
              ) : null}
            </div>
            <Link href={linkTelaVermelha(visao.telaVermelhaId)}>
              Abrir pedido de liberação <ArrowRight size={12} />
            </Link>
          </div>
        </div>
      ) : null}

      <Secao id="resumo" titulo="Resumo" aberta={aberta("resumo")} onToggle={alternar}>
        <Propriedade rotulo="Status">{visao.status ? <ChipStatus status={visao.status} /> : <ChipEmExecucao />}</Propriedade>
        <Propriedade rotulo="Modo">
          {visao.modo === null ? pendente : visao.modo === "direto" ? "Teste direto" : "Orquestrador · Ponto Único"}
        </Propriedade>
        <Propriedade rotulo="Alvo">
          {!visao.targetAgentId ? (
            pendente
          ) : nomeAlvo ? (
            <span className="truncate" title={visao.targetAgentId}>
              {nomeAlvo}
            </span>
          ) : (
            <span className="xr-mono">{visao.targetAgentId}</span>
          )}
        </Propriedade>
        {!visao.emExecucao ? (
          <Propriedade rotulo="Organização efetiva">
            {visao.effectiveOrganizationId ? (
              nomeOrgEfetiva ? (
                <span className="truncate" title={visao.effectiveOrganizationId}>
                  {nomeOrgEfetiva}
                </span>
              ) : (
                <span className="xr-mono" title={visao.effectiveOrganizationId}>
                  {visao.effectiveOrganizationId}
                </span>
              )
            ) : (
              <span className="text-3">Não resolvida</span>
            )}
          </Propriedade>
        ) : null}
        <Propriedade rotulo="Modelo usado">
          {visao.modelo ? (
            <span className="xr-mono" title={rotuloModelo(visao.modelo)}>
              {visao.modelo}
            </span>
          ) : visao.emExecucao ? (
            pendente
          ) : (
            <span className="text-3">Sem chamada de modelo</span>
          )}
        </Propriedade>
        {!visao.emExecucao ? (
          <Propriedade rotulo="Latência">
            <span className="xr-num">{ms === null ? "—" : `${ms.toLocaleString("pt-BR")} ms`}</span>
          </Propriedade>
        ) : null}
        <Propriedade rotulo="Correlation id">
          {visao.correlationId ? (
            <>
              <span className="xr-mono" title={visao.correlationId}>
                {visao.correlationId}
              </span>
              <BotaoCopiar valor={visao.correlationId} rotulo="correlation id" />
            </>
          ) : (
            pendente
          )}
        </Propriedade>
        {visao.workflowRunId ? (
          <Propriedade rotulo="Workflow">
            <span className="xr-mono" title={visao.workflowRunId}>
              {visao.workflowRunId}
            </span>
          </Propriedade>
        ) : null}
      </Secao>

      {visao.etapas.length > 0 ? (
        <Secao id="workflow" titulo="Workflow Crítico" aberta={aberta("workflow")} onToggle={alternar}>
          <ol className="xr-etapas" aria-label="Etapas do Workflow Crítico">
            {visao.etapas.map((etapa) => (
              <li key={etapa.stage} className={`xr-etapa is-${etapa.estado}`}>
                <IconeEtapa estado={etapa.estado} />
                <span>{etapa.rotulo}</span>
              </li>
            ))}
          </ol>
        </Secao>
      ) : null}

      <Secao
        id="trilha"
        titulo="Trilha de delegação"
        contagem={visao.trilha.length}
        aberta={aberta("trilha")}
        onToggle={alternar}
      >
        {visao.trilha.length === 0 ? (
          <p className="xr-muted">Aguardando o primeiro agente…</p>
        ) : (
          <nav className="xr-trail" aria-label="Trilha de delegação">
            {visao.trilha.map((passo, indice) => {
              const nome = nomeAgente?.(passo) ?? null;
              const ultimo = indice === visao.trilha.length - 1;
              return (
                <Link
                  key={`${passo}-${indice}`}
                  href={`/agentes/${encodeURIComponent(passo)}`}
                  className={`xr-step${ultimo ? " is-last" : ""}`}
                  title={`Abrir ${nome ?? passo}`}
                >
                  <span className="xr-step-dot">{indice + 1}</span>
                  <span className="xr-step-main">
                    <span className="xr-step-name truncate">{nome ?? passo}</span>
                    {nome ? <span className="xr-step-id truncate">{passo}</span> : null}
                  </span>
                  <ArrowUpRight size={13} className="xr-step-go" aria-hidden="true" />
                </Link>
              );
            })}
          </nav>
        )}
        {visao.roteamento ? (
          <p className="xr-routing">
            <strong>Roteamento</strong> · score{" "}
            <span className="xr-num">
              {visao.roteamento.score.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}
            </span>
            {visao.roteamento.architect ? " · via Arquiteto" : ""}
            {visao.roteamento.motivo ? <> — {visao.roteamento.motivo}</> : null}
          </p>
        ) : null}
      </Secao>

      <Secao
        id="pops"
        titulo="POPs / Skills carregadas"
        contagem={visao.skills.length}
        aberta={aberta("pops")}
        onToggle={alternar}
      >
        {visao.skills.length === 0 ? (
          <p className="xr-muted">
            {visao.emExecucao ? "Nenhum SKILL.md carregado até agora." : "Nenhum SKILL.md carregado nesta execução."}
          </p>
        ) : (
          <div className="xr-list">
            {visao.skills.map((skill) => (
              <div className="xr-item" key={`${skill.agentId}:${skill.name}:${skill.version}`}>
                <FileText size={13} aria-hidden="true" />
                <span className="xr-item-main">
                  <span className="xr-mono" title={skill.name}>
                    {skill.name}
                  </span>
                  <span className="xr-item-sub">
                    v{skill.version} · {skill.agentId}
                  </span>
                </span>
                <span className={CLASSE_ORIGEM_POP[skill.source]}>{ROTULOS_ORIGEM_POP[skill.source]}</span>
              </div>
            ))}
          </div>
        )}
      </Secao>

      <Secao
        id="ferramentas"
        titulo="Ferramentas acionadas"
        contagem={totalFerramentas}
        aberta={aberta("ferramentas")}
        onToggle={alternar}
      >
        {totalFerramentas === 0 ? (
          <p className="xr-muted">
            {visao.emExecucao ? "Nenhuma ferramenta executada até agora." : "Nenhuma ferramenta executada."}
          </p>
        ) : (
          <>
            {visao.ferramentasDeterministicas.length > 0 ? (
              <>
                <div className="xr-group-label">
                  Determinísticas <span className="xr-count">{visao.ferramentasDeterministicas.length}</span>
                </div>
                {visao.ferramentasDeterministicas.map((chamada) => (
                  <ChamadaFerramenta key={chamada.chave} chamada={chamada} />
                ))}
              </>
            ) : null}
            {visao.ferramentasExternas.length > 0 ? (
              <>
                <div className="xr-group-label">
                  Externas <span className="xr-count">{visao.ferramentasExternas.length}</span>
                </div>
                {visao.ferramentasExternas.map((chamada) => (
                  <ChamadaFerramenta key={chamada.chave} chamada={chamada} />
                ))}
              </>
            ) : null}
          </>
        )}
      </Secao>

      {visao.capacidadesFaltantes.length > 0 ? (
        <Secao
          id="capacidades"
          titulo="Capacidades faltantes"
          contagem={visao.capacidadesFaltantes.length}
          aberta={aberta("capacidades")}
          onToggle={alternar}
        >
          <div className="alert alert-warn xr-missing">
            <AlertTriangle size={14} />
            <div className="alert-body">
              <div className="text-2">Sem Concessão de Ferramenta na Organização:</div>
              {visao.capacidadesFaltantes.map((item) => (
                <div key={`${item.agentId}:${item.capacidade}`}>
                  <code>{item.capacidade}</code> <span className="text-3">· {item.agentId}</span>
                </div>
              ))}
              <Link href="/ferramentas">
                Configurar Concessões <ArrowRight size={12} />
              </Link>
            </div>
          </div>
        </Secao>
      ) : null}

      <Secao
        id="guardrails"
        titulo="Guardrails"
        contagem={visao.guardrails.length}
        aberta={aberta("guardrails")}
        onToggle={alternar}
      >
        {visao.guardrails.length === 0 ? (
          <p className="xr-muted">
            {visao.emExecucao ? "Nenhum guardrail acionado até agora." : "Nenhum guardrail acionado."}
          </p>
        ) : (
          <div className="xr-list">
            {visao.guardrails.map((evento, indice) => (
              <div className="xr-item is-top" key={`${evento.guard}-${indice}`}>
                <ShieldCheck size={13} aria-hidden="true" />
                <span className="xr-item-main">
                  <span className="row">
                    <span className="xr-mono">{evento.guard}</span>
                    <span className="xr-item-sub">{evento.agentId}</span>
                  </span>
                  <span className="xr-guard-motivo">{evento.motivo}</span>
                </span>
              </div>
            ))}
          </div>
        )}
      </Secao>
    </>
  );
}
