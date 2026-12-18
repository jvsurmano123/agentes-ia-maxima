-- =============================================================================
-- @maxima/governance-db — 0006_playground_conversas
--
-- Conversas do Playground: o operador do Admin Web retoma simulações antigas com
-- mensagens, Raio-X e timeline de execução.
--   * `playground_conversas`: uma linha por conversa (id = `sessionThreadId` do
--     Playground, o mesmo thread da memória do agente), dona = `operador_id`
--     (authUserId do Supabase, ou `local` com a auth desabilitada).
--   * `playground_turnos`: cada mensagem simulada com a resposta completa
--     (`PlaygroundSimulateResponse`) e os eventos do stream com instante relativo.
--
-- Dados de SIMULAÇÃO (deliver=false), nunca enviados ao WhatsApp, guardados para
-- inspeção do operador, na mesma linha do audit log. Tenant-scoped com RLS FORCE e
-- cascata a partir da Organização. Nenhuma função/SECURITY DEFINER criada.
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

CREATE TABLE public.playground_conversas (
  id                      uuid PRIMARY KEY,
  organization_id         uuid NOT NULL,
  operador_id             text NOT NULL,
  titulo                  text NOT NULL,
  persona_user_id         uuid,
  persona_nome            text,
  canal                   text NOT NULL,
  alvo                    text NOT NULL,
  target_organization_id  uuid,
  sessoes                 jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_turnos            integer NOT NULL DEFAULT 0,
  criado_em               timestamptz NOT NULL DEFAULT now(),
  atualizado_em           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT playground_conversas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT playground_conversas_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT playground_conversas_canal_check CHECK (canal IN ('whatsapp_dm', 'whatsapp_group')),
  CONSTRAINT playground_conversas_titulo_check CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 120),
  CONSTRAINT playground_conversas_operador_check CHECK (char_length(operador_id) BETWEEN 1 AND 128),
  CONSTRAINT playground_conversas_sessoes_check CHECK (jsonb_typeof(sessoes) = 'object')
);
CREATE INDEX playground_conversas_org_operador_atualizado_idx
  ON public.playground_conversas (organization_id, operador_id, atualizado_em);

CREATE TRIGGER playground_conversas_touch_atualizado_em
  BEFORE UPDATE ON public.playground_conversas
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

CREATE TABLE public.playground_turnos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  conversa_id      uuid NOT NULL,
  ordem            integer NOT NULL,
  persona_nome     text NOT NULL,
  canal            text NOT NULL,
  alvo             text NOT NULL,
  texto            text NOT NULL,
  enviado_em       timestamptz NOT NULL,
  estado           text NOT NULL,
  resposta         jsonb,
  erro             jsonb,
  eventos          jsonb NOT NULL DEFAULT '[]'::jsonb,
  duracao_ms       integer,
  criado_em        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT playground_turnos_conversa_fk
    FOREIGN KEY (organization_id, conversa_id)
    REFERENCES public.playground_conversas (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT playground_turnos_conversa_ordem_key UNIQUE (organization_id, conversa_id, ordem),
  CONSTRAINT playground_turnos_canal_check CHECK (canal IN ('whatsapp_dm', 'whatsapp_group')),
  CONSTRAINT playground_turnos_estado_check CHECK (estado IN ('ok', 'erro', 'interrompido')),
  CONSTRAINT playground_turnos_eventos_check CHECK (jsonb_typeof(eventos) = 'array')
);

-- RLS ------------------------------------------------------------------------
ALTER TABLE public.playground_conversas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playground_conversas FORCE ROW LEVEL SECURITY;
CREATE POLICY playground_conversas_tenant_isolation ON public.playground_conversas
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.playground_turnos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playground_turnos FORCE ROW LEVEL SECURITY;
CREATE POLICY playground_turnos_tenant_isolation ON public.playground_turnos
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

-- Privilégios: runtime maxima_app (NOBYPASSRLS) e nada para a Data API do Supabase.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.playground_conversas, public.playground_turnos TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['playground_conversas', 'playground_turnos'] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
