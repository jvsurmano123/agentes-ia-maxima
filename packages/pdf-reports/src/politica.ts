/**
 * Política fechada de geração de PDF (ADR-0018, alterada pela ADR-0019).
 * Sempre: RelatorioExecutivo. Só quando pedido: TelaVermelha ("Detalhes do pedido"), ParecerTecnico, PlanoAcao.
 * Nunca: Consulta, Sondagem, PerguntaMeta (prevalece sobre §2.3 da spec).
 */
export const TIPOS_DE_ENTREGA_PDF = [
  "RelatorioExecutivo", "TelaVermelha", "ParecerTecnico", "PlanoAcao", "Consulta", "Sondagem", "PerguntaMeta",
] as const;
export type TipoDeEntregaPdf = (typeof TIPOS_DE_ENTREGA_PDF)[number];

/**
 * Tipos válidos no nome do arquivo, que o cliente vê (spec §9.4): a entrega interna `TelaVermelha` sai como
 * `DetalhesDoPedido`. `AnexoConsulta` nunca é PDF de Consulta.
 */
export const TIPOS_DE_DOCUMENTO_PDF = ["RelatorioExecutivo", "ParecerTecnico", "DetalhesDoPedido", "PlanoAcao", "AnexoConsulta"] as const;
export type TipoDeDocumentoPdf = (typeof TIPOS_DE_DOCUMENTO_PDF)[number];

export type DecisaoGeracaoPdf =
  | { permitido: true; tipo: TipoDeEntregaPdf; modo: "sempre" | "quando_pedido"; motivo: "SEMPRE_PDF" | "SOLICITADO_EXPLICITAMENTE" }
  | { permitido: false; tipo: string; modo: "quando_pedido" | "nunca"; motivo: "NAO_SOLICITADO_EXPLICITAMENTE" | "TIPO_NUNCA_GERA_PDF" | "TIPO_DESCONHECIDO"; mensagem: string };

const SEMPRE = new Set<string>(["RelatorioExecutivo"]);
const SOB_PEDIDO = new Set<string>(["TelaVermelha", "ParecerTecnico", "PlanoAcao"]);
const NUNCA = new Set<string>(["Consulta", "Sondagem", "PerguntaMeta"]);

export function decidirGeracaoPdf(
  tipo: TipoDeEntregaPdf | (string & {}),
  pedido: { solicitadoExplicitamente?: boolean } = {},
): DecisaoGeracaoPdf {
  if (SEMPRE.has(tipo)) return { permitido: true, tipo: tipo as TipoDeEntregaPdf, modo: "sempre", motivo: "SEMPRE_PDF" };
  if (SOB_PEDIDO.has(tipo)) {
    if (pedido.solicitadoExplicitamente === true) {
      return { permitido: true, tipo: tipo as TipoDeEntregaPdf, modo: "quando_pedido", motivo: "SOLICITADO_EXPLICITAMENTE" };
    }
    return { permitido: false, tipo, modo: "quando_pedido", motivo: "NAO_SOLICITADO_EXPLICITAMENTE", mensagem: `'${tipo}' só gera PDF quando pedido explicitamente; use o resumo em texto.` };
  }
  if (NUNCA.has(tipo)) {
    return { permitido: false, tipo, modo: "nunca", motivo: "TIPO_NUNCA_GERA_PDF", mensagem: `'${tipo}' nunca gera PDF; responda em texto no WhatsApp.` };
  }
  return { permitido: false, tipo, modo: "nunca", motivo: "TIPO_DESCONHECIDO", mensagem: `Tipo '${tipo}' não pertence à matriz de entregas do Max; nenhum PDF será gerado.` };
}
