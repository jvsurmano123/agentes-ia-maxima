/**
 * Callback browser-side do fluxo OAuth 2.1 para Concessões MCP / HTTP.
 *
 * O provedor OAuth redireciona o navegador para `/api/oauth/mcp/callback?code=...&state=...`.
 * Este Route Handler encaminha `{ code, state, error, errorDescription }` ao `mastra-server`
 * (`POST /api/admin/oauth/mcp/callback`) com o Bearer server-side. O `state` cifrado em
 * AES-256-GCM valida autenticidade, TTL (10 min) e vinculação à Organização/Concessão.
 *
 * Devolve uma página HTML mínima que notifica a janela principal via `window.opener.postMessage`
 * e fecha o popup automaticamente (ou redireciona para `/ferramentas` se aberto na mesma aba).
 */
import type { NextRequest } from "next/server";
import { authHabilitada } from "../../../../../lib/auth/config";
import { cookiesDoCabecalho, obterUsuario } from "../../../../../lib/auth/server";
import { adminToken, internalBaseUrl } from "../../../../../lib/server/mastra";

export const dynamic = "force-dynamic";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderCallbackPage(payload: {
  ok: boolean;
  concessaoId?: string;
  concessaoNome?: string;
  mensagem: string;
}): Response {
  const safeJson = JSON.stringify({
    type: "maxima:mcp-oauth",
    ok: payload.ok,
    concessaoId: payload.concessaoId ?? null,
    concessaoNome: payload.concessaoNome ?? null,
    mensagem: payload.mensagem,
  }).replace(/</g, "\\u003c");

  const titulo = payload.ok ? "Conexão OAuth concluída" : "Falha na autenticação OAuth";
  const cor = payload.ok ? "#10b981" : "#ef4444";
  const redirectTarget = payload.ok ? "/ferramentas?oauth=ok" : "/ferramentas?oauth=erro";

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(titulo)} — Máxima IA</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; background: #0f1115; color: #f3f4f6; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #161922; border: 1px solid #272b36; border-radius: 12px; padding: 24px; box-shadow: 0 12px 32px rgba(0,0,0,.45); }
    .badge { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: ${cor}; margin-bottom: 10px; }
    .dot { width: 8px; height: 8px; border-radius: 999px; background: ${cor}; }
    h1 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
    p { margin: 0 0 16px; font-size: 13px; line-height: 1.5; color: #9ca3af; }
    a { display: inline-block; font-size: 13px; color: #a5b4fc; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="dot"></span>${escapeHtml(payload.ok ? "Autenticado" : "Não concluído")}</div>
    <h1>${escapeHtml(titulo)}</h1>
    <p>${escapeHtml(payload.mensagem)}</p>
    <a href="${redirectTarget}">Voltar para Ferramentas</a>
  </div>
  <script>
    (function () {
      var msg = ${safeJson};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(msg, window.location.origin);
          setTimeout(function () { window.close(); }, 600);
          return;
        }
      } catch (e) {}
      setTimeout(function () { window.location.replace(${JSON.stringify(redirectTarget)}); }, 1400);
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: payload.ok ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? undefined;
  const error = params.get("error") ?? undefined;
  const errorDescription = params.get("error_description") ?? undefined;

  if (!state) {
    return renderCallbackPage({
      ok: false,
      mensagem: "Parâmetro state ausente no retorno do provedor OAuth.",
    });
  }

  let operadorId = "local";
  if (authHabilitada()) {
    const usuario = await obterUsuario({ getAll: () => cookiesDoCabecalho(request.headers) });
    if (!usuario) {
      return renderCallbackPage({
        ok: false,
        mensagem: "Sessão ausente ou expirada. Entre novamente no Máxima Agent Studio e repita a conexão.",
      });
    }
    operadorId = usuario.id;
  }

  try {
    const upstream = await fetch(`${internalBaseUrl()}/api/admin/oauth/mcp/callback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${adminToken()}`,
        "x-operator-id": operadorId,
      },
      body: JSON.stringify({
        state,
        ...(code ? { code } : {}),
        ...(error ? { error } : {}),
        ...(errorDescription ? { errorDescription } : {}),
      }),
      cache: "no-store",
    });

    const data = (await upstream.json().catch(() => null)) as {
      ok?: boolean;
      concessaoId?: string;
      concessaoNome?: string;
      mensagem?: string;
      message?: string;
    } | null;

    if (!upstream.ok || !data?.ok) {
      return renderCallbackPage({
        ok: false,
        concessaoId: data?.concessaoId,
        concessaoNome: data?.concessaoNome,
        mensagem: data?.mensagem ?? data?.message ?? `Não foi possível concluir o login OAuth (HTTP ${upstream.status}).`,
      });
    }

    return renderCallbackPage({
      ok: true,
      concessaoId: data.concessaoId,
      concessaoNome: data.concessaoNome,
      mensagem: data.mensagem ?? "Login OAuth concluído com sucesso.",
    });
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : String(err);
    return renderCallbackPage({
      ok: false,
      mensagem: `Falha ao comunicar com o servidor de autenticação (${detalhe}).`,
    });
  }
}
