"use client";

import { useState } from "react";
import { ChevronDown, EyeOff, Loader2, Undo2 } from "lucide-react";
import type { AgenteOculto, Equipe } from "@maxima/shared-types";

/**
 * Painel "Agentes ocultos" do Studio (ADR-0012). Restaura o que foi ocultado nesta camada;
 * o que o Modelo Fazenda ocultou só o Modelo restaura.
 */
export function AgentesOcultosPanel({
  ocultos,
  equipe,
  offline,
  restaurando,
  onRestaurar,
}: {
  ocultos: readonly AgenteOculto[];
  equipe: Equipe;
  offline: boolean;
  /** agentId sendo restaurado agora. */
  restaurando: string | null;
  onRestaurar: (agentId: string) => void;
}) {
  const [aberto, setAberto] = useState(false);
  if (ocultos.length === 0) return null;
  const ondeAqui = equipe === "fazenda" ? "nesta fazenda" : equipe === "modelo_fazenda" ? "no Modelo Fazenda" : "na Máxima";

  return (
    <section className="list-group ocultos-panel" aria-label="Agentes ocultos">
      <div className="list-group-header">
        <button
          type="button"
          className={`collapse-btn${aberto ? "" : " is-collapsed"}`}
          aria-label={aberto ? "Recolher agentes ocultos" : "Expandir agentes ocultos"}
          aria-expanded={aberto}
          onClick={() => setAberto((valor) => !valor)}
        >
          <ChevronDown size={14} />
        </button>
        <span className="list-group-title">
          <EyeOff size={13} className="text-3" />
          Agentes ocultos
        </span>
        <span className="list-group-count">{ocultos.length}</span>
        <span className="list-group-sub">· não atendem {ondeAqui}; restaure para voltarem</span>
      </div>
      {aberto
        ? ocultos.map((oculto) => (
            <div key={oculto.agentId} className="list-row is-dim" data-agent-id={oculto.agentId}>
              <EyeOff size={13} className="text-3" />
              <span className="row-id" title={oculto.agentId}>
                {oculto.agentId}
              </span>
              <span className="row-title">{oculto.nome}</span>
              <span className="row-meta">
                <span className="badge">
                  {oculto.ocultoEm === "modelo_fazenda" && equipe === "fazenda" ? "Oculto no Modelo" : `Oculto ${ondeAqui}`}
                </span>
              </span>
              <span className="row-actions is-visible">
                {oculto.podeRestaurar ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={offline || restaurando !== null}
                    onClick={() => onRestaurar(oculto.agentId)}
                  >
                    {restaurando === oculto.agentId ? <Loader2 size={12} className="spin" /> : <Undo2 size={12} />} Restaurar
                  </button>
                ) : (
                  <span className="text-3 text-sm" title="Restaure pela aba Modelo Fazenda do Studio da Máxima.">
                    Só o Modelo restaura
                  </span>
                )}
              </span>
            </div>
          ))
        : null}
    </section>
  );
}
