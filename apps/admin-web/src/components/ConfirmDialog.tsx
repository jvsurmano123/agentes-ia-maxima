"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { Modal } from "./Modal";
import { ErrorAlert } from "./ErrorAlert";
import type { ApiErrorInfo, StudioResult } from "@/lib/types";

/**
 * Confirmação de ação destrutiva (Linear): título com o alvo, descrição do efeito, botão
 * vermelho à direita. Mantém o diálogo aberto e mostra o erro REAL do servidor se falhar.
 */
export function ConfirmDialog<T>({
  open,
  titulo,
  descricao,
  rotuloConfirmar = "Remover",
  icone,
  bloqueado = false,
  motivoBloqueio,
  focoInicial = "confirmar",
  onConfirmar,
  onConcluido,
  onClose,
  children,
}: {
  open: boolean;
  titulo: ReactNode;
  descricao?: ReactNode;
  rotuloConfirmar?: string;
  /** Ícone do botão de confirmar (padrão: lixeira). */
  icone?: ReactNode;
  bloqueado?: boolean;
  motivoBloqueio?: string;
  /** `cancelar` quando um Enter sem querer teria efeito fora do sistema (ex.: enviar mensagem). */
  focoInicial?: "confirmar" | "cancelar";
  onConfirmar: () => Promise<StudioResult<T>>;
  onConcluido: (data: T) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);

  useEffect(() => {
    if (open) setErro(null);
  }, [open]);

  async function confirmar() {
    if (enviando || bloqueado) return;
    setEnviando(true);
    setErro(null);
    const resultado = await onConfirmar();
    setEnviando(false);
    if (!resultado.ok) {
      setErro(resultado.error);
      return;
    }
    onConcluido(resultado.data);
  }

  return (
    <Modal
      open={open}
      title={titulo}
      subtitle={descricao}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={enviando}
            data-autofocus={focoInicial === "cancelar" ? true : undefined}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void confirmar()}
            disabled={enviando || bloqueado}
            title={bloqueado ? motivoBloqueio : undefined}
            data-autofocus={focoInicial === "confirmar" ? true : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : (icone ?? <Trash2 size={14} />)}
            {rotuloConfirmar}
          </button>
        </>
      }
    >
      <div className="form-stack">
        {children}
        {erro ? <ErrorAlert erro={erro} /> : null}
        {!children && !erro ? <p className="text-2 text-sm">Esta ação não pode ser desfeita.</p> : null}
      </div>
    </Modal>
  );
}
