import type { InboundChannelMessage, ProcedenciaMensagem } from "@maxima/shared-types";

/**
 * Leitura do conteúdo de uma mensagem no formato do próprio WhatsApp, que os dois provedores repassam:
 * Evolution em `data.message`, WAHA GOWS em `_data.Message`. Nomes conferidos em WAWebProtobufsE2E.proto
 * (github.com/tulir/whatsmeow); o GOWS escreve `stanzaID`, a Evolution escreve `stanzaId`.
 */
type Registro = Record<string, unknown>;

export function registro(value: unknown): Registro | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Registro) : undefined;
}

const texto = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);

const EMBRULHOS = ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "documentWithCaptionMessage"];

/** Tira os embrulhos (mensagem temporária, visualização única, documento com legenda). */
export function desembrulhar(conteudo: Registro | undefined): Registro {
  let atual = conteudo;
  for (let nivel = 0; nivel < 4 && atual; nivel += 1) {
    const nome = EMBRULHOS.find((n) => registro(registro(atual?.[n])?.message));
    if (!nome) break;
    atual = registro(registro(atual[nome])?.message);
  }
  return atual ?? {};
}

/** Todos os `contextInfo` do conteúdo: é onde ficam a citação e a marca de encaminhada. */
export function contextosDe(conteudo: Registro): Registro[] {
  return [conteudo.contextInfo, ...Object.values(conteudo).map((parte) => registro(parte)?.contextInfo)]
    .map(registro)
    .filter((contexto): contexto is Registro => contexto !== undefined);
}

/** O que acompanha um texto puro. Qualquer outro campo é um formato que não sabemos ler. */
const PARTES_DE_TEXTO = new Set(["conversation", "extendedTextMessage", "messageContextInfo", "senderKeyDistributionMessage"]);

/**
 * Procedência. `conteudo` ausente quer dizer que o provedor não mostrou a mensagem original: sem ela
 * não há como afirmar que o texto foi digitado.
 */
export function procedenciaDe(input: {
  conteudo: Registro | undefined;
  contextos: readonly Registro[];
  editada?: boolean;
  temMidia?: boolean;
}): ProcedenciaMensagem {
  if (input.editada) return "editada";
  if (input.contextos.some((c) => Boolean(c.isForwarded) || Number(c.forwardingScore) > 0)) return "encaminhada";
  const { conteudo } = input;
  if (!conteudo || input.temMidia) return "desconhecida";
  const temTexto = Boolean(texto(conteudo.conversation) ?? texto(registro(conteudo.extendedTextMessage)?.text));
  const soTexto = Object.entries(conteudo).every(([parte, valor]) => valor == null || PARTES_DE_TEXTO.has(parte));
  return temTexto && soTexto ? "digitada" : "desconhecida";
}

/** Tipo e texto da mensagem citada. */
export function tipoDaCitada(citada: Registro | undefined): Pick<NonNullable<InboundChannelMessage["quoted"]>, "kind" | "text"> {
  const msg = desembrulhar(citada);
  const conversa = texto(msg.conversation) ?? texto(registro(msg.extendedTextMessage)?.text);
  if (conversa) return { kind: "text", text: conversa };
  if (msg.audioMessage) return { kind: "audio" };
  const imagem = registro(msg.imageMessage);
  if (imagem) {
    const legenda = texto(imagem.caption);
    return { kind: "image", ...(legenda ? { text: legenda } : {}) };
  }
  const documento = registro(msg.documentMessage);
  if (documento) {
    const legenda = texto(documento.caption) ?? texto(documento.fileName);
    return { kind: "document", ...(legenda ? { text: legenda } : {}) };
  }
  return { kind: "other" };
}

/** Horário informado pelo provedor (segundos, milissegundos ou ISO), ou `null` quando falta ou não serve. */
export function horarioInformado(value: unknown): string | null {
  const numero = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : null;
  if (numero !== null && !(numero > 0)) return null;
  if (numero === null && (typeof value !== "string" || !value.trim())) return null;
  const data = new Date(numero === null ? (value as string) : numero < 1e12 ? numero * 1000 : numero);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
}
