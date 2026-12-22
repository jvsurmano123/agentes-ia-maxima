/**
 * Tabelas do módulo `acoes` (migration 0016). `../schema.ts` importa este arquivo antes de definir as próprias
 * tabelas: o que vier de lá só pode ser usado dentro de função, nunca no nível do módulo.
 * Ids de usuário não têm FK: quem age pode ser da Máxima, e excluir usuário não pode apagar prova.
 */
import {
  RESULTADOS_COBRANCA,
  STATUS_PEDIDO_ACAO,
  TIPOS_INTERACAO,
  TIPOS_PEDIDO_ACAO,
  TIPOS_PROVA,
  TIPOS_PROVA_COMBINADA,
  type InteracaoPendente,
  type PedidoAcao,
  type ProvaAcao,
} from "@maxima/shared-types";
import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizacoes } from "../schema.js";

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const comuns = () => ({
  id: uuid("id").primaryKey().defaultRandom(),
  organizationId: uuid("organization_id").notNull(),
  criadoEm: tstz("criado_em").notNull(),
});
const daAcao = () => ({ planoId: uuid("plano_id").notNull(), acaoId: text("acao_id").notNull() });

export const acoesDetalhe = pgTable(
  "acoes_detalhe",
  {
    ...comuns(),
    ...daAcao(),
    codigo: integer("codigo").notNull(),
    tipoProva: text("tipo_prova", { enum: TIPOS_PROVA_COMBINADA }).notNull(),
    donoId: uuid("dono_id"),
    donoConfirmadoPor: uuid("dono_confirmado_por"),
    donoConfirmadoEm: tstz("dono_confirmado_em"),
  },
  (t) => [
    foreignKey({ name: "acoes_detalhe_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    uniqueIndex("acoes_detalhe_acao_key").on(t.organizationId, t.planoId, t.acaoId),
    uniqueIndex("acoes_detalhe_codigo_key").on(t.organizationId, t.codigo),
    check("acoes_detalhe_codigo_check", sql`${t.codigo} > 0`),
    check("acoes_detalhe_tipo_prova_check", sql`${t.tipoProva} in ('foto', 'documento', 'audio', 'numero', 'texto', 'livre', 'indefinido')`),
  ],
);

export const provasAcao = pgTable(
  "provas_acao",
  {
    ...comuns(),
    ...daAcao(),
    usuarioId: uuid("usuario_id").notNull(),
    tipo: text("tipo", { enum: TIPOS_PROVA }).notNull(),
    sessao: text("sessao").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    mensagemEm: tstz("mensagem_em").notNull(),
    texto: text("texto"),
    sha256: text("sha256"),
    arquivoChave: text("arquivo_chave"),
    arquivoStatus: text("arquivo_status", { enum: ["sem_arquivo", "pendente", "guardado"] }).notNull(),
    mime: text("mime"),
    bytes: integer("bytes"),
    duvidas: jsonb("duvidas").$type<ProvaAcao["duvidas"]>().notNull(),
    situacao: text("situacao", { enum: ["em_analise", "aceita", "recusada"] }).notNull(),
    guardarAte: tstz("guardar_ate").notNull(),
  },
  (t) => [
    foreignKey({ name: "provas_acao_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    uniqueIndex("provas_acao_mensagem_key").on(t.organizationId, t.sessao, t.providerMessageId, t.planoId, t.acaoId),
    index("provas_acao_acao_idx").on(t.organizationId, t.planoId, t.acaoId),
    index("provas_acao_sha256_idx").on(t.organizationId, t.sha256),
    check("provas_acao_tipo_check", sql`${t.tipo} in ('foto', 'documento', 'audio', 'numero', 'texto')`),
    check("provas_acao_arquivo_check", sql`${t.arquivoStatus} in ('sem_arquivo', 'pendente', 'guardado')`),
    check("provas_acao_situacao_check", sql`${t.situacao} in ('em_analise', 'aceita', 'recusada')`),
  ],
);

/** Pedidos ao gestor (`P9`). O nome evita "pedido", reservado a dados de negócio neste banco (ADR-0002). */
export const solicitacoesAcao = pgTable(
  "solicitacoes_acao",
  {
    ...comuns(),
    ...daAcao(),
    codigo: integer("codigo").notNull(),
    tipo: text("tipo", { enum: TIPOS_PEDIDO_ACAO }).notNull(),
    solicitanteId: uuid("solicitante_id").notNull(),
    gestorId: uuid("gestor_id"),
    valor: jsonb("valor").$type<PedidoAcao["valor"]>().notNull(),
    prazoBase: date("prazo_base", { mode: "string" }).notNull(),
    status: text("status", { enum: STATUS_PEDIDO_ACAO }).notNull(),
    suspendeAte: tstz("suspende_ate"),
    decididoPor: uuid("decidido_por"),
    decididoEm: tstz("decidido_em"),
    motivo: text("motivo"),
  },
  (t) => [
    foreignKey({ name: "solicitacoes_acao_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    uniqueIndex("solicitacoes_acao_codigo_key").on(t.organizationId, t.codigo),
    uniqueIndex("solicitacoes_acao_aberta_key").on(t.organizationId, t.planoId, t.acaoId, t.tipo).where(sql`${t.status} = 'aberto'`),
    check("solicitacoes_acao_codigo_check", sql`${t.codigo} > 0`),
    check("solicitacoes_acao_tipo_check", sql`${t.tipo} in ('prazo', 'passar', 'prova')`),
    check("solicitacoes_acao_status_check", sql`${t.status} in ('aberto', 'aceito', 'recusado', 'caiu')`),
  ],
);

export const cobrancasAcao = pgTable(
  "cobrancas_acao",
  {
    ...comuns(),
    ...daAcao(),
    destinatarioId: uuid("destinatario_id").notNull(),
    escalada: boolean("escalada").notNull(),
    diaLocal: date("dia_local", { mode: "string" }).notNull(),
    em: tstz("em").notNull(),
    /** Id do envio do porteiro; sem FK, porque a tabela é de outro módulo. */
    envioId: uuid("envio_id"),
    resultado: text("resultado", { enum: RESULTADOS_COBRANCA }).notNull(),
    respondidaEm: tstz("respondida_em"),
    respostaMessageId: text("resposta_message_id"),
  },
  (t) => [
    foreignKey({ name: "cobrancas_acao_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    uniqueIndex("cobrancas_acao_dia_key")
      .on(t.organizationId, t.planoId, t.acaoId, t.destinatarioId, t.diaLocal)
      .where(sql`${t.resultado} in ('aguardando', 'aceita', 'incerta')`),
    index("cobrancas_acao_destinatario_idx").on(t.organizationId, t.destinatarioId, t.diaLocal),
    index("cobrancas_acao_envio_idx").on(t.organizationId, t.envioId),
    check("cobrancas_acao_resultado_check", sql`${t.resultado} in ('aguardando', 'aceita', 'incerta', 'falhou', 'bloqueada')`),
  ],
);

export const interacoesPendentes = pgTable(
  "interacoes_pendentes",
  {
    ...comuns(),
    usuarioId: uuid("usuario_id").notNull(),
    sessao: text("sessao").notNull(),
    tipo: text("tipo", { enum: TIPOS_INTERACAO }).notNull(),
    contexto: jsonb("contexto").$type<InteracaoPendente["contexto"]>().notNull(),
    status: text("status", { enum: ["aberta", "confirmada", "descartada", "expirada", "substituida"] }).notNull(),
    expiraEm: tstz("expira_em").notNull(),
    mensagemOrigem: text("mensagem_origem"),
    fechadaEm: tstz("fechada_em"),
  },
  (t) => [
    foreignKey({ name: "interacoes_pendentes_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    uniqueIndex("interacoes_pendentes_aberta_key").on(t.organizationId, t.usuarioId, t.tipo).where(sql`${t.status} = 'aberta'`),
    check("interacoes_pendentes_tipo_check", sql`${t.tipo} in ('escolher_acao', 'aguardar_prova', 'confirmar_prova', 'aviso')`),
    check("interacoes_pendentes_status_check", sql`${t.status} in ('aberta', 'confirmada', 'descartada', 'expirada', 'substituida')`),
  ],
);

export const tabelasAcoes = { acoesDetalhe, provasAcao, solicitacoesAcao, cobrancasAcao, interacoesPendentes };
export const NOMES_ACOES = ["acoes_detalhe", "provas_acao", "solicitacoes_acao", "cobrancas_acao", "interacoes_pendentes"] as const;
