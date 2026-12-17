/**
 * Helpers SERVER-SIDE para falar com o mastra-server (proxy `/api/studio` e `/api/auth/me`).
 *
 * Nunca importe este módulo em Client Components: ele lê `MASTRA_ADMIN_API_TOKEN`,
 * que jamais pode chegar ao bundle do navegador.
 */
const DEFAULT_INTERNAL_URL = "http://127.0.0.1:4111";

export function internalBaseUrl(): string {
  const raw = process.env.MASTRA_SERVER_INTERNAL_URL?.trim();
  return (raw && raw.length > 0 ? raw : DEFAULT_INTERNAL_URL).replace(/\/+$/, "");
}

export function adminToken(): string {
  const raw = process.env.MASTRA_ADMIN_API_TOKEN?.trim();
  return raw && raw.length > 0 ? raw : "dev-admin-token";
}

export function erroJson(status: number, error: string, mensagem: string): Response {
  return Response.json({ error, mensagem }, { status, headers: { "cache-control": "no-store" } });
}
