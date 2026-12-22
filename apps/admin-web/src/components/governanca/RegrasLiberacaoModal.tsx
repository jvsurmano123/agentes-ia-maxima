"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import type { ConfiguracaoLiberacaoResposta, PapelResponsavel } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { api } from "@/lib/api";
import { comErroHonesto } from "@/lib/liberacoes";
import { PAPEIS_DA_LIBERACAO, formRegrasDe, lerRegras, type FormRegras } from "@/lib/mudancas";
import type { ApiErrorInfo } from "@/lib/types";

const PRAZOS = [
  { campo: "lembrete", rotulo: "Lembrar em (min)" },
  { campo: "subida", rotulo: "Subir em (min)" },
  { campo: "expiracao", rotulo: "Vencer em (min)" },
] as const;

/** Monte só quando abrir: o formulário nasce da configuração atual. */
export function RegrasLiberacaoModal({
  config,
  orgId,
  onClose,
  onPedida,
}: {
  config: ConfiguracaoLiberacaoResposta;
  orgId: string;
  onClose: () => void;
  onPedida: () => void;
}) {
  const [form, setForm] = useState<FormRegras>(() => formRegrasDe(config));
  const [erros, setErros] = useState<string[]>([]);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (erros.length > 0) document.getElementById("regras-erros")?.scrollIntoView({ block: "nearest" });
  }, [erros]);

  function alternar(papel: PapelResponsavel, id: string) {
    setForm((atual) => {
      const ids = atual.responsaveis[papel];
      const novos = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
      return { ...atual, responsaveis: { ...atual.responsaveis, [papel]: novos } };
    });
  }

  async function enviar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando) return;
    const lido = lerRegras(config, form);
    setErroApi(null);
    setErros(lido.ok ? [] : lido.erros);
    if (!lido.ok) return;
    setEnviando(true);
    const resposta = await comErroHonesto(api.proporMudanca(orgId, lido.mudanca));
    setEnviando(false);
    if (resposta.ok) onPedida();
    else setErroApi(resposta.error);
  }

  return (
    <Modal
      open
      title="Pedir mudança de regras"
      subtitle="Só vale depois que outro operador com Nível 4 da Máxima confirmar."
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="submit" form="form-regras" className="btn btn-primary" disabled={enviando}>
            {enviando ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null} Pedir mudança
          </button>
        </>
      }
    >
      <form id="form-regras" className="form-stack" onSubmit={enviar} noValidate>
        {PAPEIS_DA_LIBERACAO.map(({ papel, rotulo, daMaxima }) => {
          const opcoes = config.candidatos.filter(
            (item) => item.interna === daMaxima || form.responsaveis[papel].includes(item.pessoa.id),
          );
          return (
            <fieldset key={papel} className="field gov-fieldset">
              <legend className="field-label">{rotulo}</legend>
              {opcoes.length === 0 ? (
                <p className="field-hint">Ninguém cadastrado para escolher.</p>
              ) : (
                <div className="chip-select">
                  {opcoes.map(({ pessoa, nivel, verificado }) => (
                    <button
                      key={pessoa.id}
                      type="button"
                      className="chip"
                      aria-pressed={form.responsaveis[papel].includes(pessoa.id)}
                      disabled={enviando}
                      onClick={() => alternar(papel, pessoa.id)}
                    >
                      {pessoa.nome} · Nível {nivel}
                      {verificado ? "" : " · não verificado"}
                    </button>
                  ))}
                </div>
              )}
            </fieldset>
          );
        })}
        <div className="field">
          <label className="field-label" htmlFor="regras-limite">
            Pedir duas pessoas acima de (R$)
          </label>
          <input
            id="regras-limite"
            className="input"
            inputMode="decimal"
            value={form.limite}
            disabled={enviando}
            onChange={(event) => setForm((atual) => ({ ...atual, limite: event.target.value }))}
          />
        </div>
        <div className="gov-prazos">
          {PRAZOS.map(({ campo, rotulo }) => (
            <div className="field" key={campo}>
              <label className="field-label" htmlFor={`regras-${campo}`}>
                {rotulo}
              </label>
              <input
                id={`regras-${campo}`}
                className="input"
                inputMode="numeric"
                value={form[campo]}
                disabled={enviando}
                onChange={(event) => setForm((atual) => ({ ...atual, [campo]: event.target.value }))}
              />
            </div>
          ))}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="regras-motivo">
            Motivo
          </label>
          <textarea
            id="regras-motivo"
            className="textarea"
            rows={2}
            maxLength={400}
            value={form.justificativa}
            disabled={enviando}
            onChange={(event) => setForm((atual) => ({ ...atual, justificativa: event.target.value }))}
          />
        </div>
        {erros.length > 0 ? (
          <div id="regras-erros" className="alert alert-error" role="alert">
            <ul className="alert-body">
              {erros.map((erro) => (
                <li key={erro}>{erro}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
      </form>
    </Modal>
  );
}
