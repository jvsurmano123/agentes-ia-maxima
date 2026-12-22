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
 *
 * Identidade do operador: `x-operator-id` (dono das Conversas do Playground) é definido
 * SOMENTE aqui — o `id` do usuário do Supabase, ou `local` com a auth desabilitada. Um
 * `x-operator-id` vindo do navegador nunca é repassado.
 */
import type { NextRequest } from "next/server";
import { authHabilitada, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA } from "../../../../lib/auth/config";
import { cookiesDoCabecalho, obterUsuario } from "../../../../lib/auth/server";
import { adminToken, erroJson, internalBaseUrl } from "../../../../lib/server/mastra";

export const dynamic = "force-dynamic";
/** Mesmo teto do mastra-server (`vercel.json`): uma execução ao vivo nunca passa disso. */
export const maxDuration = 300;

/** Simulações reais com LLM podem levar dezenas de segundos (até chegarem os cabeçalhos). */
const UPSTREAM_TIMEOUT_MS = 90_000;

/** Prévia, simulação e "Executar agora" rodam a Rotina inteira antes de responder. */
const ROTINA_TIMEOUT_MS = 290_000;
const RODA_ROTINA = /^api\/admin\/organizacoes\/[^/]+\/agendamentos\/[^/]+\/(?:previa|simular|executar)$/;

/** Respostas incrementais repassadas sem buffer (Playground ao vivo). */
const TIPOS_STREAMING = ["application/x-ndjson", "text/event-stream"] as const;

function ehStreaming(tipo: string | null): boolean {
  const base = tipo?.split(";")[0]?.trim().toLowerCase() ?? "";
  return TIPOS_STREAMING.some((item) => item === base);
}

/** Somente estes prefixos do mastra-server podem ser alcançados pelo proxy. */
const PREFIXOS_PERMITIDOS = ["health", "api/admin/", "api/chat/"] as const;

/** Cabeçalhos do cliente repassados ao upstream (Authorization/Cookie NUNCA). */
const CABECALHOS_REPASSADOS = ["accept", "content-type", "x-organization-id", "x-correlation-id"] as const;

/** Perfil do operador só via `/api/auth/me` (que injeta o `authUserId` da sessão, nunca do navegador). */
const PREFIXOS_BLOQUEADOS = ["api/admin/auth/"] as const;

/** Segmento que a URL resolveria sozinha (`.`, `..`, vazio): o caminho conferido deixaria de ser o chamado. */
const SEGMENTO_RELATIVO = /^(?:\.|%2e){0,2}$/i;

function caminhoPermitido(caminho: string): boolean {
  if (caminho.includes("..") || caminho.split("/").some((segmento) => SEGMENTO_RELATIVO.test(segmento))) return false;
  // Conferência final com o mesmo leitor de URL do `fetch`: nada pode mudar entre conferir e chamar.
  if (new URL(`http://mastra.invalid/${caminho}`).pathname !== `/${caminho}`) return false;
  if (PREFIXOS_BLOQUEADOS.some((prefixo) => caminho.startsWith(prefixo))) return false;
  return PREFIXOS_PERMITIDOS.some((prefixo) => caminho === prefixo || caminho.startsWith(prefixo));
}

/** Operador usado quando a autenticação do Admin Web está desabilitada (dev/local). */
const OPERADOR_LOCAL = "local";

async function encaminhar(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  let operadorId = OPERADOR_LOCAL;
  if (authHabilitada()) {
    // Cookies renovados já foram gravados pelo proxy.ts; aqui basta validar a identidade.
    const usuario = await obterUsuario({ getAll: () => cookiesDoCabecalho(request.headers) });
    if (!usuario) return erroJson(401, CODIGO_SESSAO_EXPIRADA, MENSAGEM_SESSAO_EXPIRADA);
    operadorId = usuario.id;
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
  // Bearer e operador anexados exclusivamente no servidor.
  headers.set("authorization", `Bearer ${adminToken()}`);
  headers.set("x-operator-id", operadorId);

  const metodo = request.method.toUpperCase();
  const temCorpo = metodo !== "GET" && metodo !== "HEAD";
  const corpo = temCorpo ? await request.text() : undefined;

  const controller = new AbortController();
  const limiteMs = RODA_ROTINA.test(caminho) ? ROTINA_TIMEOUT_MS : UPSTREAM_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), limiteMs);
  // Navegador desistiu (botão Parar, aba fechada): cancela o upstream também.
  const sinalCliente = (request as { signal?: AbortSignal }).signal;
  const abortarUpstream = () => controller.abort();
  if (sinalCliente?.aborted) controller.abort();
  else sinalCliente?.addEventListener("abort", abortarUpstream, { once: true });
  try {
    const upstream = await fetch(destino, {
      method: metodo,
      headers,
      ...(corpo !== undefined && corpo.length > 0 ? { body: corpo } : {}),
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal,
    });
    const tipo = upstream.headers.get("content-type");
    if (ehStreaming(tipo) && upstream.body) {
      // O timeout vale só até os cabeçalhos; daí em diante o corpo flui sem buffer
      // e termina quando o upstream fecha ou o navegador aborta.
      clearTimeout(timer);
      return new Response(upstream.body, {
        status: upstream.status,
        headers: new Headers({
          "content-type": tipo ?? "application/x-ndjson",
          "cache-control": "no-store, no-transform",
          "x-accel-buffering": "no",
        }),
      });
    }
    sinalCliente?.removeEventListener("abort", abortarUpstream);
    const texto = await upstream.text();
    const respostaHeaders = new Headers({ "cache-control": "no-store" });
    if (tipo) respostaHeaders.set("content-type", tipo);
    const disp = upstream.headers.get("content-disposition");
    if (disp) respostaHeaders.set("content-disposition", disp);
    return new Response(upstream.status === 204 ? null : texto, {
      status: upstream.status,
      headers: respostaHeaders,
    });
  } catch (erro) {
    sinalCliente?.removeEventListener("abort", abortarUpstream);
    if (sinalCliente?.aborted) return erroJson(499, "REQUISICAO_CANCELADA", "Requisição cancelada pelo navegador.");
    const abortado = erro instanceof Error && erro.name === "AbortError";
    const detalhe = erro instanceof Error ? (erro.cause instanceof Error ? erro.cause.message : erro.message) : String(erro);
    return abortado
      ? erroJson(504, "MASTRA_TIMEOUT", `mastra-server não respondeu em ${limiteMs / 1000}s.`)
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
