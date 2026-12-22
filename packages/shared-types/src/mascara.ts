/**
 * Máscara de contato para log e erro: telefone, conversa e identificador de mensagem nunca saem
 * inteiros. O `correlationId` é o que liga a linha de log ao atendimento; ele não passa por aqui.
 */

/** `true` para o id de um grupo do WhatsApp (`...@g.us`). */
export const ehChatDeGrupo = (chatId: string): boolean => /@g\.us$/i.test(chatId.trim());

/** `***` + 4 últimos dígitos do telefone ou chat; grupo sai como `grupo:***` + 4 últimos. */
export function mascararContato(chatId: string | null | undefined): string {
  const texto = chatId ?? "";
  const digitos = texto.replace(/@.*$/s, "").replace(/\D/g, "");
  const final = digitos.length > 4 ? digitos.slice(-4) : "";
  return `${ehChatDeGrupo(texto) ? "grupo:" : ""}***${final}`;
}

const UUID = "\\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\b";
const JID = "[a-z0-9._:+%-]{1,128}(?:@|%40|%2540)(?:c\\.us|s\\.whatsapp\\.net|(?:hosted\\.)?lid|hosted|newsletter|g\\.us)(?![a-z0-9])";
const DDI = "(?:\\+?55[\\s.-]*)?";
const DDD = "\\(?\\d{2}\\)?";
/** Dois anos seguidos (`2026-2027`) são safra, não telefone fixo. */
const FIXO = "(?!(?:19|20)\\d{2}[\\s.-](?:19|20)\\d{2})\\d{4}[\\s.-]\\d{4}";
const CELULAR = "9[\\s.-]?\\d{4}[\\s.-]?\\d{4}";
/** Telefone brasileiro escrito com separadores: `+55 (65) 9 9999-0000`, `65 3333.4444`. Não começa no meio de um número. */
const FORMATADO = `(^[.,-]?|[^\\d.,-]|[^\\d][.,-])(\\+?${DDI}${DDD}[\\s.-]*(?:${CELULAR}|${FIXO}))(?!\\d)`;
/** Id de mensagem do WhatsApp: hexadecimal longo em maiúsculas (`3EB0...`). */
const ID_DE_MENSAGEM = /(^|[^A-Za-z0-9])([0-9A-F]{16,40})(?![A-Za-z0-9])/g;

const RE_UUID = new RegExp(`(${UUID})`, "gi");
const RE_CONTATO = new RegExp(`(${JID})|\\d{10,}`, "gi");
const RE_FORMATADO = new RegExp(FORMATADO, "g");

// ---------------------------------------------------------------------------
// Outras escritas do telefone. Todas as repetições têm limite: o custo cresce só com o texto.
// ---------------------------------------------------------------------------
/** Separador: espaço (inclusive fino e não quebrável), hífen, travessão, sinal de menos ou ponto. */
const HIFEN = "\\-\\u2010-\\u2015\\u2043\\u2212\\ufe58\\ufe63\\uff0d";
const S = `\\s.\\u00b7\\u2022\\u2024\\u2219\\u22c5\\uff0e${HIFEN}`;
/** Caracteres invisíveis que vêm junto quando se copia um contato. */
const INVISIVEL = "[\\u00ad\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff]{1,8}";
const RE_INVISIVEL_DEPOIS = new RegExp(`([\\d()+.${HIFEN}])${INVISIVEL}`, "g");
const RE_INVISIVEL_ANTES = new RegExp(`${INVISIVEL}(?=[\\d(+])`, "g");

const DDD_VALIDO = "(?:1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])";
const NAO_DATA = "(?!(?:19|20)\\d{2})";
const NOVE_DIGITOS = `9[${S}]{0,3}\\d{4}[${S}]{0,3}\\d{4}`;
const ENTRE = `(?:[${S}/]|\\\\/){0,3}`;
/** Com 55, zero ou parênteses no DDD, oito dígitos seguidos já são telefone. */
const DDD_EXPLICITO =
  `(?:\\(?\\+?55\\)?[${S}/]{0,3}\\(?0?${DDD_VALIDO}\\)?|\\([${S}]?0?${DDD_VALIDO}[${S}]?\\)|0${DDD_VALIDO})`;
const RE_DDD_EXPLICITO = new RegExp(
  `(^|[^\\d])(${DDD_EXPLICITO}${ENTRE}(?:${NOVE_DIGITOS}|${NAO_DATA}[2-9]\\d{3}[${S}]{0,3}\\d{4}))(?!\\d)`,
  "g",
);
/** DDD solto: oito dígitos seguidos só contam quando começam com 9 (`12 20261221` é lote e data). */
const RE_DDD_SOLTO = new RegExp(
  `(^|[^\\d])(${DDD_VALIDO}${ENTRE}(?:${NOVE_DIGITOS}|${NAO_DATA}[2-9]\\d{3}[${S}]\\d{4}|9\\d{7}))(?!\\d)`,
  "g",
);
/** DDD solto e celular em grupos fora do comum: `65 9999 90000`, `65 999 99 0000`. */
const RE_DDD_AGRUPADO = new RegExp(`(^|[^\\d.,/${HIFEN}])(${DDD_VALIDO}[\\s${HIFEN}]{1,3}(?=9(?:[\\s${HIFEN}]?\\d){8}(?!\\d|[\\s${HIFEN}.,/]\\d))9\\d{1,4}(?:[\\s${HIFEN}]\\d{2,5}){1,3})(?!\\d)`, "g");
/** Vizinhos sem o `+` (Bolívia, Paraguai, Uruguai): `595 981 123456`. */
const RE_VIZINHO = new RegExp(`(^|[^\\d.,/${HIFEN}])(59[158][\\s${HIFEN}]{1,3}\\d{2,3}[\\s${HIFEN}]{0,3}\\d{3}[\\s${HIFEN}]?\\d{3})(?!\\d|[\\s${HIFEN}.,/]\\d)`, "g");
/** Celular sem DDD: `99999-0000`, `9 9999-0000`. */
const RE_SEM_DDD = new RegExp(`(^|[^\\d])(9(?:\\d{4}|[${S}]${NAO_DATA}\\d{4})[${S}]{1,3}\\d{4})(?!\\d|[${HIFEN}]\\d|[.,]\\d{1,2}(?![\\d/]|[${S}]{1,3}\\d{4}))`, "g");
/** Nove dígitos juntos começando com 9, soltos ou colados numa palavra (`fone999990000`); não o meio de um código. */
const RE_CELULAR_JUNTO = /((?:^|[^\p{L}\d.,/-])\p{L}{0,20})(9\d{8})(?![\p{L}\d]|[.,/-]\d)/gu;
/** Oito dígitos sem DDD: `3333-4444`, `9999-0000`. */
const RE_FIXO_SEM_DDD = new RegExp(`(^|[^\\w.,/${HIFEN}])(${NAO_DATA}[2-9]\\d{3}[${HIFEN}]\\d{4})(?![\\w${HIFEN}]|[.,/]\\d)`, "g");
/** Separadores de endereço e de tabela (`65_99999_0000`, `65+99999+0000`, `65%2099999%200000`) e grupos de três (`65 999 990 000`). */
const RARO = "(?:%20|[_+|*])";
const RE_DDD_RARO = new RegExp(
  `(^|[^\\d])(\\(?0?${DDD_VALIDO}\\)?(?:${RARO}{0,2}9\\d{4}${RARO}{1,2}\\d{4}|[\\s${HIFEN}]9\\d{2}[\\s${HIFEN}]\\d{3}[\\s${HIFEN}]\\d{3}))(?![\\d]|[\\s${HIFEN}.,]\\d)`,
  "g",
);
/** Dígitos de largura inteira e arábicos valem como os comuns. */
const RE_OUTROS_DIGITOS = /[\uff10-\uff19\u0660-\u0669\u06f0-\u06f9]/g;
/** Brinco eletrônico (15 dígitos com o rótulo) e chave de nota (44): nenhum telefone tem essa forma. */
const RE_CODIGO_LONGO = /((?:brincos?|sisbov)[\s:#]{1,3})(\d{15})(?!\d)|(?<!\d)(\d{44})(?!\d)/gi;

/** Internacional, com `+` ou `00`: `+595 981 123456`. */
const RE_INTERNACIONAL = new RegExp(`(^|[^\\w+])((?:\\+|00)[${S}]{0,2}\\(?[1-9](?:[${S}()]{0,3}\\d){7,14})(?!\\d)`, "g");
/** Número logo depois de "tel", "fone", "WhatsApp"...: a palavra resolve o que sozinho seria ambíguo (`3333-4444`). */
const RE_ROTULADO = new RegExp(
  `(\\b(?:tel(?:efones?)?|fones?|cel(?:ular(?:es)?)?|whats(?:app)?|wpp|zap|lig(?:ar|ue|uei|ou)|contatos?|(?:sender|from|to)?_?phone(?:_?number)?|mobile)\\b` +
    `[\\s:=.,"'(*_-]{0,8}(?:(?:para|pra|pro|no|o|do|da|com|n[uú]mero|n[º°o])[\\s:.]{1,3}){0,2})` +
    `(?!(?:19|20)\\d{2}[${S}/]?\\d|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}(?!\\d))` +
    `(\\+?\\(?\\d(?:[${S}()/]{0,3}\\d){7,14}?)(?!\\d)`,
  "gi",
);

/** O que vem antes diz que o número é código ou dinheiro. */
const RE_ANTES_CODIGO =
  /(?:\b(?:lotes?|nf-?e?|nfs-?e|notas?(?: fisca(?:l|is))?|brincos?|sisbov|ncm|cfop|pedidos?|contratos?|processos?|s[eé]rie|gta|protocolos?|contas?|ag[eê]ncia|boletos?|item|itens|placas?|matr[ií]cula|cep|animal|animais|faixa)(?:[\s:.#-]{0,3}(?:n[º°o.]{0,2}|n[uú]mero))?[\s:.#-]{0,3}|[a-z\d]-)$/i;
const RE_ANTES_DINHEIRO = /(?:R\$|US\$|\$|€)\s{0,3}$/i;
const RE_DEPOIS_MEDIDA = /^(?:,\d{1,2}(?![\d/]|[\s.-]{1,3}\d{4})|\s{0,2}(?:ms|ns|kg|g|t|ton|toneladas?|arrobas?|@|ha|hectares?|l|litros?|ml|m|km|m[²³23]|%|cabe[cç]as?|reais|sacas?|sc)(?![a-zà-ú\d]))/i;

/** Grau com quatro casas ou mais (`-15.601410`), sozinho ou seguido do par. */
const RE_COORDENADA = /^(?:1[0-7]\d|\d{1,2})\.\d{4,9}(?:\s|$)/;

/** Faixa de valores redondos em ordem (`2500–3000`). */
function ehFaixa(numero: string): boolean {
  const pontas = new RegExp(`(\\d{2}00)[${S}]{1,3}(\\d{2}00)$`).exec(numero);
  return pontas !== null && Number(pontas[1]) < Number(pontas[2]);
}

/** `12 3400-3900 cabeças`: outro número, faixa e unidade. Exige os três; com DDI ou parênteses é telefone. */
const ehFaixaComUnidade = (numero: string, depois: string) => /^\d{2}\s\d{4}[^\d]\d{4}$/.test(numero) && ehFaixa(numero) && RE_DEPOIS_MEDIDA.test(depois);

/** Número com sinal que é quantidade, coordenada, faixa ou data, e não telefone internacional. */
function ehQuantidadeComSinal(numero: string): boolean {
  const corpo = numero.replace(/^(?:\+|00)\s*/, "");
  if (numero.startsWith("00") && numero.replace(/\D/g, "").length < 12) return true;
  if (/^(?:\d{4,}\.\d+|\d{1,3}(?:\.\d{3})+)$/.test(corpo) || RE_COORDENADA.test(corpo)) return true;
  if (/^\d{1,3}(?: \d{3}){2}$/.test(corpo) && corpo.length <= 11) return true;
  if (/(?:19|20)\d{2}-\d{2}-\d{2}|\d{2}\.\d{2}\.(?:19|20)\d{2}|(?:19|20)\d{2}[ -](?:19|20)\d{2}/.test(corpo)) return true;
  return ehFaixa(corpo) || !/\d{3}/.test(corpo);
}

function mascararOutrasEscritas(texto: string): string {
  const trocar = (entrada: string, re: RegExp, manter: (numero: string, antes: string, depois: string) => boolean): string =>
    entrada.replace(re, (achado: string, antes: string, numero: string, posicao: number, tudo: string) => {
      const inicio = posicao + antes.length;
      const fim = inicio + numero.length;
      const contextoAntes = tudo.slice(Math.max(0, inicio - 40), inicio);
      return manter(numero, contextoAntes, tudo.slice(fim, fim + 16)) ? achado : `${antes}${mascararContato(numero)}`;
    });
  const medida = (antes: string, depois: string) => RE_ANTES_DINHEIRO.test(antes) || RE_DEPOIS_MEDIDA.test(depois);
  const decimal = (antes: string) => /\d\.$/.test(antes);

  let saida = trocar(texto, RE_DDD_EXPLICITO, (n, antes, depois) => {
    if (decimal(antes) || medida(antes, depois)) return true;
    return /^0/.test(n) && (RE_ANTES_CODIGO.test(antes) || ehFaixa(n));
  });
  saida = trocar(saida, RE_INTERNACIONAL, (n, antes, depois) => medida(antes, depois) || ehQuantidadeComSinal(n));
  saida = trocar(saida, RE_DDD_SOLTO, (n, antes, depois) =>
    decimal(antes) || medida(antes, depois) || RE_ANTES_CODIGO.test(antes) || ehFaixa(n) || /^\d{2}\.\d{8}$/.test(n));
  saida = trocar(saida, RE_SEM_DDD, (n, antes, depois) =>
    decimal(antes) || medida(antes, depois) || RE_ANTES_CODIGO.test(antes) || (/^\d{5}[\s.]/.test(n) && /\d\s$/.test(antes)) || /^9\s+[0-5]\d{3}\s/.test(n));
  saida = trocar(saida, RE_DDD_RARO, (_n, antes, depois) => medida(antes, depois) || RE_ANTES_CODIGO.test(antes));
  for (const re of [RE_DDD_AGRUPADO, RE_VIZINHO]) saida = trocar(saida, re, (_n, antes, depois) => medida(antes, depois) || RE_ANTES_CODIGO.test(antes));
  saida = trocar(saida, RE_ROTULADO, () => false);
  saida = trocar(saida, RE_CELULAR_JUNTO, (_n, antes, depois) => medida(antes, depois) || RE_ANTES_CODIGO.test(antes));
  return trocar(saida, RE_FIXO_SEM_DDD, (n, antes, depois) => {
    const [de = 0, ate = 0] = n.split(/\D/).map(Number);
    return medida(antes, depois) || RE_ANTES_CODIGO.test(antes) || (de < ate && de % 10 === 0 && ate % 10 === 0);
  });
}

/** Id de mensagem em qualquer caixa: pelo prefixo do WhatsApp ou pelo nome do campo. Hexadecimal comum (commit) fica. */
const RE_ID_COM_PREFIXO = /(^|[^a-z0-9]|%[0-9a-f]{2})((?:3eb0|bae5)[0-9a-f]{8,60}|3a[0-9a-f]{18})(?![a-z0-9])/gi;
const RE_ID_ROTULADO =
  /((?:\b(?:mensagem|message|msg|stanza|key)(?:[ _-]?id)?|(?:Message|Msg|Stanza|Key)Id)["'\s:=]{1,5}|\b(?:true|false)_[^\s_]{1,64}_)([0-9a-f]{16,64})(?![a-z0-9])/gi;
const trocarId = (_: string, antes: string, id: string) => `${antes}${mascararIdDeMensagem(id)}`;

/** `***` + 4 últimos caracteres. No WAHA o id carrega o chat e o telefone; no Evolution, é só o código. */
export function mascararIdDeMensagem(messageId: string | null | undefined): string {
  const codigo = (messageId ?? "").replace(/@[a-z.]+/gi, "").replace(/[^A-Za-z0-9]/g, "");
  return `***${codigo.length > 8 ? codigo.slice(-4) : ""}`;
}

/** Separa os códigos longos, que ficam legíveis, do resto do texto. */
function separarCodigos(texto: string): Array<readonly [trecho: string, codigo: boolean]> {
  const trechos: Array<readonly [string, boolean]> = [];
  let inicio = 0;
  for (const achado of texto.matchAll(RE_CODIGO_LONGO)) {
    const posicao = achado.index + (achado[1]?.length ?? 0);
    const codigo = achado[2] ?? achado[3]!;
    trechos.push([texto.slice(inicio, posicao), false], [codigo, true]);
    inicio = posicao + codigo.length;
  }
  return [...trechos, [texto.slice(inicio), false]];
}

/**
 * Mascara, dentro de um texto livre (erro do provedor), todo JID do WhatsApp, toda sequência de 10
 * ou mais dígitos, telefone formatado e id de mensagem. Datas, valores, faixas e códigos rotulados
 * (`lote`, `NF`, `brinco`...) continuam legíveis; na dúvida, mascara. UUIDs ficam como estão: são ids internos,
 * como o `correlationId`.
 */
export function mascararTexto(texto: string): string {
  return texto
    .replace(RE_OUTROS_DIGITOS, (digito) => String(digito.normalize("NFKC").codePointAt(0)! % 16))
    .replace(RE_INVISIVEL_DEPOIS, "$1")
    .replace(RE_INVISIVEL_ANTES, "")
    .split(RE_UUID)
    .flatMap((trecho, i) => (i % 2 === 1 ? [[trecho, true] as const] : separarCodigos(trecho)))
    .map(([trecho, codigo]) =>
      codigo
        ? trecho
        : mascararOutrasEscritas(
            trecho
              .replace(RE_ID_ROTULADO, trocarId)
              .replace(RE_ID_COM_PREFIXO, trocarId)
              .replace(RE_CONTATO, (achado, jid?: string) => mascararContato(jid ? achado.replace(/%(?:25)?40/i, "@") : achado))
              .replace(RE_FORMATADO, (achado: string, antes: string, telefone: string, posicao: number, tudo: string) =>
                ehFaixaComUnidade(telefone, tudo.slice(posicao + achado.length, posicao + achado.length + 16)) ? achado : `${antes}${mascararContato(telefone)}`)
              .replace(ID_DE_MENSAGEM, trocarId),
          ),
    )
    .join("");
}
