"use client";

import { ArrowUpFromLine, GitBranch, Layers, Loader2, RotateCcw, Store } from "lucide-react";
import type { EffectiveAgent, Equipe } from "@maxima/shared-types";
import { partesAjustadas, rotuloVoltar, temAjuste } from "@/lib/equipes";

/**
 * Marca "ajustado nesta camada" ao lado do rótulo de um campo ou do título de uma seção,
 * com o botão "Voltar ao Modelo/Padrão" daquela parte (ADR-0012).
 */
export function MarcaAjuste({
  ajustado,
  equipe,
  parte,
  onVoltar,
  desabilitado,
  voltando,
}: {
  ajustado: boolean;
  equipe: Equipe;
  /** Nome legível da parte (ex.: "Nível mínimo", "Tom de voz"). */
  parte: string;
  onVoltar?: () => void;
  desabilitado?: boolean;
  voltando?: boolean;
}) {
  if (!ajustado) return null;
  const rotulo = rotuloVoltar(equipe);
  return (
    <span className="ajuste-marca">
      <span className="ajuste-dot" aria-hidden="true" title={`Ajustado nesta camada: ${parte}`} />
      <span className="sr-only">(ajustado nesta camada)</span>
      {onVoltar ? (
        <button
          type="button"
          className="ajuste-voltar"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onVoltar();
          }}
          disabled={desabilitado || voltando}
          title={`${rotulo}: desfaz o ajuste em ${parte}`}
          aria-label={`${rotulo} em ${parte}`}
        >
          {voltando ? <Loader2 size={11} className="spin" /> : <RotateCcw size={11} />}
        </button>
      ) : null}
    </span>
  );
}

/**
 * Aviso de herança no topo do Inspector: de onde vem o agente, o que foi ajustado nesta
 * camada e as ações "Voltar tudo" e "Promover para o Modelo".
 */
export function HerancaAviso({
  agente,
  equipe,
  desabilitado,
  voltando,
  onVoltarTudo,
  onPromover,
}: {
  agente: EffectiveAgent;
  equipe: Equipe;
  desabilitado: boolean;
  voltando: boolean;
  onVoltarTudo: () => void;
  onPromover: () => void;
}) {
  const heranca = agente.heranca;
  if (!heranca) return null;
  const partes = partesAjustadas(heranca);
  const ajustado = temAjuste(heranca);
  const botaoVoltar = ajustado ? (
    <button type="button" className="btn btn-sm" onClick={onVoltarTudo} disabled={desabilitado || voltando}>
      {voltando ? <Loader2 size={12} className="spin" /> : <RotateCcw size={12} />} {rotuloVoltar(equipe)} (tudo)
    </button>
  ) : null;

  if (equipe === "fazenda") {
    if (heranca.estado === "exclusivo") {
      return (
        <div className="heranca-aviso is-exclusivo" role="note">
          <Store size={14} />
          <div className="grow">
            <strong>Exclusivo desta fazenda.</strong> Só ela usa este agente.{" "}
            {agente.isStructural ? null : "Se servir para todas, promova para o Modelo Fazenda."}
          </div>
          {agente.isStructural ? null : (
            <button type="button" className="btn btn-sm" onClick={onPromover} disabled={desabilitado}>
              <ArrowUpFromLine size={12} /> Promover para o Modelo
            </button>
          )}
        </div>
      );
    }
    return (
      <div className={`heranca-aviso${ajustado ? " is-ajustado" : ""}`} role="note">
        <Layers size={14} />
        <div className="grow">
          {ajustado ? (
            <>
              <strong>Herdado do Modelo Fazenda, com ajuste desta fazenda</strong> em: {partes.join(", ")}. O resto segue o
              Modelo e recebe as mudanças dele na hora.
            </>
          ) : (
            <>
              <strong>Herdado do Modelo Fazenda.</strong> Mudanças no Modelo valem aqui na hora. O que você salvar aqui vale
              só para esta fazenda.
            </>
          )}
        </div>
        {botaoVoltar}
      </div>
    );
  }

  if (equipe === "modelo_fazenda") {
    return (
      <div className={`heranca-aviso${ajustado ? " is-ajustado" : ""}`} role="note">
        <Layers size={14} />
        <div className="grow">
          <strong>Modelo Fazenda.</strong> O que você salvar aqui vale na hora para todas as fazendas; antes de salvar, você vê
          quais fazendas têm ajuste próprio.
          {ajustado ? <> Ajustado no Modelo em: {partes.join(", ")}.</> : null}
          {heranca.estado === "exclusivo" ? <> Agente criado no Modelo.</> : null}
        </div>
        {botaoVoltar}
      </div>
    );
  }

  if (!ajustado) return null;
  return (
    <div className="heranca-aviso is-ajustado" role="note">
      <GitBranch size={14} />
      <div className="grow">
        <strong>Ajustado na Máxima</strong> em: {partes.join(", ")}. O resto segue o padrão do repositório.
      </div>
      {botaoVoltar}
    </div>
  );
}
