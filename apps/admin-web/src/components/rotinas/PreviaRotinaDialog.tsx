"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FlaskConical, Info, Loader2, RefreshCw, Send, TriangleAlert } from "lucide-react";
import type { AgendamentoResponse, PreviaAgendamentoResponse } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import { descreverCron } from "@/lib/cron";
import {
  AVISO_TRAVA_GERAL,
  avisoEnsaio,
  avisoModoEnvio,
  contarMensagens,
  prepararLiberacao,
  quemRecebe,
  rotuloDestinatario,
  situacaoPrevia,
  type AvisoEnvio,
  type ModoLiberavel,
} from "@/lib/rotinas-envio";
import type { ApiErrorInfo } from "@/lib/types";

type Fase =
  | { tipo: "carregando" }
  | { tipo: "erro"; erro: ApiErrorInfo }
  | { tipo: "pronta"; previa: PreviaAgendamentoResponse };

/**
 * Prévia de uma Rotina e, a partir dela, a liberação do envio.
 *
 * O texto das mensagens vive só no estado deste componente: a página o monta ao abrir e o
 * desmonta ao fechar. Não passe a prévia para cima, para cache nem para log.
 */
export function PreviaRotinaDialog({
  orgId,
  rotina,
  agente,
  destino,
  onClose,
  onRecarregar,
  onLiberada,
}: {
  orgId: string;
  /** Sempre o registro atual da lista: é dele que saem o horário e o destino da confirmação. */
  rotina: AgendamentoResponse;
  agente: string;
  destino: string | null;
  onClose: () => void;
  onRecarregar: () => Promise<void>;
  onLiberada: (modo: ModoLiberavel, atualizada: AgendamentoResponse | null) => void;
}) {
  const [fase, setFase] = useState<Fase>({ tipo: "carregando" });
  const [confirmando, setConfirmando] = useState<ModoLiberavel | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState<(AvisoEnvio & { pedirNovaPrevia: boolean }) | null>(null);
  const conteudoRef = useRef<HTMLDivElement>(null);
  const vivo = useRef(true);
  const iniciou = useRef(false);

  const gerar = useCallback(async () => {
    setFase({ tipo: "carregando" });
    setConfirmando(null);
    setFalha(null);
    const resposta = await api.previaAgendamento(orgId, rotina.id);
    if (!vivo.current) return;
    setFase(resposta.ok ? { tipo: "pronta", previa: resposta.data } : { tipo: "erro", erro: resposta.error });
    // A lista pode estar atrasada: a confirmação precisa mostrar o mesmo horário e destino da prévia.
    if (resposta.ok && resposta.data.versao !== rotina.versao) void onRecarregar();
  }, [orgId, rotina.id, rotina.versao, onRecarregar]);

  useEffect(() => {
    vivo.current = true;
    if (!iniciou.current) {
      iniciou.current = true;
      void gerar();
    }
    return () => {
      vivo.current = false;
    };
  }, [gerar]);

  /** Trocar de etapa tira o botão clicado da tela; o foco vai para o conteúdo novo. */
  function irPara(etapa: ModoLiberavel | null) {
    setFalha(null);
    setConfirmando(etapa);
    conteudoRef.current?.focus();
  }

  async function confirmar(modo: ModoLiberavel, previa: PreviaAgendamentoResponse) {
    const revisao = prepararLiberacao(rotina, previa, modo);
    if (enviando || !revisao.ok) return;
    setEnviando(true);
    setFalha(null);
    const resposta = await api.mudarModoEnvioAgendamento(orgId, rotina.id, revisao.pedido);
    if (!vivo.current) return;
    setEnviando(false);
    if (resposta.ok) {
      onLiberada(modo, resposta.data);
      return;
    }
    setFalha(avisoModoEnvio(resposta.error, modo));
    conteudoRef.current?.focus();
    if (resposta.error.status === null || resposta.error.status === 409 || resposta.error.status >= 500) void onRecarregar();
  }

  const previa = fase.tipo === "pronta" ? fase.previa : null;
  const adiadas = previa?.adiadas ?? 0;
  const situacao = previa ? situacaoPrevia(previa) : null;
  const revisao = previa ? prepararLiberacao(rotina, previa, "real") : null;
  const liberavel = revisao?.ok === true && !falha?.pedirNovaPrevia;
  const carregando = fase.tipo === "carregando";

  const novaPrevia = (principal: boolean) => (
    <button
      type="button"
      className={`btn${principal ? " btn-primary" : ""}`}
      onClick={() => {
        conteudoRef.current?.focus();
        void gerar();
      }}
      disabled={enviando}
    >
      <RefreshCw size={14} aria-hidden="true" /> Gerar outra prévia
    </button>
  );

  let rodape = (
    <button type="button" className="btn" onClick={onClose}>
      Fechar
    </button>
  );
  if (previa && confirmando) {
    rodape = (
      <>
        <button type="button" className="btn" onClick={() => irPara(null)} disabled={enviando}>
          Voltar à prévia
        </button>
        {liberavel ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void confirmar(confirmando, previa)}
            disabled={enviando}
          >
            {enviando ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : confirmando === "real" ? (
              <Send size={14} aria-hidden="true" />
            ) : (
              <FlaskConical size={14} aria-hidden="true" />
            )}
            {confirmando === "real" ? "Liberar envio" : "Deixar só em simulação"}
          </button>
        ) : (
          novaPrevia(true)
        )}
      </>
    );
  } else if (!carregando) {
    rodape = liberavel ? (
      <>
        <button type="button" className="btn" onClick={onClose}>
          Fechar
        </button>
        {novaPrevia(false)}
        <button type="button" className="btn" onClick={() => irPara("simulacao")} aria-label="Só simular no horário">
          <FlaskConical size={14} aria-hidden="true" /> Só simular
        </button>
        <button type="button" className="btn btn-primary" onClick={() => irPara("real")}>
          <Send size={14} aria-hidden="true" /> {rotina.modoEnvio === "real" ? "Liberar de novo" : "Liberar envio"}
        </button>
      </>
    ) : (
      <>
        <button type="button" className="btn" onClick={onClose}>
          Fechar
        </button>
        {novaPrevia(true)}
      </>
    );
  }

  const aviso = fase.tipo === "erro" ? avisoEnsaio(fase.erro, "previa") : null;

  return (
    <Modal
      open
      title={
        confirmando === "real" ? "Liberar o envio desta rotina?" : confirmando === "simulacao" ? "Só simular no horário?" : "Prévia da rotina"
      }
      subtitle={`${agente} · ${descreverCron(rotina.cronExpr)}`}
      size="lg"
      onClose={() => (enviando ? undefined : onClose())}
      footer={rodape}
    >
      <div ref={conteudoRef} tabIndex={-1} className="stack previa-conteudo">
        <p role="status" className="sr-only">
          {carregando
            ? "Montando a prévia."
            : previa && situacao !== "erro"
              ? `Prévia pronta. ${contarMensagens(previa.mensagens.length)}.`
              : ""}
        </p>

        {carregando ? (
          <div className="previa-espera" aria-hidden="true">
            <Loader2 size={18} className="spin" />
            <span>
              <strong>Montando a prévia…</strong>
              <span className="text-2">Pode levar até 2 minutos. Nada é enviado.</span>
            </span>
          </div>
        ) : null}

        {fase.tipo === "erro" && aviso ? <ErrorAlert erro={{ ...fase.erro, mensagem: aviso.mensagem }} titulo={aviso.titulo} /> : null}

        {previa && !confirmando ? (
          <>
            {situacao === "erro" ? (
              <Alerta
                erro
                titulo="A rotina falhou ao montar a prévia"
                texto={`${previa.erro ?? "A rotina parou antes de terminar."} Nada foi enviado.`}
              />
            ) : null}
            {revisao && !revisao.ok && situacao !== "erro" ? <Alerta texto={revisao.mensagem} /> : null}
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
                {adiadas > 0 ? (
                  <p className="text-sm text-2">
                    {adiadas === 1 ? "Mais 1 pessoa fica" : `Mais ${adiadas} pessoas ficam`} para o próximo horário. Em
                    &quot;Executar agora&quot;, todas recebem de uma vez.
                  </p>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}

        {previa && confirmando ? (
          <>
            {falha ? (
              <Alerta erro titulo={falha.titulo} texto={falha.mensagem} />
            ) : revisao && !revisao.ok ? (
              <Alerta texto={revisao.mensagem} />
            ) : null}
            {/* Sem poder liberar, a explicação do que "passa a sair" só confunde. */}
            {liberavel ? (
              <>
                <p>
                  {confirmando === "real"
                    ? "As mensagens desta rotina passam a sair sozinhas pelo WhatsApp, sem ninguém conferir antes de cada envio."
                    : "No horário, a rotina roda inteira sem enviar nada. Só a contagem fica na Auditoria."}
                </p>
                <dl className="kv">
                  <dt>{confirmando === "real" ? "Quem recebe" : "Quem receberia"}</dt>
                  <dd>{quemRecebe(rotina, destino)}</dd>
                  <dt>Quando</dt>
                  <dd>
                    {descreverCron(rotina.cronExpr)} (fuso {rotina.timezone})
                  </dd>
                  <dt>Nesta prévia</dt>
                  <dd>{contarMensagens(previa.mensagens.length)}</dd>
                </dl>
                {previa.mensagens.length === 0 ? (
                  <Alerta texto="A prévia não trouxe nenhuma mensagem, então você ainda não viu um exemplo do texto." />
                ) : null}
                {!rotina.ativo ? <Alerta texto="Esta rotina está pausada. Ela só roda no horário depois de ativada." /> : null}
                {confirmando === "real" ? (
                  <div className="alert alert-info">
                    <Info size={15} aria-hidden="true" />
                    <div className="alert-body stack-sm">
                      <div>O texto é montado na hora, com os dados do dia, e pode sair diferente da prévia.</div>
                      <div>{AVISO_TRAVA_GERAL}</div>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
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
