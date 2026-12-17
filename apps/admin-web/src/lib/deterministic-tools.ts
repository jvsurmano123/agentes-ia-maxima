/**
 * Espelho dos ids das 11 Ferramentas Determinísticas registradas em
 * `@maxima/deterministic-tools` (`ALL_DETERMINISTIC_TOOLS`). O admin-web não depende
 * desse pacote (ele traz o runtime do Mastra), por isso a lista é mantida aqui.
 */
export const FERRAMENTAS_DETERMINISTICAS = [
  { id: "calcularGMD", rotulo: "Calcular GMD", grupo: "Zootecnia" },
  { id: "calcularCustoArroba", rotulo: "Custo da Arroba", grupo: "Zootecnia" },
  { id: "avaliarCurvaConsumo", rotulo: "Curva de Consumo", grupo: "Zootecnia" },
  { id: "validarDesvioBalanca", rotulo: "Desvio de Balança", grupo: "Zootecnia" },
  { id: "classificarFarolPasto", rotulo: "Farol de Pasto", grupo: "Zootecnia" },
  { id: "calcularEstoqueSeguranca", rotulo: "Estoque de Segurança", grupo: "Zootecnia" },
  { id: "ratearPlanoMatricial", rotulo: "Rateio no Plano de Contas Matricial", grupo: "Financeiro" },
  { id: "compararPrevistoOcorrido", rotulo: "Previsto × Ocorrido", grupo: "Financeiro" },
  { id: "calcularMargemProposta", rotulo: "Margem da Proposta", grupo: "Financeiro" },
  { id: "calcularImpactoCambialCompra", rotulo: "Impacto Cambial da Compra", grupo: "Financeiro" },
  { id: "simularCenarioPecuario", rotulo: "Simulação de Cenário Pecuário", grupo: "Financeiro" },
] as const;

export type FerramentaDeterministicaId = (typeof FERRAMENTAS_DETERMINISTICAS)[number]["id"];

export const FERRAMENTA_DETERMINISTICA_IDS: readonly string[] = FERRAMENTAS_DETERMINISTICAS.map(
  (ferramenta) => ferramenta.id,
);

export function isFerramentaDeterministica(toolId: string): boolean {
  return FERRAMENTA_DETERMINISTICA_IDS.includes(toolId);
}

export function rotuloFerramenta(toolId: string): string {
  return FERRAMENTAS_DETERMINISTICAS.find((ferramenta) => ferramenta.id === toolId)?.rotulo ?? toolId;
}
