/**
 * `GET /api/auth/me` — perfil do operador logado.
 *
 * 1. Identidade: `supabase.auth.getUser()` server-side (nunca `user_metadata`).
 * 2. Papéis/Organizações: `GET {mastra}/api/admin/auth/me?authUserId=…&email=…` com o Bearer
 *    anexado SOMENTE aqui no servidor. O e-mail só segue quando confirmado no Supabase.
 * 3. Auth desabilitada (`ADMIN_WEB_AUTH_DISABLED=true` ou sem Supabase): perfil neutro.
 */
import type { NextRequest } from "next/server";
import { authHabilitada, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA } from "../../../../lib/auth/config";
import { cookiesDoCabecalho, obterUsuario } from "../../../../lib/auth/server";
import { normalizarAuthMe, isRecord } from "../../../../lib/normalizadores-admin";
import { adminToken, erroJson, internalBaseUrl } from "../../../../lib/server/mastra";
import type { OperadorSessao } from "../../../../lib/types";

export const dynamic = "force-dynamic";

const TIMEOUT_MS = 10_000;
const SEM_CACHE = { "cache-control": "private, no-store" } as const;

export async function GET(request: NextRequest): Promise<Response> {
  if (!authHabilitada()) {
    const neutro: OperadorSessao = {
      authDesabilitada: true,
      authUserId: null,
      email: null,
      emailConfirmado: false,
      nome: null,
      perfil: null,
      perfilErro: null,
    };
    return Response.json(neutro, { headers: SEM_CACHE });
  }

  const usuario = await obterUsuario({ getAll: () => cookiesDoCabecalho(request.headers) });
  if (!usuario) return erroJson(401, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA);

  const emailConfirmado = Boolean(usuario.email && usuario.email_confirmed_at);
  const params = new URLSearchParams({ authUserId: usuario.id });
  if (emailConfirmado && usuario.email) params.set("email", usuario.email);

  let perfil: OperadorSessao["perfil"] = null;
  let perfilErro: OperadorSessao["perfilErro"] = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const upstream = await fetch(`${internalBaseUrl()}/api/admin/auth/me?${params.toString()}`, {
      headers: { accept: "application/json", authorization: `Bearer ${adminToken()}` },
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    const corpo: unknown = await upstream.json().catch(() => null);
    if (upstream.ok) {
      perfil = normalizarAuthMe(corpo);
      if (!perfil) {
        perfilErro = { code: "RESPOSTA_INVALIDA", mensagem: "Perfil em formato inesperado.", status: upstream.status };
      }
    } else {
      const envelope = isRecord(corpo) ? corpo : {};
      perfilErro = {
        code: typeof envelope.error === "string" ? envelope.error : `HTTP_${upstream.status}`,
        mensagem:
          typeof envelope.mensagem === "string" ? envelope.mensagem : `mastra-server respondeu HTTP ${upstream.status}.`,
        status: upstream.status,
      };
    }
  } catch (erro) {
    const abortado = erro instanceof Error && erro.name === "AbortError";
    perfilErro = {
      code: abortado ? "MASTRA_TIMEOUT" : "MASTRA_INACESSIVEL",
      mensagem: abortado ? "mastra-server não respondeu a tempo." : "mastra-server inacessível.",
      status: null,
    };
  } finally {
    clearTimeout(timer);
  }

  const resposta: OperadorSessao = {
    authDesabilitada: false,
    authUserId: usuario.id,
    email: usuario.email ?? null,
    emailConfirmado,
    nome: perfil?.usuario?.nome ?? null,
    perfil,
    perfilErro,
  };
  return Response.json(resposta, { headers: SEM_CACHE });
}
