import { CheckCircle2, Loader2 } from "lucide-react";
import type { DestinatariosResposta } from "@maxima/shared-types";
import { avisosDestinatarios } from "../../lib/envios";
import type { StudioResult } from "../../lib/types";
import { Alerta } from "./ConteudoPrevia";

/** Antes de "Executar agora": quem pediu para parar ou pausou. `null` = ainda conferindo. */
export function AvisoDestinatarios({ consulta }: { consulta: StudioResult<DestinatariosResposta> | null }) {
  if (consulta === null) {
    return (
      <p className="row text-2" role="status">
        <Loader2 size={14} className="spin" aria-hidden="true" /> Conferindo quem pediu para parar…
      </p>
    );
  }
  if (!consulta.ok) {
    return (
      <Alerta
        erro
        titulo="Não deu para conferir quem pediu para parar"
        texto="Pode haver gente que não quer mensagem. Se enviar agora, elas também recebem."
      />
    );
  }
  const avisos = avisosDestinatarios(consulta.data);
  if (avisos.length === 0) {
    return (
      <p className="row text-2" role="status">
        <CheckCircle2 size={14} className="text-green" aria-hidden="true" /> Ninguém que recebe pediu para parar ou pausou.
      </p>
    );
  }
  return (
    <div role="alert">
      <Alerta titulo="Há quem não quer mensagem" texto={`${avisos.join(" ")} Se enviar agora, elas recebem mesmo assim.`} />
    </div>
  );
}
