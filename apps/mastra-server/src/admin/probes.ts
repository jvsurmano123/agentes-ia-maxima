/**
 * Testes de conexão do Painel Administrativo — Concessões de Ferramenta e Conexões de IA.
 *
 * - `fetch` e resolução DNS são INJETÁVEIS (testes nunca acessam a rede).
 * - Timeout por `AbortController` (5s para Concessões, 8s para Conexões de IA).
 * - Guarda anti-SSRF: só `http(s)`, bloqueia endereços link-local (169.254.0.0/16,
 *   fe80::/10 — inclusive o serviço de metadados de nuvem 169.254.169.254), `0.0.0.0`
 *   e hostnames de metadados conhecidos, tanto no literal quanto após resolução DNS.
 * - Segredos são usados apenas no cabeçalho da requisição de saída: NUNCA aparecem em
 *   mensagens, respostas, logs ou audit log.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ConcessaoFerramentaRecord } from "@maxima/governance-db";
import { LLM_PROVIDER_ENDPOINT_PADRAO, type LlmProvider, type TestarConexaoResponse } from "@maxima/shared-types";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type LookupLike = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface ProbeDeps {
  fetch?: FetchLike;
  lookup?: LookupLike;
  now?: () => Date;
  /** Relógio monotônico para latência (padrão `performance.now`). */
  clock?: () => number;
}

export const CONCESSAO_PROBE_TIMEOUT_MS = 5_000;
export const PROVEDOR_PROBE_TIMEOUT_MS = 8_000;
export const PLUGGY_DEFAULT_ENDPOINT = "https://api.pluggy.ai";

/** Endpoint padrão de cada tipo de Conexão de IA (`null`: é obrigatório informar). */
export const PROVIDER_DEFAULT_BASE_URL: Record<LlmProvider, string | null> = LLM_PROVIDER_ENDPOINT_PADRAO;

const defaultLookup: LookupLike = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

// ---------------------------------------------------------------------------
// Anti-SSRF
// ---------------------------------------------------------------------------
const BLOCKED_HOSTNAMES = new Set(["metadata.google.internal", "metadata", "metadata.azure.internal", "instance-data", "instance-data.ec2.internal"]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

/** Endereço proibido para o probe (link-local/metadados/não roteável). */
export function isBlockedAddress(address: string): boolean {
  let ip = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) ip = mapped[1]!;
  if (isIP(ip) === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    if (n >>> 16 === ((169 << 8) | 254)) return true; // 169.254.0.0/16 (link-local + metadados)
    if (n >>> 24 === 0) return true; // 0.0.0.0/8
    if (ip === "100.100.100.200") return true; // metadados Alibaba Cloud
    return false;
  }
  if (isIP(ip) === 6) {
    if (ip === "::" || ip === "::0") return true;
    if (/^fe[89ab][0-9a-f]?:/.test(ip)) return true; // fe80::/10
    if (ip.startsWith("fd00:ec2::254")) return true; // metadados AWS (IPv6)
    return false;
  }
  return false;
}

export class ProbeBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeBlockedError";
  }
}

/** Valida a URL de destino (protocolo + host literal + resolução DNS). */
export async function assertSafeProbeUrl(rawUrl: string, lookup: LookupLike = defaultLookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ProbeBlockedError("URL do endpoint inválida.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ProbeBlockedError("Apenas endpoints http(s) podem ser testados.");
  if (url.username || url.password) throw new ProbeBlockedError("A URL do endpoint não pode conter usuário/senha embutidos.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.has(host)) throw new ProbeBlockedError("Endpoint bloqueado: endereço de metadados de infraestrutura.");
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new ProbeBlockedError("Endpoint bloqueado: endereço link-local/metadados não é permitido.");
    return url;
  }
  let addrs: Array<{ address: string }>;
  try {
    addrs = await lookup(host);
  } catch {
    // DNS indisponível: o próprio fetch reportará a falha de resolução.
    return url;
  }
  if (addrs.some((a) => isBlockedAddress(a.address))) {
    throw new ProbeBlockedError("Endpoint bloqueado: o nome resolve para endereço link-local/metadados.");
  }
  return url;
}

// ---------------------------------------------------------------------------
// Execução HTTP com timeout
// ---------------------------------------------------------------------------
interface RawProbeResult {
  response: Response | null;
  latencyMs: number;
  falha: string | null;
}

function describeNetworkError(error: unknown, timeoutMs: number): string {
  const e = error as { name?: string; code?: string; cause?: { code?: string; name?: string } } | null;
  const code = e?.cause?.code ?? e?.code ?? "";
  if (e?.name === "AbortError" || e?.name === "TimeoutError" || e?.cause?.name === "AbortError") {
    return `Tempo esgotado: o endpoint não respondeu em ${Math.round(timeoutMs / 1000)}s.`;
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "Não foi possível resolver o endereço do endpoint (DNS).";
  if (code === "ECONNREFUSED") return "Conexão recusada pelo endpoint.";
  if (code === "ECONNRESET") return "A conexão foi encerrada pelo endpoint.";
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return "Endpoint inalcançável a partir do servidor.";
  if (typeof code === "string" && (code.startsWith("CERT_") || code.includes("SELF_SIGNED") || code.startsWith("ERR_TLS"))) {
    return "Falha na negociação TLS (certificado inválido ou não confiável).";
  }
  return "Falha de rede ao contactar o endpoint.";
}

async function timedFetch(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  deps: ProbeDeps,
): Promise<RawProbeResult> {
  const doFetch: FetchLike = deps.fetch ?? ((u, i) => fetch(u, i));
  const clock = deps.clock ?? (() => performance.now());
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = clock();
  try {
    const response = await doFetch(url, { ...init, signal: controller.signal, redirect: "manual" });
    return { response, latencyMs: Math.max(0, Math.round(clock() - started)), falha: null };
  } catch (error) {
    return { response: null, latencyMs: Math.max(0, Math.round(clock() - started)), falha: describeNetworkError(error, timeoutMs) };
  } finally {
    clearTimeout(timer);
  }
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    /* ignorado */
  }
}

// ---------------------------------------------------------------------------
// Concessões de Ferramenta
// ---------------------------------------------------------------------------
export interface ConcessaoProbeInput {
  concessao: Pick<ConcessaoFerramentaRecord, "tipo" | "endpointUrl" | "toolKey"> & { config?: Record<string, unknown> };
  /** Segredo decifrado (server-side). Enviado conforme `config.auth` (Bearer, API Key, Basic ou OAuth2). */
  secret: string | null;
}

function buildProbeAuthHeaders(
  config: Record<string, unknown> | undefined,
  secretRaw: string | null,
): Record<string, string> {
  if (!secretRaw) return {};
  let parsed: Record<string, string> = {};
  try {
    const obj = JSON.parse(secretRaw) as unknown;
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      parsed = Object.fromEntries(Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
    }
  } catch {
    parsed = { token: secretRaw, apiKey: secretRaw, access_token: secretRaw, secret: secretRaw };
  }
  const auth = (config?.auth && typeof config.auth === "object" ? config.auth : {}) as Record<string, unknown>;
  const tipo = typeof auth.tipo === "string" ? auth.tipo : "bearer";
  if (tipo === "none") return {};
  if (tipo === "oauth2") {
    const token = parsed[String(auth.secretKey ?? "access_token")] ?? parsed.access_token ?? parsed.token;
    return token ? { authorization: `Bearer ${token}` } : {};
  }
  if (tipo === "api_key_header" && typeof auth.headerName === "string" && auth.headerName.trim()) {
    const val = parsed[String(auth.secretKey ?? "apiKey")] ?? parsed.apiKey ?? parsed.token;
    return val ? { [auth.headerName.trim()]: `${typeof auth.prefix === "string" ? auth.prefix : ""}${val}` } : {};
  }
  if (tipo === "basic") {
    const user = parsed[String(auth.usernameKey ?? "username")] ?? parsed.username;
    const pass = parsed[String(auth.passwordKey ?? "password")] ?? parsed.password;
    return user && pass ? { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` } : {};
  }
  const token = parsed[String(auth.secretKey ?? "token")] ?? parsed.token ?? parsed.access_token ?? secretRaw;
  return token ? { authorization: `Bearer ${token}` } : {};
}

const HTTP_TIPOS = new Set(["mcp_http", "rest_api", "ingestion_pipeline"]);

export async function probeConcessao(input: ConcessaoProbeInput, deps: ProbeDeps = {}): Promise<TestarConexaoResponse> {
  const testadoEm = (deps.now ?? (() => new Date()))().toISOString();
  const { concessao } = input;
  const base = { testadoEm };

  if (concessao.tipo === "deterministic") {
    return { ...base, ok: true, latencyMs: 0, statusCode: null, mensagem: "Ferramenta determinística local: não há conexão externa a testar." };
  }
  if (concessao.tipo === "mcp_stdio") {
    return { ...base, ok: false, latencyMs: 0, statusCode: null, mensagem: "Teste de conexão indisponível para MCP stdio (processo local do servidor)." };
  }
  const endpoint =
    concessao.tipo === "open_finance_pluggy" ? (concessao.endpointUrl ?? PLUGGY_DEFAULT_ENDPOINT) : (concessao.endpointUrl ?? null);
  if (!endpoint) {
    return { ...base, ok: false, latencyMs: 0, statusCode: null, mensagem: "Concessão sem endpointUrl configurado: informe a URL para testar a conexão." };
  }
  if (!HTTP_TIPOS.has(concessao.tipo) && concessao.tipo !== "open_finance_pluggy") {
    return { ...base, ok: false, latencyMs: 0, statusCode: null, mensagem: `Tipo de Concessão '${concessao.tipo}' não suporta teste de conexão.` };
  }

  let url: URL;
  try {
    url = await assertSafeProbeUrl(endpoint, deps.lookup);
  } catch (error) {
    const mensagem = error instanceof ProbeBlockedError ? error.message : "URL do endpoint inválida.";
    return { ...base, ok: false, latencyMs: 0, statusCode: null, mensagem };
  }

  const headers: Record<string, string> = { accept: "application/json, text/event-stream, */*" };
  // Pluggy autentica por clientId/clientSecret em /auth: o probe testa apenas alcance.
  if (input.secret && concessao.tipo !== "open_finance_pluggy") {
    Object.assign(headers, buildProbeAuthHeaders(concessao.config, input.secret));
  }

  const raw = await timedFetch(url.toString(), { method: "GET", headers }, CONCESSAO_PROBE_TIMEOUT_MS, deps);
  if (!raw.response) return { ...base, ok: false, latencyMs: raw.latencyMs, statusCode: null, mensagem: raw.falha ?? "Falha de rede." };
  const status = raw.response.status;
  const wwwAuth = raw.response.headers.get("www-authenticate") ?? "";
  await discardBody(raw.response);
  if (status === 401 || status === 403) {
    const authCfg = (concessao.config?.auth && typeof concessao.config.auth === "object" ? concessao.config.auth : {}) as Record<string, unknown>;
    const looksOAuth =
      status === 401 &&
      (authCfg.tipo === "oauth2" || /resource_metadata|bearer|oauth/i.test(wwwAuth) || concessao.tipo === "mcp_http");
    return {
      ...base,
      ok: false,
      latencyMs: raw.latencyMs,
      statusCode: status,
      ...(looksOAuth ? { requiresOAuth: true } : {}),
      mensagem:
        authCfg.tipo === "oauth2"
          ? `Autenticação OAuth pendente ou expirada (HTTP ${status}). Clique em “Fazer login” para autenticar pela aplicação.`
          : looksOAuth && !input.secret
            ? `Endpoint alcançável, mas exige autenticação (HTTP ${status}). Configure OAuth 2.1 para fazer login pela aplicação ou informe a credencial.`
            : `Endpoint alcançável, mas a credencial foi recusada (HTTP ${status}). Verifique/rotacione o segredo ou use login OAuth 2.1.`,
    };
  }
  if (status >= 500) {
    return { ...base, ok: false, latencyMs: raw.latencyMs, statusCode: status, mensagem: `Endpoint alcançável, mas respondeu com erro do servidor (HTTP ${status}).` };
  }
  const mensagem =
    status < 400
      ? `Conexão estabelecida com sucesso (HTTP ${status}).`
      : `Endpoint alcançável (HTTP ${status}); a rota testada não aceita GET, mas o serviço responde.`;
  return { ...base, ok: true, latencyMs: raw.latencyMs, statusCode: status, mensagem };
}

// ---------------------------------------------------------------------------
// Conexões de IA (Central de IA)
// ---------------------------------------------------------------------------
export interface ConexaoIaProbeInput {
  provider: LlmProvider;
  apiKey: string;
  /** Endpoint em uso (o informado ou o padrão do tipo). */
  endpoint: string;
}

export interface ConexaoIaProbeResult {
  ok: boolean;
  latencyMs: number;
  statusCode: number | null;
  /** Modelos listados (ordem alfabética, sem repetição). */
  modelos: string[];
  mensagem: string;
  testadoEm: string;
}

/** Limite de modelos guardados por conexão (o mesmo do banco). */
export const MODELOS_POR_CONEXAO_MAX = 500;

function modelsRequest(provider: LlmProvider, apiKey: string, endpoint: string): { url: string; headers: Record<string, string> } {
  const base = endpoint.replace(/\/+$/, "");
  switch (provider) {
    case "anthropic":
      return { url: `${base}/models?limit=1000`, headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } };
    case "google":
      return { url: `${base}/models?pageSize=1000`, headers: { "x-goog-api-key": apiKey } };
    default:
      return { url: `${base}/models`, headers: { authorization: `Bearer ${apiKey}` } };
  }
}

function extractModelIds(provider: LlmProvider, json: unknown): string[] {
  const rec = (json ?? {}) as {
    data?: Array<{ id?: unknown }>;
    models?: Array<{ name?: unknown; supportedGenerationMethods?: unknown }>;
  };
  const ids =
    provider === "google"
      ? (rec.models ?? []).map((m) => {
          const metodos = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : null;
          if (metodos && !metodos.includes("generateContent")) return null;
          return typeof m.name === "string" ? m.name.replace(/^models\//, "") : null;
        })
      : (rec.data ?? []).map((m) => (typeof m.id === "string" ? m.id : null));
  const limpos = ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0 && x.length <= 200).map((x) => x.trim());
  return [...new Set(limpos)].sort((a, b) => a.localeCompare(b)).slice(0, MODELOS_POR_CONEXAO_MAX);
}

/**
 * Testa uma Conexão de IA listando os modelos do endpoint (sem gastar tokens). A chave vai só
 * no cabeçalho da requisição; nunca aparece na mensagem.
 */
export async function probeConexaoIa(input: ConexaoIaProbeInput, deps: ProbeDeps = {}): Promise<ConexaoIaProbeResult> {
  const testadoEm = (deps.now ?? (() => new Date()))().toISOString();
  const falha = (mensagem: string, latencyMs = 0, statusCode: number | null = null): ConexaoIaProbeResult => ({
    ok: false,
    latencyMs,
    statusCode,
    modelos: [],
    mensagem,
    testadoEm,
  });
  const req = modelsRequest(input.provider, input.apiKey, input.endpoint);
  try {
    await assertSafeProbeUrl(req.url, deps.lookup);
  } catch (error) {
    return falha(error instanceof ProbeBlockedError ? error.message : "Endpoint da conexão inválido.");
  }
  const raw = await timedFetch(req.url, { method: "GET", headers: { accept: "application/json", ...req.headers } }, PROVEDOR_PROBE_TIMEOUT_MS, deps);
  if (!raw.response) return falha(raw.falha ?? "Falha de rede.", raw.latencyMs);
  const status = raw.response.status;
  if (status === 401 || status === 403 || (input.provider === "google" && status === 400)) {
    await discardBody(raw.response);
    return falha(`A chave foi recusada pelo provedor (HTTP ${status}). Confira ou troque a chave.`, raw.latencyMs, status);
  }
  if (status === 404) {
    await discardBody(raw.response);
    return falha("O endpoint respondeu, mas não tem a lista de modelos (HTTP 404). Confira o endereço (ele costuma terminar em /v1).", raw.latencyMs, status);
  }
  if (status === 429) {
    await discardBody(raw.response);
    return falha("Chave aceita, mas o provedor limitou as requisições (HTTP 429). Tente de novo em instantes.", raw.latencyMs, status);
  }
  if (status < 200 || status >= 300) {
    await discardBody(raw.response);
    return falha(`O provedor respondeu com HTTP ${status} ao listar os modelos.`, raw.latencyMs, status);
  }
  let modelos: string[] = [];
  try {
    modelos = extractModelIds(input.provider, await raw.response.json());
  } catch {
    modelos = [];
  }
  return {
    ok: true,
    latencyMs: raw.latencyMs,
    statusCode: status,
    modelos,
    mensagem: modelos.length
      ? `Chave válida: ${modelos.length} modelo(s) disponível(is).`
      : `Chave válida (HTTP ${status}), mas o provedor não listou modelos: informe o nome do modelo à mão.`,
    testadoEm,
  };
}
