-- =============================================================================
-- @maxima/governance-db — 0002_agent_studio_crud
--
-- Máxima Agent Studio: CRUD em tempo real de Agentes e POPs por Organização.
--   * agentes_dinamicos ganha treinamento (instruções, tom, anti-transbordamento, few-shot),
--     origem (canonical_override | custom | architect_sandbox), tombstone (deleted_at) e
--     carimbo de atualização;
--   * skills_dinamicas ganha autor da versão, nota de versão e soft-delete.
--
-- ADR-0008: NENHUM dado de negócio/fazenda/ERP vive aqui (gado, custos, extratos, notas
-- fiscais, estoque, pedidos). training_config guarda apenas comportamento do agente; números
-- de negócio sempre vêm das Ferramentas Externas da Organização, em tempo real.
--
-- Isolamento multi-tenant inalterado: as políticas RLS de 0001 (organization_id =
-- app.current_organization_id()) cobrem as novas colunas; RLS ENABLE + FORCE é reafirmado
-- ao final (idempotente). Executada dentro de uma transação pelo runner (src/migrate.ts).
-- Não contém BEGIN/COMMIT. 0001 permanece imutável.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. agentes_dinamicos
-- -----------------------------------------------------------------------------
ALTER TABLE public.agentes_dinamicos
  ADD COLUMN training_config  jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN origin           text NOT NULL DEFAULT 'architect_sandbox',
  ADD COLUMN deleted_at       timestamptz,
  ADD COLUMN atualizado_em    timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN atualizado_por   uuid,
  ADD CONSTRAINT agentes_dinamicos_origin_check
    CHECK (origin IN ('canonical_override', 'custom', 'architect_sandbox')),
  ADD CONSTRAINT agentes_dinamicos_training_config_object_check
    CHECK (jsonb_typeof(training_config) = 'object'),
  -- Tombstone só oculta template canônico e sempre fica inativo.
  ADD CONSTRAINT agentes_dinamicos_tombstone_check
    CHECK (deleted_at IS NULL OR (origin = 'canonical_override' AND status = 'inativo')),
  ADD CONSTRAINT agentes_dinamicos_parent_distinct_check
    CHECK (parent_director_id IS NULL OR parent_director_id <> agent_id);

-- Agentes vigentes (sem tombstone) e subordinados vigentes de cada Diretor.
CREATE INDEX agentes_dinamicos_org_vigentes_idx
  ON public.agentes_dinamicos (organization_id, agent_id) WHERE deleted_at IS NULL;
CREATE INDEX agentes_dinamicos_org_parent_idx
  ON public.agentes_dinamicos (organization_id, parent_director_id) WHERE deleted_at IS NULL;

-- atualizado_em sempre reflete a última escrita (função de 0001: só toca NEW, respeita RLS).
CREATE TRIGGER agentes_dinamicos_touch_atualizado_em
  BEFORE UPDATE ON public.agentes_dinamicos
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

-- -----------------------------------------------------------------------------
-- 2. skills_dinamicas (cada linha = snapshot imutável de uma versão do POP)
-- -----------------------------------------------------------------------------
ALTER TABLE public.skills_dinamicas
  ADD COLUMN criado_por   uuid,
  ADD COLUMN nota_versao  text,
  ADD COLUMN deleted_at   timestamptz,
  -- Versão excluída nunca permanece ativa (a unicidade de 'ativo' de 0001 continua valendo).
  ADD CONSTRAINT skills_dinamicas_excluida_inativa_check
    CHECK (deleted_at IS NULL OR status = 'inativo'),
  ADD CONSTRAINT skills_dinamicas_nota_versao_len_check
    CHECK (nota_versao IS NULL OR char_length(nota_versao) <= 500);

CREATE INDEX skills_dinamicas_org_skill_vigentes_idx
  ON public.skills_dinamicas (organization_id, skill_name, versao) WHERE deleted_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Row-Level Security reafirmado (ENABLE + FORCE; políticas de 0001 inalteradas)
-- -----------------------------------------------------------------------------
ALTER TABLE public.agentes_dinamicos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentes_dinamicos FORCE ROW LEVEL SECURITY;
ALTER TABLE public.skills_dinamicas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skills_dinamicas FORCE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. Privilégios (idempotentes): runtime maxima_app (NOBYPASSRLS) e nada para PostgREST
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agentes_dinamicos, public.skills_dinamicas TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['agentes_dinamicos', 'skills_dinamicas'] LOOP
        EXECUTE format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
