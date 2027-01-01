-- =============================================================================
-- @maxima/governance-db — 0015_liberacao (ADR-0019, SAA-257)
--
-- Pedido de Liberação:
--   * `public.telas_vermelhas` guarda o pedido: código, impressão do conteúdo, valor em centavos,
--     responsáveis e prazos. Tudo anulável: a trava antiga continua sendo gravada e lida como antes.
--   * O status ganha `substituida`. O conteúdo do pedido não muda nem com ele aberto: mudou, nasce outro.
--   * Aprovação de pedido (linha com `payload_hash`) precisa dizer o caminho (`via`): a decisão antiga,
--     sem prazo nem impressão do conteúdo, continua valendo só para a trava antiga.
--   * Esperas (`SIM` e motivo), execução única, avisos, tentativas e mudanças de cadastro.
--   * `public.usuarios`: número que provou posse e desde quando ele decide.
--
-- Aditiva: não apaga nem reescreve dados. Tenant-scoped com RLS FORCE; sem DELETE para o runtime.
-- Executada uma única vez, em transação, por src/migrate.ts.
-- =============================================================================

-- 1. Usuários -----------------------------------------------------------------
ALTER TABLE public.usuarios
  ADD COLUMN telefone_verificado    text,
  ADD COLUMN telefone_verificado_em timestamptz,
  ADD COLUMN elegivel_em            timestamptz;

-- 2. O pedido -------------------------------------------------------------------
ALTER TABLE public.telas_vermelhas
  ADD COLUMN codigo                      text,
  ADD COLUMN payload_hash                text,
  ADD COLUMN ferramenta                  text,
  ADD COLUMN referencia                  text,
  ADD COLUMN valor_centavos              bigint,
  ADD COLUMN valor_situacao              text,
  ADD COLUMN solicitante_usuario_id      uuid,
  ADD COLUMN solicitante_organization_id uuid,
  ADD COLUMN origem                      text,
  ADD COLUMN auditor_divergiu            boolean,
  ADD COLUMN fase                        text,
  ADD COLUMN pedido_anterior_id          uuid,
  ADD COLUMN substituida_por             uuid,
  ADD COLUMN responsaveis                jsonb,
  ADD COLUMN apresentacao                jsonb,
  ADD COLUMN lembrete_em                 timestamptz,
  ADD COLUMN subida_em                   timestamptz,
  ADD COLUMN expira_em                   timestamptz,
  ADD COLUMN motivo_encerramento         text;

ALTER TABLE public.telas_vermelhas DROP CONSTRAINT telas_vermelhas_status_check;
ALTER TABLE public.telas_vermelhas
  ADD CONSTRAINT telas_vermelhas_status_check
    CHECK (status IN ('aberta', 'aprovada', 'rejeitada', 'expirada', 'substituida')),
  ADD CONSTRAINT telas_vermelhas_org_id_key UNIQUE (organization_id, id),
  ADD CONSTRAINT telas_vermelhas_valor_centavos_check CHECK (valor_centavos IS NULL OR valor_centavos >= 0),
  ADD CONSTRAINT telas_vermelhas_valor_situacao_check CHECK (valor_situacao IN ('legivel', 'ilegivel', 'nao_se_aplica')),
  ADD CONSTRAINT telas_vermelhas_origem_check CHECK (origem IN ('privado', 'grupo', 'rotina')),
  ADD CONSTRAINT telas_vermelhas_fase_check CHECK (fase IN ('auditor', 'cliente')),
  ADD CONSTRAINT telas_vermelhas_pedido_completo_check CHECK (
    (codigo IS NULL) = (payload_hash IS NULL)
    AND (codigo IS NULL OR (
      codigo ~ '^[2-9A-HJKMNP-Z]{4}$'
      AND valor_situacao IS NOT NULL
      AND (valor_situacao = 'legivel') = (valor_centavos IS NOT NULL)
      AND fase IS NOT NULL
      AND responsaveis IS NOT NULL
      AND lembrete_em IS NOT NULL
      AND subida_em IS NOT NULL
      AND expira_em IS NOT NULL
    ))
  ),
  -- Um código aberto não se repete em nenhuma Organização. A restrição enxerga todas as linhas mesmo
  -- sob RLS; a colisão só faz sortear outro código, sem revelar de quem é o existente.
  ADD CONSTRAINT telas_vermelhas_codigo_aberto_excl
    EXCLUDE USING btree (codigo WITH =) WHERE (status = 'aberta');

CREATE INDEX telas_vermelhas_org_codigo_idx ON public.telas_vermelhas (organization_id, codigo);

-- Decisão é definitiva em todos os estados finais, e o conteúdo do pedido é imutável desde que nasce.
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
  IF (OLD.payload_hash IS NOT NULL OR NEW.payload_hash IS NOT NULL) AND (
    ROW(OLD.codigo, OLD.payload_hash, OLD.payload_executor, OLD.ferramenta, OLD.referencia,
        OLD.valor_centavos, OLD.valor_situacao, OLD.required_approvers, OLD.min_nivel_aprovador,
        OLD.motivo, OLD.acao_irreversivel, OLD.solicitante_usuario_id, OLD.solicitante_organization_id,
        OLD.auditor_divergiu, OLD.fase, OLD.pedido_anterior_id, OLD.responsaveis, OLD.apresentacao,
        OLD.lembrete_em, OLD.subida_em, OLD.expira_em, OLD.resumo, OLD.parecer_auditor, OLD.origem,
        OLD.workflow_run_id, OLD.agent_id)
    IS DISTINCT FROM
    ROW(NEW.codigo, NEW.payload_hash, NEW.payload_executor, NEW.ferramenta, NEW.referencia,
        NEW.valor_centavos, NEW.valor_situacao, NEW.required_approvers, NEW.min_nivel_aprovador,
        NEW.motivo, NEW.acao_irreversivel, NEW.solicitante_usuario_id, NEW.solicitante_organization_id,
        NEW.auditor_divergiu, NEW.fase, NEW.pedido_anterior_id, NEW.responsaveis, NEW.apresentacao,
        NEW.lembrete_em, NEW.subida_em, NEW.expira_em, NEW.resumo, NEW.parecer_auditor, NEW.origem,
        NEW.workflow_run_id, NEW.agent_id)
  ) THEN
    RAISE EXCEPTION 'conteúdo do pedido % é imutável; mudou, nasce outro', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.payload_hash IS NOT NULL AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.aprovacoes) AS a (item)
    WHERE pg_catalog.jsonb_typeof(a.item -> 'via') IS DISTINCT FROM 'string'
  ) THEN
    RAISE EXCEPTION 'pedido % só é decidido pelo fluxo de liberação', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

-- 3. Tabelas do fluxo -------------------------------------------------------------
CREATE TABLE public.liberacao_esperas (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL,
  pedido_id               uuid NOT NULL,
  pessoa_id               uuid NOT NULL,
  pessoa_organization_id  uuid NOT NULL,
  tipo                    text NOT NULL,
  criada_em               timestamptz NOT NULL,
  expira_em               timestamptz NOT NULL,
  encerrada_em            timestamptz,
  motivo                  text,
  CONSTRAINT liberacao_esperas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT liberacao_esperas_pedido_fk
    FOREIGN KEY (organization_id, pedido_id) REFERENCES public.telas_vermelhas (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT liberacao_esperas_tipo_check CHECK (tipo IN ('confirmar', 'motivo')),
  CONSTRAINT liberacao_esperas_motivo_check CHECK (motivo IS NULL OR char_length(motivo) <= 160)
);
CREATE UNIQUE INDEX liberacao_esperas_aberta_key
  ON public.liberacao_esperas (organization_id, pedido_id, pessoa_id, tipo) WHERE encerrada_em IS NULL;

CREATE TABLE public.liberacao_execucoes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  pedido_id        uuid NOT NULL,
  situacao         text NOT NULL,
  iniciada_em      timestamptz NOT NULL,
  lease_ate        timestamptz NOT NULL,
  finalizada_em    timestamptz,
  resultado        text,
  CONSTRAINT liberacao_execucoes_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT liberacao_execucoes_pedido_fk
    FOREIGN KEY (organization_id, pedido_id) REFERENCES public.telas_vermelhas (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT liberacao_execucoes_pedido_key UNIQUE (organization_id, pedido_id),
  CONSTRAINT liberacao_execucoes_situacao_check
    CHECK (situacao IN ('executando', 'concluido', 'falhou', 'incerto', 'sem_acao')),
  CONSTRAINT liberacao_execucoes_fim_check CHECK ((situacao = 'executando') = (finalizada_em IS NULL))
);

CREATE TABLE public.liberacao_avisos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  pedido_id        uuid NOT NULL,
  pessoa_id        uuid NOT NULL,
  tipo             text NOT NULL,
  ordem            integer NOT NULL DEFAULT 0,
  reservado_em     timestamptz NOT NULL,
  CONSTRAINT liberacao_avisos_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT liberacao_avisos_pedido_fk
    FOREIGN KEY (organization_id, pedido_id) REFERENCES public.telas_vermelhas (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT liberacao_avisos_unico_key UNIQUE (organization_id, pedido_id, pessoa_id, tipo, ordem),
  CONSTRAINT liberacao_avisos_tipo_check
    CHECK (tipo IN ('aviso', 'lembrete', 'subida', 'expiracao', 'resultado', 'decisao', 'substituicao', 'reenvio'))
);

CREATE TABLE public.liberacao_tentativas (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL,
  pessoa_id        uuid NOT NULL,
  criada_em        timestamptz NOT NULL,
  alertou          integer NOT NULL DEFAULT 0,
  CONSTRAINT liberacao_tentativas_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE
);
CREATE INDEX liberacao_tentativas_pessoa_idx
  ON public.liberacao_tentativas (organization_id, pessoa_id, criada_em);

CREATE TABLE public.mudancas_cadastro (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL,
  tipo              text NOT NULL,
  situacao          text NOT NULL,
  usuario_id        uuid,
  telefone_novo     text,
  papel_id          uuid,
  carteira_de       uuid,
  configuracao      jsonb,
  justificativa     text NOT NULL,
  proposta_por      uuid NOT NULL,
  confirmada_por    uuid,
  criada_em         timestamptz NOT NULL,
  confirmada_em     timestamptz,
  codigo_hash       text,
  codigo_expira_em  timestamptz,
  posse_em          timestamptz,
  vale_em           timestamptz,
  encerrada_em      timestamptz,
  CONSTRAINT mudancas_cadastro_organization_id_organizacoes_id_fk
    FOREIGN KEY (organization_id) REFERENCES public.organizacoes (id) ON DELETE CASCADE,
  CONSTRAINT mudancas_cadastro_usuario_fk
    FOREIGN KEY (organization_id, usuario_id) REFERENCES public.usuarios (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT mudancas_cadastro_tipo_check CHECK (tipo IN ('telefone', 'nivel4', 'configuracao')),
  CONSTRAINT mudancas_cadastro_situacao_check CHECK (situacao IN (
    'aguardando_confirmacao', 'aguardando_posse', 'em_espera', 'aplicada', 'cancelada', 'expirada')),
  -- Quem propõe nunca confirma, e nada anda sem o segundo operador.
  CONSTRAINT mudancas_cadastro_operadores_check CHECK (
    confirmada_por <> proposta_por
    AND (confirmada_por IS NOT NULL OR situacao IN ('aguardando_confirmacao', 'cancelada'))
  )
);
CREATE UNIQUE INDEX mudancas_cadastro_pessoa_aberta_key
  ON public.mudancas_cadastro (organization_id, usuario_id, tipo)
  WHERE encerrada_em IS NULL AND usuario_id IS NOT NULL;
CREATE UNIQUE INDEX mudancas_cadastro_org_aberta_key
  ON public.mudancas_cadastro (organization_id, tipo)
  WHERE encerrada_em IS NULL AND usuario_id IS NULL;

-- 4. Isolamento -------------------------------------------------------------------
ALTER TABLE public.liberacao_esperas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.liberacao_esperas FORCE ROW LEVEL SECURITY;
CREATE POLICY liberacao_esperas_tenant_isolation ON public.liberacao_esperas
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
-- Quem é da Máxima responde pedidos de várias fazendas: a Organização da pessoa enxerga (só leitura)
-- as esperas da própria pessoa, para achar de qual pedido é o `SIM`.
CREATE POLICY liberacao_esperas_da_pessoa ON public.liberacao_esperas
  FOR SELECT
  TO maxima_app
  USING (pessoa_organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.liberacao_execucoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.liberacao_execucoes FORCE ROW LEVEL SECURITY;
CREATE POLICY liberacao_execucoes_tenant_isolation ON public.liberacao_execucoes
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.liberacao_avisos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.liberacao_avisos FORCE ROW LEVEL SECURITY;
CREATE POLICY liberacao_avisos_tenant_isolation ON public.liberacao_avisos
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.liberacao_tentativas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.liberacao_tentativas FORCE ROW LEVEL SECURITY;
CREATE POLICY liberacao_tentativas_tenant_isolation ON public.liberacao_tentativas
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));

ALTER TABLE public.mudancas_cadastro ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mudancas_cadastro FORCE ROW LEVEL SECURITY;
CREATE POLICY mudancas_cadastro_tenant_isolation ON public.mudancas_cadastro
  FOR ALL
  TO maxima_app
  USING (organization_id = (SELECT app.current_organization_id()))
  WITH CHECK (organization_id = (SELECT app.current_organization_id()));
-- A prova de posse chega de um número que ainda não está no cadastro (mesmo padrão de usuarios_identity_lookup).
CREATE POLICY mudancas_cadastro_posse_lookup ON public.mudancas_cadastro
  FOR SELECT
  TO maxima_app
  USING (telefone_novo = (SELECT app.lookup_key('app.lookup_telefone_whatsapp')));

GRANT SELECT, INSERT, UPDATE ON
  public.liberacao_esperas,
  public.liberacao_execucoes,
  public.liberacao_avisos,
  public.liberacao_tentativas,
  public.mudancas_cadastro
TO maxima_app;

DO $$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
      FOREACH t IN ARRAY ARRAY[
        'liberacao_esperas', 'liberacao_execucoes', 'liberacao_avisos', 'liberacao_tentativas', 'mudancas_cadastro'
      ] LOOP
        EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);
      END LOOP;
    END IF;
  END LOOP;
END
$$;
