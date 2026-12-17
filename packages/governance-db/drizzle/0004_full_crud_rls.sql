-- =============================================================================
-- @maxima/governance-db — 0004_full_crud_rls
--
-- CRUD completo de estrutura e canal (edição/exclusão de Organizações, Unidades, Usuários,
-- Papéis, Carteiras, Grupos WhatsApp e Sessões WAHA) pelo runtime `maxima_app`.
--
-- Auditoria das migrations 0001–0003 para as 7 tabelas do CRUD:
--   * unidades, usuarios, papeis, usuario_papeis, carteiras, grupos_whatsapp e sessoes_waha já
--     têm policy `FOR ALL` com USING + WITH CHECK por Organização (0001) e
--     GRANT SELECT, INSERT, UPDATE, DELETE para maxima_app (0001) — nenhuma lacuna;
--   * organizacoes tem SELECT/INSERT/UPDATE (UPDATE com WITH CHECK), mas NENHUMA policy de
--     DELETE e nenhum GRANT DELETE: é a única lacuna, corrigida aqui.
--
-- Exclusão de Organização (defesa em profundidade):
--   * a policy de DELETE só alcança a PRÓPRIA Organização do contexto e só se for `cliente` —
--     a Organização `interna` (raiz das Carteiras) nunca é apagada, mesmo que o código esqueça;
--   * audit_logs continua append-only com FK ON DELETE RESTRICT e sem DELETE para maxima_app:
--     uma Organização com histórico de auditoria não pode ser apagada (deve ser desativada);
--   * as demais tabelas tenant-scoped saem pelos FKs ON DELETE CASCADE de 0001/0003
--     (inclusive Carteiras da Organização interna cujo target_organization_id é ela).
--
-- ADR-0008: ZERO dados de negócio (nenhum gado, custo, extrato, nota fiscal, estoque ou pedido).
-- Nenhuma função criada; nenhuma SECURITY DEFINER (Security Advisor continua 0/0).
--
-- Idempotente (DROP POLICY IF EXISTS + CREATE, GRANT/REVOKE reaplicáveis). Executada dentro de
-- uma transação pelo runner (src/migrate.ts). Não contém BEGIN/COMMIT. 0001–0003 permanecem imutáveis.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. organizacoes: DELETE pelo runtime, restrito à própria Organização `cliente`
-- -----------------------------------------------------------------------------
GRANT DELETE ON public.organizacoes TO maxima_app;

DROP POLICY IF EXISTS organizacoes_delete ON public.organizacoes;
CREATE POLICY organizacoes_delete ON public.organizacoes
  FOR DELETE
  TO maxima_app
  USING (id = (SELECT app.current_organization_id()) AND tipo = 'cliente');

-- RLS reafirmado (idempotente; políticas de SELECT/INSERT/UPDATE de 0001/0003 inalteradas).
ALTER TABLE public.organizacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizacoes FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 2. Supabase: nenhuma exposição direta via PostgREST para anon/authenticated
--    (reafirmado para organizacoes e para as 7 tabelas do CRUD; no-op fora do Supabase).
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY[
        'organizacoes', 'unidades', 'usuarios', 'papeis', 'usuario_papeis', 'carteiras',
        'grupos_whatsapp', 'sessoes_waha'
      ] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
