import { Send } from "lucide-react";
import type { AgendamentoResponse, DestinatariosResposta } from "@maxima/shared-types";
import { descreverCron } from "../../lib/cron";
import { quemRecebe } from "../../lib/rotinas-envio";
import type { StudioResult } from "../../lib/types";
import { ConfirmDialog } from "../ConfirmDialog";
import { AvisoDestinatarios } from "./AvisoDestinatarios";

/** "Executar agora": só libera o botão depois de conferir quem pediu para parar. `consulta` nula = ainda conferindo. */
export function ConfirmarExecucao({
  rotina,
  agente,
  destino,
  consulta,
  motivoOffline,
  onClose,
  onConfirmar,
}: {
  rotina: AgendamentoResponse | null;
  agente: string;
  destino: string | null;
  consulta: StudioResult<DestinatariosResposta> | null;
  motivoOffline: string | null;
  onClose: () => void;
  onConfirmar: (rotina: AgendamentoResponse) => void;
}) {
  return (
    <ConfirmDialog
      open={rotina !== null}
      titulo="Executar e enviar agora?"
      descricao={rotina ? `${agente} · ${descreverCron(rotina.cronExpr)}` : undefined}
      rotuloConfirmar="Executar e enviar"
      icone={<Send size={14} aria-hidden="true" />}
      focoInicial="cancelar"
      bloqueado={motivoOffline !== null || consulta === null}
      motivoBloqueio={motivoOffline ?? "Conferindo quem pediu para parar."}
      onClose={onClose}
      onConfirmar={async () => ({ ok: true, data: rotina, source: "live" })}
      onConcluido={(alvo) => {
        if (alvo) onConfirmar(alvo);
      }}
    >
      <p>
        <strong>As mensagens saem de verdade pelo WhatsApp.</strong> Vale mesmo com a rotina pausada, com o envio bloqueado ou com a
        trava geral desligada.
      </p>
      {rotina ? (
        <dl className="kv">
          <dt>Quem recebe</dt>
          <dd>{quemRecebe(rotina, destino)}</dd>
        </dl>
      ) : null}
      <AvisoDestinatarios consulta={consulta} />
      <p className="text-sm text-2">Para conferir sem enviar, use “Ver prévia” ou “Simular”.</p>
    </ConfirmDialog>
  );
}
