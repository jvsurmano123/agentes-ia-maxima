/**
 * Tabelas do módulo `envios` (migration 0014, ADR-0020). `../schema.ts` importa este arquivo antes de
 * definir as próprias tabelas: o que vier de lá só pode ser usado dentro de função, nunca no nível do módulo.
 */
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { organizacoes, usuarios } from "../schema.js";
import { CLASSES_ENVIO, DECISOES_ENVIO, ENTREGAS_ENVIO, ESTADOS_RECIBO, MODOS_ENVIO, TIPOS_DESTINO_ENVIO, type ConteudoDoEnvio, type PessoaRef } from "./tipos.js";

const tstz = (nome: string) => timestamp(nome, { withTimezone: true, mode: "date" });

export const enviosPorteiro = pgTable(
  "envios_porteiro",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    chaveIdempotencia: text("chave_idempotencia").notNull(),
    classe: text("classe", { enum: CLASSES_ENVIO }).notNull(),
    origem: text("origem").notNull(),
    correlationId: text("correlation_id").notNull(),
    destinoTipo: text("destino_tipo", { enum: TIPOS_DESTINO_ENVIO }).notNull(),
    destinoId: text("destino_id").notNull(),
    pessoaId: uuid("pessoa_id"),
    pessoaOrganizationId: uuid("pessoa_organization_id"),
    mencionados: jsonb("mencionados").$type<PessoaRef[]>().notNull().default(sql`'[]'::jsonb`),
    sensivel: boolean("sensivel").notNull(),
    nivelMinimo: integer("nivel_minimo").notNull(),
    valorReais: numeric("valor_reais", { precision: 14, scale: 2, mode: "number" }),
    referencia: jsonb("referencia").$type<Record<string, unknown>>(),
    modo: text("modo", { enum: MODOS_ENVIO }).notNull(),
    efetivo: boolean("efetivo").notNull(),
    decisao: text("decisao", { enum: DECISOES_ENVIO }).notNull(),
    motivo: text("motivo"),
    decididoEm: tstz("decidido_em").notNull(),
    adiadoDesde: tstz("adiado_desde"),
    adiadoAte: tstz("adiado_ate"),
    agrupadaEm: uuid("agrupada_em"),
    repete: boolean("repete").notNull(),
    entrega: text("entrega", { enum: ENTREGAS_ENVIO }),
    tentativas: integer("tentativas").notNull().default(0),
    reservaAte: tstz("reserva_ate"),
    proximaTentativaEm: tstz("proxima_tentativa_em"),
    valeAte: tstz("vale_ate").notNull(),
    sessao: text("sessao"),
    providerMessageId: text("provider_message_id"),
    enviadoEm: tstz("enviado_em"),
    entregueEm: tstz("entregue_em"),
    lidaEm: tstz("lida_em"),
    falhouEm: tstz("falhou_em"),
    textoHash: text("texto_hash"),
    textoTamanho: integer("texto_tamanho").notNull(),
    conteudo: jsonb("conteudo").$type<ConteudoDoEnvio>(),
    criadoEm: tstz("criado_em").notNull(),
  },
  (t) => [
    foreignKey({ name: "envios_porteiro_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    // Só para a busca do recibo achar a linha por índice; o `id` no fim deixa o provedor repetir um código sem derrubar a gravação.
    unique("envios_porteiro_mensagem_key").on(t.sessao, t.providerMessageId, t.id),
    uniqueIndex("envios_porteiro_chave_key").on(t.organizationId, t.chaveIdempotencia).where(sql`${t.efetivo}`),
    index("envios_porteiro_adiadas_idx").on(t.organizationId, t.adiadoAte).where(sql`${t.efetivo} and ${t.decisao} = 'adiar'`),
    index("envios_porteiro_reserva_idx").on(t.organizationId, t.reservaAte).where(sql`${t.entrega} in ('pendente', 'enviando')`),
    index("envios_porteiro_repetir_idx").on(t.organizationId, t.proximaTentativaEm).where(sql`${t.proximaTentativaEm} is not null`),
    index("envios_porteiro_destino_idx").on(t.organizationId, t.destinoId, t.decididoEm),
    index("envios_porteiro_enviado_idx").on(t.organizationId, t.enviadoEm),
    index("envios_porteiro_criado_idx").on(t.organizationId, t.criadoEm),
    check("envios_porteiro_classe_check", sql`${t.classe} in ('liberacao', 'liberacao_relogio', 'operador_manual', 'aviso_sistema', 'cobranca', 'follow_up', 'rotina')`),
    check("envios_porteiro_destino_check", sql`${t.destinoTipo} in ('pessoa', 'grupo', 'conversa', 'teste')`),
    check("envios_porteiro_modo_check", sql`${t.modo} in ('registrar', 'aplicar')`),
    check("envios_porteiro_decisao_check", sql`${t.decisao} in ('enviar', 'adiar', 'bloquear')`),
    check("envios_porteiro_motivo_check", sql`${t.decisao} = 'enviar' or ${t.motivo} is not null`),
    check("envios_porteiro_adiado_check", sql`${t.decisao} <> 'adiar' or (${t.adiadoDesde} is not null and ${t.adiadoAte} is not null)`),
    check("envios_porteiro_pessoa_check", sql`(${t.pessoaId} is null) = (${t.pessoaOrganizationId} is null)`),
    check(
      "envios_porteiro_entrega_check",
      sql`(${t.entrega} is not null) = (${t.efetivo} and ${t.decisao} = 'enviar' and ${t.agrupadaEm} is null)
        and coalesce(${t.entrega}, 'pendente') in ('pendente', 'enviando', 'aceita', 'falhou', 'incerta', 'cancelada')`,
    ),
    check(
      "envios_porteiro_conteudo_check",
      sql`${t.conteudo} is null or (
        ${t.efetivo} and ${t.classe} not in ('liberacao', 'liberacao_relogio') and (
          ${t.decisao} = 'adiar'
          or (${t.repete} and coalesce(${t.entrega}, '') in ('pendente', 'enviando'))
          or (${t.repete} and coalesce(${t.entrega}, '') = 'falhou' and ${t.proximaTentativaEm} is not null)))`,
    ),
  ],
);

export const preferenciasEnvio = pgTable(
  "preferencias_envio",
  {
    organizationId: uuid("organization_id").notNull(),
    usuarioId: uuid("usuario_id").notNull(),
    paradoEm: tstz("parado_em"),
    pausadoAte: tstz("pausado_ate"),
    soTarde: boolean("so_tarde").notNull().default(false),
    comandoEm: tstz("comando_em"),
    ultimaMensagemEm: tstz("ultima_mensagem_em"),
    atualizadoEm: tstz("atualizado_em").notNull(),
  },
  (t) => [
    primaryKey({ name: "preferencias_envio_pkey", columns: [t.organizationId, t.usuarioId] }),
    foreignKey({
      name: "preferencias_envio_usuario_fk",
      columns: [t.organizationId, t.usuarioId],
      foreignColumns: [usuarios.organizationId, usuarios.id],
    }).onDelete("cascade"),
  ],
);

/** Recibo que chegou antes do código da mensagem. A Organização é a dona da sessão, não a do envio. */
export const recibosCanal = pgTable(
  "recibos_canal",
  {
    organizationId: uuid("organization_id").notNull(),
    sessao: text("sessao").notNull(),
    providerMessageId: text("provider_message_id").notNull(),
    estado: text("estado", { enum: ESTADOS_RECIBO }).notNull(),
    em: tstz("em").notNull(),
    recebidoEm: tstz("recebido_em").notNull(),
  },
  (t) => [
    primaryKey({ name: "recibos_canal_pkey", columns: [t.organizationId, t.sessao, t.providerMessageId, t.estado] }),
    foreignKey({ name: "recibos_canal_org_fk", columns: [t.organizationId], foreignColumns: [organizacoes.id] }).onDelete("cascade"),
    check("recibos_canal_estado_check", sql`${t.estado} in ('entregue', 'lida', 'falhou')`),
  ],
);

export const tabelasEnvios = { enviosPorteiro, preferenciasEnvio, recibosCanal };
export const NOMES_ENVIOS = ["envios_porteiro", "preferencias_envio", "recibos_canal"] as const;
