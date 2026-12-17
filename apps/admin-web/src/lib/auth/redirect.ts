/** Rotas públicas (sem sessão) e saneamento do parâmetro `next` do login. */

export const ROTA_LOGIN = "/login";

/**
 * Aceita apenas caminhos internos (`/algo`). Bloqueia open-redirect (`//evil.com`,
 * `/\\evil.com`, `https://…`) e laços para o próprio `/login`.
 */
export function sanitizarDestino(next: string | null | undefined, padrao = "/"): string {
  if (typeof next !== "string") return padrao;
  const valor = next.trim();
  if (!valor.startsWith("/") || valor.startsWith("//") || valor.startsWith("/\\")) return padrao;
  if (/[\u0000-\u001f]/.test(valor)) return padrao;
  const caminho = valor.split(/[?#]/)[0] ?? "";
  if (caminho === ROTA_LOGIN || caminho.startsWith(`${ROTA_LOGIN}/`)) return padrao;
  if (caminho.startsWith("/api/")) return padrao;
  return valor;
}

/** `/login?next=<caminho atual>` (o caminho é saneado). */
export function urlLogin(destino: string): string {
  const seguro = sanitizarDestino(destino, "/");
  return seguro === "/" ? ROTA_LOGIN : `${ROTA_LOGIN}?next=${encodeURIComponent(seguro)}`;
}

export type ClassificacaoRota = "publica" | "api-auth" | "api-studio" | "protegida";

/** Classifica um pathname para o `proxy.ts`. */
export function classificarRota(pathname: string): ClassificacaoRota {
  if (pathname === ROTA_LOGIN || pathname.startsWith(`${ROTA_LOGIN}/`)) return "publica";
  if (pathname.startsWith("/.well-known/")) return "publica";
  if (pathname.startsWith("/_next/") || pathname === "/icon.svg" || pathname === "/favicon.ico") return "publica";
  if (/\.(?:svg|png|jpe?g|gif|webp|ico|txt|xml|woff2?|map)$/i.test(pathname)) return "publica";
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) return "api-auth";
  if (pathname === "/api/oauth" || pathname.startsWith("/api/oauth/")) return "api-auth";
  if (pathname === "/api/studio" || pathname.startsWith("/api/studio/")) return "api-studio";
  return "protegida";
}
