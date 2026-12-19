-- =============================================================================
-- @maxima/governance-db — 0010_central_de_ia
--
-- Central de IA (ADR-0014):
--   * `public.provedores_llm` passa a guardar as Conexões de IA da Organização:
--       - novos tipos `groq` e `openai_compativel` (este exige endpoint);
--       - várias conexões do mesmo tipo, únicas por nome dentro da Organização;
--       - `modelos`: lista de modelos lida no último teste da conexão;
--       - `ultimo_teste_mensagem`: resumo legível do último teste (nunca a chave).
--   * `public.ia_funcoes`: as Funções de IA da plataforma (roteador, executor, auditor,
--     transcricao, fala), cada uma com principal e reserva = conexão + modelo.
--     A conexão referenciada precisa ser da mesma Organização (FK composta) e não pode
--     ser apagada enquanto estiver em uso (o servidor explica qual função a usa).
--
-- Tenant-scoped com RLS FORCE e cascata a partir da Organização.
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

-- 1. Conexões de IA ------------------------------------------------------------
ALTER TABLE public.provedores_llm DROP CONSTRAINT provedores_llm_provider_check;
ALTER TABLE public.provedores_llm ADD CONSTRAINT provedores_llm_provider_check
  CHECK (provider IN ('anthropic', 'google', 'openai', 'deepseek', 'groq', 'openai_compativel'));

ALTER TABLE public.provedores_llm DROP CONSTRAINT provedores_llm_org_provider_key;
ALTER TABLE public.provedores_llm ADD CONSTRAINT provedores_llm_org_nome_key UNIQUE (organization_id, nome);
CREATE INDEX provedores_llm_org_provider_idx ON public.provedores_llm (organization_id, provider, criado_em);

-- "Compatível com OpenAI" não tem endpoint oficial: o endpoint é obrigatório.
ALTER TABLE public.provedores_llm ADD CONSTRAINT provedores_llm_compativel_base_url_check
  CHECK (provider <> 'openai_compativel' OR base_url IS NOT NULL);

ALTER TABLE public.provedores_llm ADD COLUMN modelos text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.provedores_llm ADD CONSTRAINT provedores_llm_modelos_len_check
  CHECK (cardinality(modelos) <= 500);

ALTER TABLE public.provedores_llm ADD COLUMN ultimo_teste_mensagem text;
ALTER TABLE public.provedores_llm ADD CONSTRAINT provedores_llm_ultimo_teste_mensagem_len_check
  CHECK (ultimo_teste_mensagem IS NULL OR char_length(ultimo_teste_mensagem) <= 300);

-- 2. Funções de IA -------------------------------------------------------------
CREATE TABLE public.ia_funcoes (
  organization_id       uuid NOT NULL,
  funcao                text NOT NULL,
  principal_conexao_id  uuid,
  principal_modelo      text,
  reserva_conexao_id    uuid,
  reserva_modelo        text,
  parametros            jsonb NOT NULL DEFAULT '{}'::jsonb,
  atualizado_por        text,
  atualizado_em         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ia_funcoes_pkey PRIMARY KEY (organization_id, funcao),
  CONSTRAINT ia_funcoes_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  -- NO ACTION (e não RESTRICT): na exclusão em cascata da Organização, conexões e funções
  -- saem no mesmo comando e a checagem roda no fim dele.
  CONSTRAINT ia_funcoes_principal_conexao_fk
    FOREIGN KEY (organization_id, principal_conexao_id) REFERENCES public.provedores_llm (organization_id, id),
  CONSTRAINT ia_funcoes_reserva_conexao_fk
    FOREIGN KEY (organization_id, reserva_conexao_id) REFERENCES public.provedores_llm (organization_id, id),
  CONSTRAINT ia_funcoes_funcao_check
    CHECK (funcao IN ('roteador', 'executor', 'auditor', 'transcricao', 'fala')),
  CONSTRAINT ia_funcoes_principal_par_check CHECK ((principal_conexao_id IS NULL) = (principal_modelo IS NULL)),
  CONSTRAINT ia_funcoes_reserva_par_check CHECK ((reserva_conexao_id IS NULL) = (reserva_modelo IS NULL)),
  CONSTRAINT ia_funcoes_principal_modelo_check
    CHECK (principal_modelo IS NULL OR char_length(btrim(principal_modelo)) BETWEEN 1 AND 200),
  CONSTRAINT ia_funcoes_reserva_modelo_check
    CHECK (reserva_modelo IS NULL OR char_length(btrim(reserva_modelo)) BETWEEN 1 AND 200),
  CONSTRAINT ia_funcoes_parametros_objeto_check CHECK (jsonb_typeof(parametros) = 'object'),
  CONSTRAINT ia_funcoes_atualizado_por_len_check
    CHECK (atualizado_por IS NULL OR char_length(atualizado_por) <= 200)
);
CREATE INDEX ia_funcoes_principal_conexao_idx ON public.ia_funcoes (organization_id, principal_conexao_id);
CREATE INDEX ia_funcoes_reserva_conexao_idx ON public.ia_funcoes (organization_id, reserva_conexao_id);

-- RLS ------------------------------------------------------------------------
ALTER TABLE public.ia_funcoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ia_funcoes FORCE ROW LEVEL SECURITY;
CREATE POLICY ia_funcoes_tenant_isolation ON public.ia_funcoes
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.ia_funcoes TO maxima_app;

-- Como o cofre, as Funções de IA não ficam acessíveis a nenhum papel da Data API.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', 'ia_funcoes', r);
    END IF;
  END LOOP;
END
$$;
