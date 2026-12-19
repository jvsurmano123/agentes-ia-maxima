"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Layers, Loader2, Save } from "lucide-react";
import type { FazendaImpactada, ImpactoModelo } from "@maxima/shared-types";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { partesDaFazenda, resumoImpacto } from "@/lib/equipes";
import type { ApiErrorInfo } from "@/lib/types";

/**
 * Prévia de impacto antes de salvar no Modelo Fazenda (ADR-0012): quantas fazendas recebem a
 * mudança na hora, quais têm ajuste próprio nas partes alteradas e a opção de aplicar também
 * nelas (apaga o ajuste delas naquelas partes).
 */
export function ImpactoModeloModal({
  open,
  alvo,
  impacto,
  carregando,
  erro,
  salvando,
  hrefFazenda,
  onCancelar,
  onConfirmar,
}: {
  open: boolean;
  /** Onde muda, com a preposição (ex.: "no agente Diretor de Campo", "no POP pop-campo-rotina"). */
  alvo: string;
  impacto: ImpactoModelo | null;
  carregando: boolean;
  erro: ApiErrorInfo | null;
  salvando: boolean;
  /** Link para ver o ajuste de uma fazenda (abre em outra aba, sem perder o rascunho). */
  hrefFazenda?: (fazenda: FazendaImpactada) => string;
  onCancelar: () => void;
  onConfirmar: (aplicarEmTodas: boolean) => void;
}) {
  const [aplicarEmTodas, setAplicarEmTodas] = useState(false);

  useEffect(() => {
    if (open) setAplicarEmTodas(false);
  }, [open]);

  const comAjuste = impacto?.comAjusteProprio ?? [];
  const algumAjustavel = comAjuste.some((fazenda) => !fazenda.oculto);

  return (
    <Modal
      open={open}
      onClose={() => (salvando ? undefined : onCancelar())}
      size="md"
      title="Salvar no Modelo Fazenda?"
      subtitle={`A mudança ${alvo} vale na hora para as fazendas que seguem o Modelo.`}
      footer={
        <>
          <button type="button" className="btn" onClick={onCancelar} disabled={salvando}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => onConfirmar(aplicarEmTodas)}
            disabled={salvando || carregando || !impacto}
            data-autofocus
          >
            {salvando ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            {aplicarEmTodas ? " Salvar e aplicar em todas" : " Salvar no Modelo"}
          </button>
        </>
      }
    >
      <div className="form-stack">
        {carregando ? (
          <div className="row text-2" style={{ gap: 8 }}>
            <Loader2 size={14} className="spin" /> Calculando o impacto nas fazendas…
          </div>
        ) : erro ? (
          <ErrorAlert erro={erro} titulo="Não foi possível calcular o impacto" />
        ) : impacto ? (
          <>
            <div className="alert alert-info">
              <Layers size={14} />
              <div className="alert-body">
                <strong>{resumoImpacto(impacto)}</strong>
                {impacto.recebem.length > 0 ? (
                  <div className="text-2 text-sm" style={{ marginTop: 2 }}>
                    Recebem por inteiro: {impacto.recebem.map((fazenda) => fazenda.nome).join(", ")}.
                  </div>
                ) : null}
              </div>
            </div>
            {comAjuste.length > 0 ? (
              <div className="stack-sm">
                <div className="field-label">Fazendas com ajuste próprio</div>
                <div className="card impacto-lista">
                  {comAjuste.map((fazenda) => (
                    <div key={fazenda.organizationId} className="card-row is-compact">
                      <div className="card-row-main">
                        <div className="card-row-title">{fazenda.nome}</div>
                        <div className="card-row-desc">{partesDaFazenda(fazenda)}</div>
                      </div>
                      {hrefFazenda ? (
                        <a
                          className="btn btn-sm btn-ghost"
                          href={hrefFazenda(fazenda)}
                          target="_blank"
                          rel="noreferrer"
                          title="Abrir esta fazenda em outra aba"
                        >
                          <ExternalLink size={12} /> Ver
                        </a>
                      ) : null}
                    </div>
                  ))}
                </div>
                {algumAjustavel ? (
                  <label className="check impacto-aplicar">
                    <input
                      type="checkbox"
                      checked={aplicarEmTodas}
                      onChange={(event) => setAplicarEmTodas(event.target.checked)}
                      disabled={salvando}
                    />
                    <span className="grow">
                      <strong>Aplicar também nelas</strong>
                      <span className="text-2 text-sm" style={{ display: "block" }}>
                        Apaga o ajuste próprio dessas fazendas nas partes alteradas: elas passam a seguir o Modelo. Fazendas
                        que ocultaram o agente continuam sem ele.
                      </span>
                    </span>
                  </label>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
