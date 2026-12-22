import type { NumeroComOrigem, OrigemDoNumero } from "../esquemas.js";

const FIXO = "\u00a0";
const comoNumero = (valor: number, casas: number, minimo = 0) =>
  new Intl.NumberFormat("pt-BR", { minimumFractionDigits: minimo, maximumFractionDigits: casas }).format(valor).replace("-", "−");

export function formatarDia(dia: string): string {
  const [ano, mes, diaDoMes] = dia.slice(0, 10).split("-");
  return `${diaDoMes}/${mes}/${ano}`;
}

/** "12/12/2026 às 22h40" */
export const formatarDataHora = (dataHora: string): string =>
  `${formatarDia(dataHora)} às ${dataHora.slice(11, 13)}h${dataHora.slice(14, 16)}`;

/** O espaço fixo impede que a linha quebre entre o número e a unidade. */
export function formatarNumero({ valor, unidade }: NumeroComOrigem): string {
  if (valor === null) return "sem dado";
  if (unidade === "R$") return `R$${FIXO}${comoNumero(valor, 2, 2)}`;
  if (unidade?.startsWith("R$/")) return `R$${FIXO}${comoNumero(valor, 4, 2)}${unidade.slice(2)}`;
  if (!unidade) return comoNumero(valor, 4);
  return `${comoNumero(valor, 4)}${unidade === "%" ? "" : FIXO}${unidade}`;
}

export function formatarOrigem({ tipo, fonte, data }: OrigemDoNumero): string {
  const em = data ? formatarDia(data) : undefined;
  switch (tipo) {
    case "ferramenta_externa":
      return `Fonte: ${fonte}${em ? `, ${em}` : ""}`;
    case "ferramenta_deterministica":
      return `Cálculo do Max: ${fonte}${em ? `, ${em}` : ""}`;
    case "ficha_organizacao":
      return `Ficha da Organização: ${fonte}${em ? `, ${em}` : ""}`;
    case "informado_pessoa":
      return `Informado por ${fonte}${em ? ` em ${em}` : ""}, não conferido em sistema`;
    case "sem_acesso":
      return `Sem acesso: ${fonte}; valor não estimado`;
  }
}
