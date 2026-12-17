-- =============================================================================
-- @maxima/governance-db — 0003_product_complete_supabase
--
-- Produto completo + endurecimento Supabase (ADR-0002 / ADR-0008):
--   1. Security Advisor: as 6 funções do schema `app` passam a ter `SET search_path = ''`
--      com referências totalmente qualificadas (mesma semântica de 0001); `app.lookup_key`
--      ganha a chave de lookup `app.lookup_auth_user_id`.
--   2. Extensão `vector` sai do schema `public` para `extensions` (idempotente; no-op quando
--      a extensão não está instalada, ex.: Postgres local).
--   3. `usuarios.auth_user_id`: vínculo com o Supabase Auth + lookup cross-tenant EXATO.
--   4. `provedores_llm`: cofre de chaves dos Provedores de IA por Organização
--      (envelope AES-256-GCM 'v1:<iv>:<tag>:<ct>'; o texto puro nunca é persistido).
--   5. `organizacoes_admin_list`: listagem de todas as Organizações SOMENTE com o GUC
--      `app.admin_list_orgs = 'on'` definido na transação (bootstrap/Admin).
--
-- ZERO dados de negócio: nenhum gado, custo, extrato, nota fiscal, estoque ou pedido.
-- Isolamento multi-tenant: RLS ENABLE + FORCE, políticas por
-- (SELECT app.current_organization_id()), FKs compostas (organization_id, id) e índices
-- liderados por organization_id. Nenhuma função SECURITY DEFINER.
--
-- Executada dentro de uma transação pelo runner (src/migrate.ts). Não contém BEGIN/COMMIT.
-- 0001 e 0002 permanecem imutáveis.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Funções do schema app com search_path fixo (Security Advisor: function_search_path_mutable)
--    CREATE OR REPLACE preserva dono, grants e os triggers/policies que já as referenciam.
-- -----------------------------------------------------------------------------

-- Organização corrente da transação. NULL quando não definida => nenhuma linha visível (fail-closed).
CREATE OR REPLACE FUNCTION app.current_organization_id()
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT NULLIF(pg_catalog.current_setting('app.current_organization_id', true), '')::pg_catalog.uuid
$$;

COMMENT ON FUNCTION app.current_organization_id() IS
  'Retorna current_setting(''app.current_organization_id'', true)::uuid; definido por transação via set_config(..., true) / SET LOCAL.';

-- Chave de lookup de identidade cross-tenant (telefone, grupo WAHA, sessão WAHA, usuário do Supabase Auth).
-- Permite ler SOMENTE a linha cuja chave única é exatamente a informada.
CREATE OR REPLACE FUNCTION app.lookup_key(setting_name text)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN setting_name IN (
      'app.lookup_telefone_whatsapp',
      'app.lookup_waha_group_id',
      'app.lookup_session_name',
      'app.lookup_auth_user_id'
    )
      THEN NULLIF(pg_catalog.current_setting(setting_name, true), '')
    ELSE NULL
  END
$$;

-- Garante que Carteiras só existam em Organizações internas.
CREATE OR REPLACE FUNCTION app.carteiras_exige_org_interna()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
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

-- Audit log append-only.
CREATE OR REPLACE FUNCTION app.audit_logs_bloqueia_mutacao()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs é append-only: % não permitido', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE OR REPLACE FUNCTION app.touch_atualizado_em()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.atualizado_em := pg_catalog.now();
  RETURN NEW;
END
$$;

-- Telas Vermelhas decididas são imutáveis (exceto pela própria transição a partir de 'aberta').
CREATE OR REPLACE FUNCTION app.telas_vermelhas_bloqueia_reabertura()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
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

-- -----------------------------------------------------------------------------
-- 2. Extensão vector fora do schema public (Security Advisor: extension_in_public)
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_catalog.pg_extension e
  JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'vector';

  -- Não instalada (Postgres local) ou já no lugar certo: nada a fazer.
  IF v_schema IS NULL OR v_schema = 'extensions' THEN
    RETURN;
  END IF;

  BEGIN
    ALTER EXTENSION vector SET SCHEMA extensions;
  EXCEPTION WHEN insufficient_privilege THEN
    -- Supabase: a extensão pertence a supabase_admin. Sem objetos dependentes, ela é
    -- recriada diretamente em `extensions` (DROP sem CASCADE falha se houver dependentes).
    BEGIN
      DROP EXTENSION vector;
      CREATE EXTENSION vector WITH SCHEMA extensions;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Não foi possível mover a extensão vector para o schema extensions: %', SQLERRM;
    END;
  END;
END
$$;

-- Permite que o usuário administrativo do Supabase (postgres) assuma maxima_app via SET LOCAL ROLE.
DO $$
BEGIN
  GRANT maxima_app TO postgres;
EXCEPTION WHEN OTHERS THEN
  NULL;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. usuarios.auth_user_id (vínculo com auth.users do Supabase Auth)
--    Sem FK para auth.users: o banco de governança também roda fora do Supabase.
-- -----------------------------------------------------------------------------
ALTER TABLE public.usuarios
  ADD COLUMN auth_user_id uuid,
  ADD CONSTRAINT usuarios_auth_user_id_key UNIQUE (auth_user_id);

CREATE INDEX usuarios_org_auth_user_idx ON public.usuarios (organization_id, auth_user_id);

-- Lookup cross-tenant EXATO por auth_user_id (mesmo padrão de usuarios_identity_lookup).
-- Valor ausente ou que não é UUID => NULL => nenhuma linha (nunca erro de cast).
CREATE POLICY usuarios_auth_lookup ON public.usuarios
  FOR SELECT
  TO maxima_app
  USING (
    auth_user_id = (
      SELECT CASE
        WHEN k.v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN k.v::uuid
        ELSE NULL
      END
      FROM (SELECT app.lookup_key('app.lookup_auth_user_id') AS v) k
    )
  );

-- -----------------------------------------------------------------------------
-- 4. provedores_llm — cofre dos Provedores de IA da Organização
-- -----------------------------------------------------------------------------
CREATE TABLE public.provedores_llm (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  provider             text NOT NULL,
  nome                 text NOT NULL,
  encrypted_api_key    text NOT NULL,
  key_hint             text,
  base_url             text,
  ativo                boolean NOT NULL DEFAULT true,
  ultimo_teste_em      timestamptz,
  ultimo_teste_status  text,
  criado_em            timestamptz NOT NULL DEFAULT now(),
  atualizado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT provedores_llm_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT provedores_llm_org_provider_key UNIQUE (organization_id, provider),
  CONSTRAINT provedores_llm_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT provedores_llm_provider_check CHECK (provider IN ('anthropic', 'google', 'openai', 'deepseek')),
  CONSTRAINT provedores_llm_nome_check CHECK (char_length(btrim(nome)) BETWEEN 2 AND 120),
  -- Apenas o envelope cifrado do cofre; nunca a chave em texto puro.
  CONSTRAINT provedores_llm_api_key_envelope_check CHECK (encrypted_api_key LIKE 'v1:%'),
  -- Dica mascarada curta (ex.: 'sk-ant…a1b2'): no máximo 6 caracteres iniciais + 4 finais.
  CONSTRAINT provedores_llm_key_hint_len_check CHECK (key_hint IS NULL OR char_length(key_hint) <= 11),
  CONSTRAINT provedores_llm_base_url_check CHECK (base_url IS NULL OR base_url ~ '^https?://'),
  CONSTRAINT provedores_llm_ultimo_teste_status_len_check
    CHECK (ultimo_teste_status IS NULL OR char_length(ultimo_teste_status) <= 500)
);
CREATE INDEX provedores_llm_org_ativo_idx ON public.provedores_llm (organization_id, ativo);

CREATE TRIGGER provedores_llm_touch_atualizado_em
  BEFORE UPDATE ON public.provedores_llm
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

ALTER TABLE public.provedores_llm ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provedores_llm FORCE ROW LEVEL SECURITY;
CREATE POLICY provedores_llm_tenant_isolation ON public.provedores_llm
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- -----------------------------------------------------------------------------
-- 5. organizacoes: listagem administrativa controlada por GUC de transação
--    Usada SOMENTE por listAllOrganizacoes() (bootstrap do servidor / Admin).
--    Apenas SELECT: escrita continua restrita à própria Organização (policies de 0001).
-- -----------------------------------------------------------------------------
CREATE POLICY organizacoes_admin_list ON public.organizacoes
  FOR SELECT
  TO maxima_app
  USING (pg_catalog.current_setting('app.admin_list_orgs', true) = 'on');

-- -----------------------------------------------------------------------------
-- 6. Privilégios (idempotentes): runtime maxima_app (NOBYPASSRLS) e nada para PostgREST
--    DELETE em carteiras, grupos_whatsapp, concessoes_ferramenta, agendamentos_org e
--    usuario_papeis já foi concedido em 0001.
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON public.provedores_llm TO maxima_app;

-- Supabase concede ALL por default privileges a anon/authenticated/service_role em tabelas novas
-- do schema public. O cofre de chaves não fica acessível a NENHUM papel da Data API (nem ao
-- service_role, que tem BYPASSRLS): só o runtime maxima_app, sob RLS.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', 'provedores_llm', r);
    END IF;
  END LOOP;
  -- Reafirma para usuarios (a nova coluna auth_user_id herda os privilégios da tabela).
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', 'usuarios', r);
    END IF;
  END LOOP;
END
$$;
