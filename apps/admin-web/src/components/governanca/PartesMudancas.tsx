/** Partes sem estado das mudanças que pedem dois operadores. */
import { Check, Clock, X } from "lucide-react";
import type { MudancaResumo } from "@maxima/shared-types";
import { SITUACOES_MUDANCA } from "@/lib/mudancas";
import { formatarDataHora } from "@/lib/labels";

/** Por que o botão "Confirmar" não aparece para este operador, ou o que falta agora. */
export function proximoPasso(mudanca: MudancaResumo): string {
  if (mudanca.situacao === "aguardando_posse") {
    return `Falta a pessoa mandar o código ao Max${mudanca.codigoExpiraEm ? ` até ${formatarDataHora(mudanca.codigoExpiraEm)}` : ""}.`;
  }
  if (mudanca.situacao === "em_espera") return `Vale a partir de ${formatarDataHora(mudanca.valeEm)}.`;
  return mudanca.possoConfirmar ? "Confira e confirme." : "Outro operador com Nível 4 precisa confirmar.";
}

export function ItemMudanca({
  mudanca,
  offline,
  onConfirmar,
  onCancelar,
}: {
  mudanca: MudancaResumo;
  offline: boolean;
  onConfirmar: () => void;
  onCancelar: () => void;
}) {
  const nome = mudanca.pessoa?.nome ?? "regras da liberação";
  return (
    <li className="op-item">
      <div className="op-item-corpo">
        <strong>{mudanca.pessoa?.nome ?? "Regras da liberação"}</strong>
        <span>{mudanca.resumo}</span>
        <span className="text-3">
          Pedido por {mudanca.propostaPor} em {formatarDataHora(mudanca.criadaEm)}
          {mudanca.confirmadaPor ? ` · confirmado por ${mudanca.confirmadaPor}` : ""}
        </span>
        <span>{proximoPasso(mudanca)}</span>
      </div>
      <div className="op-item-acoes">
        <span className="badge op-selo is-amber">
          <Clock size={12} aria-hidden="true" /> {SITUACOES_MUDANCA[mudanca.situacao]}
        </span>
        <span className="lib-botoes">
          <button type="button" className="btn btn-sm" disabled={offline} aria-label={`Cancelar a mudança de ${nome}`} onClick={onCancelar}>
            <X size={12} aria-hidden="true" /> Cancelar
          </button>
          {mudanca.situacao === "aguardando_confirmacao" && mudanca.possoConfirmar ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={offline}
              aria-label={`Confirmar a mudança de ${nome}`}
              onClick={onConfirmar}
            >
              <Check size={12} aria-hidden="true" /> Confirmar
            </button>
          ) : null}
        </span>
      </div>
    </li>
  );
}
