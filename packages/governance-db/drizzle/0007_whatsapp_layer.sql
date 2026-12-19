-- =============================================================================
-- @maxima/governance-db — 0007_whatsapp_layer
--
-- Evolução da camada de WhatsApp para operação multi-número em produção:
--   * `public.sessoes_waha`: persiste número pareado (`phone_number`), nome do
--     perfil (`push_name`), driver ativo (`evolution` | `waha`) e último erro
--     (`last_error`).
--   * `public.whatsapp_inbound_dedup`: tabela tenant-scoped (RLS FORCE) de
--     idempotência atômica para webhooks inbound em ambiente serverless (Vercel)
--     e retries do gateway.
--
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

ALTER TABLE public.sessoes_waha
  ADD COLUMN phone_number text,
  ADD COLUMN push_name    text,
  ADD COLUMN driver       text NOT NULL DEFAULT 'evolution',
  ADD COLUMN last_error   text,
  ADD CONSTRAINT sessoes_waha_driver_check CHECK (driver IN ('evolution', 'waha')),
  ADD CONSTRAINT sessoes_waha_last_error_len_check CHECK (last_error IS NULL OR char_length(last_error) <= 500);

CREATE TABLE public.whatsapp_inbound_dedup (
  organization_id uuid NOT NULL,
  session_name    text NOT NULL,
  message_id      text NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_inbound_dedup_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  PRIMARY KEY (organization_id, session_name, message_id)
);

CREATE INDEX whatsapp_inbound_dedup_org_received_at_idx
  ON public.whatsapp_inbound_dedup (organization_id, received_at);

-- RLS ------------------------------------------------------------------------
ALTER TABLE public.whatsapp_inbound_dedup ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_inbound_dedup FORCE ROW LEVEL SECURITY;

CREATE POLICY whatsapp_inbound_dedup_tenant_isolation ON public.whatsapp_inbound_dedup
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, DELETE ON public.whatsapp_inbound_dedup TO maxima_app;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.whatsapp_inbound_dedup FROM %I', r);
    END IF;
  END LOOP;
END
$$;
