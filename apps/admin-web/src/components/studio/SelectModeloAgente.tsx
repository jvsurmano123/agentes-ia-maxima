"use client";

import type { StudioModelosResponse } from "@maxima/shared-types";
import { opcoesModeloAgente, type FuncaoIaAgente } from "@/lib/studio";

/**
 * Seletor de modelo de um agente (Central de IA): "Padrão da plataforma (…)" deixa a Função de IA
 * escolher; os demais são modelos das conexões ativas, agrupados por conexão.
 */
export function SelectModeloAgente({
  id,
  className,
  valor,
  onChange,
  disabled,
  modelos,
  padrao,
}: {
  id: string;
  className: string;
  valor: string;
  onChange: (valor: string) => void;
  disabled?: boolean;
  modelos: StudioModelosResponse | null;
  padrao: { valor: string; funcao: FuncaoIaAgente } | null;
}) {
  const opcoes = opcoesModeloAgente({ valor, modelos, padrao });
  // O painel é estreito e corta o texto: o título mostra a escolha inteira ao passar o mouse.
  const escolhida =
    [opcoes.padrao, opcoes.atual, ...opcoes.grupos.flatMap((grupo) => grupo.opcoes)].find((o) => o?.valor === valor)?.rotulo ??
    undefined;
  return (
    <select
      id={id}
      className={className}
      value={valor}
      title={escolhida}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
    >
      {opcoes.padrao ? <option value={opcoes.padrao.valor}>{opcoes.padrao.rotulo}</option> : null}
      {opcoes.atual ? <option value={opcoes.atual.valor}>{opcoes.atual.rotulo}</option> : null}
      {opcoes.grupos.map((grupo) => (
        <optgroup key={grupo.rotulo} label={grupo.rotulo}>
          {grupo.opcoes.map((opcao) => (
            <option key={opcao.valor} value={opcao.valor}>
              {opcao.rotulo}
            </option>
          ))}
        </optgroup>
      ))}
      {opcoes.semConexoes ? <option disabled>Outros modelos: crie ou teste conexões na Central de IA</option> : null}
    </select>
  );
}
