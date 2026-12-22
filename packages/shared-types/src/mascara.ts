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
const JID = "[a-z0-9._:+%-]{1,128}(?:@|%40)(?:c\\.us|s\\.whatsapp\\.net|lid|g\\.us)(?![a-z0-9])";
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

/** `***` + 4 últimos caracteres. No WAHA o id carrega o chat e o telefone; no Evolution, é só o código. */
export function mascararIdDeMensagem(messageId: string | null | undefined): string {
  const codigo = (messageId ?? "").replace(/@[a-z.]+/gi, "").replace(/[^A-Za-z0-9]/g, "");
  return `***${codigo.length > 8 ? codigo.slice(-4) : ""}`;
}

/**
 * Mascara, dentro de um texto livre (erro do provedor), todo JID do WhatsApp, toda sequência de 10
 * ou mais dígitos, telefone formatado e id de mensagem. UUIDs ficam como estão: são ids internos,
 * como o `correlationId`.
 */
export function mascararTexto(texto: string): string {
  return texto
    .split(RE_UUID)
    .map((trecho, i) =>
      i % 2 === 1
        ? trecho
        : trecho
            .replace(RE_CONTATO, (achado, jid?: string) => mascararContato(jid ? achado.replace(/%40/i, "@") : achado))
            .replace(RE_FORMATADO, (_, antes: string, telefone: string) => `${antes}${mascararContato(telefone)}`)
            .replace(ID_DE_MENSAGEM, (_, antes: string, id: string) => `${antes}${mascararIdDeMensagem(id)}`),
    )
    .join("");
}
