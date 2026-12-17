-- =============================================================================
-- @maxima/governance-db — 0005_delete_client_org_cascade
--
-- Permite excluir qualquer Organização `cliente` mesmo quando já possui histórico
-- em `audit_logs`, Usuários, Grupos WhatsApp, Sessões WAHA ou Telas Vermelhas:
--   * remove o FK `ON DELETE RESTRICT` de `audit_logs.organization_id`, mantendo
--     `audit_logs` 100% imutável/append-only (os registros históricos preservam
--     o UUID da Organização excluída sem nunca permitir UPDATE ou DELETE);
--   * ajusta `grupos_whatsapp_unidade_fk` para `ON DELETE CASCADE`, evitando erro
--     de ordem de cascata quando a Organização tem Unidades e Grupos ligados
--     (a exclusão isolada de Unidade continua bloqueada na camada de domínio).
--
-- Organização `interna` continua protegida em código (422) e na policy RLS
-- `organizacoes_delete` (0004). Nenhuma função/SECURITY DEFINER criada.
-- Idempotente. Executada em transação por src/migrate.ts.
-- =============================================================================

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_organization_id_organizacoes_id_fk;

ALTER TABLE public.grupos_whatsapp
  DROP CONSTRAINT IF EXISTS grupos_whatsapp_unidade_fk;

ALTER TABLE public.grupos_whatsapp
  ADD CONSTRAINT grupos_whatsapp_unidade_fk
    FOREIGN KEY (organization_id, unidade_id)
    REFERENCES public.unidades (organization_id, id)
    ON DELETE CASCADE;
