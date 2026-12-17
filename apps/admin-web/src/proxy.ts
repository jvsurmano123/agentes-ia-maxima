/**
 * Proxy do Next.js 16 (substitui o antigo `middleware.ts`, agora depreciado).
 *
 * - Renova a sessão do Supabase Auth (cookies) e valida o operador com `getUser()`.
 * - Página sem sessão → redireciona para `/login?next=<caminho>`.
 * - `/api/studio/*` sem sessão → 401 JSON (nunca redirect: quem chama é o `fetch` do console).
 * - `/login` com sessão válida → volta para o destino saneado.
 * - Desligado quando `ADMIN_WEB_AUTH_DISABLED=true` ou sem `NEXT_PUBLIC_SUPABASE_URL`.
 *
 * O proxy é uma checagem otimista: o Route Handler `/api/studio/[...path]` revalida a
 * sessão por conta própria antes de anexar o Bearer do mastra-server.
 */
import { NextResponse, type NextRequest } from "next/server";
import { authHabilitada, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA } from "./lib/auth/config";
import { classificarRota, ROTA_LOGIN, sanitizarDestino, urlLogin } from "./lib/auth/redirect";
import { obterUsuario } from "./lib/auth/server";

function copiarCookies(origem: NextResponse, destino: NextResponse): NextResponse {
  for (const cookie of origem.cookies.getAll()) destino.cookies.set(cookie);
  destino.headers.set("cache-control", "private, no-cache, no-store, must-revalidate, max-age=0");
  return destino;
}

export async function proxy(request: NextRequest) {
  if (!authHabilitada()) return NextResponse.next();

  const { pathname, search } = request.nextUrl;
  const classe = classificarRota(pathname);
  if (classe === "api-auth") return NextResponse.next();
  if (classe === "publica" && pathname !== ROTA_LOGIN) return NextResponse.next();

  let response = NextResponse.next({ request });
  const usuario = await obterUsuario({
    getAll: () => request.cookies.getAll(),
    setAll: (cookies, headers) => {
      for (const { name, value } of cookies) request.cookies.set(name, value);
      response = NextResponse.next({ request });
      for (const { name, value, options } of cookies) response.cookies.set(name, value, options);
      for (const [chave, valor] of Object.entries(headers)) response.headers.set(chave, valor);
    },
  });

  if (pathname === ROTA_LOGIN) {
    if (!usuario) return response;
    const destino = sanitizarDestino(request.nextUrl.searchParams.get("next"));
    return copiarCookies(response, NextResponse.redirect(new URL(destino, request.url)));
  }

  if (usuario) return response;

  if (classe === "api-studio") {
    const negado = NextResponse.json(
      { error: CODIGO_SESSAO_EXPIRADA, mensagem: MENSAGEM_SESSAO_EXPIRADA },
      { status: 401 },
    );
    return copiarCookies(response, negado);
  }

  const login = new URL(urlLogin(`${pathname}${search}`), request.url);
  return copiarCookies(response, NextResponse.redirect(login));
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|icon.svg|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|woff|woff2)$).*)",
  ],
};
