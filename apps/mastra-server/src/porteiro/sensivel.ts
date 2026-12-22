import { INVISIVEL } from "../conversa/texto.js";

/** Datas viram marcador: "senha 22/12" e "chave 2026-12-22" não trazem valor. */
const DATA = /(?<!\d)(?:\d{1,2}\/\d{1,2}(?:\/(?:\d{4}|\d{2}))?|\d{4}-\d{2}-\d{2})(?!\d)/g;
/** Marcação de pessoa no grupo: o WhatsApp mostra o nome no lugar do número. */
const MARCACAO = /(?<![\p{L}\p{N}])@\d{10,15}(?!\d)/gu;

const soDigitos = (t: string): string => t.replace(/\D/g, "");

function cpfValido(t: string): boolean {
  const d = soDigitos(t);
  const digito = (n: number) => ([...d.slice(0, n)].reduce((s, c, i) => s + Number(c) * (n + 1 - i), 0) * 10) % 11 % 10;
  return digito(9) === Number(d[9]) && digito(10) === Number(d[10]);
}
function cartaoValido(t: string): boolean {
  const soma = [...soDigitos(t)].reverse().reduce((s, c, i) => s + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][Number(c)]! : Number(c)), 0);
  return soma % 10 === 0;
}

/**
 * Cada padrão exige o formato do dado: pesos, valores e contas gerenciais também são números em sequência.
 * Toda repetição tem limite, para texto longo não travar a leitura.
 */
const FORMATOS: readonly RegExp[] = [
  // E-mail e chave Pix aleatória.
  /[\p{L}\p{N}][^\s@]{0,64}@[\p{L}\p{N}.-]{1,100}\.\p{L}{2}/u,
  /(?<![0-9a-f])[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}(?![0-9a-f])/i,
  // CPF e CNPJ pontuados.
  /(?<!\d)\d{3}\.\d{3}\.\d{3}-?\d{2}(?!\d)/,
  /(?<![\p{L}\d])[A-Z\d]{2}\.?[A-Z\d]{3}\.?[A-Z\d]{3}\/[A-Z\d]{4}-?\d{2}(?!\d)/iu,
  // Documento ou telefone sem pontuação.
  /(?<!\d)\d{10,14}(?!\d)/,
  // Telefone: +país, (DDD), DDD com celular ou fixo, e celular com hífen.
  /\+\d{1,3}[ (.-]{0,3}\d{2}[ ).-]{0,3}9?[ .]?\d{4}[ .-]?\d{4}(?!\d)/,
  /\(\d{2,3}\) {0,2}9?[ .]?\d{4}[ .-]?\d{4}(?!\d)/,
  /(?<![\d.,])\d{2}[ .-]9[ .]?\d{4}[ .-]?\d{4}(?![\d])/,
  /(?<![\d.,])\d{2}[ .][2-5]\d{3}-\d{4}(?!\d)/,
  /(?<!\d)9\d{4}-\d{4}(?!\d)/,
  /(?<!\p{L})(?:telefone|fone|tel|celular|cel|whats(?:app)?|zap|ligue|ligar)(?!\p{L})[^\d\n]{0,15}\d{4,5}[ .-]?\d{4}(?!\d)/iu,
  // Conta e agência com os dígitos de uma conta de banco.
  /(?<!\p{L})(?:conta(?: corrente| poupan[çc]a)?|c\/c|c\/p)(?!\p{L})(?:[^\p{L}\d\n]{0,4}(?:n[ºo°]?\.?|n[úu]mero)(?!\p{L}))?[^\p{L}\d\n]{0,4}(?:\d{3,12}-[\dx](?![\d\p{L}])|\d{1,3}(?:\.\d{3}){1,3}-[\dx](?![\d\p{L}])|\d{5,12}(?![\d,.]*\d| ?(?:kg|reais|cabe[çc]as|litros|sacas)))/iu,
  /(?<!\p{L})ag(?:[êe]ncia)?(?!\p{L})(?:[^\p{L}\d\n]{0,4}(?:n[ºo°]?\.?|n[úu]mero)(?!\p{L}))?[^\p{L}\d\n]{0,4}\d{3,5}(?:-[\dx])?(?![\d\p{L}])/iu,
  // Documento ou chave Pix numérica dita pelo nome, mesmo incompleta ou com espaços.
  /(?<!\p{L})(?:cpf|cnpj|pix|chave)(?!\p{L})[^\p{L}\d\n]{0,4}(?:\d[ ./-]?){8}(?![\d.]*,\d)/iu,
  // Senha seguida de valor: ":", "é", aspas, ou uma palavra com número.
  /(?<!\p{L})senhas?(?!\p{L})(?: [\p{L}\d]{1,20}){0,4} ?(?:[:=]|[ée](?=\s)|["'“”‘’])\s{0,3}(?!\(data\))\S/iu,
  /(?<!\p{L})senhas?(?!\p{L})(?: \p{L}{1,20}){0,4} (?:[>–—-]{1,3} )?(?=\S{0,30}\d)[^\s(]{4}/iu,
];
/** Só o formato não basta: três ou quatro pesos seguidos se parecem com estes. O dígito verificador decide. */
const COM_DIGITO: readonly [RegExp, (achado: string) => boolean][] = [
  [/(?<![\d.,])\d{3}[ .-]?\d{3}[ .-]?\d{3}[ .-]?\d{2}(?![\d]|,\d)/g, cpfValido],
  [/(?<![\d.,])[3-6]\d{3}[ .-]?\d{4}[ .-]?\d{4}[ .-]?\d{4}(?![\d]|,\d)/g, cartaoValido],
  [/(?<![\d.,])3\d{3}[ .-]?\d{6}[ .-]?\d{5}(?![\d]|,\d)/g, cartaoValido],
];

/** Senha, documento, conta, cartão, chave Pix, e-mail ou telefone no texto: o porteiro não deixa ir a grupo. */
export const temDadoSensivel = (texto: string): boolean => {
  const limpo = texto
    .normalize("NFKC")
    .replace(INVISIVEL, "")
    .replace(/[*~`]/g, "")
    .replace(/[ \t_]+/g, " ")
    .replace(MARCACAO, "(pessoa)")
    .replace(DATA, "(data)");
  return FORMATOS.some((formato) => formato.test(limpo)) || COM_DIGITO.some(([formato, vale]) => (limpo.match(formato) ?? []).some(vale));
};
