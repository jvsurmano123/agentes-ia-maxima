import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();

vi.mock("@supabase/ssr", async (original) => ({
  ...(await original<typeof import("@supabase/ssr")>()),
  createServerClient: vi.fn(() => ({ auth: { getUser } })),
}));

import { NextRequest } from "next/server";
import { GET } from "../app/api/oauth/mcp/callback/route";

describe("callback OAuth MCP do Admin Web", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    getUser.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MASTRA_SERVER_INTERNAL_URL", "http://127.0.0.1:4999/");
    vi.stubEnv("MASTRA_ADMIN_API_TOKEN", "token-secreto-servidor");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projeto.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-publica");
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("envia o operador da sessão no x-operator-id", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "auth-123" } }, error: null });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, mensagem: "Conectado." }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const resposta = await GET(
      new NextRequest("http://127.0.0.1:3001/api/oauth/mcp/callback?state=abc&code=xyz", {
        headers: { cookie: "sb=1" },
      }),
    );
    expect(resposta.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4999/api/admin/oauth/mcp/callback");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer token-secreto-servidor");
    expect(headers["x-operator-id"]).toBe("auth-123");
  });

  it("sem sessão, não chama o mastra-server", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthSessionMissingError", message: "missing" } });
    const resposta = await GET(new NextRequest("http://127.0.0.1:3001/api/oauth/mcp/callback?state=abc&code=xyz"));
    expect(resposta.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
