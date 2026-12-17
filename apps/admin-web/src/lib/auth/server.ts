/**
 * Supabase Auth SERVER-SIDE (proxy.ts e Route Handlers).
 *
 * Identidade = `supabase.auth.getUser()` (valida o JWT no Supabase Auth). Papéis e
 * Organizações NUNCA vêm de `user_metadata`: são resolvidos pelo mastra-server em
 * `GET /api/admin/auth/me`.
 */
import { createServerClient, parseCookieHeader, type CookieOptions } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { configSupabase } from "./config";

export interface CookieParaDefinir {
  name: string;
  value: string;
  options: CookieOptions;
}

export interface FonteCookies {
  /** Cookies da requisição (lidos do cabeçalho `cookie`). */
  getAll: () => Array<{ name: string; value: string }>;
  /** Recebe cookies renovados (refresh de sessão) e cabeçalhos anti-cache. */
  setAll?: (cookies: CookieParaDefinir[], headers: Record<string, string>) => void;
}

/** Lê os cookies a partir do cabeçalho `cookie` (funciona com NextRequest e Request). */
export function cookiesDoCabecalho(headers: Headers): Array<{ name: string; value: string }> {
  const bruto = headers.get("cookie");
  if (!bruto) return [];
  return parseCookieHeader(bruto)
    .filter((item): item is { name: string; value: string } => typeof item.value === "string")
    .map((item) => ({ name: item.name, value: item.value }));
}

export function criarSupabaseServidor(fonte: FonteCookies) {
  const config = configSupabase();
  if (!config) throw new Error("Supabase Auth não configurado (NEXT_PUBLIC_SUPABASE_URL/ANON_KEY).");
  return createServerClient(config.url, config.anonKey, {
    cookies: {
      getAll: fonte.getAll,
      setAll: (cookies, headers) => fonte.setAll?.(cookies, headers),
    },
  });
}

/** Usuário autenticado (via `getUser()`), ou `null` se não houver sessão válida. */
export async function obterUsuario(fonte: FonteCookies): Promise<User | null> {
  try {
    const supabase = criarSupabaseServidor(fonte);
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return data.user;
  } catch {
    return null;
  }
}
