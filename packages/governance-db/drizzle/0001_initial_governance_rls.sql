-- =============================================================================
-- @maxima/governance-db — 0001_initial_governance_rls
--
-- Banco de GOVERNANÇA da plataforma Ecossistema Máxima IA (ADR-0002 / ADR-0008).
-- ZERO dados de negócio: nenhum gado, custo, extrato, nota fiscal, estoque ou pedido.
--
-- Isolamento multi-tenant:
--   * toda tabela tenant-scoped tem organization_id uuid NOT NULL + índices liderados por ele;
--   * FKs compostas (organization_id, <fk>) impedem referências entre Organizações;
--   * RLS ENABLE + FORCE em todas as tabelas, com políticas baseadas em
--     current_setting('app.current_organization_id', true)::uuid (via app.current_organization_id());
--   * o runtime assume o papel maxima_app (NOBYPASSRLS) com SET LOCAL ROLE em cada transação.
--
-- Executada dentro de uma transação pelo runner (src/migrate.ts). Não contém BEGIN/COMMIT.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Schema auxiliar e funções de contexto
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS app;

-- Organização corrente da transação. NULL quando não definida => nenhuma linha visível (fail-closed).
CREATE OR REPLACE FUNCTION app.current_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT nullif(current_setting('app.current_organization_id', true), '')::uuid
$$;

COMMENT ON FUNCTION app.current_organization_id() IS
  'Retorna current_setting(''app.current_organization_id'', true)::uuid; definido por transação via set_config(..., true) / SET LOCAL.';

-- Chave de lookup de identidade cross-tenant (telefone, grupo WAHA, sessão WAHA).
-- Permite ler SOMENTE a linha cuja chave única é exatamente a informada.
CREATE OR REPLACE FUNCTION app.lookup_key(setting_name text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN setting_name IN ('app.lookup_telefone_whatsapp', 'app.lookup_waha_group_id', 'app.lookup_session_name')
      THEN nullif(current_setting(setting_name, true), '')
    ELSE NULL
  END
$$;

-- -----------------------------------------------------------------------------
-- 2. Tabelas
-- -----------------------------------------------------------------------------

-- Organizações: raiz do isolamento (id = organization_id).
CREATE TABLE public.organizacoes (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                    text NOT NULL,
  nome                    text NOT NULL,
  tipo                    text NOT NULL,
  ativa                   boolean NOT NULL DEFAULT true,
  parametros_metodologia  jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organizacoes_slug_key UNIQUE (slug),
  CONSTRAINT organizacoes_tipo_check CHECK (tipo IN ('interna', 'cliente')),
  CONSTRAINT organizacoes_slug_format_check CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$')
);

CREATE TABLE public.unidades (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  nome             text NOT NULL,
  tipo             text NOT NULL,
  ativa            boolean NOT NULL DEFAULT true,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unidades_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT unidades_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT unidades_tipo_check CHECK (tipo IN ('fazenda', 'fabrica', 'filial', 'holding'))
);
CREATE INDEX unidades_org_ativa_idx ON public.unidades (organization_id, ativa);

CREATE TABLE public.usuarios (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id    uuid NOT NULL,
  nome               text NOT NULL,
  telefone_whatsapp  text NOT NULL,
  email              text,
  ativo              boolean NOT NULL DEFAULT true,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usuarios_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT usuarios_telefone_whatsapp_key UNIQUE (telefone_whatsapp),
  CONSTRAINT usuarios_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT usuarios_telefone_format_check CHECK (telefone_whatsapp ~ '^[0-9]{10,15}$')
);
CREATE INDEX usuarios_org_ativo_idx ON public.usuarios (organization_id, ativo);

CREATE TABLE public.papeis (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL,
  nome              text NOT NULL,
  nivel_permissao   smallint NOT NULL,
  unidade_ids       jsonb NOT NULL DEFAULT '[]'::jsonb,
  centro_custo_ids  jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT papeis_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT papeis_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT papeis_org_nome_key UNIQUE (organization_id, nome),
  CONSTRAINT papeis_nivel_permissao_check CHECK (nivel_permissao BETWEEN 0 AND 4),
  CONSTRAINT papeis_unidade_ids_array_check CHECK (jsonb_typeof(unidade_ids) = 'array'),
  CONSTRAINT papeis_centro_custo_ids_array_check CHECK (jsonb_typeof(centro_custo_ids) = 'array')
);

CREATE TABLE public.usuario_papeis (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  usuario_id       uuid NOT NULL,
  papel_id         uuid NOT NULL,
  CONSTRAINT usuario_papeis_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT usuario_papeis_org_usuario_papel_key UNIQUE (organization_id, usuario_id, papel_id),
  CONSTRAINT usuario_papeis_usuario_fk
    FOREIGN KEY (organization_id, usuario_id) REFERENCES public.usuarios (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT usuario_papeis_papel_fk
    FOREIGN KEY (organization_id, papel_id) REFERENCES public.papeis (organization_id, id) ON DELETE CASCADE
);
CREATE INDEX usuario_papeis_org_papel_idx ON public.usuario_papeis (organization_id, papel_id);

-- Carteiras: organization_id = Organização interna (Máxima) dona do usuário.
CREATE TABLE public.carteiras (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL,
  usuario_id              uuid NOT NULL,
  target_organization_id  uuid NOT NULL,
  nivel_permissao         smallint NOT NULL,
  CONSTRAINT carteiras_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT carteiras_target_organization_id_organizacoes_id_fk
    FOREIGN KEY (target_organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT carteiras_org_usuario_target_key UNIQUE (organization_id, usuario_id, target_organization_id),
  CONSTRAINT carteiras_usuario_fk
    FOREIGN KEY (organization_id, usuario_id) REFERENCES public.usuarios (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT carteiras_nivel_permissao_check CHECK (nivel_permissao BETWEEN 0 AND 4),
  CONSTRAINT carteiras_target_distinct_check CHECK (target_organization_id <> organization_id)
);
CREATE INDEX carteiras_org_target_idx ON public.carteiras (organization_id, target_organization_id);

-- Garante que Carteiras só existam em Organizações internas.
CREATE OR REPLACE FUNCTION app.carteiras_exige_org_interna()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.organizacoes o WHERE o.id = NEW.organization_id AND o.tipo = 'interna'
  ) THEN
    RAISE EXCEPTION 'carteiras: organization_id % não é uma Organização interna', NEW.organization_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER carteiras_exige_org_interna
  BEFORE INSERT OR UPDATE OF organization_id ON public.carteiras
  FOR EACH ROW EXECUTE FUNCTION app.carteiras_exige_org_interna();

CREATE TABLE public.sessoes_waha (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL,
  session_name      text NOT NULL,
  risk_profile      text NOT NULL,
  status            text NOT NULL DEFAULT 'STOPPED',
  ultimo_evento_em  timestamptz,
  CONSTRAINT sessoes_waha_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT sessoes_waha_session_name_key UNIQUE (session_name),
  CONSTRAINT sessoes_waha_risk_profile_check CHECK (risk_profile IN ('internal', 'farm', 'commercial')),
  CONSTRAINT sessoes_waha_status_check CHECK (status IN ('STOPPED', 'STARTING', 'SCAN_QR_CODE', 'WORKING', 'FAILED'))
);
CREATE INDEX sessoes_waha_org_status_idx ON public.sessoes_waha (organization_id, status);

CREATE TABLE public.grupos_whatsapp (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  unidade_id       uuid,
  waha_group_id    text NOT NULL,
  nome             text NOT NULL,
  session_id       text NOT NULL,
  ativo            boolean NOT NULL DEFAULT true,
  CONSTRAINT grupos_whatsapp_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT grupos_whatsapp_waha_group_id_key UNIQUE (waha_group_id),
  CONSTRAINT grupos_whatsapp_unidade_fk
    FOREIGN KEY (organization_id, unidade_id) REFERENCES public.unidades (organization_id, id),
  CONSTRAINT grupos_whatsapp_waha_group_id_format_check CHECK (waha_group_id LIKE '%@g.us')
);
CREATE INDEX grupos_whatsapp_org_ativo_idx ON public.grupos_whatsapp (organization_id, ativo);
CREATE INDEX grupos_whatsapp_org_session_idx ON public.grupos_whatsapp (organization_id, session_id);

-- Concessões de Ferramenta + cofre (encrypted_secret = envelope AES-256-GCM 'v1:<iv>:<tag>:<ct>').
CREATE TABLE public.concessoes_ferramenta (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  agent_id             text,
  tool_key             text NOT NULL,
  nome                 text NOT NULL,
  tipo                 text NOT NULL,
  modo                 text NOT NULL,
  min_nivel_permissao  smallint NOT NULL DEFAULT 0,
  endpoint_url         text,
  capabilities         jsonb NOT NULL DEFAULT '[]'::jsonb,
  config               jsonb NOT NULL DEFAULT '{}'::jsonb,
  encrypted_secret     text,
  ativa                boolean NOT NULL DEFAULT true,
  CONSTRAINT concessoes_ferramenta_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT concessoes_ferramenta_org_tool_agent_key
    UNIQUE NULLS NOT DISTINCT (organization_id, tool_key, agent_id),
  CONSTRAINT concessoes_ferramenta_tipo_check
    CHECK (tipo IN ('mcp_http', 'mcp_stdio', 'open_finance_pluggy', 'rest_api', 'ingestion_pipeline', 'deterministic')),
  CONSTRAINT concessoes_ferramenta_modo_check CHECK (modo IN ('leitura', 'escrita_hitl')),
  CONSTRAINT concessoes_ferramenta_min_nivel_check CHECK (min_nivel_permissao BETWEEN 0 AND 4),
  CONSTRAINT concessoes_ferramenta_capabilities_array_check CHECK (jsonb_typeof(capabilities) = 'array'),
  CONSTRAINT concessoes_ferramenta_secret_envelope_check
    CHECK (encrypted_secret IS NULL OR encrypted_secret LIKE 'v1:%')
);
CREATE INDEX concessoes_ferramenta_org_agent_ativa_idx
  ON public.concessoes_ferramenta (organization_id, agent_id, ativa);

-- Agentes dinâmicos (arquiteto-agentes): nascem em sandbox; 'ativo' exige aprovado_por.
CREATE TABLE public.agentes_dinamicos (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL,
  agent_id            text NOT NULL,
  nome                text NOT NULL,
  tier                smallint NOT NULL,
  front               text NOT NULL,
  parent_director_id  text,
  definition          jsonb NOT NULL,
  status              text NOT NULL DEFAULT 'sandbox',
  criado_por          uuid,
  aprovado_por        uuid,
  criado_em           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agentes_dinamicos_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT agentes_dinamicos_org_agent_key UNIQUE (organization_id, agent_id),
  CONSTRAINT agentes_dinamicos_tier_check CHECK (tier BETWEEN 0 AND 2),
  CONSTRAINT agentes_dinamicos_front_check CHECK (front IN ('estrutural', 'interna', 'cliente', 'ponte_b2b')),
  CONSTRAINT agentes_dinamicos_status_check CHECK (status IN ('sandbox', 'ativo', 'inativo')),
  CONSTRAINT agentes_dinamicos_ativo_requer_aprovacao_check CHECK (status <> 'ativo' OR aprovado_por IS NOT NULL)
);
CREATE INDEX agentes_dinamicos_org_status_idx ON public.agentes_dinamicos (organization_id, status);

CREATE TABLE public.skills_dinamicas (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  skill_name       text NOT NULL,
  agent_id         text NOT NULL,
  frontmatter      jsonb NOT NULL,
  instructions     text NOT NULL,
  references_json  jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'sandbox',
  versao           integer NOT NULL DEFAULT 1,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT skills_dinamicas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT skills_dinamicas_org_skill_versao_key UNIQUE (organization_id, skill_name, versao),
  CONSTRAINT skills_dinamicas_status_check CHECK (status IN ('sandbox', 'ativo', 'inativo')),
  CONSTRAINT skills_dinamicas_versao_check CHECK (versao >= 1)
);
CREATE INDEX skills_dinamicas_org_agent_status_idx ON public.skills_dinamicas (organization_id, agent_id, status);
-- No máximo uma versão ativa por skill e Organização.
CREATE UNIQUE INDEX skills_dinamicas_org_skill_ativa_uidx
  ON public.skills_dinamicas (organization_id, skill_name) WHERE status = 'ativo';

-- Telas Vermelhas & Aprovações Humanas.
CREATE TABLE public.telas_vermelhas (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  workflow_run_id      text NOT NULL,
  agent_id             text NOT NULL,
  sop_id               text,
  motivo               text NOT NULL,
  acao_irreversivel    text,
  resumo               text NOT NULL,
  payload_executor     jsonb,
  parecer_auditor      text,
  status               text NOT NULL DEFAULT 'aberta',
  required_approvers   smallint NOT NULL DEFAULT 1,
  min_nivel_aprovador  smallint NOT NULL DEFAULT 4,
  aprovacoes           jsonb NOT NULL DEFAULT '[]'::jsonb,
  criado_em            timestamptz NOT NULL DEFAULT now(),
  atualizado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT telas_vermelhas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT telas_vermelhas_motivo_check CHECK (motivo IN (
    'divergencia_cross_model', 'violacao_regra_deterministica', 'acao_irreversivel_hitl',
    'violacao_margem_minima', 'dupla_aprovacao_b2b', 'aprovacao_agente_sandbox')),
  CONSTRAINT telas_vermelhas_status_check CHECK (status IN ('aberta', 'aprovada', 'rejeitada', 'expirada')),
  CONSTRAINT telas_vermelhas_required_approvers_check CHECK (required_approvers BETWEEN 1 AND 5),
  CONSTRAINT telas_vermelhas_min_nivel_check CHECK (min_nivel_aprovador BETWEEN 0 AND 4),
  CONSTRAINT telas_vermelhas_aprovacoes_array_check CHECK (jsonb_typeof(aprovacoes) = 'array')
);
CREATE INDEX telas_vermelhas_org_status_criado_idx ON public.telas_vermelhas (organization_id, status, criado_em);
CREATE INDEX telas_vermelhas_org_workflow_run_idx ON public.telas_vermelhas (organization_id, workflow_run_id);

-- Agendamentos por Organização (dispatcher cron único no Mastra).
CREATE TABLE public.agendamentos_org (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL,
  agent_id            text NOT NULL,
  sop_id              text,
  cron_expr           text NOT NULL,
  timezone            text NOT NULL DEFAULT 'America/Sao_Paulo',
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  ativo               boolean NOT NULL DEFAULT true,
  ultima_execucao_em  timestamptz,
  CONSTRAINT agendamentos_org_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT agendamentos_org_cron_expr_check
    CHECK (array_length(regexp_split_to_array(btrim(cron_expr), '\s+'), 1) BETWEEN 5 AND 6)
);
CREATE INDEX agendamentos_org_org_ativo_idx ON public.agendamentos_org (organization_id, ativo);

-- Audit log imutável (append-only).
CREATE TABLE public.audit_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  correlation_id   text NOT NULL,
  user_id          uuid,
  agent_id         text,
  sop_id           text,
  event_type       text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_logs_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE RESTRICT
);
CREATE INDEX audit_logs_org_criado_idx ON public.audit_logs (organization_id, criado_em);
CREATE INDEX audit_logs_org_correlation_idx ON public.audit_logs (organization_id, correlation_id);
CREATE INDEX audit_logs_org_event_type_idx ON public.audit_logs (organization_id, event_type, criado_em);

-- -----------------------------------------------------------------------------
-- 3. Triggers de integridade
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.audit_logs_bloqueia_mutacao()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs é append-only: % não permitido', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION app.audit_logs_bloqueia_mutacao();

CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON public.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_logs_bloqueia_mutacao();

CREATE OR REPLACE FUNCTION app.touch_atualizado_em()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.atualizado_em := now();
  RETURN NEW;
END
$$;

CREATE TRIGGER telas_vermelhas_touch_atualizado_em
  BEFORE UPDATE ON public.telas_vermelhas
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

-- Telas Vermelhas decididas são imutáveis (exceto pela própria transição a partir de 'aberta').
CREATE OR REPLACE FUNCTION app.telas_vermelhas_bloqueia_reabertura()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status <> 'aberta' THEN
    RAISE EXCEPTION 'tela_vermelha % já está %; decisão é definitiva', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'organization_id de tela_vermelha é imutável' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER telas_vermelhas_decisao_definitiva
  BEFORE UPDATE ON public.telas_vermelhas
  FOR EACH ROW EXECUTE FUNCTION app.telas_vermelhas_bloqueia_reabertura();

-- -----------------------------------------------------------------------------
-- 4. Row-Level Security (ENABLE + FORCE em TODAS as tabelas)
--    Padrão (SELECT app.current_organization_id()) => avaliado uma vez por query (initPlan).
-- -----------------------------------------------------------------------------

-- organizacoes ---------------------------------------------------------------
ALTER TABLE public.organizacoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizacoes FORCE ROW LEVEL SECURITY;
CREATE POLICY organizacoes_select ON public.organizacoes
  FOR SELECT
  USING (
    id = (SELECT app.current_organization_id())
    OR id IN (
      SELECT c.target_organization_id FROM public.carteiras c
      WHERE c.organization_id = (SELECT app.current_organization_id())
    )
  );
CREATE POLICY organizacoes_insert ON public.organizacoes
  FOR INSERT
  WITH CHECK (id = (SELECT app.current_organization_id()));
CREATE POLICY organizacoes_update ON public.organizacoes
  FOR UPDATE
  USING (id = (SELECT app.current_organization_id()))
  WITH CHECK (id = (SELECT app.current_organization_id()));
-- Sem policy de DELETE: exclusão de Organização é operação privilegiada fora do runtime.

-- unidades -------------------------------------------------------------------
ALTER TABLE public.unidades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.unidades FORCE ROW LEVEL SECURITY;
CREATE POLICY unidades_tenant_isolation ON public.unidades
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- usuarios -------------------------------------------------------------------
ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usuarios FORCE ROW LEVEL SECURITY;
CREATE POLICY usuarios_tenant_isolation ON public.usuarios
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
CREATE POLICY usuarios_identity_lookup ON public.usuarios
  FOR SELECT
  USING (telefone_whatsapp = (SELECT app.lookup_key('app.lookup_telefone_whatsapp')));

-- papeis ---------------------------------------------------------------------
ALTER TABLE public.papeis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.papeis FORCE ROW LEVEL SECURITY;
CREATE POLICY papeis_tenant_isolation ON public.papeis
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- usuario_papeis -------------------------------------------------------------
ALTER TABLE public.usuario_papeis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usuario_papeis FORCE ROW LEVEL SECURITY;
CREATE POLICY usuario_papeis_tenant_isolation ON public.usuario_papeis
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- carteiras ------------------------------------------------------------------
ALTER TABLE public.carteiras ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.carteiras FORCE ROW LEVEL SECURITY;
CREATE POLICY carteiras_tenant_isolation ON public.carteiras
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- sessoes_waha ---------------------------------------------------------------
ALTER TABLE public.sessoes_waha ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessoes_waha FORCE ROW LEVEL SECURITY;
CREATE POLICY sessoes_waha_tenant_isolation ON public.sessoes_waha
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
CREATE POLICY sessoes_waha_identity_lookup ON public.sessoes_waha
  FOR SELECT
  USING (session_name = (SELECT app.lookup_key('app.lookup_session_name')));

-- grupos_whatsapp ------------------------------------------------------------
ALTER TABLE public.grupos_whatsapp ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grupos_whatsapp FORCE ROW LEVEL SECURITY;
CREATE POLICY grupos_whatsapp_tenant_isolation ON public.grupos_whatsapp
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
CREATE POLICY grupos_whatsapp_identity_lookup ON public.grupos_whatsapp
  FOR SELECT
  USING (waha_group_id = (SELECT app.lookup_key('app.lookup_waha_group_id')));

-- concessoes_ferramenta ------------------------------------------------------
ALTER TABLE public.concessoes_ferramenta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.concessoes_ferramenta FORCE ROW LEVEL SECURITY;
CREATE POLICY concessoes_ferramenta_tenant_isolation ON public.concessoes_ferramenta
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- agentes_dinamicos ----------------------------------------------------------
ALTER TABLE public.agentes_dinamicos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentes_dinamicos FORCE ROW LEVEL SECURITY;
CREATE POLICY agentes_dinamicos_tenant_isolation ON public.agentes_dinamicos
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- skills_dinamicas -----------------------------------------------------------
ALTER TABLE public.skills_dinamicas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skills_dinamicas FORCE ROW LEVEL SECURITY;
CREATE POLICY skills_dinamicas_tenant_isolation ON public.skills_dinamicas
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- telas_vermelhas ------------------------------------------------------------
ALTER TABLE public.telas_vermelhas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telas_vermelhas FORCE ROW LEVEL SECURITY;
CREATE POLICY telas_vermelhas_tenant_isolation ON public.telas_vermelhas
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- agendamentos_org -----------------------------------------------------------
ALTER TABLE public.agendamentos_org ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agendamentos_org FORCE ROW LEVEL SECURITY;
CREATE POLICY agendamentos_org_tenant_isolation ON public.agendamentos_org
  FOR ALL
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- audit_logs (append-only: apenas SELECT e INSERT) ---------------------------
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_logs_tenant_select ON public.audit_logs
  FOR SELECT
  USING (organization_id = (SELECT app.current_organization_id()));
CREATE POLICY audit_logs_tenant_insert ON public.audit_logs
  FOR INSERT
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- -----------------------------------------------------------------------------
-- 5. Papel de runtime (NOBYPASSRLS) e privilégios mínimos
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'maxima_app') THEN
    CREATE ROLE maxima_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Permite que o usuário que executa a migration assuma maxima_app via SET LOCAL ROLE.
DO $$
BEGIN
  EXECUTE format('GRANT maxima_app TO %I', current_user);
EXCEPTION WHEN insufficient_privilege OR invalid_grant_operation THEN
  RAISE NOTICE 'Não foi possível conceder maxima_app a %; conceda manualmente ao usuário do runtime.', current_user;
END
$$;

GRANT USAGE ON SCHEMA app TO maxima_app;
GRANT USAGE ON SCHEMA public TO maxima_app;
GRANT EXECUTE ON FUNCTION app.current_organization_id() TO maxima_app;
GRANT EXECUTE ON FUNCTION app.lookup_key(text) TO maxima_app;

GRANT SELECT, INSERT, UPDATE ON public.organizacoes TO maxima_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.unidades,
  public.usuarios,
  public.papeis,
  public.usuario_papeis,
  public.carteiras,
  public.sessoes_waha,
  public.grupos_whatsapp,
  public.concessoes_ferramenta,
  public.agentes_dinamicos,
  public.skills_dinamicas,
  public.telas_vermelhas,
  public.agendamentos_org
TO maxima_app;
-- audit_logs: somente leitura e inserção.
GRANT SELECT, INSERT ON public.audit_logs TO maxima_app;
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM maxima_app;

-- Supabase: nenhuma exposição direta via PostgREST para anon/authenticated.
DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY[
        'organizacoes', 'unidades', 'usuarios', 'papeis', 'usuario_papeis', 'carteiras',
        'sessoes_waha', 'grupos_whatsapp', 'concessoes_ferramenta', 'agentes_dinamicos',
        'skills_dinamicas', 'telas_vermelhas', 'agendamentos_org', 'audit_logs'
      ] LOOP
        EXECUTE format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
