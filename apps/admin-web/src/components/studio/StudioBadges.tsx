import type { AgentSource, AgentStatus } from "@maxima/shared-types";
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
