import type { AgentSource, AgentStatus, Equipe, EstadoHeranca, HerancaAgente } from "@maxima/shared-types";
import { classeHeranca, descricaoHeranca, rotuloHeranca } from "@/lib/equipes";
import { DESCRICOES_ORIGEM_AGENTE, ROTULOS_ORIGEM_AGENTE, ROTULOS_STATUS_AGENTE } from "@/lib/studio";

const COR_STATUS: Record<AgentStatus, string> = { ativo: "is-green", sandbox: "is-amber", inativo: "is-gray" };

/** Ponto de status do agente (ativo verde · sandbox âmbar · inativo cinza). */
export function StatusDot({ status }: { status: AgentStatus }) {
  return <span className={`dot ${COR_STATUS[status]}`} title={ROTULOS_STATUS_AGENTE[status]} aria-label={ROTULOS_STATUS_AGENTE[status]} />;
}

export function StatusAgenteBadge({ status }: { status: AgentStatus }) {
  return (
    <span className="chip">
      <span className={`dot ${COR_STATUS[status]}`} aria-hidden="true" />
      {ROTULOS_STATUS_AGENTE[status]}
    </span>
  );
}

export function OrigemAgenteBadge({ source }: { source: AgentSource }) {
  return (
    <span className={`badge${source === "custom" ? " is-accent" : ""}`} title={DESCRICOES_ORIGEM_AGENTE[source]}>
      {ROTULOS_ORIGEM_AGENTE[source]}
    </span>
  );
}

/**
 * Selo de herança (ADR-0012). Na fazenda: "Herdado do Modelo", "Ajustado nesta fazenda" ou
 * "Exclusivo desta fazenda"; na Máxima e no Modelo: "Padrão", "Ajustado…" ou "Criado…".
 * `ocultarPadrao` esconde o selo neutro (listas longas, onde só o que difere importa).
 */
export function HerancaBadge({
  heranca,
  equipe,
  ocultarPadrao = false,
}: {
  heranca: HerancaAgente;
  equipe: Equipe;
  ocultarPadrao?: boolean;
}) {
  if (ocultarPadrao && heranca.estado === "padrao" && equipe !== "fazenda") return null;
  return (
    <span className={classeHeranca(heranca.estado)} title={descricaoHeranca(heranca, equipe)} data-heranca={heranca.estado}>
      {rotuloHeranca(heranca.estado, equipe)}
    </span>
  );
}

/** Selo de herança de um POP (mesmos rótulos dos agentes). */
export function HerancaPopBadge({ estado, equipe, titulo }: { estado: EstadoHeranca; equipe: Equipe; titulo?: string }) {
  return (
    <span className={classeHeranca(estado)} title={titulo} data-heranca={estado}>
      {rotuloHeranca(estado, equipe)}
    </span>
  );
}
