import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { DELETE, GET, POST } from "../app/api/studio/[...path]/route";
import { resolveMastraServerUrl } from "../lib/api";
import { diffLinhas } from "../lib/studio";

function requisicao(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): NextRequest {
  const headers = new Headers(init.headers ?? {});
  return {
    method: init.method ?? "GET",
    headers,
    nextUrl: new URL(url),
    text: async () => init.body ?? "",
  } as unknown as NextRequest;
}

function ctx(...path: string[]) {
  return { params: Promise.resolve({ path }) };
}

describe("proxy /api/studio/[...path] (server-side)", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MASTRA_SERVER_INTERNAL_URL", "http://127.0.0.1:4999/");
    vi.stubEnv("MASTRA_ADMIN_API_TOKEN", "token-secreto-servidor");
    // Estes casos cobrem o encaminhamento; a exigência de sessão é testada em auth.test.ts.
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("encaminha GET com query e injeta o Bearer apenas no servidor", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ agentes: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const resposta = await GET(
      requisicao("http://127.0.0.1:3001/api/studio/api/admin/organizacoes/org-1/agentes?incluirInativos=1", {
        headers: { authorization: "Bearer do-navegador", cookie: "sessao=1", "x-correlation-id": "corr-1" },
      }),
      ctx("api", "admin", "organizacoes", "org-1", "agentes"),
    );
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ agentes: [] });
    const [destino, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(destino).toBe("http://127.0.0.1:4999/api/admin/organizacoes/org-1/agentes?incluirInativos=1");
    const headers = init.headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer token-secreto-servidor");
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("x-correlation-id")).toBe("corr-1");
    expect(resposta.headers.get("cache-control")).toBe("no-store");
  });

  it("repassa corpo e status de erro reais do mastra-server (sem mascarar)", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "ENTRADA_INVALIDA", mensagem: "id inválido" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
    );
    const corpo = JSON.stringify({ id: "X", nome: "Teste" });
    const resposta = await POST(
      requisicao("http://127.0.0.1:3001/api/studio/api/admin/organizacoes/org-1/agentes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: corpo,
      }),
      ctx("api", "admin", "organizacoes", "org-1", "agentes"),
    );
    expect(resposta.status).toBe(400);
    expect(await resposta.json()).toEqual({ error: "ENTRADA_INVALIDA", mensagem: "id inválido" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(init.body).toBe(corpo);
  });

  it("recusa rotas fora da allowlist e path traversal", async () => {
    const fora = await GET(requisicao("http://127.0.0.1:3001/api/studio/api/mastra/agents"), ctx("api", "mastra", "agents"));
    expect(fora.status).toBe(404);
    expect((await fora.json()).error).toBe("ROTA_NAO_PERMITIDA");
    const traversal = await DELETE(
      requisicao("http://127.0.0.1:3001/api/studio/api/admin/..", { method: "DELETE" }),
      ctx("api", "admin", "..", "..", "segredos"),
    );
    expect(traversal.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("devolve 502 MASTRA_INACESSIVEL quando o upstream está fora do ar", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }));
    const resposta = await GET(requisicao("http://127.0.0.1:3001/api/studio/health"), ctx("health"));
    expect(resposta.status).toBe(502);
    const corpo = await resposta.json();
    expect(corpo.error).toBe("MASTRA_INACESSIVEL");
    expect(corpo.mensagem).toContain("ECONNREFUSED");
    expect(JSON.stringify(corpo)).not.toContain("token-secreto-servidor");
  });
});

describe("resolveMastraServerUrl", () => {
  it("override explícito vence; vazio cai no padrão", () => {
    expect(resolveMastraServerUrl("http://mastra.local:4111/")).toBe("http://mastra.local:4111");
    expect(resolveMastraServerUrl("  ")).toBe("http://localhost:4111");
  });
});

describe("diffLinhas", () => {
  it("marca linhas adicionadas e removidas preservando as iguais", () => {
    const diff = diffLinhas("a\nb\nc", "a\nc\nd");
    expect(diff).toEqual([
      { tipo: "igual", texto: "a" },
      { tipo: "del", texto: "b" },
      { tipo: "igual", texto: "c" },
      { tipo: "add", texto: "d" },
    ]);
  });

  it("documentos idênticos não geram alterações", () => {
    expect(diffLinhas("x\ny", "x\ny").every((linha) => linha.tipo === "igual")).toBe(true);
  });
});
