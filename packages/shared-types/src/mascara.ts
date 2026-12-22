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
/** Telefone brasileiro escrito com separadores: `+55 (65) 99999-0000`. */
const FORMATADO = "(?:\\+?55[\\s-]?)?\\(?\\d{2}\\)?[\\s-]?9?\\d{4}[\\s-]\\d{4}(?!\\d)";
const SENSIVEL = new RegExp(`(${UUID})|(${JID})|\\d{10,}|${FORMATADO}`, "gi");

/**
 * Mascara, dentro de um texto livre (erro do provedor, id de mensagem), todo JID do WhatsApp,
 * toda sequência de 10 ou mais dígitos e telefone formatado. UUIDs ficam como estão: são ids
 * internos, como o `correlationId`.
 */
export function mascararTexto(texto: string): string {
  return texto.replace(SENSIVEL, (trecho, uuid?: string, jid?: string) => {
    if (uuid) return uuid;
    return mascararContato(jid ? trecho.replace(/%40/i, "@") : trecho);
  });
}
