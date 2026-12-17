/**
 * Configuração do Supabase Auth do Admin Web.
 *
 * A autenticação fica DESLIGADA quando `ADMIN_WEB_AUTH_DISABLED=true` ou quando as variáveis
 * públicas do Supabase não estão definidas (ambiente local sem projeto Supabase).
 * Apenas `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` (públicas por
 * definição) são usadas aqui — nenhum segredo de servidor.
 */
export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

type EnvLike = Record<string, string | undefined>;

function limpo(valor: string | undefined): string {
  return typeof valor === "string" ? valor.trim() : "";
}

/** Lê a configuração pública do Supabase (server-side, em tempo de execução). */
export function configSupabase(env: EnvLike = process.env): SupabasePublicConfig | null {
  const url = limpo(env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey = limpo(env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

/** `true` quando o login Supabase deve ser exigido (proxy, route handlers e `/api/auth/me`). */
export function authHabilitada(env: EnvLike = process.env): boolean {
  if (limpo(env.ADMIN_WEB_AUTH_DISABLED).toLowerCase() === "true") return false;
  return configSupabase(env) !== null;
}

/** Código de erro do proxy quando a sessão do operador não existe ou expirou. */
export const CODIGO_SESSAO_EXPIRADA = "SESSAO_EXPIRADA";
export const MENSAGEM_SESSAO_EXPIRADA = "Sessão ausente ou expirada. Entre novamente no Máxima Agent Studio.";
