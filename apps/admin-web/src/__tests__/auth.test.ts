import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getUser = vi.fn();
const signOut = vi.fn();

vi.mock("@supabase/ssr", async (original) => ({
  ...(await original<typeof import("@supabase/ssr")>()),
  createServerClient: vi.fn(() => ({ auth: { getUser, signOut } })),
}));

import { authHabilitada, configSupabase } from "../lib/auth/config";
import { classificarRota, sanitizarDestino, urlLogin } from "../lib/auth/redirect";
import { traduzirErroAuth, validarEmail, validarSenhaNova } from "../lib/auth/erros";
import { proxy } from "../proxy";
import { GET as authMe } from "../app/api/auth/me/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { GET as authConfig } from "../app/api/auth/config/route";
import { GET as studioGet } from "../app/api/studio/[...path]/route";

const SEGREDO = "token-secreto-servidor";

function semUsuario() {
  getUser.mockResolvedValue({ data: { user: null }, error: { name: "AuthSessionMissingError", message: "Auth session missing!" } });
}

function comUsuario(extra: Record<string, unknown> = {}) {
  getUser.mockResolvedValue({
    data: {
      user: { id: "auth-123", email: "ana@maxima.agr.br", email_confirmed_at: "2026-01-01T00:00:00Z", user_metadata: { role: "admin" }, ...extra },
    },
    error: null,
  });
}

// NextURL normaliza 127.0.0.1 → localhost; em runtime o adapter relativiza o Location do mesmo host.
function caminho(location: string | null): string {
  const url = new URL(location ?? "", "http://localhost:3001");
  return `${url.pathname}${url.search}`;
}

function habilitarAuth() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projeto.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-publica");
  vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "");
}

describe("config de auth", () => {
  it("só habilita com URL+anon e sem ADMIN_WEB_AUTH_DISABLED=true", () => {
    expect(authHabilitada({})).toBe(false);
    expect(authHabilitada({ NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co" })).toBe(false);
    const completo = { NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" };
    expect(authHabilitada(completo)).toBe(true);
    expect(authHabilitada({ ...completo, ADMIN_WEB_AUTH_DISABLED: "TRUE" })).toBe(false);
    expect(authHabilitada({ ...completo, ADMIN_WEB_AUTH_DISABLED: "false" })).toBe(true);
    expect(configSupabase({ ...completo, SUPABASE_SERVICE_ROLE_KEY: "srv" })).toEqual({ url: "https://x.supabase.co", anonKey: "anon" });
  });
});

describe("redirect saneado", () => {
  it("bloqueia open redirect e loops", () => {
    expect(sanitizarDestino("/governanca?tab=usuarios")).toBe("/governanca?tab=usuarios");
    expect(sanitizarDestino("//evil.com")).toBe("/");
    expect(sanitizarDestino("/\\evil.com")).toBe("/");
    expect(sanitizarDestino("https://evil.com")).toBe("/");
    expect(sanitizarDestino("/login?next=/x")).toBe("/");
    expect(sanitizarDestino("/api/studio/health")).toBe("/");
    expect(sanitizarDestino(null)).toBe("/");
    expect(urlLogin("/rotinas?x=1")).toBe("/login?next=%2Frotinas%3Fx%3D1");
    expect(urlLogin("/")).toBe("/login");
  });

  it("classifica rotas", () => {
    expect(classificarRota("/login")).toBe("publica");
    expect(classificarRota("/_next/static/chunk.js")).toBe("publica");
    expect(classificarRota("/icon.svg")).toBe("publica");
    expect(classificarRota("/api/auth/me")).toBe("api-auth");
    expect(classificarRota("/api/studio/health")).toBe("api-studio");
    expect(classificarRota("/governanca")).toBe("protegida");
  });
});

describe("mensagens de auth em PT-BR", () => {
  it("traduz erros do Supabase Auth", () => {
    expect(traduzirErroAuth({ code: "invalid_credentials", message: "Invalid login credentials" })).toMatch(/E-mail ou senha/);
    expect(traduzirErroAuth({ code: "email_not_confirmed" })).toMatch(/confirm/i);
    expect(traduzirErroAuth({ code: "user_already_exists" })).toMatch(/Já existe/);
    expect(traduzirErroAuth({ status: 429 })).toMatch(/tentativas|aguarde/i);
    expect(traduzirErroAuth(new TypeError("Failed to fetch"))).toMatch(/conex|rede|alcançar/i);
  });

  it("valida senha nova e e-mail", () => {
    expect(validarSenhaNova("curta1")).not.toBeNull();
    expect(validarSenhaNova("somenteletras")).not.toBeNull();
    expect(validarSenhaNova("senhaforte123")).toBeNull();
    expect(validarEmail("ana@maxima.agr.br")).toBeNull();
    expect(validarEmail("ana@")).not.toBeNull();
  });
});

describe("proxy.ts (Next 16)", () => {
  beforeEach(() => {
    getUser.mockReset();
    habilitarAuth();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("sem sessão: página → /login?next=…", async () => {
    semUsuario();
    const resposta = await proxy(new NextRequest("http://127.0.0.1:3001/governanca?tab=usuarios"));
    expect(resposta.status).toBe(307);
    expect(caminho(resposta.headers.get("location"))).toBe("/login?next=%2Fgovernanca%3Ftab%3Dusuarios");
  });

  it("sem sessão: /api/studio/* → 401 JSON (sem redirect)", async () => {
    semUsuario();
    const resposta = await proxy(new NextRequest("http://127.0.0.1:3001/api/studio/health"));
    expect(resposta.status).toBe(401);
    expect((await resposta.json()).error).toBe("SESSAO_EXPIRADA");
  });

  it("/login e /api/auth/* passam; /login com sessão volta ao destino saneado", async () => {
    semUsuario();
    expect((await proxy(new NextRequest("http://127.0.0.1:3001/login"))).headers.get("x-middleware-next")).toBe("1");
    expect((await proxy(new NextRequest("http://127.0.0.1:3001/api/auth/me"))).headers.get("x-middleware-next")).toBe("1");
    comUsuario();
    const volta = await proxy(new NextRequest("http://127.0.0.1:3001/login?next=//evil.com"));
    expect(caminho(volta.headers.get("location"))).toBe("/");
  });

  it("com sessão segue adiante; auth desabilitada nem consulta o Supabase", async () => {
    comUsuario();
    expect((await proxy(new NextRequest("http://127.0.0.1:3001/rotinas"))).headers.get("x-middleware-next")).toBe("1");
    getUser.mockReset();
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
    const livre = await proxy(new NextRequest("http://127.0.0.1:3001/rotinas"));
    expect(livre.headers.get("x-middleware-next")).toBe("1");
    expect(getUser).not.toHaveBeenCalled();
  });
});

describe("route handlers de auth", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    getUser.mockReset();
    signOut.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MASTRA_SERVER_INTERNAL_URL", "http://127.0.0.1:4999");
    vi.stubEnv("MASTRA_ADMIN_API_TOKEN", SEGREDO);
    habilitarAuth();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("/api/auth/me com auth desabilitada devolve perfil neutro", async () => {
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
    const corpo = await (await authMe(new NextRequest("http://127.0.0.1:3001/api/auth/me"))).json();
    expect(corpo).toMatchObject({ authDesabilitada: true, email: null, perfil: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("/api/auth/me sem sessão → 401", async () => {
    semUsuario();
    const resposta = await authMe(new NextRequest("http://127.0.0.1:3001/api/auth/me"));
    expect(resposta.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("/api/auth/me consulta o mastra-server com Bearer server-side e e-mail só quando confirmado", async () => {
    comUsuario();
    fetchMock.mockResolvedValue(
      Response.json({
        authUserId: "auth-123",
        email: "ana@maxima.agr.br",
        usuario: { id: "u-a", nome: "Ana Souza" },
        organizacoes: [{ id: "org-1", slug: "maxima", nome: "Máxima", tipo: "interna", nivelPermissao: 4, via: "propria" }],
        maxNivelPermissao: 4,
      }),
    );
    const resposta = await authMe(new NextRequest("http://127.0.0.1:3001/api/auth/me"));
    const corpo = await resposta.json();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const destino = new URL(url);
    expect(destino.pathname).toBe("/api/admin/auth/me");
    expect(destino.searchParams.get("authUserId")).toBe("auth-123");
    expect(destino.searchParams.get("email")).toBe("ana@maxima.agr.br");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${SEGREDO}`);
    expect(corpo).toMatchObject({ authDesabilitada: false, nome: "Ana Souza", perfil: { maxNivelPermissao: 4 }, perfilErro: null });
    expect(JSON.stringify(corpo)).not.toContain(SEGREDO);
    expect(JSON.stringify(corpo)).not.toContain("user_metadata");
    expect(resposta.headers.get("cache-control")).toContain("no-store");

    comUsuario({ email_confirmed_at: null });
    fetchMock.mockResolvedValue(Response.json({ error: "NAO_VINCULADO", mensagem: "Operador sem Usuário vinculado." }, { status: 404 }));
    const semEmail = await (await authMe(new NextRequest("http://127.0.0.1:3001/api/auth/me"))).json();
    expect(new URL((fetchMock.mock.calls[1] as [string])[0]).searchParams.has("email")).toBe(false);
    expect(semEmail.perfilErro).toEqual({ code: "NAO_VINCULADO", mensagem: "Operador sem Usuário vinculado.", status: 404 });
  });

  it("logout encerra a sessão e apaga os cookies sb-*", async () => {
    signOut.mockResolvedValue({ error: null });
    const resposta = await logout(
      new NextRequest("http://127.0.0.1:3001/api/auth/logout", {
        method: "POST",
        headers: { cookie: "sb-projeto-auth-token.0=abc; sb-projeto-auth-token.1=def; tema=escuro" },
      }),
    );
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(await resposta.json()).toMatchObject({ ok: true, redirectTo: "/login" });
    const apagados = resposta.headers.getSetCookie().join("\n");
    expect(apagados).toMatch(/sb-projeto-auth-token\.0=;/);
    expect(apagados).toMatch(/sb-projeto-auth-token\.1=;/);
    expect(apagados).not.toMatch(/tema=/);
  });

  it("proxy do Studio exige sessão quando a auth está ligada e bloqueia /api/admin/auth/*", async () => {
    const ctx = (...path: string[]) => ({ params: Promise.resolve({ path }) });
    semUsuario();
    const negado = await studioGet(new NextRequest("http://127.0.0.1:3001/api/studio/health"), ctx("health"));
    expect(negado.status).toBe(401);
    expect((await negado.json()).error).toBe("SESSAO_EXPIRADA");
    expect(fetchMock).not.toHaveBeenCalled();

    comUsuario();
    fetchMock.mockResolvedValue(Response.json({ ok: true }));
    const liberado = await studioGet(
      new NextRequest("http://127.0.0.1:3001/api/studio/health", { headers: { "x-operator-id": "operador-forjado" } }),
      ctx("health"),
    );
    expect(liberado.status).toBe(200);
    // Dono das Conversas do Playground: sempre o usuário da sessão, nunca o cabeçalho do navegador.
    const [, initLiberado] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((initLiberado.headers as Headers).get("x-operator-id")).toBe("auth-123");

    const forjado = await studioGet(
      new NextRequest("http://127.0.0.1:3001/api/studio/api/admin/auth/me?authUserId=outro"),
      ctx("api", "admin", "auth", "me"),
    );
    expect(forjado.status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/auth/config (login sem sessão)", () => {
  beforeEach(() => habilitarAuth());
  afterEach(() => vi.unstubAllEnvs());

  it("informa auth habilitada sem exigir sessão e sem expor configuração", async () => {
    const resposta = authConfig();
    expect(resposta.status).toBe(200);
    const corpo = (await resposta.json()) as Record<string, unknown>;
    expect(corpo).toEqual({ authDesabilitada: false });
    expect(JSON.stringify(corpo)).not.toContain("anon-publica");
  });

  it("informa auth desabilitada com ADMIN_WEB_AUTH_DISABLED=true", async () => {
    vi.stubEnv("ADMIN_WEB_AUTH_DISABLED", "true");
    expect(await authConfig().json()).toEqual({ authDesabilitada: true });
  });

  it("é pública no proxy (classificada como api-auth)", () => {
    expect(classificarRota("/api/auth/config")).toBe("api-auth");
  });
});
