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
import { conferirHost, type LookupLike } from "./enderecos.js";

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

type FetchDeMidia = (input: string, init?: RequestInit) => Promise<Response>;

/** Segue a mídia aplicando a mesma regra ao endereço, aos IPs do nome e a cada redirecionamento. */
async function seguirMidiaPublica(
  endereco: string,
  fetchImpl: FetchDeMidia = (input, init) => fetch(input, init),
  lookup?: LookupLike,
  init: RequestInit = {},
): Promise<{ resposta: Response; endereco: string }> {
  let atual = exigirUrlDeMidiaPublica(endereco);
  for (let salto = 0; salto <= MAX_REDIRECIONAMENTOS; salto += 1) {
    if ((await conferirHost(new URL(atual).hostname, (ip) => !ehIpPublico(ip), lookup)) !== "ok") throw new Error(MENSAGEM_MIDIA_RECUSADA);
    const resposta = await fetchImpl(atual, { ...init, redirect: "manual" });
    const destino = resposta.status >= 300 && resposta.status < 400 ? resposta.headers.get("location") : null;
    if (!destino) return { resposta, endereco: atual };
    await resposta.body?.cancel().catch(() => undefined);
    // Resolve o destino relativo antes de conferir; destino inválido cai na mesma recusa.
    atual = exigirUrlDeMidiaPublica(URL.canParse(destino, atual) ? new URL(destino, atual).toString() : destino);
  }
  throw new Error("A mídia foi redirecionada vezes demais.");
}

/** Baixa uma mídia pública. */
export async function baixarMidiaPublica(endereco: string, fetchImpl?: FetchDeMidia, lookup?: LookupLike): Promise<Response> {
  return (await seguirMidiaPublica(endereco, fetchImpl, lookup)).resposta;
}

/** Rede usada para conferir a mídia que o provedor vai baixar (os testes não acessam a rede). */
export interface RedeDeMidia {
  fetch?: FetchDeMidia;
  lookup?: LookupLike;
}

const PRAZO_CONFERENCIA_MS = 10_000;

/**
 * Confere o destino real antes de mandar o provedor baixar uma mídia: nome, IPs e redirecionamentos.
 * Devolve o endereço final, para o provedor não passar pelos redirecionamentos.
 */
export async function conferirDestinoDaMidia(endereco: string, rede: RedeDeMidia = {}): Promise<string> {
  exigirUrlDeMidiaPublica(endereco);
  try {
    const { resposta, endereco: final } = await seguirMidiaPublica(endereco, rede.fetch, rede.lookup, {
      signal: AbortSignal.timeout(PRAZO_CONFERENCIA_MS),
    });
    await resposta.body?.cancel().catch(() => undefined);
    return final;
  } catch (error) {
    throw mascararErro(error, null);
  }
}

/** Documento da mensagem, conferido antes de qualquer chamada. O erro não repete nome nem conteúdo. */
export function documentoDaMensagem(message: OutboundChannelMessage): DocumentoDeSaida | undefined {
  if (!message.documento) return undefined;
  if (message.mediaUrl) throw new Error("Envie o documento ou o endereço da mídia, não os dois.");
  const lido = DocumentoDeSaidaSchema.safeParse(message.documento);
  if (!lido.success) throw new Error(lido.error.issues[0]?.message ?? "Documento inválido.");
  return lido.data;
}
