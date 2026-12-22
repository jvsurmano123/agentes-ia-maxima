import { TriangleAlert } from "lucide-react";
import type { PreviaAgendamentoResponse } from "@maxima/shared-types";
import { contarMensagens, rotuloDestinatario, situacaoPrevia } from "../../lib/rotinas-envio";

/** O que a prévia trouxe: mensagens, dia sem envio ou erro, e quem ficou para o próximo horário. */
export function ConteudoPrevia({ previa, impedimento }: { previa: PreviaAgendamentoResponse; impedimento: string | null }) {
  const situacao = situacaoPrevia(previa);
  const adiadas = previa.adiadas ?? 0;
  return (
    <>
      {situacao === "erro" ? (
        <Alerta
          erro
          titulo="A rotina falhou ao montar a prévia"
          texto={`${previa.erro ?? "A rotina parou antes de terminar."} Nada foi enviado.`}
        />
      ) : null}
      {impedimento && situacao !== "erro" ? <Alerta texto={impedimento} /> : null}
      {(previa.avisos ?? []).map((aviso) => (
        <Alerta key={aviso} texto={aviso} />
      ))}
      {situacao === "vazia" ? (
        <div className="previa-vazia">
          <strong>Nada a enviar agora</strong>
          <p className="text-2">Se a rotina rodasse neste momento, nenhuma mensagem sairia.</p>
          {previa.resumo ? <p className="previa-texto">{previa.resumo}</p> : null}
        </div>
      ) : null}
      {previa.mensagens.length > 0 ? (
        <>
          <p className="text-sm text-2">
            {contarMensagens(previa.mensagens.length)} com os dados de agora. Nada foi enviado e este texto some ao fechar. Telefones e números muito longos aparecem escondidos só aqui.
          </p>
          <ol className="previa-lista">
            {previa.mensagens.map((mensagem, indice) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a lista não muda depois de carregada e a mensagem não tem id.
              <li key={indice} className="previa-mensagem">
                <h3 className="previa-para">
                  {mensagem.titulo ? <span>{mensagem.titulo}</span> : null}
                  <span className={mensagem.titulo ? "text-3" : undefined}>{rotuloDestinatario(mensagem)}</span>
                </h3>
                <p className="previa-texto">{mensagem.texto}</p>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {adiadas > 0 ? (
        <p className="text-sm text-2">
          {previa.mensagens.length > 0 ? "Mais " : ""}
          {adiadas === 1 ? "1 pessoa fica" : `${adiadas} pessoas ficam`} para o próximo horário. Em &quot;Executar agora&quot;, todas
          recebem de uma vez.
        </p>
      ) : null}
    </>
  );
}

export function Alerta({ texto, titulo, erro = false }: { texto: string; titulo?: string; erro?: boolean }) {
  return (
    <div className={`alert ${erro ? "alert-error" : "alert-warn"}`} role={erro ? "alert" : undefined}>
      <TriangleAlert size={15} aria-hidden="true" />
      <div className="alert-body">
        {titulo ? <div className="alert-title">{titulo}</div> : null}
        <div>{texto}</div>
      </div>
    </div>
  );
}
