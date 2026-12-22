/**
 * Tabelas do módulo `liberacao`. `../schema.ts` importa este arquivo antes de definir as próprias tabelas:
 * o que vier de lá só pode ser usado dentro de função (`references(() => ...)`), nunca no nível do módulo.
 */
import { sql } from "drizzle-orm";
import { type AnyPgColumn, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizacoes, telasVermelhas, usuarios } from "../schema.js";
import type { ConfiguracaoProposta } from "./tipos.js";

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references((): AnyPgColumn => organizacoes.id, { onDelete: "cascade" });

/** O que o Max espera ouvir de uma pessoa sobre um pedido: o `SIM` ou o motivo da negativa. */
export const liberacaoEsperas = pgTable(
  "liberacao_esperas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    pedidoId: uuid("pedido_id").notNull(),
    pessoaId: uuid("pessoa_id").notNull(),
    pessoaOrganizationId: uuid("pessoa_organization_id").notNull(),
    tipo: text("tipo", { enum: ["confirmar", "motivo"] }).notNull(),
    criadaEm: tstz("criada_em").notNull(),
    expiraEm: tstz("expira_em").notNull(),
    encerradaEm: tstz("encerrada_em"),
    motivo: text("motivo"),
  },
  (t) => [
    foreignKey({
      name: "liberacao_esperas_pedido_fk",
      columns: [t.organizationId, t.pedidoId],
      foreignColumns: [telasVermelhas.organizationId, telasVermelhas.id],
    }).onDelete("cascade"),
    uniqueIndex("liberacao_esperas_aberta_key")
      .on(t.organizationId, t.pedidoId, t.pessoaId, t.tipo)
      .where(sql`${t.encerradaEm} is null`),
    check("liberacao_esperas_tipo_check", sql`${t.tipo} in ('confirmar', 'motivo')`),
    check("liberacao_esperas_motivo_check", sql`${t.motivo} is null or char_length(${t.motivo}) <= 160`),
  ],
);

/** Uma linha por pedido liberado: quem não conseguiu inserir não executa. */
export const liberacaoExecucoes = pgTable(
  "liberacao_execucoes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    pedidoId: uuid("pedido_id").notNull(),
    situacao: text("situacao", { enum: ["executando", "concluido", "falhou", "incerto", "sem_acao"] }).notNull(),
    iniciadaEm: tstz("iniciada_em").notNull(),
    leaseAte: tstz("lease_ate").notNull(),
    finalizadaEm: tstz("finalizada_em"),
    resultado: text("resultado"),
  },
  (t) => [
    foreignKey({
      name: "liberacao_execucoes_pedido_fk",
      columns: [t.organizationId, t.pedidoId],
      foreignColumns: [telasVermelhas.organizationId, telasVermelhas.id],
    }).onDelete("cascade"),
    unique("liberacao_execucoes_pedido_key").on(t.organizationId, t.pedidoId),
    check(
      "liberacao_execucoes_situacao_check",
      sql`${t.situacao} in ('executando', 'concluido', 'falhou', 'incerto', 'sem_acao')`,
    ),
    check("liberacao_execucoes_fim_check", sql`(${t.situacao} = 'executando') = (${t.finalizadaEm} is null)`),
  ],
);

export const liberacaoAvisos = pgTable(
  "liberacao_avisos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    pedidoId: uuid("pedido_id").notNull(),
    pessoaId: uuid("pessoa_id").notNull(),
    tipo: text("tipo", {
      enum: ["aviso", "lembrete", "subida", "expiracao", "resultado", "decisao", "substituicao", "reenvio"],
    }).notNull(),
    /** 0, exceto no reenvio pedido pelo Admin: cada reenvio aceito ganha o número seguinte. */
    ordem: integer("ordem").notNull().default(0),
    reservadoEm: tstz("reservado_em").notNull(),
  },
  (t) => [
    foreignKey({
      name: "liberacao_avisos_pedido_fk",
      columns: [t.organizationId, t.pedidoId],
      foreignColumns: [telasVermelhas.organizationId, telasVermelhas.id],
    }).onDelete("cascade"),
    unique("liberacao_avisos_unico_key").on(t.organizationId, t.pedidoId, t.pessoaId, t.tipo, t.ordem),
    check(
      "liberacao_avisos_tipo_check",
      sql`${t.tipo} in ('aviso', 'lembrete', 'subida', 'expiracao', 'resultado', 'decisao', 'substituicao', 'reenvio')`,
    ),
  ],
);

/** Comandos recusados, por pessoa cadastrada. Sem o código digitado nem o telefone. */
export const liberacaoTentativas = pgTable(
  "liberacao_tentativas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    pessoaId: uuid("pessoa_id").notNull(),
    criadaEm: tstz("criada_em").notNull(),
    /** 1 na tentativa que gerou o alerta da janela. */
    alertou: integer("alertou").notNull().default(0),
  },
  (t) => [index("liberacao_tentativas_pessoa_idx").on(t.organizationId, t.pessoaId, t.criadaEm)],
);

/** Troca de número, Nível 4 e regras da liberação: dois operadores antes de valer. */
export const mudancasCadastro = pgTable(
  "mudancas_cadastro",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    tipo: text("tipo", { enum: ["telefone", "nivel4", "configuracao"] }).notNull(),
    situacao: text("situacao", {
      enum: ["aguardando_confirmacao", "aguardando_posse", "em_espera", "aplicada", "cancelada", "expirada"],
    }).notNull(),
    usuarioId: uuid("usuario_id"),
    telefoneNovo: text("telefone_novo"),
    papelId: uuid("papel_id"),
    carteiraDe: uuid("carteira_de"),
    configuracao: jsonb("configuracao").$type<ConfiguracaoProposta>(),
    justificativa: text("justificativa").notNull(),
    propostaPor: uuid("proposta_por").notNull(),
    confirmadaPor: uuid("confirmada_por"),
    criadaEm: tstz("criada_em").notNull(),
    confirmadaEm: tstz("confirmada_em"),
    codigoHash: text("codigo_hash"),
    codigoExpiraEm: tstz("codigo_expira_em"),
    posseEm: tstz("posse_em"),
    valeEm: tstz("vale_em"),
    encerradaEm: tstz("encerrada_em"),
  },
  (t) => [
    foreignKey({
      name: "mudancas_cadastro_usuario_fk",
      columns: [t.organizationId, t.usuarioId],
      foreignColumns: [usuarios.organizationId, usuarios.id],
    }).onDelete("cascade"),
    uniqueIndex("mudancas_cadastro_pessoa_aberta_key")
      .on(t.organizationId, t.usuarioId, t.tipo)
      .where(sql`${t.encerradaEm} is null and ${t.usuarioId} is not null`),
    uniqueIndex("mudancas_cadastro_org_aberta_key")
      .on(t.organizationId, t.tipo)
      .where(sql`${t.encerradaEm} is null and ${t.usuarioId} is null`),
    check("mudancas_cadastro_tipo_check", sql`${t.tipo} in ('telefone', 'nivel4', 'configuracao')`),
    check(
      "mudancas_cadastro_situacao_check",
      sql`${t.situacao} in ('aguardando_confirmacao', 'aguardando_posse', 'em_espera', 'aplicada', 'cancelada', 'expirada')`,
    ),
    check(
      "mudancas_cadastro_operadores_check",
      sql`${t.confirmadaPor} <> ${t.propostaPor} and (${t.confirmadaPor} is not null or ${t.situacao} in ('aguardando_confirmacao', 'cancelada'))`,
    ),
  ],
);

export const tabelasLiberacao = {
  liberacaoEsperas,
  liberacaoExecucoes,
  liberacaoAvisos,
  liberacaoTentativas,
  mudancasCadastro,
};
export const NOMES_LIBERACAO = [
  "liberacao_esperas",
  "liberacao_execucoes",
  "liberacao_avisos",
  "liberacao_tentativas",
  "mudancas_cadastro",
] as const;
