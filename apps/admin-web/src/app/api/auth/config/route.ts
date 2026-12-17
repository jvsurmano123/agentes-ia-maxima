/**
 * `GET /api/auth/config` — indica apenas se o login do console está habilitado.
 *
 * Usado pela página `/login` (inclusive sem sessão) para decidir entre o formulário do
 * Supabase Auth e o aviso de "autenticação desabilitada" sem disparar um 401 de
 * `/api/auth/me`. Não expõe nenhum valor de configuração nem segredo.
 */
import { authHabilitada } from "../../../../lib/auth/config";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return Response.json(
    { authDesabilitada: !authHabilitada() },
    { headers: { "cache-control": "private, no-store" } },
  );
}
