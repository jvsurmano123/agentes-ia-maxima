-- =============================================================================
-- @maxima/governance-db — 0008_equipes_modelo_fazenda
--
-- Equipes separadas por tipo de Organização e Modelo Fazenda (ADR-0012):
--   * O Modelo Fazenda pertence à Organização `interna` (a Máxima). Se houver mais de uma
--     (bancos de teste), o servidor usa a mais antiga.
--   * `agentes_dinamicos` / `skills_dinamicas`: coluna `escopo`
--     ('organizacao' | 'modelo_fazenda'); as chaves únicas passam a incluir o escopo.
--     Registros do Modelo vivem na Organização interna com `escopo = 'modelo_fazenda'`.
--   * Herança por campo: um ajuste (`canonical_override` ou o novo `modelo_override`)
--     grava só o que mudou; `status` NULL = herda o status da camada de cima.
--   * `solicitacoes_agente`: Pedidos de Agente (GLOSSARY) feitos pelas fazendas ao Max,
--     com o status do atendimento e do aviso ao solicitante. A tabela não se chama
--     "pedidos" porque esse termo é reservado a dados de negócio, proibidos aqui (ADR-0002).
--
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

-- 1. Agentes: escopo, status herdável e origem `modelo_override` ----------------
ALTER TABLE public.agentes_dinamicos
  ADD COLUMN escopo text NOT NULL DEFAULT 'organizacao',
  ADD CONSTRAINT agentes_dinamicos_escopo_check CHECK (escopo IN ('organizacao', 'modelo_fazenda'));

ALTER TABLE public.agentes_dinamicos ALTER COLUMN status DROP NOT NULL;

ALTER TABLE public.agentes_dinamicos DROP CONSTRAINT agentes_dinamicos_origin_check;
ALTER TABLE public.agentes_dinamicos
  ADD CONSTRAINT agentes_dinamicos_origin_check
    CHECK (origin IN ('canonical_override', 'modelo_override', 'custom', 'architect_sandbox'));

-- Só um AJUSTE pode herdar o status; agentes criados nesta camada sempre têm status.
ALTER TABLE public.agentes_dinamicos
  ADD CONSTRAINT agentes_dinamicos_status_herdado_check
    CHECK (status IS NOT NULL OR origin IN ('canonical_override', 'modelo_override'));

-- Tombstone (agente herdado oculto nesta camada): ajuste inativo.
ALTER TABLE public.agentes_dinamicos DROP CONSTRAINT agentes_dinamicos_tombstone_check;
ALTER TABLE public.agentes_dinamicos
  ADD CONSTRAINT agentes_dinamicos_tombstone_check
    CHECK (deleted_at IS NULL OR (origin IN ('canonical_override', 'modelo_override') AND status = 'inativo'));

ALTER TABLE public.agentes_dinamicos DROP CONSTRAINT agentes_dinamicos_org_agent_key;
ALTER TABLE public.agentes_dinamicos
  ADD CONSTRAINT agentes_dinamicos_org_escopo_agent_key UNIQUE (organization_id, escopo, agent_id);

-- 2. POPs: escopo --------------------------------------------------------------
ALTER TABLE public.skills_dinamicas
  ADD COLUMN escopo text NOT NULL DEFAULT 'organizacao',
  ADD CONSTRAINT skills_dinamicas_escopo_check CHECK (escopo IN ('organizacao', 'modelo_fazenda'));

ALTER TABLE public.skills_dinamicas DROP CONSTRAINT skills_dinamicas_org_skill_versao_key;
ALTER TABLE public.skills_dinamicas
  ADD CONSTRAINT skills_dinamicas_org_escopo_skill_versao_key UNIQUE (organization_id, escopo, skill_name, versao);

DROP INDEX public.skills_dinamicas_org_skill_ativa_uidx;
CREATE UNIQUE INDEX skills_dinamicas_org_escopo_skill_ativa_uidx
  ON public.skills_dinamicas (organization_id, escopo, skill_name) WHERE status = 'ativo';

-- 3. Pedidos de Agente (fazenda → Máxima) ---------------------------------------
CREATE TABLE public.solicitacoes_agente (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL,
  solicitante_usuario_id  uuid,
  solicitante_nome        text,
  solicitante_telefone    text,
  canal                   text NOT NULL,
  chat_id                 text,
  session_id              text,
  descricao               text NOT NULL,
  status                  text NOT NULL DEFAULT 'novo',
  motivo                  text,
  agente_id               text,
  agente_escopo           text,
  aviso_status            text,
  aviso_em                timestamptz,
  correlation_id          text,
  criado_em               timestamptz NOT NULL DEFAULT now(),
  atualizado_em           timestamptz NOT NULL DEFAULT now(),
  atualizado_por          uuid,
  CONSTRAINT solicitacoes_agente_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT solicitacoes_agente_canal_check CHECK (canal IN ('whatsapp_dm', 'whatsapp_group', 'admin_web')),
  CONSTRAINT solicitacoes_agente_status_check CHECK (status IN ('novo', 'em_analise', 'atendido', 'recusado')),
  CONSTRAINT solicitacoes_agente_descricao_check CHECK (char_length(btrim(descricao)) BETWEEN 3 AND 2000),
  CONSTRAINT solicitacoes_agente_motivo_len_check CHECK (motivo IS NULL OR char_length(motivo) <= 1000),
  CONSTRAINT solicitacoes_agente_recusa_motivo_check CHECK (status <> 'recusado' OR motivo IS NOT NULL),
  CONSTRAINT solicitacoes_agente_agente_escopo_check
    CHECK (agente_escopo IS NULL OR agente_escopo IN ('organizacao', 'modelo_fazenda')),
  CONSTRAINT solicitacoes_agente_aviso_check CHECK (aviso_status IS NULL OR aviso_status IN ('enviado', 'pendente'))
);
CREATE INDEX solicitacoes_agente_org_status_idx ON public.solicitacoes_agente (organization_id, status, criado_em);

CREATE TRIGGER solicitacoes_agente_touch_atualizado_em
  BEFORE UPDATE ON public.solicitacoes_agente
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

ALTER TABLE public.solicitacoes_agente ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitacoes_agente FORCE ROW LEVEL SECURITY;
CREATE POLICY solicitacoes_agente_tenant_isolation ON public.solicitacoes_agente
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- Privilégios: runtime maxima_app (NOBYPASSRLS) e nada para a Data API do Supabase.
GRANT SELECT, INSERT, UPDATE ON public.solicitacoes_agente TO maxima_app;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.solicitacoes_agente FROM %I', r);
    END IF;
  END LOOP;
END
$$;
