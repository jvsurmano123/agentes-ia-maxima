import type { Tool } from "@mastra/core/tools";

export * from "./utils.js";
export * from "./zootecnia/index.js";
export * from "./financeiro/index.js";
export * from "./metodologia/index.js";

import {
  calcularGMDTool,
  calcularCustoArrobaTool,
  avaliarCurvaConsumoTool,
  validarDesvioBalancaTool,
  classificarFarolPastoTool,
  calcularEstoqueSegurancaTool,
} from "./zootecnia/index.js";
import {
  ratearPlanoMatricialTool,
  compararPrevistoOcorridoTool,
  calcularMargemPropostaTool,
  calcularImpactoCambialCompraTool,
  simularCenarioPecuarioTool,
} from "./financeiro/index.js";
import {
  calcularGanhoCarcacaTool,
  calcularIndicadoresRebanhoTool,
  calcularDreGerencialTool,
  calcularResultadoPorCabecaTool,
  projetarCurvaPesoTool,
  calcularCustoDietaTool,
  avaliarDesvioMetaTool,
} from "./metodologia/index.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDeterministicTool = Tool<any, any, any, any, any, any, any>;

/**
 * Registro completo das Ferramentas Determinísticas puras da metodologia
 * Máxima. Todas são agnósticas à origem dos dados e seguras para uso por
 * qualquer agente autorizado.
 */
export const ALL_DETERMINISTIC_TOOLS: Record<string, AnyDeterministicTool> = {
  calcularGMD: calcularGMDTool,
  calcularCustoArroba: calcularCustoArrobaTool,
  avaliarCurvaConsumo: avaliarCurvaConsumoTool,
  validarDesvioBalanca: validarDesvioBalancaTool,
  classificarFarolPasto: classificarFarolPastoTool,
  calcularEstoqueSeguranca: calcularEstoqueSegurancaTool,
  ratearPlanoMatricial: ratearPlanoMatricialTool,
  compararPrevistoOcorrido: compararPrevistoOcorridoTool,
  calcularMargemProposta: calcularMargemPropostaTool,
  calcularImpactoCambialCompra: calcularImpactoCambialCompraTool,
  simularCenarioPecuario: simularCenarioPecuarioTool,
  calcularGanhoCarcaca: calcularGanhoCarcacaTool,
  calcularIndicadoresRebanho: calcularIndicadoresRebanhoTool,
  calcularDreGerencial: calcularDreGerencialTool,
  calcularResultadoPorCabeca: calcularResultadoPorCabecaTool,
  projetarCurvaPeso: projetarCurvaPesoTool,
  calcularCustoDieta: calcularCustoDietaTool,
  avaliarDesvioMeta: avaliarDesvioMetaTool,
};

export const DETERMINISTIC_TOOL_IDS = Object.keys(ALL_DETERMINISTIC_TOOLS);

const TOOL_ID_ALIASES: Record<string, string> = {
  "calcular-gmd": "calcularGMD",
  "calcular-custo-arroba": "calcularCustoArroba",
  "avaliar-curva-consumo": "avaliarCurvaConsumo",
  "validar-desvio-balanca": "validarDesvioBalanca",
  "classificar-farol-pasto": "classificarFarolPasto",
  "calcular-estoque-seguranca": "calcularEstoqueSeguranca",
  "ratear-plano-matricial": "ratearPlanoMatricial",
  "comparar-previsto-ocorrido": "compararPrevistoOcorrido",
  "calcular-margem-proposta": "calcularMargemProposta",
  "calcular-impacto-cambial-compra": "calcularImpactoCambialCompra",
  "simular-cenario-pecuario": "simularCenarioPecuario",
  "calcular-ganho-carcaca": "calcularGanhoCarcaca",
  "calcular-indicadores-rebanho": "calcularIndicadoresRebanho",
  "calcular-dre-gerencial": "calcularDreGerencial",
  "calcular-resultado-por-cabeca": "calcularResultadoPorCabeca",
  "projetar-curva-peso": "projetarCurvaPeso",
  "calcular-custo-dieta": "calcularCustoDieta",
  "avaliar-desvio-meta": "avaliarDesvioMeta",
};

/**
 * Retorna um mapa { id -> tool } somente com as Ferramentas Determinísticas
 * solicitadas, preservando a ordem de entrada e aceitando também aliases em
 * kebab-case. Lança erro explícito para id desconhecido.
 */
export function getDeterministicToolsByIds(
  ids: string[],
): Record<string, AnyDeterministicTool> {
  const selecionadas: Record<string, AnyDeterministicTool> = {};
  const desconhecidos: string[] = [];

  for (const id of ids) {
    const canonical = TOOL_ID_ALIASES[id] ?? id;
    const tool = ALL_DETERMINISTIC_TOOLS[canonical];
    if (!tool) {
      desconhecidos.push(id);
      continue;
    }
    selecionadas[canonical] = tool;
  }

  if (desconhecidos.length > 0) {
    throw new Error(
      `Ferramenta(s) determinística(s) desconhecida(s): ${desconhecidos.join(", ")}. Disponíveis: ${DETERMINISTIC_TOOL_IDS.join(", ")}`,
    );
  }

  return selecionadas;
}
