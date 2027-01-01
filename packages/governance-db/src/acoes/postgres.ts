import { and, asc, eq, getTableColumns, inArray, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { ContextoPostgres, GovernanceTx } from "../contexto.js";
import { GovernanceError } from "../rules.js";
import { auditLogs, organizacoes, usuarios } from "../schema.js";
import type { BancoAcoes, Filtro } from "./index.js";
import { lerRetrato, type Estado, type RegistrosAcoes, type RetratoPlano, type TabelaAcoes } from "./regras.js";
import { acoesDetalhe, provasAcao, solicitacoesAcao, tabelasAcoes } from "./schema.js";

/** Retratos antigos lidos por vez quando o mais novo não serve. */
const PAGINA_DO_HISTORICO = 50;

const tabelaDe = (nome: TabelaAcoes): PgTable => tabelasAcoes[nome];
const colunas = (nome: TabelaAcoes) => getTableColumns(tabelaDe(nome)) as Record<string, PgColumn>;

/** Datas viram ISO, como em memória; o resto da linha já tem a forma do registro. */
function registro<K extends TabelaAcoes>(linha: Record<string, unknown>): RegistrosAcoes[K] {
  return Object.fromEntries(Object.entries(linha).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])) as unknown as RegistrosAcoes[K];
}

async function lerLinhas<K extends TabelaAcoes>(tx: GovernanceTx, org: string, tabela: K, filtro: Filtro<K> | SQL): Promise<RegistrosAcoes[K][]> {
  const c = colunas(tabela);
  const condicoes =
    filtro instanceof Object && "getSQL" in filtro
      ? [filtro as SQL]
      : Object.entries(filtro)
          .filter(([, valor]) => valor !== undefined)
          .map(([campo, valor]) => (Array.isArray(valor) ? inArray(c[campo]!, valor) : eq(c[campo]!, valor)));
  const linhas = await tx
    .select()
    .from(tabelaDe(tabela))
    .where(and(eq(c.organizationId!, org), ...condicoes))
    .orderBy(asc(c.criadoEm!), asc(c.id!));
  return linhas.map((l) => registro<K>(l));
}

const PLANO_ID = sql`${auditLogs.payload}->>'planoId'`;
const VERSAO = sql`${auditLogs.payload}->'versao'`;
const RECENTE_PRIMEIRO = sql`${VERSAO} desc, ${auditLogs.criadoEm} desc, ${auditLogs.id} desc`;
type EventoLido = { plano_id: string; versao: unknown; plano: unknown };

/** As condições repetem as do índice parcial `audit_logs_plano_acao_idx`. O histórico sobrevive à Organização apagada. */
const eventosDePlano = (org: string) => sql`${auditLogs.organizationId} = ${org}
  and ${auditLogs.eventType} = 'plano_acao.evento'
  and jsonb_typeof(${VERSAO}) = 'number'
  and exists (select 1 from ${organizacoes} where ${organizacoes.id} = ${org})`;
const COLUNAS_DO_EVENTO = sql`${PLANO_ID} as plano_id, ${VERSAO} as versao, ${auditLogs.payload}->'plano' as plano`;

async function lerPlanos(tx: GovernanceTx, org: string, planoIds?: readonly string[]): Promise<RetratoPlano[]> {
  if (planoIds?.length === 0) return [];
  const dosPlanos = planoIds ? inArray(PLANO_ID, [...planoIds]) : sql`${PLANO_ID} is not null`;
  const { rows } = await tx.execute<EventoLido>(sql`
    select distinct on (${PLANO_ID}) ${COLUNAS_DO_EVENTO}
    from ${auditLogs}
    where ${eventosDePlano(org)} and ${dosPlanos}
    order by ${PLANO_ID}, ${RECENTE_PRIMEIRO}`);
  const planos: RetratoPlano[] = [];
  for (const r of rows) {
    const retrato = lerRetrato(org, r.plano_id, r.versao, r.plano) ?? (await anteriorValido(tx, org, r.plano_id));
    if (retrato) planos.push(retrato);
  }
  return planos;
}

async function anteriorValido(tx: GovernanceTx, org: string, planoId: string): Promise<RetratoPlano | null> {
  for (let pulados = 0; ; pulados += PAGINA_DO_HISTORICO) {
    const { rows } = await tx.execute<EventoLido>(sql`
      select ${COLUNAS_DO_EVENTO}
      from ${auditLogs}
      where ${eventosDePlano(org)} and ${PLANO_ID} = ${planoId}
      order by ${RECENTE_PRIMEIRO}
      limit ${PAGINA_DO_HISTORICO} offset ${pulados}`);
    for (const r of rows) {
      const retrato = lerRetrato(org, planoId, r.versao, r.plano);
      if (retrato) return retrato;
    }
    if (rows.length < PAGINA_DO_HISTORICO) return null;
  }
}

export function bancoPostgres(ctx: ContextoPostgres): BancoAcoes {
  return {
    retratos: (org, planoIds) => ctx.withTenant(org, (tx) => lerPlanos(tx, org, planoIds)),
    linhas: (org, tabela, filtro) => ctx.withTenant(org, (tx) => lerLinhas(tx, org, tabela, filtro)),
    operar: (org, consulta, decidir) =>
      ctx.withTenant(org, async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`acoes:${org}`}, 0))`);
        const [existe] = await tx.select({ id: organizacoes.id }).from(organizacoes).where(eq(organizacoes.id, org));
        if (!existe) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");

        const { provaIgual: igual, cobrancaIds = [], diaDasCobrancas: dia, interacaoId, interacoesDe } = consulta;
        const pedidas = cobrancaIds.length > 0 ? await lerLinhas(tx, org, "cobrancasAcao", { id: cobrancaIds }) : [];
        const planos = await lerPlanos(tx, org, [...new Set([...(consulta.planoIds ?? []), ...pedidas.map((c) => c.planoId)])]);
        const planoId = planos.map((p) => p.id);
        const maior = async (t: typeof acoesDetalhe | typeof solicitacoesAcao) => {
          const [r] = await tx.select({ n: sql<number>`coalesce(max(${t.codigo}), 0)::int` }).from(t).where(eq(t.organizationId, org));
          return r!.n;
        };
        const provas = or(
          inArray(provasAcao.planoId, planoId),
          igual && and(eq(provasAcao.sessao, igual.sessao), eq(provasAcao.providerMessageId, igual.providerMessageId)),
          igual?.sha256 ? eq(provasAcao.sha256, igual.sha256) : undefined,
        )!;
        const interacoes = interacaoId ? { id: interacaoId } : interacoesDe ? { usuarioId: interacoesDe } : null;
        const estado: Estado = {
          planos,
          usuarios: await tx.select({ id: usuarios.id, nome: usuarios.nome, ativo: usuarios.ativo }).from(usuarios).where(eq(usuarios.organizationId, org)),
          ultimoCodigoDeAcao: await maior(acoesDetalhe),
          ultimoCodigoDePedido: await maior(solicitacoesAcao),
          acoesDetalhe: await lerLinhas(tx, org, "acoesDetalhe", { planoId }),
          solicitacoesAcao: await lerLinhas(tx, org, "solicitacoesAcao", { planoId }),
          provasAcao: await lerLinhas(tx, org, "provasAcao", provas),
          cobrancasAcao: dia ? await lerLinhas(tx, org, "cobrancasAcao", { planoId, diaLocal: dia }) : pedidas,
          interacoesPendentes: interacoes ? await lerLinhas(tx, org, "interacoesPendentes", interacoes) : [],
        };
        const { rascunho, resultado } = decidir(estado);
        for (const evento of rascunho.auditoria) await ctx.audit(tx, org, evento);
        for (const tabela of Object.keys(rascunho.linhas) as TabelaAcoes[]) {
          const c = colunas(tabela);
          // Uma a uma, na ordem: a linha que sai do índice único vem antes da que entra.
          for (const linha of rascunho.linhas[tabela].values()) {
            const valores = Object.fromEntries(
              Object.entries(linha).map(([k, v]) => [k, c[k]!.dataType === "date" && typeof v === "string" ? new Date(v) : v]),
            );
            await tx.insert(tabelaDe(tabela)).values(valores).onConflictDoUpdate({ target: c.id!, set: valores });
          }
        }
        return resultado;
      }),
  };
}
