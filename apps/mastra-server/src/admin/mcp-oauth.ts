/**
 * Motor OAuth 2.1 para Concessões MCP / HTTP (RFC 9728 + RFC 8414 + RFC 7591 + PKCE S256).
 *
 * - 100% stateless/serverless-safe: o `state` carrega `code_verifier`, `orgId`, `concessaoId`,
 *   `tokenEndpoint` e `exp` cifrados com AES-256-GCM usando a chave mestra da plataforma.
 * - Descoberta automática de Protected Resource Metadata (RFC 9728) e Authorization Server
 *   Metadata (RFC 8414 / OIDC), com suporte a Dynamic Client Registration (RFC 7591),
 *   Client ID pré-registrado (com ou sem Client Secret) ou Client ID Metadata Document (SEP-991).
 * - Guarda anti-SSRF em todas as URLs descobertas ou informadas (`assertSafeProbeUrl`).
 * - Refresh automático transparente de `access_token` usando `refresh_token` antes do vencimento.
 * - Tokens e `client_secret` ficam exclusivamente no cofre cifrado da Concessão; jamais voltam em respostas.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { GovernanceError, type ConcessaoFerramentaRecord, type GovernanceStore } from "@maxima/governance-db";
import type {
  McpOAuthCallbackRequest,
  McpOAuthCallbackResponse,
  McpOAuthStartRequest,
  McpOAuthStartResponse,
  McpOAuthStatus,
} from "@maxima/shared-types";
import { assertSafeProbeUrl, type FetchLike, type LookupLike, type ProbeDeps } from "./probes.js";

const STATE_AAD = Buffer.from("maxima-mcp-oauth-state-v1", "utf8");
const STATE_TTL_MS = 10 * 60 * 1_000;
const OAUTH_HTTP_TIMEOUT_MS = 8_000;
const REFRESH_SKEW_MS = 60 * 1_000;

export interface OAuthDeps extends ProbeDeps {
  encryptionKeyHex: string;
}

export interface DiscoveredOAuthMetadata {
  issuer: string | null;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  clientIdMetadataDocumentSupported: boolean;
  scopes: string[];
  resource: string;
}

export interface OAuthStatePayload {
  orgId: string;
  concessaoId: string;
  codeVerifier: string;
  redirectUri: string;
  tokenEndpoint: string;
  clientId: string;
  resource: string;
  issuer: string | null;
  exp: number;
}

export interface StoredOAuthSecretBlob {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_at?: string;
  scope?: string;
  client_secret?: string;
  [k: string]: unknown;
}

// ---------------------------------------------------------------------------
// Helpers criptográficos (PKCE S256 + state cifrado AES-256-GCM)
// ---------------------------------------------------------------------------
function parseMasterKey(hex: string): Buffer {
  const buf = Buffer.from(hex.trim(), "hex");
  if (buf.length !== 32) {
    throw new Error("Chave mestra de cifragem inválida para estado OAuth.");
  }
  return buf;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function sealOAuthState(payload: OAuthStatePayload, encryptionKeyHex: string): string {
  const key = parseMasterKey(encryptionKeyHex);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(STATE_AAD);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64url");
}

export function openOAuthState(token: string, encryptionKeyHex: string, nowMs: number = Date.now()): OAuthStatePayload {
  const key = parseMasterKey(encryptionKeyHex);
  let raw: Buffer;
  try {
    raw = Buffer.from(token, "base64url");
  } catch {
    throw new GovernanceError("ENTRADA_INVALIDA", "Parâmetro state OAuth malformado.");
  }
  if (raw.length < 12 + 16 + 2) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Parâmetro state OAuth inválido.");
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(STATE_AAD);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(pt) as Partial<OAuthStatePayload>;
    if (
      !parsed.orgId ||
      !parsed.concessaoId ||
      !parsed.codeVerifier ||
      !parsed.redirectUri ||
      !parsed.tokenEndpoint ||
      !parsed.clientId ||
      typeof parsed.exp !== "number"
    ) {
      throw new Error("campos incompletos");
    }
    if (nowMs > parsed.exp) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Sessão de login OAuth expirada (10 min). Inicie o login novamente.");
    }
    return parsed as OAuthStatePayload;
  } catch (err) {
    if (err instanceof GovernanceError) throw err;
    throw new GovernanceError("NAO_AUTORIZADO", "Parâmetro state OAuth inválido ou adulterado.");
  }
}

// ---------------------------------------------------------------------------
// Helpers HTTP seguros
// ---------------------------------------------------------------------------
async function safeFetchJson(
  url: string,
  init: RequestInit,
  deps: { fetch?: FetchLike; lookup?: LookupLike },
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> | null; text: string }> {
  await assertSafeProbeUrl(url, deps.lookup);
  const doFetch: FetchLike = deps.fetch ?? ((u, i) => fetch(u, i));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OAUTH_HTTP_TIMEOUT_MS);
  try {
    const res = await doFetch(url, { ...init, signal: controller.signal, redirect: "manual" });
    const text = await res.text().catch(() => "");
    let json: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  } finally {
    clearTimeout(timer);
  }
}

export function parseWwwAuthenticate(header: string | null): { resourceMetadataUrl?: string; scope?: string } {
  if (!header) return {};
  const out: { resourceMetadataUrl?: string; scope?: string } = {};
  const rm = /resource_metadata\s*=\s*"([^"]+)"/i.exec(header);
  if (rm?.[1]) out.resourceMetadataUrl = rm[1];
  const sc = /\bscope\s*=\s*"([^"]+)"/i.exec(header);
  if (sc?.[1]) out.scope = sc[1];
  return out;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
}

function parseStoredSecret(raw: string | null): StoredOAuthSecretBlob {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as StoredOAuthSecretBlob;
    }
  } catch {
    // Segredo legado em texto puro (ex.: token ou client_secret)
  }
  return {};
}

function getAuthConfig(concessao: Pick<ConcessaoFerramentaRecord, "config">): Record<string, unknown> {
  const cfg = concessao.config && typeof concessao.config === "object" ? concessao.config : {};
  const auth = (cfg as { auth?: unknown }).auth;
  return auth && typeof auth === "object" && !Array.isArray(auth) ? (auth as Record<string, unknown>) : {};
}

// ---------------------------------------------------------------------------
// 1. Descoberta MCP OAuth 2.1 (RFC 9728 + RFC 8414 + OIDC)
// ---------------------------------------------------------------------------
export async function discoverMcpOAuth(
  endpointUrl: string,
  authConfig: Record<string, unknown>,
  deps: ProbeDeps = {},
): Promise<DiscoveredOAuthMetadata> {
  const resourceUrl = await assertSafeProbeUrl(endpointUrl, deps.lookup);
  const manualAuthz = asString(authConfig.authorizationEndpoint);
  const manualToken = asString(authConfig.tokenEndpoint);
  const manualScopes = asStringArray(authConfig.scopes);
  const manualResource = asString(authConfig.resource) ?? resourceUrl.toString();

  if (manualAuthz && manualToken) {
    await assertSafeProbeUrl(manualAuthz, deps.lookup);
    await assertSafeProbeUrl(manualToken, deps.lookup);
    const manualReg = asString(authConfig.registrationEndpoint);
    if (manualReg) await assertSafeProbeUrl(manualReg, deps.lookup);
    return {
      issuer: asString(authConfig.issuer),
      authorizationEndpoint: manualAuthz,
      tokenEndpoint: manualToken,
      registrationEndpoint: manualReg,
      clientIdMetadataDocumentSupported: false,
      scopes: manualScopes,
      resource: manualResource,
    };
  }

  // Passo A: sondar endpoint MCP para capturar WWW-Authenticate (RFC 9728).
  let headerResourceMetadataUrl: string | undefined;
  let headerScopes: string[] = [];
  try {
    const probe = await safeFetchJson(
      resourceUrl.toString(),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "oauth-probe",
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "maxima-ia", version: "1.0.0" } },
        }),
      },
      deps,
    );
    const www = parseWwwAuthenticate(probe.headers.get("www-authenticate"));
    headerResourceMetadataUrl = www.resourceMetadataUrl;
    if (www.scope) headerScopes = www.scope.split(/\s+/).filter(Boolean);
  } catch {
    // Segue para descoberta well-known padrão.
  }

  // Passo B: Protected Resource Metadata (RFC 9728).
  const prmCandidates: string[] = [];
  if (headerResourceMetadataUrl) prmCandidates.push(headerResourceMetadataUrl);
  const cleanPath = resourceUrl.pathname.replace(/\/+$/, "");
  if (cleanPath && cleanPath !== "/") {
    prmCandidates.push(`${resourceUrl.origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  prmCandidates.push(`${resourceUrl.origin}/.well-known/oauth-protected-resource`);

  let authServerBase = asString(authConfig.issuer) ?? resourceUrl.origin;
  let prmScopes: string[] = [];
  let discoveredResource = manualResource;

  for (const candidate of [...new Set(prmCandidates)]) {
    try {
      const res = await safeFetchJson(candidate, { method: "GET", headers: { accept: "application/json" } }, deps);
      if (res.status >= 200 && res.status < 300 && res.json) {
        const servers = asStringArray(res.json.authorization_servers);
        if (servers[0]) authServerBase = servers[0];
        const sc = asStringArray(res.json.scopes_supported);
        if (sc.length > 0) prmScopes = sc;
        const r = asString(res.json.resource);
        if (r) discoveredResource = r;
        break;
      }
    } catch {
      // Tenta próximo candidato.
    }
  }

  // Passo C: Authorization Server Metadata (RFC 8414 + fallback OIDC).
  const asUrl = await assertSafeProbeUrl(authServerBase, deps.lookup);
  const asPath = asUrl.pathname.replace(/\/+$/, "");
  const asCandidates: string[] = [];
  if (asPath && asPath !== "/") {
    asCandidates.push(`${asUrl.origin}/.well-known/oauth-authorization-server${asPath}`);
    asCandidates.push(`${asUrl.origin}/.well-known/openid-configuration${asPath}`);
    asCandidates.push(`${asUrl.origin}${asPath}/.well-known/openid-configuration`);
  }
  asCandidates.push(`${asUrl.origin}/.well-known/oauth-authorization-server`);
  asCandidates.push(`${asUrl.origin}/.well-known/openid-configuration`);

  let issuer: string | null = asString(authConfig.issuer);
  let authorizationEndpoint: string | null = manualAuthz;
  let tokenEndpoint: string | null = manualToken;
  let registrationEndpoint: string | null = asString(authConfig.registrationEndpoint);
  let clientIdMetadataDocumentSupported = false;
  let asScopes: string[] = [];

  for (const candidate of [...new Set(asCandidates)]) {
    try {
      const res = await safeFetchJson(candidate, { method: "GET", headers: { accept: "application/json" } }, deps);
      if (res.status >= 200 && res.status < 300 && res.json) {
        const ae = asString(res.json.authorization_endpoint);
        const te = asString(res.json.token_endpoint);
        if (ae && te) {
          authorizationEndpoint = authorizationEndpoint ?? ae;
          tokenEndpoint = tokenEndpoint ?? te;
          issuer = issuer ?? asString(res.json.issuer) ?? authServerBase;
          registrationEndpoint = registrationEndpoint ?? asString(res.json.registration_endpoint);
          clientIdMetadataDocumentSupported = res.json.client_id_metadata_document_supported === true;
          asScopes = asStringArray(res.json.scopes_supported);
          break;
        }
      }
    } catch {
      // Tenta próximo candidato.
    }
  }

  if (!authorizationEndpoint || !tokenEndpoint) {
    throw new GovernanceError(
      "CONFLITO",
      "Não foi possível descobrir automaticamente os endpoints OAuth (.well-known) deste servidor MCP. Informe manualmente Authorization URL e Token URL em Editar concessão.",
    );
  }

  await assertSafeProbeUrl(authorizationEndpoint, deps.lookup);
  await assertSafeProbeUrl(tokenEndpoint, deps.lookup);
  if (registrationEndpoint) await assertSafeProbeUrl(registrationEndpoint, deps.lookup);

  const scopes =
    manualScopes.length > 0
      ? manualScopes
      : headerScopes.length > 0
        ? headerScopes
        : prmScopes.length > 0
          ? prmScopes
          : asScopes.slice(0, 8);

  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    clientIdMetadataDocumentSupported,
    scopes,
    resource: discoveredResource,
  };
}

// ---------------------------------------------------------------------------
// 2. Iniciar login OAuth 2.1 (PKCE + DCR opcional + state cifrado)
// ---------------------------------------------------------------------------
export async function startMcpOAuthFlow(args: {
  store: GovernanceStore;
  organizationId: string;
  concessaoId: string;
  input: McpOAuthStartRequest;
  deps: OAuthDeps;
}): Promise<McpOAuthStartResponse> {
  const { store, organizationId, concessaoId, input, deps } = args;
  const concessao = (await store.listConcessoes(organizationId)).find((c) => c.id === concessaoId);
  if (!concessao) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada nesta Organização.");
  if (!concessao.endpointUrl) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Esta concessão precisa de um Endpoint URL antes de iniciar o login OAuth.");
  }

  const existingAuth = getAuthConfig(concessao);
  const discovered = await discoverMcpOAuth(concessao.endpointUrl, existingAuth, deps);
  const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : discovered.scopes;

  // Resolve identidade do client: manual -> DCR (RFC 7591) -> Client Metadata URL (somente se SEP-991 anunciado).
  let clientId = asString(existingAuth.clientId);
  if (clientId && input.clientMetadataUrl && clientId === input.clientMetadataUrl && !discovered.clientIdMetadataDocumentSupported) {
    // Limpa clientMetadataUrl salvo anteriormente para provedor que não suporta SEP-991.
    clientId = null;
  }
  let registrationMode: "manual" | "dcr" | "client_metadata_url" = "manual";
  let issuedClientSecret: string | null = null;
  let dcrErrorDetail: string | null = null;

  if (!clientId && discovered.registrationEndpoint) {
    const reg = await safeFetchJson(
      discovered.registrationEndpoint,
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          client_name: "Ecossistema Máxima IA",
          redirect_uris: [input.redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      },
      deps,
    );
    const registeredId = reg.status >= 200 && reg.status < 300 ? asString(reg.json?.client_id) : null;
    if (registeredId) {
      clientId = registeredId;
      issuedClientSecret = asString(reg.json?.client_secret);
      registrationMode = "dcr";
    } else {
      dcrErrorDetail =
        asString(reg.json?.error_description) ??
        asString(reg.json?.error) ??
        `HTTP ${reg.status}`;
    }
  }

  if (!clientId && discovered.clientIdMetadataDocumentSupported && input.clientMetadataUrl) {
    clientId = input.clientMetadataUrl;
    registrationMode = "client_metadata_url";
  }

  if (!clientId) {
    const motivo = dcrErrorDetail ? ` Motivo do provedor: ${dcrErrorDetail}` : "";
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `Este servidor MCP não aceita registro dinâmico (DCR) aberto nem Client ID por URL.${motivo} Crie um aplicativo OAuth no provedor usando a Redirect URI ${input.redirectUri} e informe o Client ID (e Client Secret, se exigido) em Editar concessão → Configuração manual de OAuth.`,
    );
  }

  // Persiste metadados descobertos (sem tokens) na configuração da concessão.
  const updatedConfig: Record<string, unknown> = {
    ...(concessao.config ?? {}),
    auth: {
      ...existingAuth,
      tipo: "oauth2",
      secretKey: asString(existingAuth.secretKey) ?? "access_token",
      ...(discovered.issuer ? { issuer: discovered.issuer } : {}),
      authorizationEndpoint: discovered.authorizationEndpoint,
      tokenEndpoint: discovered.tokenEndpoint,
      ...(discovered.registrationEndpoint ? { registrationEndpoint: discovered.registrationEndpoint } : {}),
      clientId,
      ...(scopes.length > 0 ? { scopes } : {}),
      resource: discovered.resource,
    },
  };

  if (issuedClientSecret) {
    const existingSecretRaw = concessao.hasSecret ? await store.getConcessaoSecret(organizationId, concessaoId).catch(() => null) : null;
    const blob = parseStoredSecret(existingSecretRaw);
    blob.client_secret = issuedClientSecret;
    await store.updateConcessao(organizationId, concessaoId, { config: updatedConfig, secret: JSON.stringify(blob) });
  } else {
    await store.updateConcessao(organizationId, concessaoId, { config: updatedConfig });
  }

  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const state = sealOAuthState(
    {
      orgId: organizationId,
      concessaoId,
      codeVerifier,
      redirectUri: input.redirectUri,
      tokenEndpoint: discovered.tokenEndpoint,
      clientId,
      resource: discovered.resource,
      issuer: discovered.issuer,
      exp: nowMs + STATE_TTL_MS,
    },
    deps.encryptionKeyHex,
  );

  const authorize = new URL(discovered.authorizationEndpoint);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", input.redirectUri);
  authorize.searchParams.set("code_challenge", codeChallenge);
  authorize.searchParams.set("code_challenge_method", "S256");
  authorize.searchParams.set("state", state);
  if (scopes.length > 0) authorize.searchParams.set("scope", scopes.join(" "));
  if (discovered.resource) authorize.searchParams.set("resource", discovered.resource);

  await store.appendAuditLog(organizationId, {
    correlationId: `admin:concessao-oauth-start:${concessaoId}:${nowMs}`,
    eventType: "concessao.oauth_iniciado",
    payload: {
      concessaoId,
      toolKey: concessao.toolKey,
      issuer: discovered.issuer,
      registrationMode,
    },
  });

  return {
    authorizeUrl: authorize.toString(),
    discovered: {
      issuer: discovered.issuer,
      authorizationEndpoint: discovered.authorizationEndpoint,
      tokenEndpoint: discovered.tokenEndpoint,
      registrationEndpoint: discovered.registrationEndpoint,
      clientId,
      scopes,
      registrationMode,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Callback OAuth 2.1 (valida state + troca code por tokens + cifra no cofre)
// ---------------------------------------------------------------------------
export async function completeMcpOAuthCallback(args: {
  store: GovernanceStore;
  input: McpOAuthCallbackRequest;
  deps: OAuthDeps;
}): Promise<McpOAuthCallbackResponse> {
  const { store, input, deps } = args;
  const nowDate = (deps.now ?? (() => new Date()))();
  const state = openOAuthState(input.state, deps.encryptionKeyHex, nowDate.getTime());

  const concessao = (await store.listConcessoes(state.orgId)).find((c) => c.id === state.concessaoId);
  if (!concessao) throw new GovernanceError("NAO_ENCONTRADO", "Concessão da autorização OAuth não encontrada.");

  if (input.error) {
    const detalhe = input.errorDescription ? `${input.error}: ${input.errorDescription}` : input.error;
    return {
      ok: false,
      organizationId: state.orgId,
      concessaoId: concessao.id,
      concessaoNome: concessao.nome,
      scope: null,
      expiresAt: null,
      mensagem: `Autorização recusada pelo provedor (${detalhe}).`,
    };
  }

  if (!input.code) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Código de autorização OAuth (code) ausente no callback.");
  }

  const existingSecretRaw = concessao.hasSecret ? await store.getConcessaoSecret(state.orgId, concessao.id).catch(() => null) : null;
  const existingBlob = parseStoredSecret(existingSecretRaw);

  const form = new URLSearchParams();
  form.set("grant_type", "authorization_code");
  form.set("code", input.code);
  form.set("redirect_uri", state.redirectUri);
  form.set("client_id", state.clientId);
  form.set("code_verifier", state.codeVerifier);
  if (state.resource) form.set("resource", state.resource);
  if (typeof existingBlob.client_secret === "string" && existingBlob.client_secret.length > 0) {
    form.set("client_secret", existingBlob.client_secret);
  }

  const tokenRes = await safeFetchJson(
    state.tokenEndpoint,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
    },
    deps,
  );

  const accessToken = tokenRes.status >= 200 && tokenRes.status < 300 ? asString(tokenRes.json?.access_token) : null;
  if (!accessToken) {
    const errMsg = asString(tokenRes.json?.error_description) ?? asString(tokenRes.json?.error) ?? `HTTP ${tokenRes.status}`;
    throw new GovernanceError("CONFLITO", `Falha ao trocar o código OAuth por token (${errMsg}).`);
  }

  const refreshToken = asString(tokenRes.json?.refresh_token) ?? (typeof existingBlob.refresh_token === "string" ? existingBlob.refresh_token : null);
  const scope = asString(tokenRes.json?.scope);
  const expiresIn = typeof tokenRes.json?.expires_in === "number" ? tokenRes.json.expires_in : Number(tokenRes.json?.expires_in);
  const expiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(nowDate.getTime() + expiresIn * 1000).toISOString() : null;

  const newBlob: StoredOAuthSecretBlob = {
    ...existingBlob,
    access_token: accessToken,
    token_type: asString(tokenRes.json?.token_type) ?? "Bearer",
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ...(scope ? { scope } : {}),
  };

  const oauthStatus: McpOAuthStatus = {
    conectado: true,
    conectadoEm: nowDate.toISOString(),
    expiresAt,
    scope,
    issuer: state.issuer,
    clientId: state.clientId,
    hasRefreshToken: Boolean(refreshToken),
  };

  const updatedConfig: Record<string, unknown> = {
    ...(concessao.config ?? {}),
    auth: {
      ...getAuthConfig(concessao),
      tipo: "oauth2",
      secretKey: "access_token",
      ...(state.issuer ? { issuer: state.issuer } : {}),
      tokenEndpoint: state.tokenEndpoint,
      clientId: state.clientId,
      resource: state.resource,
    },
    oauthStatus,
  };

  await store.updateConcessao(state.orgId, concessao.id, {
    config: updatedConfig,
    secret: JSON.stringify(newBlob),
  });

  await store.appendAuditLog(state.orgId, {
    correlationId: `admin:concessao-oauth-ok:${concessao.id}:${nowDate.getTime()}`,
    eventType: "concessao.oauth_conectado",
    payload: {
      concessaoId: concessao.id,
      toolKey: concessao.toolKey,
      issuer: state.issuer,
      scope,
      hasRefreshToken: Boolean(refreshToken),
      expiresAt,
    },
  });

  return {
    ok: true,
    organizationId: state.orgId,
    concessaoId: concessao.id,
    concessaoNome: concessao.nome,
    scope,
    expiresAt,
    mensagem: `Login OAuth concluído para ${concessao.nome}. Tokens cifrados no cofre da Organização.`,
  };
}

// ---------------------------------------------------------------------------
// 4. Desconectar OAuth (limpa tokens mantendo clientId/config de endpoints)
// ---------------------------------------------------------------------------
export async function disconnectMcpOAuth(args: {
  store: GovernanceStore;
  organizationId: string;
  concessaoId: string;
  now?: () => Date;
}): Promise<ConcessaoFerramentaRecord> {
  const { store, organizationId, concessaoId } = args;
  const concessao = (await store.listConcessoes(organizationId)).find((c) => c.id === concessaoId);
  if (!concessao) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada nesta Organização.");

  const existingSecretRaw = concessao.hasSecret ? await store.getConcessaoSecret(organizationId, concessaoId).catch(() => null) : null;
  const blob = parseStoredSecret(existingSecretRaw);
  const nextBlob: StoredOAuthSecretBlob = {};
  if (typeof blob.client_secret === "string" && blob.client_secret.length > 0) {
    nextBlob.client_secret = blob.client_secret;
  }

  const prevStatus = (concessao.config?.oauthStatus as Partial<McpOAuthStatus> | undefined) ?? {};
  const oauthStatus: McpOAuthStatus = {
    conectado: false,
    conectadoEm: null,
    expiresAt: null,
    scope: null,
    issuer: prevStatus.issuer ?? null,
    clientId: prevStatus.clientId ?? null,
    hasRefreshToken: false,
  };

  const updated = await store.updateConcessao(organizationId, concessaoId, {
    config: { ...(concessao.config ?? {}), oauthStatus },
    secret: Object.keys(nextBlob).length > 0 ? JSON.stringify(nextBlob) : "{}",
  });

  await store.appendAuditLog(organizationId, {
    correlationId: `admin:concessao-oauth-disconnect:${concessaoId}:${(args.now ?? (() => new Date()))().getTime()}`,
    eventType: "concessao.oauth_desconectado",
    payload: { concessaoId, toolKey: concessao.toolKey },
  });

  return updated;
}

// ---------------------------------------------------------------------------
// 5. Refresh automático transparente de access_token em tempo de execução
// ---------------------------------------------------------------------------
export async function refreshMcpOAuthIfNeeded(args: {
  store: GovernanceStore;
  organizationId: string;
  concessao: Pick<ConcessaoFerramentaRecord, "id" | "toolKey" | "config" | "hasSecret">;
  secretRaw: string | null;
  deps?: ProbeDeps;
}): Promise<string | null> {
  const { store, organizationId, concessao, secretRaw, deps = {} } = args;
  if (!secretRaw) return null;
  const auth = getAuthConfig(concessao);
  if (auth.tipo !== "oauth2") return secretRaw;

  const blob = parseStoredSecret(secretRaw);
  const refreshToken = asString(blob.refresh_token);
  const tokenEndpoint = asString(auth.tokenEndpoint);
  const clientId = asString(auth.clientId);
  const expiresAtMs = typeof blob.expires_at === "string" ? Date.parse(blob.expires_at) : Number.NaN;
  const nowMs = (deps.now ?? (() => new Date()))().getTime();

  const needsRefresh = Number.isFinite(expiresAtMs) && nowMs + REFRESH_SKEW_MS >= expiresAtMs;
  if (!needsRefresh || !refreshToken || !tokenEndpoint || !clientId) return secretRaw;

  try {
    const form = new URLSearchParams();
    form.set("grant_type", "refresh_token");
    form.set("refresh_token", refreshToken);
    form.set("client_id", clientId);
    if (typeof blob.client_secret === "string" && blob.client_secret.length > 0) {
      form.set("client_secret", blob.client_secret);
    }

    const res = await safeFetchJson(
      tokenEndpoint,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: form.toString(),
      },
      deps,
    );
    const nextAccess = res.status >= 200 && res.status < 300 ? asString(res.json?.access_token) : null;
    if (!nextAccess) return secretRaw;

    const nextRefresh = asString(res.json?.refresh_token) ?? refreshToken;
    const expiresIn = typeof res.json?.expires_in === "number" ? res.json.expires_in : Number(res.json?.expires_in);
    const nextExpiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(nowMs + expiresIn * 1000).toISOString() : undefined;
    const nextScope = asString(res.json?.scope) ?? (typeof blob.scope === "string" ? blob.scope : undefined);

    const nextBlob: StoredOAuthSecretBlob = {
      ...blob,
      access_token: nextAccess,
      refresh_token: nextRefresh,
      ...(nextExpiresAt ? { expires_at: nextExpiresAt } : {}),
      ...(nextScope ? { scope: nextScope } : {}),
    };
    const nextRaw = JSON.stringify(nextBlob);
    const prevStatus = (concessao.config?.oauthStatus as Partial<McpOAuthStatus> | undefined) ?? {};
    const nextStatus: McpOAuthStatus = {
      conectado: true,
      conectadoEm: prevStatus.conectadoEm ?? new Date(nowMs).toISOString(),
      expiresAt: nextExpiresAt ?? null,
      scope: nextScope ?? null,
      issuer: prevStatus.issuer ?? asString(auth.issuer),
      clientId,
      hasRefreshToken: true,
    };

    await store.updateConcessao(organizationId, concessao.id, {
      secret: nextRaw,
      config: { ...(concessao.config ?? {}), oauthStatus: nextStatus },
    });
    return nextRaw;
  } catch {
    return secretRaw;
  }
}
