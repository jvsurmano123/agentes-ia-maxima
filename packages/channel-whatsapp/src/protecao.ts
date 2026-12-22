import { randomUUID } from "node:crypto";
import {
  DocumentoDeSaidaSchema,
  ehIpPublico,
  exigirUrlDeMidiaPublica,
  MENSAGEM_MIDIA_RECUSADA,
  mascararTexto,
  type DocumentoDeSaida,
  type OutboundChannelMessage,
} from "@maxima/shared-types";
import { buscarNoEnderecoConferido, type BuscaDeMidia } from "./conexao-midia.js";
import { resolverHostConferido, type LookupLike } from "./enderecos.js";

/**
 * Mascara telefone, conversa e id de mensagem num erro (mensagem, pilha, campos de texto e causa),
 * sem trocar o objeto: quem trata continua reconhecendo a classe. Com `correlationId` informado, o
 * erro passa a levá-lo; sem ele, ganha um novo, para o erro poder ser investigado.
 */
export function mascararErro(error: unknown, correlationId?: string | null): unknown {
  if (!(error instanceof Error)) return typeof error === "string" ? mascararTexto(error) : error;
  mascararCampos(error, 0);
  if (correlationId !== null && !("correlationId" in error)) {
    definir(error, "correlationId", correlationId ?? randomUUID(), true);
  }
  return error;
}

const INTACTOS = new Set(["name", "code", "correlationId"]);

function mascararCampos(error: Error, nivel: number): void {
  for (const campo of new Set(["message", "stack", ...Object.keys(error)])) {
    const valor = (error as unknown as Record<string, unknown>)[campo];
    if (INTACTOS.has(campo) || typeof valor !== "string") continue;
    const limpo = mascararTexto(valor);
    if (limpo !== valor) definir(error, campo, limpo, Object.keys(error).includes(campo));
  }
  if (error.cause instanceof Error && nivel < 5) mascararCampos(error.cause, nivel + 1);
}

/** `defineProperty`: a mensagem de `DOMException` (tempo esgotado) não aceita atribuição. */
function definir(error: Error, campo: string, value: string, enumerable: boolean): void {
  Object.defineProperty(error, campo, { value, enumerable, configurable: true, writable: true });
}

/** Foto de perfil ou de grupo: base64 vai como está; endereço só se for público. */
export function exigirImagemPublica(imagem: string): string {
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(imagem) || /^[A-Za-z0-9+/\s]+={0,2}\s*$/.test(imagem)) return imagem;
  return exigirUrlDeMidiaPublica(imagem);
}

const MAX_REDIRECIONAMENTOS = 3;

/** Rede usada para baixar mídia (os testes não acessam a rede). */
export interface RedeDeMidia {
  fetch?: BuscaDeMidia;
  lookup?: LookupLike;
}

/** Desiste de esperar quando o prazo acaba, mesmo que a operação não aceite cancelamento (DNS). */
function comPrazo<T>(operacao: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operacao;
  return new Promise((resolve, reject) => {
    const parar = () => reject(signal.reason);
    if (signal.aborted) parar();
    else signal.addEventListener("abort", parar, { once: true });
    operacao.then(resolve, reject).finally(() => signal.removeEventListener("abort", parar));
  });
}

/**
 * Baixa uma mídia pública aplicando a mesma regra ao endereço, aos IPs do nome e a cada
 * redirecionamento. A conexão usa os IPs conferidos: o nome é resolvido uma vez por salto.
 */
export async function baixarMidiaPublica(
  endereco: string,
  busca: BuscaDeMidia = buscarNoEnderecoConferido,
  lookup?: LookupLike,
  signal?: AbortSignal,
): Promise<Response> {
  let atual = exigirUrlDeMidiaPublica(endereco);
  for (let salto = 0; salto <= MAX_REDIRECIONAMENTOS; salto += 1) {
    const host = await comPrazo(resolverHostConferido(new URL(atual).hostname, (ip) => !ehIpPublico(ip), lookup), signal);
    if (host.situacao !== "ok") throw new Error(MENSAGEM_MIDIA_RECUSADA);
    const resposta = await comPrazo(busca(atual, { redirect: "manual", ...(signal ? { signal } : {}) }, host.enderecos), signal);
    const destino = resposta.status >= 300 && resposta.status < 400 ? resposta.headers.get("location") : null;
    if (!destino) return resposta;
    await resposta.body?.cancel().catch(() => undefined);
    // Resolve o destino relativo antes de conferir; destino inválido cai na mesma recusa.
    atual = exigirUrlDeMidiaPublica(URL.canParse(destino, atual) ? new URL(destino, atual).toString() : destino);
  }
  throw new Error("A mídia foi redirecionada vezes demais.");
}

/** Lê o corpo até o limite. O tamanho anunciado não basta: a contagem é dos bytes recebidos. */
export async function lerCorpoLimitado(resposta: Response, limite: number, signal?: AbortSignal): Promise<Buffer> {
  const leitor = resposta.body?.getReader();
  if (!leitor) return Buffer.alloc(0);
  const partes: Uint8Array[] = [];
  let total = 0;
  try {
    if (Number(resposta.headers.get("content-length") ?? 0) > limite) throw new Error(MENSAGEM_MIDIA_GRANDE);
    for (;;) {
      const { done, value } = await comPrazo(leitor.read(), signal);
      if (done) return Buffer.concat(partes);
      total += value.byteLength;
      if (total > limite) throw new Error(MENSAGEM_MIDIA_GRANDE);
      partes.push(value);
    }
  } catch (error) {
    void leitor.cancel().catch(() => undefined);
    throw error;
  }
}

const MB = 1024 * 1024;
const PRAZO_ENVIO_MS = 20_000;
const MENSAGEM_MIDIA_GRANDE = "A mídia passa do tamanho permitido.";

const PLANILHA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Tipos que saem pelo WhatsApp e o tamanho máximo de cada um. */
const TIPOS_DE_ENVIO: Readonly<Record<string, number>> = {
  "image/jpeg": 5 * MB,
  "image/png": 5 * MB,
  "image/webp": 5 * MB,
  "image/gif": 5 * MB,
  "audio/ogg": 15 * MB,
  "audio/mpeg": 15 * MB,
  "audio/mp4": 15 * MB,
  "application/pdf": 8 * MB,
  "text/csv": 8 * MB,
  [PLANILHA]: 8 * MB,
};
const OUTROS_NOMES: Readonly<Record<string, string>> = {
  "image/jpg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/m4a": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/opus": "audio/ogg",
  "application/ogg": "audio/ogg",
};
const TIPO_DA_EXTENSAO: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  ogg: "audio/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  pdf: "application/pdf",
  csv: "text/csv",
  xlsx: PLANILHA,
};
/** Respostas que não dizem o tipo do arquivo: aí vale a extensão do endereço. */
const TIPOS_GENERICOS = new Set(["", "application/octet-stream", "binary/octet-stream", "text/plain"]);

function tipoDeEnvio(contentType: string | null, endereco: string): string {
  const informado = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!TIPOS_GENERICOS.has(informado)) return OUTROS_NOMES[informado] ?? informado;
  return TIPO_DA_EXTENSAO[/\.([a-z0-9]+)$/.exec(new URL(endereco).pathname.toLowerCase())?.[1] ?? ""] ?? "";
}

/**
 * Baixa a mídia que vai sair pelo WhatsApp. O provedor recebe os bytes, nunca o endereço: o DNS e os
 * redirecionamentos dele não passam por esta conferência.
 */
export async function baixarMidiaParaEnvio(
  endereco: string,
  rede: RedeDeMidia = {},
  opcoes: { soImagem?: boolean; prazoMs?: number } = {},
): Promise<{ base64: string; mimeType: string }> {
  const signal = AbortSignal.timeout(opcoes.prazoMs ?? PRAZO_ENVIO_MS);
  try {
    const resposta = await baixarMidiaPublica(endereco, rede.fetch, rede.lookup, signal);
    const mimeType = tipoDeEnvio(resposta.headers.get("content-type"), endereco);
    const limite = Object.hasOwn(TIPOS_DE_ENVIO, mimeType) ? TIPOS_DE_ENVIO[mimeType] : undefined;
    // Corpo comprimido não é o arquivo; o pedido já dispensa compressão.
    const comprimida = !["", "identity"].includes(resposta.headers.get("content-encoding")?.trim().toLowerCase() ?? "");
    const motivo = !resposta.ok
      ? `Não foi possível baixar a mídia (HTTP ${resposta.status}).`
      : limite === undefined || comprimida || (opcoes.soImagem && !mimeType.startsWith("image/"))
        ? "A mídia não é de um tipo aceito."
        : null;
    if (motivo !== null || limite === undefined) {
      await resposta.body?.cancel().catch(() => undefined);
      throw new Error(motivo ?? MENSAGEM_MIDIA_RECUSADA);
    }
    const bytes = await lerCorpoLimitado(resposta, limite, signal);
    if (bytes.length === 0) throw new Error("A mídia está vazia.");
    return { base64: bytes.toString("base64"), mimeType };
  } catch (error) {
    throw mascararErro(error, null);
  }
}

/** Imagem de perfil ou de grupo em base64: a que já veio assim segue igual; endereço é baixado aqui. */
export async function imagemParaEnvio(imagem: string, rede?: RedeDeMidia): Promise<string> {
  const aceita = exigirImagemPublica(imagem);
  return /^https:/i.test(aceita) ? (await baixarMidiaParaEnvio(aceita, rede, { soImagem: true })).base64 : aceita;
}

/** Documento da mensagem, conferido antes de qualquer chamada. O erro não repete nome nem conteúdo. */
export function documentoDaMensagem(message: OutboundChannelMessage): DocumentoDeSaida | undefined {
  if (!message.documento) return undefined;
  if (message.mediaUrl) throw new Error("Envie o documento ou o endereço da mídia, não os dois.");
  const lido = DocumentoDeSaidaSchema.safeParse(message.documento);
  if (!lido.success) throw new Error(lido.error.issues[0]?.message ?? "Documento inválido.");
  return lido.data;
}
