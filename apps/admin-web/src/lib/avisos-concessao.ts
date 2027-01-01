/** Aviso mostrado na lista de Concessões (`GET /concessoes/avisos`). */
export interface AvisoDeConcessao {
  concessaoId: string;
  recusadas: number;
  /** O servidor parou de contar no teto. */
  parcial: boolean;
  motivos: string[];
  configInvalida: string | null;
  liberacaoIncompleta: string[];
}

export function normalizarAvisoDeConcessao(bruto: unknown): AvisoDeConcessao | null {
  if (typeof bruto !== "object" || bruto === null) return null;
  const a = bruto as Record<string, unknown>;
  if (typeof a.concessaoId !== "string") return null;
  return {
    concessaoId: a.concessaoId,
    recusadas: typeof a.recusadas === "number" ? a.recusadas : 0,
    parcial: a.parcial === true,
    motivos: Array.isArray(a.motivos) ? a.motivos.filter((m): m is string => typeof m === "string") : [],
    configInvalida: typeof a.configInvalida === "string" ? a.configInvalida : null,
    liberacaoIncompleta: Array.isArray(a.liberacaoIncompleta) ? a.liberacaoIncompleta.filter((m): m is string => typeof m === "string") : [],
  };
}

/** Uma linha por problema: "Recusou 3 chamadas nas últimas 24 h: motivo". */
export function textosDoAviso({ recusadas, parcial, motivos, configInvalida, liberacaoIncompleta }: AvisoDeConcessao): string[] {
  const linhas: string[] = [];
  if (configInvalida) linhas.push(`Não carrega, configuração inválida: ${configInvalida}`);
  if (liberacaoIncompleta.length > 0) linhas.push(`Pedido de liberação sai incompleto: ${liberacaoIncompleta.join("; ")}`);
  if (recusadas > 0) {
    const quantas = recusadas === 1 && !parcial ? "1 chamada" : `${recusadas}${parcial ? " ou mais" : ""} chamadas`;
    linhas.push(`Recusou ${quantas} nas últimas 24 h${motivos.length > 0 ? `: ${motivos.join("; ")}` : ""}`);
  }
  return linhas;
}
