/**
 * `POST /api/auth/logout` — encerra a sessão Supabase do operador e limpa os cookies `sb-*`.
 *
 * Responde JSON `{ ok: true, redirectTo: "/login" }` para `fetch`; formulários HTML
 * (`Accept: text/html`) recebem um redirect 303 para `/login`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { authHabilitada } from "../../../../lib/auth/config";
import { ROTA_LOGIN } from "../../../../lib/auth/redirect";
import { cookiesDoCabecalho, criarSupabaseServidor } from "../../../../lib/auth/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest): Promise<Response> {
  const querHtml = (request.headers.get("accept") ?? "").includes("text/html");
  const response = querHtml
    ? NextResponse.redirect(new URL(ROTA_LOGIN, request.url), 303)
    : NextResponse.json({ ok: true, redirectTo: ROTA_LOGIN, authDesabilitada: !authHabilitada() });
  response.headers.set("cache-control", "private, no-store");

  const cookiesRequisicao = cookiesDoCabecalho(request.headers);
  if (authHabilitada()) {
    try {
      const supabase = criarSupabaseServidor({
        getAll: () => cookiesRequisicao,
        setAll: (cookies) => {
          for (const { name, value, options } of cookies) response.cookies.set(name, value, options);
        },
      });
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      // Falha ao revogar no Supabase não impede limpar os cookies locais abaixo.
    }
  }

  // Garante a remoção de todos os cookies de sessão do Supabase (inclusive chunks `.0`, `.1`…).
  for (const { name } of cookiesRequisicao) {
    if (name.startsWith("sb-")) response.cookies.set(name, "", { path: "/", maxAge: 0 });
  }
  return response;
}
