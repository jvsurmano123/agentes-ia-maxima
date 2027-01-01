-- @maxima/governance-db — 0016_acoes (SAA-257)
-- O que a ação combinada ganhou além do retrato do plano, que continua em `audit_logs`:
--   * `acoes_detalhe`: código estável da ação (`A17`), prova combinada e dono confirmado.
--   * `provas_acao`: a prova, ligada à mensagem original. Nada é apagado sozinho.
--   * `solicitacoes_acao`: pedido ao gestor (`P9`). No máximo um aberto por ação e tipo.
--   * `cobrancas_acao`: uma linha por ação, pessoa e dia. `envio_id` aponta para o envio do porteiro, sem FK.
--   * `interacoes_pendentes`: pergunta em aberto na conversa. No máximo uma por pessoa e tipo.
--   * `audit_logs_plano_acao_idx`: leitura do último retrato de cada plano, sem teto de eventos. `versao`
--     fica como jsonb: converter para número derrubaria a migration se houvesse payload antigo ruim.
-- Aditiva: não apaga nem reescreve dados. Sem DELETE para `maxima_app`; a exclusão da Organização apaga em
-- cascata. Executada uma única vez, em transação, por src/migrate.ts.
CREATE TABLE public.acoes_detalhe (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  plano_id             uuid NOT NULL,
  acao_id              text NOT NULL,
  codigo               integer NOT NULL,
  tipo_prova           text NOT NULL,
  dono_id              uuid,
  dono_confirmado_por  uuid,
  dono_confirmado_em   timestamptz,
  criado_em            timestamptz NOT NULL,
  CONSTRAINT acoes_detalhe_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT acoes_detalhe_codigo_check CHECK (codigo > 0),
  CONSTRAINT acoes_detalhe_tipo_prova_check CHECK (tipo_prova IN ('foto', 'documento', 'audio', 'numero', 'texto', 'livre', 'indefinido'))
);
CREATE UNIQUE INDEX acoes_detalhe_acao_key
  ON public.acoes_detalhe (organization_id, plano_id, acao_id);
CREATE UNIQUE INDEX acoes_detalhe_codigo_key
  ON public.acoes_detalhe (organization_id, codigo);

ALTER TABLE public.acoes_detalhe ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.acoes_detalhe FORCE ROW LEVEL SECURITY;
CREATE POLICY acoes_detalhe_tenant_isolation ON public.acoes_detalhe
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
GRANT SELECT, INSERT, UPDATE ON public.acoes_detalhe TO maxima_app;

CREATE TABLE public.provas_acao (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  plano_id             uuid NOT NULL,
  acao_id              text NOT NULL,
  usuario_id           uuid NOT NULL,
  tipo                 text NOT NULL,
  sessao               text NOT NULL,
  provider_message_id  text NOT NULL,
  mensagem_em          timestamptz NOT NULL,
  texto                text,
  sha256               text,
  arquivo_chave        text,
  arquivo_status       text NOT NULL,
  mime                 text,
  bytes                integer,
  duvidas              jsonb NOT NULL,
  situacao             text NOT NULL,
  guardar_ate          timestamptz NOT NULL,
  criado_em            timestamptz NOT NULL,
  CONSTRAINT provas_acao_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT provas_acao_tipo_check CHECK (tipo IN ('foto', 'documento', 'audio', 'numero', 'texto')),
  CONSTRAINT provas_acao_arquivo_check CHECK (arquivo_status IN ('sem_arquivo', 'pendente', 'guardado')),
  CONSTRAINT provas_acao_situacao_check CHECK (situacao IN ('em_analise', 'aceita', 'recusada'))
);
CREATE UNIQUE INDEX provas_acao_mensagem_key
  ON public.provas_acao (organization_id, sessao, provider_message_id, plano_id, acao_id);
CREATE INDEX provas_acao_acao_idx
  ON public.provas_acao (organization_id, plano_id, acao_id);
CREATE INDEX provas_acao_sha256_idx
  ON public.provas_acao (organization_id, sha256);

ALTER TABLE public.provas_acao ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provas_acao FORCE ROW LEVEL SECURITY;
CREATE POLICY provas_acao_tenant_isolation ON public.provas_acao
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
GRANT SELECT, INSERT, UPDATE ON public.provas_acao TO maxima_app;

CREATE TABLE public.solicitacoes_acao (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  plano_id         uuid NOT NULL,
  acao_id          text NOT NULL,
  codigo           integer NOT NULL,
  tipo             text NOT NULL,
  solicitante_id   uuid NOT NULL,
  gestor_id        uuid,
  valor            jsonb NOT NULL,
  prazo_base       date NOT NULL,
  status           text NOT NULL,
  suspende_ate     timestamptz,
  decidido_por     uuid,
  decidido_em      timestamptz,
  motivo           text,
  criado_em        timestamptz NOT NULL,
  CONSTRAINT solicitacoes_acao_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT solicitacoes_acao_codigo_check CHECK (codigo > 0),
  CONSTRAINT solicitacoes_acao_tipo_check CHECK (tipo IN ('prazo', 'passar', 'prova')),
  CONSTRAINT solicitacoes_acao_status_check CHECK (status IN ('aberto', 'aceito', 'recusado', 'caiu'))
);
CREATE UNIQUE INDEX solicitacoes_acao_codigo_key
  ON public.solicitacoes_acao (organization_id, codigo);
CREATE UNIQUE INDEX solicitacoes_acao_aberta_key
  ON public.solicitacoes_acao (organization_id, plano_id, acao_id, tipo) WHERE status = 'aberto';

ALTER TABLE public.solicitacoes_acao ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solicitacoes_acao FORCE ROW LEVEL SECURITY;
CREATE POLICY solicitacoes_acao_tenant_isolation ON public.solicitacoes_acao
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
GRANT SELECT, INSERT, UPDATE ON public.solicitacoes_acao TO maxima_app;

CREATE TABLE public.cobrancas_acao (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id      uuid NOT NULL,
  plano_id             uuid NOT NULL,
  acao_id              text NOT NULL,
  destinatario_id      uuid NOT NULL,
  escalada             boolean NOT NULL,
  dia_local            date NOT NULL,
  em                   timestamptz NOT NULL,
  envio_id             uuid,
  resultado            text NOT NULL,
  respondida_em        timestamptz,
  resposta_message_id  text,
  criado_em            timestamptz NOT NULL,
  CONSTRAINT cobrancas_acao_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT cobrancas_acao_resultado_check CHECK (resultado IN ('aguardando', 'aceita', 'incerta', 'falhou', 'bloqueada'))
);
CREATE UNIQUE INDEX cobrancas_acao_dia_key
  ON public.cobrancas_acao (organization_id, plano_id, acao_id, destinatario_id, dia_local) WHERE resultado IN ('aguardando', 'aceita', 'incerta');
CREATE INDEX cobrancas_acao_destinatario_idx
  ON public.cobrancas_acao (organization_id, destinatario_id, dia_local);
CREATE INDEX cobrancas_acao_envio_idx
  ON public.cobrancas_acao (organization_id, envio_id);

ALTER TABLE public.cobrancas_acao ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cobrancas_acao FORCE ROW LEVEL SECURITY;
CREATE POLICY cobrancas_acao_tenant_isolation ON public.cobrancas_acao
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
GRANT SELECT, INSERT, UPDATE ON public.cobrancas_acao TO maxima_app;

CREATE TABLE public.interacoes_pendentes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  usuario_id       uuid NOT NULL,
  sessao           text NOT NULL,
  tipo             text NOT NULL,
  contexto         jsonb NOT NULL,
  status           text NOT NULL,
  expira_em        timestamptz NOT NULL,
  mensagem_origem  text,
  fechada_em       timestamptz,
  criado_em        timestamptz NOT NULL,
  CONSTRAINT interacoes_pendentes_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT interacoes_pendentes_tipo_check CHECK (tipo IN ('escolher_acao', 'aguardar_prova', 'confirmar_prova', 'aviso')),
  CONSTRAINT interacoes_pendentes_status_check CHECK (status IN ('aberta', 'confirmada', 'descartada', 'expirada', 'substituida'))
);
CREATE UNIQUE INDEX interacoes_pendentes_aberta_key
  ON public.interacoes_pendentes (organization_id, usuario_id, tipo) WHERE status = 'aberta';

ALTER TABLE public.interacoes_pendentes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.interacoes_pendentes FORCE ROW LEVEL SECURITY;
CREATE POLICY interacoes_pendentes_tenant_isolation ON public.interacoes_pendentes
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
GRANT SELECT, INSERT, UPDATE ON public.interacoes_pendentes TO maxima_app;

CREATE INDEX audit_logs_plano_acao_idx
  ON public.audit_logs (organization_id, (payload->>'planoId'), (payload->'versao') DESC, criado_em DESC, id DESC)
  WHERE event_type = 'plano_acao.evento' AND jsonb_typeof(payload->'versao') = 'number';

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['acoes_detalhe', 'provas_acao', 'solicitacoes_acao', 'cobrancas_acao', 'interacoes_pendentes'] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
