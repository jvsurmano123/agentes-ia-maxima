-- @maxima/governance-db — 0012_rotinas_modo_envio (ADR-0024 §2, SAA-212)
-- `modo_envio` da rotina: `bloqueada` (padrão), `simulacao` ou `real`. Toda rotina já existente fica
-- `bloqueada` pelo DEFAULT; só Nível 4 libera depois. `modo_alterado_em/_por`: quem mudou e quando.
-- Aditiva: não apaga nem reescreve dados. Executada uma única vez, em transação, por src/migrate.ts.
ALTER TABLE public.agendamentos_org
  ADD COLUMN modo_envio        text NOT NULL DEFAULT 'bloqueada',
  ADD COLUMN modo_alterado_em  timestamptz,
  ADD COLUMN modo_alterado_por text;
ALTER TABLE public.agendamentos_org ADD CONSTRAINT agendamentos_org_modo_envio_check
  CHECK (modo_envio IN ('bloqueada', 'simulacao', 'real'));
