/**
 * Proxy same-origin `/api/studio/*` → `mastra-server` (server-side).
 *
 * Por que existe: o navegador NUNCA fala direto com `:4111`. Ele chama
 * `/api/studio/<path>` na mesma origem do Admin Web e este Route Handler
 * encaminha para `MASTRA_SERVER_INTERNAL_URL` (padrão `http://127.0.0.1:4111`),
 * injetando o `Authorization: Bearer <MASTRA_ADMIN_API_TOKEN>` apenas aqui no
 * servidor — o token jamais entra no bundle JavaScript do cliente.
 *
 * Exemplos:
 *   /api/studio/health                    → http://127.0.0.1:4111/health
 *   /api/studio/api/admin/organizacoes    → http://127.0.0.1:4111/api/admin/organizacoes
 *   /api/studio/api/chat/simulate         → http://127.0.0.1:4111/api/chat/simulate
 *
 * Com o Supabase Auth habilitado, só encaminha quando há operador autenticado
 * (`supabase.auth.getUser()`); caso contrário devolve 401 `SESSAO_EXPIRADA` em JSON.
 */
import type { NextRequest } from "next/server";
import { authHabilitada, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA } from "../../../../lib/auth/config";
import { cookiesDoCabecalho, obterUsuario } from "../../../../lib/auth/server";
import { adminToken, erroJson, internalBaseUrl } from "../../../../lib/server/mastra";

export const dynamic = "force-dynamic";

/** Simulações reais com LLM podem levar dezenas de segundos. */
const UPSTREAM_TIMEOUT_MS = 90_000;

/** Somente estes prefixos do mastra-server podem ser alcançados pelo proxy. */
const PREFIXOS_PERMITIDOS = ["health", "api/admin/", "api/chat/"] as const;

/** Cabeçalhos do cliente repassados ao upstream (Authorization/Cookie NUNCA). */
const CABECALHOS_REPASSADOS = ["accept", "content-type", "x-organization-id", "x-correlation-id"] as const;

/** Perfil do operador só via `/api/auth/me` (que injeta o `authUserId` da sessão, nunca do navegador). */
const PREFIXOS_BLOQUEADOS = ["api/admin/auth/"] as const;

function caminhoPermitido(caminho: string): boolean {
  if (caminho.includes("..") || caminho.includes("//")) return false;
  if (PREFIXOS_BLOQUEADOS.some((prefixo) => caminho.startsWith(prefixo))) return false;
  return PREFIXOS_PERMITIDOS.some((prefixo) => caminho === prefixo || caminho.startsWith(prefixo));
}

async function encaminhar(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  if (authHabilitada()) {
    // Cookies renovados já foram gravados pelo proxy.ts; aqui basta validar a identidade.
    const usuario = await obterUsuario({ getAll: () => cookiesDoCabecalho(request.headers) });
    if (!usuario) return erroJson(401, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA);
  }

  const { path } = await ctx.params;
  const caminho = (path ?? []).map((segmento) => encodeURIComponent(segmento)).join("/");
  if (!caminhoPermitido(caminho)) {
    return erroJson(404, "ROTA_NAO_PERMITIDA", `Rota /${caminho} não é exposta pelo proxy do Studio.`);
  }

  const destino = `${internalBaseUrl()}/${caminho}${request.nextUrl.search}`;
  const headers = new Headers();
  for (const nome of CABECALHOS_REPASSADOS) {
    const valor = request.headers.get(nome);
    if (valor) headers.set(nome, valor);
  }
  if (!headers.has("accept")) headers.set("accept", "application/json");
  // Bearer anexado exclusivamente no servidor.
  headers.set("authorization", `Bearer ${adminToken()}`);

  const metodo = request.method.toUpperCase();
  const temCorpo = metodo !== "GET" && metodo !== "HEAD";
  const corpo = temCorpo ? await request.text() : undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const upstream = await fetch(destino, {
      method: metodo,
      headers,
      ...(corpo !== undefined && corpo.length > 0 ? { body: corpo } : {}),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    const texto = await upstream.text();
    const respostaHeaders = new Headers({ "cache-control": "no-store" });
    const tipo = upstream.headers.get("content-type");
    if (tipo) respostaHeaders.set("content-type", tipo);
    return new Response(upstream.status === 204 ? null : texto, {
      status: upstream.status,
      headers: respostaHeaders,
    });
  } catch (erro) {
    const abortado = erro instanceof Error && erro.name === "AbortError";
    const detalhe = erro instanceof Error ? (erro.cause instanceof Error ? erro.cause.message : erro.message) : String(erro);
    return abortado
      ? erroJson(504, "MASTRA_TIMEOUT", `mastra-server não respondeu em ${UPSTREAM_TIMEOUT_MS / 1000}s.`)
      : erroJson(502, "MASTRA_INACESSIVEL", `mastra-server inacessível em ${internalBaseUrl()} (${detalhe}).`);
  } finally {
    clearTimeout(timer);
  }
}

export const GET = encaminhar;
export const POST = encaminhar;
export const PUT = encaminhar;
export const PATCH = encaminhar;
export const DELETE = encaminhar;
