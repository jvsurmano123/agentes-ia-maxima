"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { mascararContato, type NovaMudancaEntrada, type PapelResponse } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import { comErroHonesto } from "@/lib/liberacoes";
import { erroJustificativa, lerTelefoneNovo } from "@/lib/mudancas";
import type { ApiErrorInfo } from "@/lib/types";

type Pessoa = { id: string; nome: string };
export type PedidoMudanca =
  | { tipo: "telefone"; pessoa: Pessoa; telefoneAtual: string }
  | { tipo: "nivel4"; pessoa: Pessoa; papeis: PapelResponse[] }
  | { tipo: "carteira4"; pessoa: Pessoa; carteiraDe: string; organizacao: string };

const TITULOS: Record<PedidoMudanca["tipo"], string> = {
  telefone: "Verificar ou trocar número",
  nivel4: "Pedir Nível 4",
  carteira4: "Pedir Nível 4 na Carteira",
};

export function PedirMudancaModal({
  pedido,
  orgId,
  offline,
  onClose,
  onPedida,
}: {
  pedido: PedidoMudanca | null;
  orgId: string;
  offline: boolean;
  onClose: () => void;
  onPedida: () => void;
}) {
  const [telefone, setTelefone] = useState("");
  const [papelId, setPapelId] = useState("");
  const [justificativa, setJustificativa] = useState("");
  const [erros, setErros] = useState<{ alvo?: string; motivo?: string }>({});
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!pedido) return;
    setTelefone("");
    setPapelId(pedido.tipo === "nivel4" && pedido.papeis.length === 1 ? pedido.papeis[0]!.id : "");
    setJustificativa("");
    setErros({});
    setErroApi(null);
  }, [pedido]);

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pedido || enviando || offline) return;
    const motivo = erroJustificativa(justificativa) ?? undefined;
    const base = { usuarioId: pedido.pessoa.id, justificativa: justificativa.trim() };
    let alvo: string | undefined;
    let entrada: NovaMudancaEntrada | null = null;
    if (pedido.tipo === "telefone") {
      const lido = lerTelefoneNovo(telefone);
      if (lido.ok) entrada = { tipo: "telefone", ...base, telefoneNovo: lido.telefone };
      else alvo = lido.erro;
    } else if (pedido.tipo === "nivel4") {
      if (papelId) entrada = { tipo: "nivel4", ...base, papelId };
      else alvo = "Escolha o Papel de Nível 4.";
    } else {
      entrada = { tipo: "carteira4", ...base, carteiraDe: pedido.carteiraDe };
    }
    setErros({ ...(alvo ? { alvo } : {}), ...(motivo ? { motivo } : {}) });
    setErroApi(null);
    if (!entrada || motivo) {
      document.getElementById(alvo ? "mudanca-alvo" : "mudanca-motivo")?.focus();
      return;
    }
    setEnviando(true);
    const resposta = await comErroHonesto(api.proporMudanca(orgId, entrada));
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onPedida();
  }

  return (
    <Modal
      open={pedido !== null}
      title={pedido ? TITULOS[pedido.tipo] : ""}
      subtitle={pedido ? `${pedido.pessoa.nome}${pedido.tipo === "carteira4" ? ` em ${pedido.organizacao}` : ""}` : undefined}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="submit" form="form-mudanca" className="btn btn-primary" disabled={enviando || offline}>
            {enviando ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null} Pedir
          </button>
        </>
      }
    >
      <form id="form-mudanca" className="form-stack" onSubmit={enviar} noValidate>
        <p>
          Outro operador confirma. Depois a pessoa prova o número por mensagem, e a mudança vale 24 h mais tarde.
        </p>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        {pedido?.tipo === "telefone" ? (
          <>
            <p className="text-2">
              Número atual: <span className="mono">{mascararContato(pedido.telefoneAtual)}</span>
            </p>
            <div className="field">
              <label className="field-label" htmlFor="mudanca-alvo">
                Número
              </label>
              <input
                id="mudanca-alvo"
                className={`input input-mono${erros.alvo ? " is-invalid" : ""}`}
                inputMode="tel"
                autoComplete="off"
                value={telefone}
                onChange={(event) => setTelefone(event.target.value)}
                disabled={enviando}
                aria-invalid={erros.alvo ? true : undefined}
                aria-describedby={erros.alvo ? "mudanca-alvo-erro" : "mudanca-alvo-dica"}
              />
              {erros.alvo ? null : (
                <p className="field-hint" id="mudanca-alvo-dica">
                  Com DDI (55) e DDD. Para só verificar, digite o número atual.
                </p>
              )}
            </div>
          </>
        ) : null}
        {pedido?.tipo === "nivel4" ? (
          <div className="field">
            <label className="field-label" htmlFor="mudanca-alvo">
              Papel de Nível 4
            </label>
            <select
              id="mudanca-alvo"
              className="select"
              value={papelId}
              onChange={(event) => setPapelId(event.target.value)}
              disabled={enviando}
              aria-invalid={erros.alvo ? true : undefined}
              aria-describedby={erros.alvo ? "mudanca-alvo-erro" : undefined}
            >
              <option value="">{pedido.papeis.length === 0 ? "Nenhum Papel de Nível 4 cadastrado" : "Selecione…"}</option>
              {pedido.papeis.map((papel) => (
                <option key={papel.id} value={papel.id}>
                  {papel.nome}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {erros.alvo ? (
          <p className="field-error" id="mudanca-alvo-erro" role="alert">
            {erros.alvo}
          </p>
        ) : null}
        <div className="field">
          <label className="field-label" htmlFor="mudanca-motivo">
            Motivo
          </label>
          <textarea
            id="mudanca-motivo"
            className={`textarea${erros.motivo ? " is-invalid" : ""}`}
            rows={3}
            maxLength={400}
            value={justificativa}
            onChange={(event) => setJustificativa(event.target.value)}
            disabled={enviando}
            aria-invalid={erros.motivo ? true : undefined}
            aria-describedby={erros.motivo ? "mudanca-motivo-erro" : undefined}
          />
          {erros.motivo ? (
            <p className="field-error" id="mudanca-motivo-erro" role="alert">
              {erros.motivo}
            </p>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
