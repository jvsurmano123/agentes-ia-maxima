-- =============================================================================
-- @maxima/governance-db — 0011_numero_maxima_grupos
--
-- Número da Máxima e Grupos de Área (ADR-0015):
--   * `public.sessoes_waha.lid`: identidade `@lid` do número pareado, para reconhecer
--     menções ao Max em grupos com endereçamento por LID.
--   * `public.grupos_whatsapp` vira o Grupo de Área:
--       - `areas` (ids dos Diretores da Equipe da Organização) ou `todas_areas`;
--       - `nivel_nao_cadastrado` (0 a 2): Nível de quem fala no grupo sem cadastro;
--       - `numero_e_admin`: o Número da Máxima é administrador (pode adicionar/remover membros);
--       - quem configurou e quando; quando o Max se apresentou; quando os participantes
--         foram lidos pela última vez.
--     Grupo sem configuração fica em silêncio. Os grupos já vinculados antes desta
--     migration continuam atendendo todos os temas (`todas_areas`).
--   * `public.whatsapp_participantes`: quem está em cada grupo (JID ou LID, telefone, nome e
--     papel no grupo). O cruzamento com o cadastro e o Organograma é feito na leitura.
--   * `public.whatsapp_kits`: o kit sugerido de grupos, criado pelo número em segundo plano,
--     com o progresso de cada grupo e uma trava (`processando_ate`) contra execuções
--     concorrentes.
--   * Policy de leitura dos grupos pelo nome da sessão (o Número da Máxima atende todas as
--     Organizações).
--
-- Tenant-scoped com RLS FORCE e cascata a partir da Organização.
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

-- 1. Número da Máxima -------------------------------------------------------------
ALTER TABLE public.sessoes_waha ADD COLUMN lid text;
ALTER TABLE public.sessoes_waha ADD CONSTRAINT sessoes_waha_lid_check
  CHECK (lid IS NULL OR lid ~ '^[0-9]{5,25}@lid$');

-- 2. Grupo de Área ----------------------------------------------------------------
ALTER TABLE public.grupos_whatsapp
  ADD COLUMN areas                       text[] NOT NULL DEFAULT '{}',
  ADD COLUMN todas_areas                 boolean NOT NULL DEFAULT false,
  ADD COLUMN nivel_nao_cadastrado        smallint NOT NULL DEFAULT 0,
  ADD COLUMN numero_e_admin              boolean NOT NULL DEFAULT false,
  ADD COLUMN configurado_por             text,
  ADD COLUMN configurado_em              timestamptz,
  ADD COLUMN apresentacao_enviada_em     timestamptz,
  ADD COLUMN participantes_atualizados_em timestamptz,
  ADD COLUMN criado_em                   timestamptz NOT NULL DEFAULT now();

-- Grupos vinculados antes do ADR-0015 seguem atendendo todos os temas.
UPDATE public.grupos_whatsapp
   SET todas_areas = true,
       configurado_em = now(),
       configurado_por = 'Migração 0011 (grupo já vinculado)';

ALTER TABLE public.grupos_whatsapp
  ADD CONSTRAINT grupos_whatsapp_org_id_key UNIQUE (organization_id, id),
  ADD CONSTRAINT grupos_whatsapp_nivel_nao_cadastrado_check CHECK (nivel_nao_cadastrado BETWEEN 0 AND 2),
  ADD CONSTRAINT grupos_whatsapp_areas_len_check CHECK (cardinality(areas) <= 50),
  ADD CONSTRAINT grupos_whatsapp_configurado_por_len_check
    CHECK (configurado_por IS NULL OR char_length(configurado_por) <= 200),
  -- Configurado = tem ao menos uma Área, ou todas.
  ADD CONSTRAINT grupos_whatsapp_configuracao_check
    CHECK (configurado_em IS NULL OR todas_areas OR cardinality(areas) > 0);

-- 3. Participantes ----------------------------------------------------------------
CREATE TABLE public.whatsapp_participantes (
  organization_id  uuid NOT NULL,
  grupo_id         uuid NOT NULL,
  participante     text NOT NULL,
  telefone         text,
  nome             text,
  papel            text NOT NULL DEFAULT 'membro',
  atualizado_em    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_participantes_pkey PRIMARY KEY (organization_id, grupo_id, participante),
  CONSTRAINT whatsapp_participantes_grupo_fk
    FOREIGN KEY (organization_id, grupo_id)
    REFERENCES public.grupos_whatsapp (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_participantes_papel_check CHECK (papel IN ('membro', 'admin', 'superadmin')),
  CONSTRAINT whatsapp_participantes_participante_check
    CHECK (participante ~ '^[^@[:space:]]{3,64}@(s\.whatsapp\.net|lid|c\.us)$'),
  CONSTRAINT whatsapp_participantes_telefone_check CHECK (telefone IS NULL OR telefone ~ '^[0-9]{8,15}$'),
  CONSTRAINT whatsapp_participantes_nome_len_check CHECK (nome IS NULL OR char_length(nome) <= 120)
);
CREATE INDEX whatsapp_participantes_org_telefone_idx
  ON public.whatsapp_participantes (organization_id, telefone);

-- 4. Kit sugerido -----------------------------------------------------------------
CREATE TABLE public.whatsapp_kits (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL,
  unidade_id            uuid,
  nivel_nao_cadastrado  smallint NOT NULL DEFAULT 0,
  administradores       text[] NOT NULL DEFAULT '{}',
  status                text NOT NULL DEFAULT 'em_andamento',
  itens                 jsonb NOT NULL DEFAULT '[]'::jsonb,
  solicitado_por        text,
  proximo_em            timestamptz,
  processando_ate       timestamptz,
  criado_em             timestamptz NOT NULL DEFAULT now(),
  atualizado_em         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_kits_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_kits_status_check
    CHECK (status IN ('em_andamento', 'concluido', 'concluido_com_falhas', 'falhou')),
  CONSTRAINT whatsapp_kits_itens_check CHECK (jsonb_typeof(itens) = 'array'),
  CONSTRAINT whatsapp_kits_nivel_check CHECK (nivel_nao_cadastrado BETWEEN 0 AND 2),
  CONSTRAINT whatsapp_kits_administradores_len_check CHECK (cardinality(administradores) <= 10),
  CONSTRAINT whatsapp_kits_solicitado_por_len_check
    CHECK (solicitado_por IS NULL OR char_length(solicitado_por) <= 200)
);
CREATE INDEX whatsapp_kits_org_criado_idx ON public.whatsapp_kits (organization_id, criado_em);
CREATE TRIGGER whatsapp_kits_touch_atualizado_em
  BEFORE UPDATE ON public.whatsapp_kits
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

-- RLS ------------------------------------------------------------------------
-- O Número da Máxima atende grupos de todas as Organizações: quem informa o nome da sessão
-- (mesmo lookup de `sessoes_waha_identity_lookup`) enxerga, só para leitura, os grupos que ela
-- atende. Serve para contar os grupos antes de excluir a sessão e para a lista do Admin.
CREATE POLICY grupos_whatsapp_session_lookup ON public.grupos_whatsapp
  FOR SELECT
  USING (session_id = (SELECT app.lookup_key('app.lookup_session_name')));

ALTER TABLE public.whatsapp_participantes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_participantes FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_participantes_tenant_isolation ON public.whatsapp_participantes
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.whatsapp_kits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_kits FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_kits_tenant_isolation ON public.whatsapp_kits
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_participantes, public.whatsapp_kits TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['whatsapp_participantes', 'whatsapp_kits'] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
