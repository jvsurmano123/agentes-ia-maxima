import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { ContextoPostgres, GovernanceTx } from "../contexto.js";
import { GovernanceError, assertUuid } from "../rules.js";
import { organizacoes } from "../schema.js";
import * as regras from "./regras.js";
import type { LinhaDeEnvio, MudancaDeEnvio } from "./regras.js";
import { enviosPorteiro as tabela, preferenciasEnvio as prefs, recibosCanal as recibos } from "./schema.js";
import type { ConfiguracaoEnvio, EnvioRecord, EnviosStore, PessoaRef, PreferenciaEnvio } from "./tipos.js";

const paraPreferencia = (row: typeof prefs.$inferSelect): PreferenciaEnvio => ({
  usuarioId: row.usuarioId,
  paradoEm: row.paradoEm,
  pausadoAte: row.pausadoAte,
  soTarde: row.soTarde,
  comandoEm: row.comandoEm,
  ultimaMensagemEm: row.ultimaMensagemEm,
});

const entrarNa = (tx: GovernanceTx, organizationId: string) =>
  tx.execute(sql`select set_config('app.current_organization_id', ${organizationId}, true)`);

const travar = (tx: GovernanceTx, trava: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${trava}, 0))`);

async function lerConfiguracao(tx: GovernanceTx, org: string): Promise<ConfiguracaoEnvio | null> {
  const [row] = await tx.select({ ficha: organizacoes.parametrosMetodologia }).from(organizacoes).where(eq(organizacoes.id, org));
  return row ? regras.configuracaoDaFicha(row.ficha) : null;
}

async function lerPreferencias(tx: GovernanceTx, org: string, cond?: SQL): Promise<PreferenciaEnvio[]> {
  return (await tx.select().from(prefs).where(and(eq(prefs.organizationId, org), cond))).map(paraPreferencia);
}

/** A RLS só mostra a preferência na Organização da pessoa: entra nela, lê e volta, na mesma transação. */
async function preferenciaDe(tx: GovernanceTx, org: string, pessoa: PessoaRef | null): Promise<PreferenciaEnvio | null> {
  if (!pessoa) return null;
  if (pessoa.organizationId !== org) await entrarNa(tx, pessoa.organizationId);
  const [lida] = await lerPreferencias(tx, pessoa.organizationId, eq(prefs.usuarioId, pessoa.id));
  if (pessoa.organizationId !== org) await entrarNa(tx, org);
  return lida ?? null;
}

/** Envios da última hora ao destino, por origem. */
async function contarPorOrigem(tx: GovernanceTx, org: string, destino: { tipo: EnvioRecord["destinoTipo"]; id: string }, agora: Date) {
  const rows = await tx
    .select({ origem: tabela.origem, total: count() })
    .from(tabela)
    .where(
      and(
        eq(tabela.organizationId, org),
        eq(tabela.destinoTipo, destino.tipo),
        eq(tabela.destinoId, destino.id),
        inArray(tabela.entrega, ["pendente", "enviando", "aceita", "incerta"]),
        gt(tabela.decididoEm, new Date(agora.getTime() - regras.HORA_MS)),
      ),
    )
    .groupBy(tabela.origem);
  return new Map(rows.map((r) => [r.origem, r.total]));
}

async function mudar(tx: GovernanceTx, linha: LinhaDeEnvio, mudanca: MudancaDeEnvio): Promise<LinhaDeEnvio> {
  const [row] = await tx
    .update(tabela)
    .set(mudanca)
    .where(and(eq(tabela.organizationId, linha.organizationId), eq(tabela.id, linha.id)))
    .returning();
  return row!;
}

async function travarLinha(tx: GovernanceTx, org: string, envioId: string): Promise<LinhaDeEnvio | null> {
  const [row] = await tx
    .select()
    .from(tabela)
    .where(and(eq(tabela.organizationId, org), eq(tabela.id, envioId)))
    .for("update");
  return row ?? null;
}

/** Linhas da Organização travadas em ordem de id, para duas instâncias não se esperarem em círculo. */
const travarLinhas = (tx: GovernanceTx, org: string, cond: SQL | undefined): Promise<LinhaDeEnvio[]> =>
  tx
    .select()
    .from(tabela)
    .where(and(eq(tabela.organizationId, org), cond))
    .orderBy(asc(tabela.id))
    .for("update");

const adiadas = and(eq(tabela.efetivo, true), eq(tabela.decisao, "adiar"));
/** O mesmo que `regras.podeSairNoModo`. */
const noModo = (modo: ConfiguracaoEnvio["modo"]) =>
  modo === "aplicar" ? undefined : notInArray(tabela.classe, [...regras.CLASSES_QUE_DEPENDEM_DO_MODO]);
const adiadasVencidas = (agora: Date) => and(adiadas, lte(tabela.adiadoDesde, new Date(agora.getTime() - regras.SEMANA_MS)));
const entregasVencidas = (agora: Date) =>
  or(
    and(inArray(tabela.entrega, ["pendente", "enviando"]), lte(tabela.reservaAte, agora)),
    and(isNotNull(tabela.proximaTentativaEm), lte(tabela.valeAte, agora)),
  );

export function criarEnviosPostgres(ctx: ContextoPostgres): EnviosStore {
  return {
    async reservarEnvio(org, novo, decidir) {
      regras.validarNovo(novo);
      return ctx.withTenant(org, async (tx) => {
        await travar(tx, regras.travaDoDestino(org, novo.destino));
        const configuracao = await lerConfiguracao(tx, org);
        if (!configuracao) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
        const daChave = and(eq(tabela.efetivo, true), eq(tabela.chaveIdempotencia, novo.chaveIdempotencia));
        const estado = {
          configuracao,
          preferencia: await preferenciaDe(tx, org, novo.pessoa ?? null),
          enviosNaUltimaHora: (await contarPorOrigem(tx, org, novo.destino, novo.agora)).get(novo.origem) ?? 0,
        };
        const planejar = async () => {
          const [anterior] = await travarLinhas(tx, org, daChave);
          return regras.planejarReserva({ organizationId: org, novo, anterior: anterior ?? null, estado, decidir });
        };
        let plano = await planejar();
        if (plano.gravacao?.tipo === "inserir") {
          const gravadas = await tx.insert(tabela).values(plano.gravacao.linha).onConflictDoNothing().returning({ id: tabela.id });
          // A mesma chave entrou por outro destino, fora desta trava: vale a que chegou primeiro.
          if (gravadas.length === 0) {
            plano = await planejar();
            if (plano.gravacao?.tipo === "inserir") throw new GovernanceError("CONFLITO", "A reserva do envio mudou no meio; tente de novo.");
          }
        }
        if (plano.gravacao?.tipo === "atualizar") await mudar(tx, plano.gravacao.linha, plano.gravacao.mudanca);
        if (plano.auditoria) await ctx.audit(tx, org, plano.auditoria);
        return plano.resposta;
      });
    },

    async iniciarEntrega(org, envioId, agora) {
      assertUuid(envioId, "envioId");
      return ctx.withTenant(org, async (tx) => {
        const linha = await travarLinha(tx, org, envioId);
        const mudanca = linha && regras.mudancaAoIniciar(linha, agora);
        if (!mudanca) return false;
        await mudar(tx, linha, mudanca);
        return true;
      });
    },

    async concluirEntrega(org, envioId, resultado, agora) {
      assertUuid(envioId, "envioId");
      return ctx.withTenant(org, async (tx) => {
        const linha = await travarLinha(tx, org, envioId);
        const mudanca = linha && regras.mudancaAoConcluir(linha, resultado, agora);
        if (!mudanca) return null;
        const depois = await mudar(tx, linha, mudanca);
        await ctx.audit(tx, org, regras.auditDaMudanca(depois));
        return regras.semConteudo(depois);
      });
    },

    async encerrarEntregasVencidas(org, agora) {
      return ctx.withTenant(org, async (tx) => {
        const total = { falhou: 0, incerta: 0 };
        for (const linha of await travarLinhas(tx, org, entregasVencidas(agora))) {
          const mudanca = regras.mudancaDoVencimento(linha, agora);
          if (!mudanca) continue;
          if (mudanca.entrega === "falhou" || mudanca.entrega === "incerta") total[mudanca.entrega] += 1;
          await ctx.audit(tx, org, regras.auditDaEntrega(await mudar(tx, linha, mudanca)));
        }
        return total;
      });
    },

    async prepararSaida(org, { destino, agora, valeAte }, reavaliar, montar) {
      regras.validarDestino(destino);
      return ctx.withTenant(org, async (tx) => {
        await travar(tx, regras.travaDoDestino(org, destino));
        const configuracao = await lerConfiguracao(tx, org);
        if (!configuracao) return null;
        const doDestino = and(eq(tabela.destinoTipo, destino.tipo), eq(tabela.destinoId, destino.id));
        const linhas = await travarLinhas(tx, org, and(adiadas, noModo(configuracao.modo), doDestino, lte(tabela.adiadoAte, agora)));
        if (linhas.length === 0) return null;
        // O destino é um só: a pessoa também.
        const preferencia = await preferenciaDe(tx, org, regras.pessoaDe(linhas[0]!));
        const envios = await contarPorOrigem(tx, org, destino, agora);
        const plano = regras.planejarSaida({
          linhas,
          agora,
          valeAte,
          estadoDe: ({ origem }) => ({ configuracao, preferencia, enviosNaUltimaHora: envios.get(origem) ?? 0 }),
          reavaliar,
          montar,
        });
        if (plano.conjunto) {
          await tx.insert(tabela).values(plano.conjunto);
          await ctx.audit(tx, org, regras.auditDaDecisao(plano.conjunto, "enviar"));
        }
        for (const { linha, mudanca } of plano.mudancas) {
          const depois = await mudar(tx, linha, mudanca);
          await ctx.audit(tx, org, regras.auditDaDecisao(depois, depois.decisao));
        }
        return plano.saida;
      });
    },

    async tirarDaConjunta(org, conjuntaId, filhas, agora) {
      assertUuid(conjuntaId, "conjuntaId");
      await ctx.withTenant(org, async (tx) => {
        const motivos = new Map(filhas.map((f) => [f.id, f.motivo]));
        const linhas = await travarLinhas(tx, org, inArray(tabela.id, [conjuntaId, ...motivos.keys()]));
        const conjunta = linhas.find((l) => l.id === conjuntaId);
        const saem = linhas.filter((l) => l.agrupadaEm === conjuntaId);
        if (!conjunta || saem.length === 0) return;
        for (const linha of saem) {
          const depois = await mudar(tx, linha, regras.mudancaAoTirar(motivos.get(linha.id)!, agora));
          await ctx.audit(tx, org, regras.auditDaDecisao(depois, "bloquear"));
        }
        await mudar(tx, conjunta, regras.semAsTiradas(conjunta, saem.map((l) => l.id)));
      });
    },

    async expirarAdiadas(org, agora) {
      return ctx.withTenant(org, async (tx) => {
        const linhas = await travarLinhas(tx, org, adiadasVencidas(agora));
        for (const linha of linhas) {
          await ctx.audit(tx, org, regras.auditDaDecisao(await mudar(tx, linha, regras.mudancaDeExpiracao(agora)), "bloquear"));
        }
        return linhas.length;
      });
    },

    async trabalhoDeEnvio(org, agora) {
      return ctx.withTenant(org, async (tx) => {
        const buscar = async (cond: SQL | undefined) => {
          const ordem = sql`array_position(array['liberacao', 'liberacao_relogio', 'operador_manual', 'aviso_sistema', 'cobranca', 'follow_up', 'rotina'], ${tabela.classe})`;
          const rows: LinhaDeEnvio[] = await tx
            .select()
            .from(tabela)
            .where(and(eq(tabela.organizationId, org), isNotNull(tabela.conteudo), cond))
            .orderBy(ordem, asc(tabela.criadoEm), asc(tabela.id))
            .limit(regras.LIMITE_LISTA);
          return rows.filter(regras.temConteudo);
        };
        const configuracao = await lerConfiguracao(tx, org);
        const naHora = and(adiadas, noModo(configuracao?.modo ?? "registrar"), lte(tabela.adiadoAte, agora), gt(tabela.adiadoDesde, new Date(agora.getTime() - regras.SEMANA_MS)));
        const [vencidas] = await tx
          .select({ total: count() })
          .from(tabela)
          .where(and(eq(tabela.organizationId, org), or(adiadasVencidas(agora), entregasVencidas(agora))));
        return {
          adiadas: await buscar(naHora),
          aRepetir: await buscar(and(lte(tabela.proximaTentativaEm, agora), gt(tabela.valeAte, agora))),
          vencidas: vencidas?.total ?? 0,
        };
      });
    },

    async aplicarPreferencia(org, usuarioId, comando, em) {
      assertUuid(usuarioId, "usuarioId");
      return ctx.withTenant(org, async (tx) => {
        await travar(tx, regras.travaDoDestino(org, { tipo: "pessoa", id: usuarioId }));
        const chave = and(eq(prefs.organizationId, org), eq(prefs.usuarioId, usuarioId));
        await tx.insert(prefs).values({ organizationId: org, usuarioId, atualizadoEm: ctx.now() }).onConflictDoNothing();
        const [row] = await tx.select().from(prefs).where(chave).for("update");
        const atual = paraPreferencia(row!);
        const nova = regras.aplicarComando(atual, comando, em);
        if (!nova) return { aplicada: false, preferencia: atual };
        const { paradoEm, pausadoAte, soTarde, comandoEm } = nova;
        await tx.update(prefs).set({ paradoEm, pausadoAte, soTarde, comandoEm, atualizadoEm: ctx.now() }).where(chave);
        await ctx.audit(tx, org, regras.auditDaPreferencia(nova, comando));
        if (comando === "parar") {
          const daPessoa = and(eq(tabela.destinoTipo, "pessoa"), eq(tabela.destinoId, usuarioId));
          for (const linha of await travarLinhas(tx, org, and(daPessoa, or(adiadas, isNotNull(tabela.proximaTentativaEm))))) {
            const mudanca = regras.mudancaAoParar(linha, em);
            if (mudanca) await ctx.audit(tx, org, regras.auditDaMudanca(await mudar(tx, linha, mudanca)));
          }
        }
        return { aplicada: true, preferencia: nova };
      });
    },

    async lerPreferencia(org, usuarioId) {
      assertUuid(usuarioId, "usuarioId");
      return ctx.withTenant(org, (tx) => preferenciaDe(tx, org, { id: usuarioId, organizationId: org }));
    },

    async registrarMensagemDaPessoa(org, usuarioId, em) {
      assertUuid(usuarioId, "usuarioId");
      await ctx.withTenant(org, async (tx) => {
        await tx
          .insert(prefs)
          .values({ organizationId: org, usuarioId, ultimaMensagemEm: em, atualizadoEm: ctx.now() })
          .onConflictDoUpdate({
            target: [prefs.organizationId, prefs.usuarioId],
            set: { ultimaMensagemEm: sql`greatest(${prefs.ultimaMensagemEm}, excluded.ultima_mensagem_em)` },
          });
      });
    },

    async obterEnvio(org, envioId) {
      assertUuid(envioId, "envioId");
      return ctx.withTenant(org, async (tx) => {
        const [row] = await tx.select().from(tabela).where(and(eq(tabela.organizationId, org), eq(tabela.id, envioId)));
        return row ? regras.semConteudo(row) : null;
      });
    },

    async listarEnvios(org, filtro = {}) {
      const { entregas, motivos, classes, pessoaId, desde } = filtro;
      return ctx.withTenant(org, async (tx) => {
        const rows = await tx
          .select()
          .from(tabela)
          .where(
            and(
              eq(tabela.organizationId, org),
              entregas && inArray(tabela.entrega, entregas),
              motivos && inArray(tabela.motivo, motivos),
              classes && inArray(tabela.classe, classes),
              pessoaId ? eq(tabela.pessoaId, pessoaId) : undefined,
              desde && gte(tabela.criadoEm, desde),
            ),
          )
          .orderBy(desc(tabela.criadoEm), desc(tabela.id))
          .limit(regras.limiteDaLista(filtro.limite));
        return rows.map(regras.semConteudo);
      });
    },

    async resumoDeVolume(org, agora, fuso) {
      return ctx.withTenant(org, async (tx) => {
        const semana = and(gt(tabela.enviadoEm, new Date(agora.getTime() - regras.SEMANA_MS)), lte(tabela.enviadoEm, agora));
        const linhas = (await tx.select().from(tabela).where(and(eq(tabela.organizationId, org), semana)))
          .map(regras.semConteudo)
          .filter((e) => regras.contaNoVolume(e, agora));
        const porOrganizacao = new Map<string, Set<string>>();
        for (const { id, organizationId } of linhas.flatMap(regras.recebedoresDe)) {
          if (organizationId === org) continue;
          porOrganizacao.set(organizationId, (porOrganizacao.get(organizationId) ?? new Set()).add(id));
        }
        const daqui = await lerPreferencias(tx, org);
        const preferencias = daqui.map((preferencia) => ({ pessoa: { id: preferencia.usuarioId, organizationId: org }, preferencia }));
        for (const [organizationId, ids] of porOrganizacao) {
          await entrarNa(tx, organizationId);
          const lidas = await lerPreferencias(tx, organizationId, inArray(prefs.usuarioId, [...ids]));
          preferencias.push(...lidas.map((preferencia) => ({ pessoa: { id: preferencia.usuarioId, organizationId }, preferencia })));
        }
        return regras.resumirVolume(linhas, preferencias, agora, fuso);
      });
    },

    async lerConfiguracaoEnvio(org) {
      return ctx.withTenant(org, async (tx) => (await lerConfiguracao(tx, org)) ?? regras.configuracaoDaFicha(null));
    },

    async definirConfiguracaoEnvio(org, patch, operadorId) {
      return ctx.withTenant(org, async (tx) => {
        const [row] = await tx
          .select({ ficha: organizacoes.parametrosMetodologia })
          .from(organizacoes)
          .where(eq(organizacoes.id, org))
          .for("update");
        if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
        const anterior = regras.configuracaoDaFicha(row.ficha);
        const nova = regras.novaConfiguracao(anterior, patch);
        await ctx.audit(tx, org, regras.auditDaConfiguracao(org, operadorId, anterior, nova));
        await ctx.gravarChaveDaFicha(tx, org, "envio", nova);
        return nova;
      });
    },

    async registrarRecibo(recibo) {
      const { sessao, providerMessageId } = regras.validarRecibo(recibo);
      const daMensagem = and(eq(tabela.sessao, sessao), eq(tabela.providerMessageId, providerMessageId));
      // Organização que não existe: só a policy de busca exata enxerga a linha.
      const achadas = await ctx.withTenant(randomUUID(), async (tx) => {
        await tx.execute(
          sql`select set_config('app.lookup_envio_sessao', ${sessao}, true), set_config('app.lookup_envio_mensagem', ${providerMessageId}, true)`,
        );
        return tx.select({ id: tabela.id, organizationId: tabela.organizationId }).from(tabela).where(daMensagem).limit(2);
      });
      const [achada] = achadas;
      if (!achada || achadas.length > 1) return null;
      return ctx.withTenant(achada.organizationId, async (tx) => {
        const linha = await travarLinha(tx, achada.organizationId, achada.id);
        if (!linha) return null;
        const mudanca = regras.mudancaDoRecibo(linha, recibo);
        return regras.semConteudo(mudanca ? await mudar(tx, linha, mudanca) : linha);
      });
    },

    async guardarRecibo(org, recibo, agora) {
      const { sessao, providerMessageId, estado, em } = regras.validarRecibo(recibo);
      await ctx.withTenant(org, async (tx) => {
        await tx
          .insert(recibos)
          .values({ organizationId: org, sessao, providerMessageId, estado, em, recebidoEm: agora })
          .onConflictDoUpdate({
            target: [recibos.organizationId, recibos.sessao, recibos.providerMessageId, recibos.estado],
            set: { em: sql`least(${recibos.em}, excluded.em)` },
          });
      });
    },

    async lerRecibosGuardados(org, { sessao, providerMessageId }, agora) {
      return ctx.withTenant(org, async (tx) => {
        const daMensagem = and(eq(recibos.organizationId, org), eq(recibos.sessao, sessao), eq(recibos.providerMessageId, providerMessageId.trim()));
        const linhas = await tx
          .select({ sessao: recibos.sessao, providerMessageId: recibos.providerMessageId, estado: recibos.estado, em: recibos.em })
          .from(recibos)
          .where(and(daMensagem, gt(recibos.recebidoEm, regras.reciboValeDesde(agora))));
        return linhas.sort(regras.porOcorrencia);
      });
    },
  };
}
