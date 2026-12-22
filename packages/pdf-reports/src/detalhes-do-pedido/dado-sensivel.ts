/** Texto como vai para a página: composto, em uma linha, sem caractere invisível que esconda um dado da conferência. */
export function limparTexto(texto: string): string {
  return texto
    .normalize("NFC")
    .replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

const DATA = /(?<!\d)(?:\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})(?!\d)/g;
/** 1.234.567,89; não casa com CPF ou CNPJ, que continuam com hífen ou barra. */
const NUMERO_COM_MILHAR = /(?<![\d.])\d{1,3}(?:\.\d{3})+(?:,\d+)?(?![\d]|[./-]\d)/g;

const PADROES: ReadonlyArray<readonly [tipo: string, padrao: RegExp]> = [
  ["e-mail", /[^\s@]+@[^\s@]+\.[^\s@]+/],
  ["endereço de internet", /https?:\/\/|\bwww\./i],
  ["chave Pix", /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i],
  ["CPF", /(?<!\d)\d{3}[. ]?\d{3}[. ]?\d{3}[-/. ]?\d{2}(?!\d)/],
  ["CNPJ", /(?<!\d)\d{2}[. ]?\d{3}[. ]?\d{3}[/ ]?\d{4}[- ]?\d{2}(?!\d)/],
  ["telefone", /(?<!\d)(?:\(0?[1-9]\d\)|0?[1-9]\d)[ .-]*(?:9[ .]?)?\d{4}[ .-]?\d{4}(?!\d)/],
  ["telefone", /(?<!\d)9[ .]?\d{4}[ .-]?\d{4}(?!\d)/],
  ["telefone", /\b(?:tel|fone|telefone|celular|whatsapp|zap)\b\D{0,15}\d{4}/i],
  ["número longo de documento, cartão ou boleto", /(?:\d[ .-]?){12,}|\d{10,}/],
  ["conta bancária", /\bag(?:[êe]ncia|\.)?[ :]*(?:n[º°o.]*[ :]*)?\d{3,}/i],
  ["conta bancária", /(?:\bconta (?:corrente|poupan[çc]a|banc[áa]ria)|\bc\/c)\D{0,12}\d{3,}/i],
  ["conta bancária", /\bconta\D{0,6}\d{3,}-[\dx](?![\dx])/i],
  ["código do pedido", /(?<![\p{L}\d])(?:[Pp]edido|PEDIDO|[Cc][óo]digo|C[ÓO]DIGO|[Ll]ibera|LIBERA|[Nn]ega|NEGA|[Dd]etalhes|DETALHES|[Ss]im|SIM)[^\p{L}\d]*(?=[A-Z]*\d)(?=\d*[A-Z])[2-9A-HJKMNP-Z]{4}(?![\p{L}\d])/u],
  ["código do pedido", /\b(?:LIBERA|NEGA|DETALHES)[^\p{L}\d]+[2-9A-HJKMNP-Z]{4}(?![\p{L}\d])/u],
];

/** Tipo do dado que não pode ir ao documento, ou `null`. Nunca devolve o próprio dado. */
export function dadoSensivelEm(texto: string): string | null {
  const conferido = limparTexto(texto.normalize("NFKC")).replace(DATA, " # ").replace(NUMERO_COM_MILHAR, " # ");
  return PADROES.find(([, padrao]) => padrao.test(conferido))?.[0] ?? null;
}
