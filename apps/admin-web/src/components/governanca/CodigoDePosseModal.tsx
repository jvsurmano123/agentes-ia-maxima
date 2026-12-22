"use client";

import { useState } from "react";
import { Copy, TriangleAlert } from "lucide-react";
import type { MudancaResumo } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { formatarDataHora } from "@/lib/labels";

/**
 * O código só existe nesta janela: não vai para lista, endereço, aviso nem armazenamento.
 * Fechar sem querer (Esc, fundo, X) pede confirmação, porque ele não volta.
 */
export function CodigoDePosseModal({ codigo, mudanca, onClose }: { codigo: string; mudanca: MudancaResumo; onClose: () => void }) {
  const [saindo, setSaindo] = useState(false);
  const [copia, setCopia] = useState<string | null>(null);
  const pessoa = mudanca.pessoa?.nome ?? "A pessoa";

  async function copiar() {
    try {
      await navigator.clipboard.writeText(codigo);
      setCopia("Código copiado.");
    } catch {
      setCopia("Não deu para copiar. Anote o código.");
    }
  }

  return (
    <Modal
      open
      title="Código para provar o número"
      subtitle="Aparece uma única vez."
      size="sm"
      onClose={() => setSaindo(true)}
      footer={
        <>
          <button type="button" className="btn" onClick={() => void copiar()} data-autofocus>
            <Copy size={14} aria-hidden="true" /> Copiar
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Já anotei, fechar
          </button>
        </>
      }
    >
      <div className="form-stack">
        <output className="gov-codigo mono" aria-label="Código">
          {codigo}
        </output>
        <p role="status" className="text-sm text-2">
          {copia}
        </p>
        <p>
          {pessoa} manda este código ao Max {mudanca.tipo === "telefone" ? "pelo número novo" : "pelo próprio número"}
          {mudanca.codigoExpiraEm ? ` até ${formatarDataHora(mudanca.codigoExpiraEm)}` : ""}. A mudança vale 24 h depois.
        </p>
        <p className="text-sm text-2">Passe o código por ligação ou pessoalmente, nunca pelo número antigo.</p>
        {saindo ? (
          <div className="alert alert-warn" role="alert">
            <TriangleAlert size={15} aria-hidden="true" />
            <div className="alert-body">
              O código não aparece de novo. Se fechar sem anotar, será preciso cancelar e pedir outra vez.
              <div className="lib-botoes">
                <button type="button" className="btn btn-sm" onClick={onClose}>
                  Fechar mesmo assim
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
