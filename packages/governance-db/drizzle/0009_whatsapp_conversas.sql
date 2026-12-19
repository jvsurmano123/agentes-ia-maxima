-- =============================================================================
-- @maxima/governance-db — 0009_whatsapp_conversas
--
-- Histórico completo e observabilidade de conversas reais de WhatsApp:
--   * `public.whatsapp_conversas`: 1 thread por (organization_id, session_name, chat_id)
--     com contadores agregados, último status, controle de pausa do agente (Human
--     Takeover) e observações do operador.
--   * `public.whatsapp_mensagens`: todas as mensagens da conversa (inbound,
--     outbound_agente, outbound_operador, outbound_rotina) com transcrição Whisper,
--     metadados de mídia, status de entrega, Raio-X completo e timeline passo a passo.
--
-- Tenant-scoped com RLS FORCE e cascata a partir da Organização.
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

CREATE TABLE public.whatsapp_conversas (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id          uuid NOT NULL,
  session_name             text NOT NULL,
  chat_id                  text NOT NULL,
  canal                    text NOT NULL,
  titulo                   text NOT NULL,
  contato_telefone         text,
  contato_nome             text,
  usuario_id               uuid,
  grupo_id                 uuid,
  risk_profile             text NOT NULL DEFAULT 'internal',
  total_mensagens          integer NOT NULL DEFAULT 0,
  total_turnos_agente      integer NOT NULL DEFAULT 0,
  total_erros              integer NOT NULL DEFAULT 0,
  total_guardrails         integer NOT NULL DEFAULT 0,
  ultima_mensagem_preview  text,
  ultimo_status            text,
  ultimo_agente_id         text,
  agente_pausado           boolean NOT NULL DEFAULT false,
  observacoes_operador     text,
  criado_em                timestamptz NOT NULL DEFAULT now(),
  atualizado_em            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_conversas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_conversas_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT whatsapp_conversas_org_session_chat_key UNIQUE (organization_id, session_name, chat_id),
  CONSTRAINT whatsapp_conversas_canal_check CHECK (canal IN ('whatsapp_dm', 'whatsapp_group')),
  CONSTRAINT whatsapp_conversas_risk_profile_check CHECK (risk_profile IN ('internal', 'farm', 'commercial')),
  CONSTRAINT whatsapp_conversas_titulo_check CHECK (char_length(btrim(titulo)) BETWEEN 1 AND 160),
  CONSTRAINT whatsapp_conversas_obs_len_check CHECK (observacoes_operador IS NULL OR char_length(observacoes_operador) <= 4000)
);

CREATE INDEX whatsapp_conversas_org_atualizado_idx
  ON public.whatsapp_conversas (organization_id, atualizado_em);
CREATE INDEX whatsapp_conversas_org_session_atualizado_idx
  ON public.whatsapp_conversas (organization_id, session_name, atualizado_em);
CREATE INDEX whatsapp_conversas_org_canal_atualizado_idx
  ON public.whatsapp_conversas (organization_id, canal, atualizado_em);

CREATE TRIGGER whatsapp_conversas_touch_atualizado_em
  BEFORE UPDATE ON public.whatsapp_conversas
  FOR EACH ROW EXECUTE FUNCTION app.touch_atualizado_em();

CREATE TABLE public.whatsapp_mensagens (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL,
  conversa_id           uuid NOT NULL,
  ordem                 integer NOT NULL,
  direcao               text NOT NULL,
  provider_message_id   text,
  correlation_id        text,
  remetente_telefone    text,
  remetente_nome        text,
  remetente_usuario_id  uuid,
  texto                 text NOT NULL DEFAULT '',
  texto_transcrito      text,
  midia                 jsonb,
  status_execucao       text,
  status_entrega        text,
  erro_entrega          text,
  agente_id             text,
  modelo_usado          text,
  latencia_ms           integer,
  raio_x                jsonb,
  eventos               jsonb NOT NULL DEFAULT '[]'::jsonb,
  enviado_em            timestamptz NOT NULL DEFAULT now(),
  criado_em             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_mensagens_conversa_fk
    FOREIGN KEY (organization_id, conversa_id)
    REFERENCES public.whatsapp_conversas (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_mensagens_conversa_ordem_key UNIQUE (organization_id, conversa_id, ordem),
  CONSTRAINT whatsapp_mensagens_direcao_check CHECK (direcao IN ('inbound', 'outbound_agente', 'outbound_operador', 'outbound_rotina')),
  CONSTRAINT whatsapp_mensagens_entrega_check CHECK (status_entrega IS NULL OR status_entrega IN ('recebida', 'enviada', 'falha', 'nao_enviada')),
  CONSTRAINT whatsapp_mensagens_eventos_check CHECK (jsonb_typeof(eventos) = 'array')
);

CREATE INDEX whatsapp_mensagens_org_conversa_ordem_idx
  ON public.whatsapp_mensagens (organization_id, conversa_id, ordem);
CREATE INDEX whatsapp_mensagens_org_enviado_idx
  ON public.whatsapp_mensagens (organization_id, enviado_em);
CREATE INDEX whatsapp_mensagens_org_correlation_idx
  ON public.whatsapp_mensagens (organization_id, correlation_id);

-- RLS ------------------------------------------------------------------------
ALTER TABLE public.whatsapp_conversas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_conversas FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_conversas_tenant_isolation ON public.whatsapp_conversas
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.whatsapp_mensagens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_mensagens FORCE ROW LEVEL SECURITY;
CREATE POLICY whatsapp_mensagens_tenant_isolation ON public.whatsapp_mensagens
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_conversas, public.whatsapp_mensagens TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['whatsapp_conversas', 'whatsapp_mensagens'] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
