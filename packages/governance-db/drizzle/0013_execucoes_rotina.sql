-- @maxima/governance-db — 0013_execucoes_rotina (ADR-0024 §1 e §3, SAA-264)
-- Registro das execuções de rotina e do que foi revisado na liberação:
--   * `public.execucoes_rotina`: uma linha por execução. No máximo uma `reservada` por rotina e uma
--     automática por ocorrência (`prevista_em`). `versao` = o que valia na reserva; o clique para se mudar. Reserva vencida vira `interrompida` e não repete.
--   * `agendamentos_org.versao_liberada` / `area_liberada`: impressão do conteúdo e do destino revisados.
--   * `agendamentos_org.religada_em`: ocorrências anteriores a religar não contam.
--   * `agendamentos_org.ocorrencias_ate`: última ocorrência já tratada (enviada, perdida ou pulada).
-- Aditiva: não apaga nem reescreve dados. Rotina liberada antes desta migration fica sem versão e
-- volta a `bloqueada` no primeiro disparo. Executada uma única vez, em transação, por src/migrate.ts.
ALTER TABLE public.agendamentos_org
  ADD COLUMN versao_liberada text,
  ADD COLUMN area_liberada   text,
  ADD COLUMN religada_em     timestamptz,
  ADD COLUMN ocorrencias_ate timestamptz;

CREATE TABLE public.execucoes_rotina (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  agendamento_id   uuid NOT NULL,
  origem           text NOT NULL,
  modo             text NOT NULL,
  prevista_em      timestamptz,
  status           text NOT NULL DEFAULT 'reservada',
  envios           integer NOT NULL DEFAULT 0,
  correlation_id   text NOT NULL,
  versao           text NOT NULL,
  reservada_em     timestamptz NOT NULL,
  expira_em        timestamptz NOT NULL,
  finalizada_em    timestamptz,
  CONSTRAINT execucoes_rotina_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT execucoes_rotina_agendamento_fk
    FOREIGN KEY (agendamento_id) REFERENCES public.agendamentos_org (id) ON DELETE CASCADE,
  CONSTRAINT execucoes_rotina_origem_check CHECK (origem IN ('automatica', 'manual')),
  CONSTRAINT execucoes_rotina_modo_check CHECK (modo IN ('simulacao', 'real')),
  CONSTRAINT execucoes_rotina_envios_check CHECK (envios >= 0),
  CONSTRAINT execucoes_rotina_status_check
    CHECK (status IN ('reservada', 'concluida', 'simulada', 'falhou', 'interrompida'))
);
CREATE UNIQUE INDEX execucoes_rotina_em_curso_key
  ON public.execucoes_rotina (organization_id, agendamento_id) WHERE status = 'reservada';
CREATE UNIQUE INDEX execucoes_rotina_ocorrencia_key
  ON public.execucoes_rotina (organization_id, agendamento_id, prevista_em) WHERE origem = 'automatica';
CREATE INDEX execucoes_rotina_org_reservada_idx
  ON public.execucoes_rotina (organization_id, agendamento_id, reservada_em);

ALTER TABLE public.execucoes_rotina ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execucoes_rotina FORCE ROW LEVEL SECURITY;
CREATE POLICY execucoes_rotina_tenant_isolation ON public.execucoes_rotina
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.execucoes_rotina TO maxima_app;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      EXECUTE pg_catalog.format('REVOKE ALL ON public.execucoes_rotina FROM %I', r);
    END IF;
  END LOOP;
END
$$;
