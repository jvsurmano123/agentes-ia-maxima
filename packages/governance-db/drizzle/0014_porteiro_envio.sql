-- @maxima/governance-db — 0014_porteiro_envio (ADR-0020, SAA-257)
--   * `public.envios_porteiro`: uma linha por mensagem ativa. `efetivo` = pode sair; as outras são só medição.
--     `entrega` = o que o canal respondeu; `entregue_em`, `lida_em` e `falhou_em` = recibo do provedor.
--     `conteudo` (texto) só existe enquanto a mensagem espera para sair: o CHECK garante o apagamento.
--   * `public.preferencias_envio`: "parar", "pausar" e "só à tarde", na Organização da pessoa.
--   * `public.recibos_canal`: recibo que chegou antes de o código da mensagem ser gravado, na Organização dona
--     da sessão. Vale por 7 dias: depois disso não é mais lido.
-- Aditiva: não altera tabela, função nem dado existente. Executada uma única vez, em transação, por src/migrate.ts.
CREATE TABLE public.envios_porteiro (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL,
  chave_idempotencia      text NOT NULL,
  classe                  text NOT NULL,
  origem                  text NOT NULL,
  correlation_id          text NOT NULL,
  destino_tipo            text NOT NULL,
  destino_id              text NOT NULL,
  pessoa_id               uuid,
  pessoa_organization_id  uuid,
  mencionados             jsonb NOT NULL DEFAULT '[]'::jsonb,
  sensivel                boolean NOT NULL,
  nivel_minimo            integer NOT NULL,
  valor_reais             numeric(14, 2),
  referencia              jsonb,
  modo                    text NOT NULL,
  efetivo                 boolean NOT NULL,
  decisao                 text NOT NULL,
  motivo                  text,
  decidido_em             timestamptz NOT NULL,
  adiado_desde            timestamptz,
  adiado_ate              timestamptz,
  agrupada_em             uuid,
  repete                  boolean NOT NULL,
  entrega                 text,
  tentativas              integer NOT NULL DEFAULT 0,
  reserva_ate             timestamptz,
  proxima_tentativa_em    timestamptz,
  vale_ate                timestamptz NOT NULL,
  sessao                  text,
  provider_message_id     text,
  enviado_em              timestamptz,
  entregue_em             timestamptz,
  lida_em                 timestamptz,
  falhou_em               timestamptz,
  texto_hash              text,
  texto_tamanho           integer NOT NULL,
  conteudo                jsonb,
  criado_em               timestamptz NOT NULL,
  CONSTRAINT envios_porteiro_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  -- Só para a busca do recibo achar a linha por índice; o `id` no fim deixa o provedor repetir um código.
  CONSTRAINT envios_porteiro_mensagem_key UNIQUE (sessao, provider_message_id, id),
  CONSTRAINT envios_porteiro_classe_check CHECK (classe IN
    ('liberacao', 'liberacao_relogio', 'operador_manual', 'aviso_sistema', 'cobranca', 'follow_up', 'rotina')),
  CONSTRAINT envios_porteiro_destino_check CHECK (destino_tipo IN ('pessoa', 'grupo', 'conversa', 'teste')),
  CONSTRAINT envios_porteiro_modo_check CHECK (modo IN ('registrar', 'aplicar')),
  CONSTRAINT envios_porteiro_decisao_check CHECK (decisao IN ('enviar', 'adiar', 'bloquear')),
  CONSTRAINT envios_porteiro_motivo_check CHECK (decisao = 'enviar' OR motivo IS NOT NULL),
  CONSTRAINT envios_porteiro_adiado_check
    CHECK (decisao <> 'adiar' OR (adiado_desde IS NOT NULL AND adiado_ate IS NOT NULL)),
  CONSTRAINT envios_porteiro_pessoa_check CHECK ((pessoa_id IS NULL) = (pessoa_organization_id IS NULL)),
  CONSTRAINT envios_porteiro_entrega_check CHECK (
    (entrega IS NOT NULL) = (efetivo AND decisao = 'enviar' AND agrupada_em IS NULL)
    AND coalesce(entrega, 'pendente') IN ('pendente', 'enviando', 'aceita', 'falhou', 'incerta', 'cancelada')),
  -- `coalesce`: CHECK com resultado nulo passa.
  CONSTRAINT envios_porteiro_conteudo_check CHECK (
    conteudo IS NULL OR (
      efetivo AND classe NOT IN ('liberacao', 'liberacao_relogio') AND (
        decisao = 'adiar'
        OR (repete AND coalesce(entrega, '') IN ('pendente', 'enviando'))
        OR (repete AND coalesce(entrega, '') = 'falhou' AND proxima_tentativa_em IS NOT NULL))))
);
CREATE UNIQUE INDEX envios_porteiro_chave_key
  ON public.envios_porteiro (organization_id, chave_idempotencia) WHERE efetivo;
CREATE INDEX envios_porteiro_adiadas_idx
  ON public.envios_porteiro (organization_id, adiado_ate) WHERE efetivo AND decisao = 'adiar';
CREATE INDEX envios_porteiro_reserva_idx
  ON public.envios_porteiro (organization_id, reserva_ate) WHERE entrega IN ('pendente', 'enviando');
CREATE INDEX envios_porteiro_repetir_idx
  ON public.envios_porteiro (organization_id, proxima_tentativa_em) WHERE proxima_tentativa_em IS NOT NULL;
CREATE INDEX envios_porteiro_destino_idx
  ON public.envios_porteiro (organization_id, destino_id, decidido_em);
CREATE INDEX envios_porteiro_enviado_idx
  ON public.envios_porteiro (organization_id, enviado_em);
CREATE INDEX envios_porteiro_criado_idx
  ON public.envios_porteiro (organization_id, criado_em);

CREATE TABLE public.preferencias_envio (
  organization_id     uuid NOT NULL,
  usuario_id          uuid NOT NULL,
  parado_em           timestamptz,
  pausado_ate         timestamptz,
  so_tarde            boolean NOT NULL DEFAULT false,
  comando_em          timestamptz,
  ultima_mensagem_em  timestamptz,
  atualizado_em       timestamptz NOT NULL,
  CONSTRAINT preferencias_envio_pkey PRIMARY KEY (organization_id, usuario_id),
  CONSTRAINT preferencias_envio_usuario_fk
    FOREIGN KEY (organization_id, usuario_id) REFERENCES public.usuarios (organization_id, id) ON DELETE CASCADE
);

CREATE TABLE public.recibos_canal (
  organization_id      uuid NOT NULL,
  sessao               text NOT NULL,
  provider_message_id  text NOT NULL,
  estado               text NOT NULL,
  em                   timestamptz NOT NULL,
  recebido_em          timestamptz NOT NULL,
  CONSTRAINT recibos_canal_pkey PRIMARY KEY (organization_id, sessao, provider_message_id, estado),
  CONSTRAINT recibos_canal_org_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT recibos_canal_estado_check CHECK (estado IN ('entregue', 'lida', 'falhou'))
);

ALTER TABLE public.envios_porteiro ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.envios_porteiro FORCE ROW LEVEL SECURITY;
CREATE POLICY envios_porteiro_tenant_isolation ON public.envios_porteiro
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
-- O recibo chega pela sessão, que pode ser de outra Organização (Número da Máxima). Só leitura e só pela
-- chave exata: sem as duas configurações na transação, a comparação é nula e nada aparece.
CREATE POLICY envios_porteiro_identity_lookup ON public.envios_porteiro
  FOR SELECT
  TO maxima_app
  USING (
    sessao = (SELECT nullif(pg_catalog.current_setting('app.lookup_envio_sessao', true), ''))
    AND provider_message_id = (SELECT nullif(pg_catalog.current_setting('app.lookup_envio_mensagem', true), ''))
  );

ALTER TABLE public.preferencias_envio ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.preferencias_envio FORCE ROW LEVEL SECURITY;
CREATE POLICY preferencias_envio_tenant_isolation ON public.preferencias_envio
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.recibos_canal ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recibos_canal FORCE ROW LEVEL SECURITY;
CREATE POLICY recibos_canal_tenant_isolation ON public.recibos_canal
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

GRANT SELECT, INSERT, UPDATE ON public.envios_porteiro, public.preferencias_envio, public.recibos_canal TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY['envios_porteiro', 'preferencias_envio', 'recibos_canal'] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
