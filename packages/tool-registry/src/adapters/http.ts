import type { FetchLike } from "../types.js";

export class HttpToolError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "HttpToolError";
  }
}

export function resolveFetch(fetchImpl?: FetchLike): FetchLike {
  if (fetchImpl) return fetchImpl;
  if (typeof globalThis.fetch !== "function") {
    throw new Error("Nenhuma implementação de fetch disponível.");
  }
  return globalThis.fetch.bind(globalThis) as FetchLike;
}

export interface HttpRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxResponseChars?: number;
  signal?: AbortSignal;
}

export interface HttpResponseData {
  status: number;
  contentType: string;
  data: unknown;
  truncado: boolean;
}

/** Executa uma requisição com timeout e parsing JSON/texto. Lança `HttpToolError`. */
export async function httpRequest(
  fetchImpl: FetchLike,
  url: string | URL,
  options: HttpRequestOptions = {},
): Promise<HttpResponseData> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const headers: Record<string, string> = { accept: "application/json", ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.body !== undefined) {
    body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) {
      headers["content-type"] = "application/json";
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: options.method ?? "GET",
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: controller.signal,
    });
  } catch (error) {
    const aborted = controller.signal.aborted;
    throw new HttpToolError(
      aborted
        ? `Tempo limite de ${timeoutMs}ms excedido ao consultar a ferramenta externa.`
        : `Falha de rede ao consultar a ferramenta externa: ${(error as Error)?.message ?? String(error)}`,
      aborted ? "TIMEOUT" : "FALHA_REDE",
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  const max = options.maxResponseChars ?? 200_000;
  const truncado = text.length > max;
  let data: unknown = truncado ? text.slice(0, max) : text;
  if (!truncado && text.length > 0 && /json/i.test(contentType)) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  } else if (text.length === 0) {
    data = null;
  }

  if (!response.ok) {
    throw new HttpToolError(
      `A ferramenta externa respondeu com HTTP ${response.status}.`,
      "HTTP_ERROR",
      response.status,
    );
  }
  return { status: response.status, contentType, data, truncado };
}
