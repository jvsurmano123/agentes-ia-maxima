"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Loader2, Send } from "lucide-react";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import type { ApiErrorInfo } from "@/lib/types";

/** Sessão que envia a mensagem de teste (Número da Máxima ou número legado). */
export interface AlvoTesteEnvio {
  orgId: string;
  sessionName: string;
  /** Destino sugerido (ex.: o próprio número conectado). */
  destinoPadrao?: string | null;
}

/** Envia uma mensagem real pelo número para confirmar que a saída funciona. */
export function TestarEnvioModal({
  alvo,
  bloqueado,
  onClose,
  onEnviado,
}: {
  alvo: AlvoTesteEnvio | null;
  bloqueado: boolean;
  onClose: () => void;
  onEnviado: (destino: string) => void;
}) {
  const [destino, setDestino] = useState("");
  const [texto, setTexto] = useState("");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!alvo) return;
    setDestino(alvo.destinoPadrao ?? "");
    setTexto("");
    setErroLocal(null);
    setErroApi(null);
  }, [alvo]);

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!alvo || enviando || bloqueado) return;
    const limpo = destino.trim();
    if (limpo.length < 8) {
      setErroLocal("Informe um número com DDI + DDD (ex.: 5562999990000) ou o ID de um grupo (@g.us).");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const res = await api.testarEnvioWhatsapp(alvo.orgId, alvo.sessionName, {
      destino: limpo,
      ...(texto.trim() ? { texto: texto.trim() } : {}),
    });
    setEnviando(false);
    if (!res.ok) {
      setErroApi(res.error);
      return;
    }
    onEnviado(limpo);
  }

  return (
    <Modal
      open={alvo !== null}
      title={alvo ? `Testar envio · ${alvo.sessionName}` : "Testar envio"}
      subtitle="Envia uma mensagem real pelo número conectado para confirmar que a saída funciona."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="submit" form="form-testar-envio" className="btn btn-primary" disabled={enviando || bloqueado}>
            {enviando ? <Loader2 size={14} className="spin" /> : <Send size={13} />}
            Enviar teste
          </button>
        </>
      }
    >
      <form id="form-testar-envio" className="form-stack" onSubmit={enviar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="teste-destino" className="field-label">
            Telefone ou grupo de destino <span className="req">*</span>
          </label>
          <input
            id="teste-destino"
            className="input input-mono"
            value={destino}
            onChange={(event) => {
              setDestino(event.target.value);
              setErroLocal(null);
            }}
            placeholder="5562999990000 ou 120363...@g.us"
            autoComplete="off"
            disabled={enviando}
            data-autofocus
          />
        </div>
        <div className="field">
          <label htmlFor="teste-texto" className="field-label">
            Mensagem (opcional)
          </label>
          <textarea
            id="teste-texto"
            className="textarea"
            rows={3}
            value={texto}
            onChange={(event) => setTexto(event.target.value)}
            placeholder="Deixe vazio para enviar a mensagem padrão de verificação."
            disabled={enviando}
          />
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
