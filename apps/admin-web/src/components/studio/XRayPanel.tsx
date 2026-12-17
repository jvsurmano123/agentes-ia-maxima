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
  Copy,
  FileText,
  Plug,
  ShieldAlert,
  ShieldCheck,
  Sigma,
} from "lucide-react";
import type { PlaygroundLoadedSkill, PlaygroundSimulateResponse } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { rotuloFerramenta } from "@/lib/deterministic-tools";
import {
  formatarJson,
  linkTelaVermelha,
  montarRaioX,
  ROTULOS_STATUS_SIMULACAO,
  type ChamadaFerramentaXRay,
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

type SecaoId = "resumo" | "trilha" | "pops" | "ferramentas" | "capacidades" | "guardrails";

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
      </summary>
      <div className="xr-tool-body">
        {deterministica ? <span className="text-sm text-2">{rotuloFerramenta(chamada.toolId)}</span> : null}
        <span className="xr-io-label">Input</span>
        <pre className="code-block">{formatarJson(chamada.input)}</pre>
        <span className="xr-io-label">Output</span>
        <pre className="code-block">{formatarJson(chamada.output)}</pre>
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
  /** Estado do turno selecionado (para skeleton e erro). */
  estado?: "vazio" | "enviando" | "ok" | "erro";
  erro?: ApiErrorInfo;
  nomeAgente?: (agentId: string) => string | null;
  nomeOrganizacao?: (orgId: string) => string | null;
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

export function XRayPanel({ resposta, estado = "vazio", erro, nomeAgente, nomeOrganizacao }: XRayPanelProps) {
  const [fechadas, setFechadas] = useState<Partial<Record<SecaoId, boolean>>>({});
  const alternar = (id: SecaoId) => setFechadas((atual) => ({ ...atual, [id]: !atual[id] }));
  const aberta = (id: SecaoId) => !fechadas[id];

  if (estado === "enviando") {
    return (
      <>
        <Cabecalho>
          <span className="chip">
            <span className="dot is-gray is-pulse" aria-hidden="true" /> Executando
          </span>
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

  if (estado === "erro" && erro) {
    return (
      <>
        <Cabecalho>
          <span className="chip">
            <span className="dot is-red" aria-hidden="true" /> Falhou
          </span>
        </Cabecalho>
        <div style={{ padding: "4px" }}>
          <ErrorAlert erro={erro} titulo="A simulação não retornou Raio-X" />
        </div>
      </>
    );
  }

  if (!resposta) {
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

  const raioX = montarRaioX(resposta);
  const nomeOrgEfetiva = resposta.effectiveOrganizationId
    ? (nomeOrganizacao?.(resposta.effectiveOrganizationId) ?? null)
    : null;
  const nomeAlvo = nomeAgente?.(resposta.targetAgentId) ?? null;
  const totalFerramentas = raioX.ferramentasDeterministicas.length + raioX.ferramentasExternas.length;
  const ms = Number.isFinite(resposta.latencyMs) ? Math.round(resposta.latencyMs) : null;

  return (
    <>
      <Cabecalho>
        <ChipStatus status={raioX.status} />
      </Cabecalho>

      {raioX.telaVermelhaId ? (
        <div className="alert alert-error xr-tela" role="alert">
          <ShieldAlert size={15} />
          <div className="alert-body">
            <div className="alert-title">Tela Vermelha aberta</div>
            <div>
              Execução pausada para Aprovação Humana — nenhuma Ação Irreversível foi executada.
              {raioX.workflowRunId ? (
                <>
                  {" "}
                  Workflow <code>{raioX.workflowRunId}</code>.
                </>
              ) : null}
            </div>
            <Link href={linkTelaVermelha(raioX.telaVermelhaId)}>
              Abrir Tela Vermelha <ArrowRight size={12} />
            </Link>
          </div>
        </div>
      ) : null}

      <Secao id="resumo" titulo="Resumo" aberta={aberta("resumo")} onToggle={alternar}>
        <Propriedade rotulo="Status">
          <ChipStatus status={raioX.status} />
        </Propriedade>
        <Propriedade rotulo="Modo">{raioX.modo === "direto" ? "Teste direto" : "Orquestrador · Ponto Único"}</Propriedade>
        <Propriedade rotulo="Alvo">
          {nomeAlvo ? (
            <span className="truncate" title={resposta.targetAgentId}>
              {nomeAlvo}
            </span>
          ) : (
            <span className="xr-mono">{resposta.targetAgentId}</span>
          )}
        </Propriedade>
        <Propriedade rotulo="Organização efetiva">
          {resposta.effectiveOrganizationId ? (
            nomeOrgEfetiva ? (
              <span className="truncate" title={resposta.effectiveOrganizationId}>
                {nomeOrgEfetiva}
              </span>
            ) : (
              <span className="xr-mono" title={resposta.effectiveOrganizationId}>
                {resposta.effectiveOrganizationId}
              </span>
            )
          ) : (
            <span className="text-3">Não resolvida</span>
          )}
        </Propriedade>
        <Propriedade rotulo="Modelo usado">
          {resposta.modelUsed ? (
            <span className="xr-mono" title={rotuloModelo(resposta.modelUsed)}>
              {resposta.modelUsed}
            </span>
          ) : (
            <span className="text-3">Sem chamada de modelo</span>
          )}
        </Propriedade>
        <Propriedade rotulo="Latência">
          <span className="xr-num">{ms === null ? "—" : `${ms.toLocaleString("pt-BR")} ms`}</span>
        </Propriedade>
        <Propriedade rotulo="Correlation id">
          <span className="xr-mono" title={raioX.correlationId}>
            {raioX.correlationId}
          </span>
          <BotaoCopiar valor={raioX.correlationId} rotulo="correlation id" />
        </Propriedade>
        {raioX.workflowRunId ? (
          <Propriedade rotulo="Workflow">
            <span className="xr-mono" title={raioX.workflowRunId}>
              {raioX.workflowRunId}
            </span>
          </Propriedade>
        ) : null}
      </Secao>

      <Secao
        id="trilha"
        titulo="Trilha de delegação"
        contagem={raioX.trilha.length}
        aberta={aberta("trilha")}
        onToggle={alternar}
      >
        <nav className="xr-trail" aria-label="Trilha de delegação">
          {raioX.trilha.map((passo, indice) => {
            const nome = nomeAgente?.(passo) ?? null;
            const ultimo = indice === raioX.trilha.length - 1;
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
        {raioX.roteamento ? (
          <p className="xr-routing">
            <strong>Roteamento</strong> · score{" "}
            <span className="xr-num">
              {raioX.roteamento.score.toLocaleString("pt-BR", { maximumFractionDigits: 2 })}
            </span>
            {raioX.roteamento.architect ? " · via Arquiteto" : ""}
            {raioX.roteamento.motivo ? <> — {raioX.roteamento.motivo}</> : null}
          </p>
        ) : null}
      </Secao>

      <Secao
        id="pops"
        titulo="POPs / Skills carregadas"
        contagem={raioX.skills.length}
        aberta={aberta("pops")}
        onToggle={alternar}
      >
        {raioX.skills.length === 0 ? (
          <p className="xr-muted">Nenhum SKILL.md carregado nesta execução.</p>
        ) : (
          <div className="xr-list">
            {raioX.skills.map((skill) => (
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
          <p className="xr-muted">Nenhuma ferramenta executada.</p>
        ) : (
          <>
            {raioX.ferramentasDeterministicas.length > 0 ? (
              <>
                <div className="xr-group-label">
                  Determinísticas <span className="xr-count">{raioX.ferramentasDeterministicas.length}</span>
                </div>
                {raioX.ferramentasDeterministicas.map((chamada) => (
                  <ChamadaFerramenta key={chamada.chave} chamada={chamada} />
                ))}
              </>
            ) : null}
            {raioX.ferramentasExternas.length > 0 ? (
              <>
                <div className="xr-group-label">
                  Externas <span className="xr-count">{raioX.ferramentasExternas.length}</span>
                </div>
                {raioX.ferramentasExternas.map((chamada) => (
                  <ChamadaFerramenta key={chamada.chave} chamada={chamada} />
                ))}
              </>
            ) : null}
          </>
        )}
      </Secao>

      {raioX.capacidadesFaltantes.length > 0 ? (
        <Secao
          id="capacidades"
          titulo="Capacidades faltantes"
          contagem={raioX.capacidadesFaltantes.length}
          aberta={aberta("capacidades")}
          onToggle={alternar}
        >
          <div className="alert alert-warn xr-missing">
            <AlertTriangle size={14} />
            <div className="alert-body">
              <div className="text-2">Sem Concessão de Ferramenta na Organização:</div>
              {raioX.capacidadesFaltantes.map((item) => (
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
        contagem={raioX.guardrails.length}
        aberta={aberta("guardrails")}
        onToggle={alternar}
      >
        {raioX.guardrails.length === 0 ? (
          <p className="xr-muted">Nenhum guardrail acionado.</p>
        ) : (
          <div className="xr-list">
            {raioX.guardrails.map((evento, indice) => (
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
