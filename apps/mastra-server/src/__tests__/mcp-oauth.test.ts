import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import {
  completeMcpOAuthCallback,
  disconnectMcpOAuth,
  openOAuthState,
  refreshMcpOAuthIfNeeded,
  startMcpOAuthFlow,
} from "../admin/mcp-oauth.js";
import { probeConcessao } from "../admin/probes.js";

const MASTER_KEY = randomBytes(32).toString("hex");
const REDIRECT_URI = "https://agentes-ia-maxima.vercel.app/api/oauth/mcp/callback";
const CLIENT_META_URL = "https://agentes-ia-maxima.vercel.app/.well-known/mcp-oauth-client.json";

const safeLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("MCP OAuth 2.1 (RFC 9728 + RFC 8414 + RFC 7591 + PKCE + Refresh)", () => {
  it("descobre metadados, registra cliente via DCR, gera URL PKCE S256, conclui callback e cifra tokens no cofre", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: MASTER_KEY });
    const org = await store.createOrganizacao({ slug: "faz-oauth", nome: "Fazenda OAuth", tipo: "cliente" });
    const concessao = await store.createConcessao(org.id, {
      toolKey: "notion_mcp",
      nome: "Notion MCP",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.notion.example/mcp",
      capabilities: ["docs_leitura"],
      config: { auth: { tipo: "oauth2" } },
    });

    const requests: Array<{ url: string; method: string; body?: string }> = [];
    const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      requests.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      if (url === "https://mcp.notion.example/mcp") {
        return new Response("Unauthorized", {
          status: 401,
          headers: {
            "www-authenticate": 'Bearer resource_metadata="https://mcp.notion.example/.well-known/oauth-protected-resource", scope="mcp:read"',
          },
        });
      }
      if (url === "https://mcp.notion.example/.well-known/oauth-protected-resource") {
        return jsonRes({
          resource: "https://mcp.notion.example/mcp",
          authorization_servers: ["https://auth.notion.example"],
          scopes_supported: ["mcp:read", "mcp:write"],
        });
      }
      if (url === "https://auth.notion.example/.well-known/oauth-authorization-server") {
        return jsonRes({
          issuer: "https://auth.notion.example",
          authorization_endpoint: "https://auth.notion.example/oauth/authorize",
          token_endpoint: "https://auth.notion.example/oauth/token",
          registration_endpoint: "https://auth.notion.example/oauth/register",
          scopes_supported: ["mcp:read", "mcp:write"],
        });
      }
      if (url === "https://auth.notion.example/oauth/register") {
        return jsonRes({ client_id: "dcr-client-123", client_secret: "dcr-secret-xyz" }, 201);
      }
      if (url === "https://auth.notion.example/oauth/token") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        expect(params.get("grant_type")).toBe("authorization_code");
        expect(params.get("code")).toBe("auth-code-999");
        expect(params.get("client_id")).toBe("dcr-client-123");
        expect(params.get("client_secret")).toBe("dcr-secret-xyz");
        expect(params.get("code_verifier")).toBeTruthy();
        return jsonRes({
          access_token: "at_secret_token_111",
          refresh_token: "rt_secret_refresh_222",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "mcp:read",
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    const nowMs = Date.parse("2026-12-17T20:00:00.000Z");
    const deps = { fetch: fakeFetch, lookup: safeLookup, now: () => new Date(nowMs), encryptionKeyHex: MASTER_KEY };

    // 1. Iniciar fluxo OAuth
    const started = await startMcpOAuthFlow({
      store,
      organizationId: org.id,
      concessaoId: concessao.id,
      input: { redirectUri: REDIRECT_URI, clientMetadataUrl: CLIENT_META_URL },
      deps,
    });
    expect(started.discovered.registrationMode).toBe("dcr");
    expect(started.discovered.clientId).toBe("dcr-client-123");
    const authUrl = new URL(started.authorizeUrl);
    expect(authUrl.origin + authUrl.pathname).toBe("https://auth.notion.example/oauth/authorize");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("client_id")).toBe("dcr-client-123");
    const state = authUrl.searchParams.get("state")!;
    expect(state.length).toBeGreaterThan(30);

    // State adulterado ou expirado é recusado.
    expect(() => openOAuthState(`${state}x`, MASTER_KEY, nowMs)).toThrow(/inválido|adulterado/i);
    expect(() => openOAuthState(state, MASTER_KEY, nowMs + 11 * 60 * 1000)).toThrow(/expirada/i);

    // 2. Callback troca código por tokens e salva cifrado no cofre
    const cb = await completeMcpOAuthCallback({
      store,
      input: { state, code: "auth-code-999" },
      deps,
    });
    expect(cb.ok).toBe(true);
    expect(cb.concessaoId).toBe(concessao.id);
    expect(JSON.stringify(cb)).not.toContain("at_secret_token_111");
    expect(JSON.stringify(cb)).not.toContain("rt_secret_refresh_222");

    // Verifica cofre + config segura (sem tokens em config nem em audit_logs)
    const saved = (await store.listConcessoes(org.id)).find((c) => c.id === concessao.id)!;
    expect(saved.hasSecret).toBe(true);
    expect(saved.config.oauthStatus).toMatchObject({ conectado: true, hasRefreshToken: true, clientId: "dcr-client-123" });
    expect(JSON.stringify(saved.config)).not.toContain("at_secret_token_111");

    const secretRaw = await store.getConcessaoSecret(org.id, concessao.id);
    expect(JSON.parse(secretRaw!)).toMatchObject({
      access_token: "at_secret_token_111",
      refresh_token: "rt_secret_refresh_222",
      client_secret: "dcr-secret-xyz",
    });

    const audits = await store.listAuditLogs(org.id, { limit: 20 });
    expect(JSON.stringify(audits)).not.toContain("at_secret_token_111");
    expect(JSON.stringify(audits)).not.toContain("dcr-secret-xyz");

    // 3. Refresh automático quando o token está a 30s de expirar
    const refreshedRaw = await refreshMcpOAuthIfNeeded({
      store,
      organizationId: org.id,
      concessao: saved,
      secretRaw,
      deps: {
        lookup: safeLookup,
        now: () => new Date(nowMs + 3570 * 1000),
        fetch: async (url, init) => {
          expect(url).toBe("https://auth.notion.example/oauth/token");
          const p = new URLSearchParams(String(init?.body ?? ""));
          expect(p.get("grant_type")).toBe("refresh_token");
          expect(p.get("refresh_token")).toBe("rt_secret_refresh_222");
          return jsonRes({ access_token: "at_refreshed_333", refresh_token: "rt_refreshed_444", expires_in: 3600 });
        },
      },
    });
    expect(JSON.parse(refreshedRaw!)).toMatchObject({ access_token: "at_refreshed_333", refresh_token: "rt_refreshed_444" });

    // 4. Desconectar limpa tokens mas preserva client_secret
    const disconnected = await disconnectMcpOAuth({ store, organizationId: org.id, concessaoId: concessao.id });
    expect(disconnected.config.oauthStatus).toMatchObject({ conectado: false, hasRefreshToken: false });
    const afterSecret = JSON.parse((await store.getConcessaoSecret(org.id, concessao.id))!);
    expect(afterSecret.access_token).toBeUndefined();
    expect(afterSecret.client_secret).toBe("dcr-secret-xyz");
  });

  it("probeConcessao detecta 401 OAuth em MCP e envia cabeçalho correto quando autenticado", async () => {
    const semToken = await probeConcessao(
      {
        concessao: { tipo: "mcp_http", endpointUrl: "https://mcp.linear.example/mcp", toolKey: "linear_mcp", config: { auth: { tipo: "oauth2" } } },
        secret: null,
      },
      {
        lookup: safeLookup,
        fetch: async () => new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Bearer resource_metadata="https://mcp.linear.example/.well-known/oauth-protected-resource"' } }),
      },
    );
    expect(semToken.ok).toBe(false);
    expect(semToken.requiresOAuth).toBe(true);
    expect(semToken.mensagem).toContain("OAuth");

    let seenAuth = "";
    const comToken = await probeConcessao(
      {
        concessao: { tipo: "mcp_http", endpointUrl: "https://mcp.linear.example/mcp", toolKey: "linear_mcp", config: { auth: { tipo: "oauth2" } } },
        secret: JSON.stringify({ access_token: "tok_abc" }),
      },
      {
        lookup: safeLookup,
        fetch: async (_url, init) => {
          seenAuth = (init?.headers as Record<string, string>)?.authorization ?? "";
          return new Response("OK", { status: 200 });
        },
      },
    );
    expect(comToken.ok).toBe(true);
    expect(seenAuth).toBe("Bearer tok_abc");
  });

  it("não usa clientMetadataUrl quando o provedor recusa DCR e não anuncia client_id_metadata_document_supported", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: MASTER_KEY });
    const org = await store.createOrganizacao({ slug: "faz-dropbox", nome: "Fazenda Dropbox", tipo: "cliente" });
    const concessao = await store.createConcessao(org.id, {
      toolKey: "dropbox_mcp",
      nome: "Dropbox MCP",
      tipo: "mcp_http",
      modo: "leitura",
      minNivelPermissao: 1,
      endpointUrl: "https://mcp.dropbox.example/mcp",
      capabilities: [],
      config: { auth: { tipo: "oauth2" } },
    });

    const fakeFetch = async (url: string): Promise<Response> => {
      if (url === "https://mcp.dropbox.example/mcp") return new Response("Unauthorized", { status: 401 });
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return jsonRes({
          issuer: "https://mcp.dropbox.example",
          authorization_endpoint: "https://mcp.dropbox.example/oauth2/authorize",
          token_endpoint: "https://mcp.dropbox.example/oauth2/token",
          registration_endpoint: "https://mcp.dropbox.example/oauth2/register",
        });
      }
      if (url.endsWith("/oauth2/register")) {
        return jsonRes(
          { error: "registration_not_supported", error_description: "Only pre-registered MCP trusted partners are allowed." },
          403,
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    await expect(
      startMcpOAuthFlow({
        store,
        organizationId: org.id,
        concessaoId: concessao.id,
        input: { redirectUri: REDIRECT_URI, clientMetadataUrl: CLIENT_META_URL },
        deps: { fetch: fakeFetch, lookup: safeLookup, encryptionKeyHex: MASTER_KEY },
      }),
    ).rejects.toThrow(/Only pre-registered MCP trusted partners|Client ID/);
  });
});
