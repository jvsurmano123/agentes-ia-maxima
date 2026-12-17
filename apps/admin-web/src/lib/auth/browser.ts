/**
 * Supabase Auth no NAVEGADOR: somente as variáveis públicas `NEXT_PUBLIC_*` são lidas
 * (inlined no build). Nenhum segredo de servidor é referenciado aqui.
 */
import { createBrowserClient } from "@supabase/ssr";
import type { OperadorSessao } from "../types";

export function supabaseNavegadorConfigurado(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

export function criarSupabaseNavegador() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return createBrowserClient(url, anonKey);
}

/** `true` quando o console roda sem login (via `GET /api/auth/config`, sem exigir sessão). */
export async function carregarAuthDesabilitada(): Promise<boolean | null> {
  try {
    const resposta = await fetch("/api/auth/config", { cache: "no-store", headers: { accept: "application/json" } });
    if (!resposta.ok) return null;
    const corpo = (await resposta.json()) as { authDesabilitada?: unknown };
    return typeof corpo.authDesabilitada === "boolean" ? corpo.authDesabilitada : null;
  } catch {
    return null;
  }
}

/** Perfil do operador via `GET /api/auth/me` (resolvido server-side). `null` sem sessão/erro de rede. */
export async function carregarOperador(): Promise<OperadorSessao | null> {
  try {
    const resposta = await fetch("/api/auth/me", { cache: "no-store", headers: { accept: "application/json" } });
    if (!resposta.ok) return null;
    return (await resposta.json()) as OperadorSessao;
  } catch {
    return null;
  }
}

/** Encerra a sessão (server-side limpa os cookies) e volta ao login. */
export async function sairDoConsole(): Promise<void> {
  try {
    await fetch("/api/auth/logout", { method: "POST", headers: { accept: "application/json" } });
  } finally {
    window.location.assign("/login");
  }
}
