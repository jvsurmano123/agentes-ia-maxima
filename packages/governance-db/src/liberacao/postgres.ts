import { randomUUID } from "node:crypto";
import type { AcaoIrreversivelTipo, NivelPermissao } from "@maxima/shared-types";
import { type SQL, and, desc, eq, gt, inArray, isNotNull, isNull, lte, notExists, or, sql } from "drizzle-orm";
import type { ContextoPostgres, GovernanceTx } from "../contexto.js";
import { GovernanceError, gerarVariantesTelefoneBr, maxNivelDosPapeis } from "../rules.js";
import { type TelaVermelhaRow, carteiras, organizacoes, papeis, telasVermelhas, usuarioPapeis, usuarios } from "../schema.js";
import type { AppendAuditLogInput } from "../types.js";
import { type Alcance, type Efeito, Folha, type Livro, type Motor } from "./livro.js";
import { maisAtual, nivelMinimo } from "./memoria.js";
import { AVISO_TARDIO_MS, JANELA_TENTATIVAS_MS, REUSO_CODIGO_MS, gerarCodigo, lerConfig, normalizarCodigo, telefoneCanonico } from "./regras.js";
import { liberacaoAvisos, liberacaoEsperas, liberacaoExecucoes, liberacaoTentativas, mudancasCadastro } from "./schema.js";
import type { AprovacaoPedido, MotivoEncerramento, Mudanca, Pedido, PessoaRelida, RefPessoa } from "./tipos.js";

const LOOKUP_TELEFONE = "app.lookup_telefone_whatsapp";

/** Só para linha com `payload_hash`: o CHECK `telas_vermelhas_pedido_completo_check` garante o resto. */
const toPedido = (r: TelaVermelhaRow): Pedido => ({
  id: r.id,
  organizationId: r.organizationId,
  workflowRunId: r.workflowRunId,
  agentId: r.agentId,
  sopId: r.sopId,
  motivo: r.motivo,
  acaoIrreversivel: r.acaoIrreversivel as AcaoIrreversivelTipo | null,
  resumo: r.resumo,
  parecerAuditor: r.parecerAuditor,
  codigo: r.codigo!,
  ferramenta: r.ferramenta,
  payload: r.payloadExecutor,
  payloadHash: r.payloadHash!,
  referencia: r.referencia,
  valor: { situacao: r.valorSituacao!, centavos: r.valorCentavos },
  liberacoesExigidas: r.requiredApprovers,
  fase: r.fase!,
  auditorDivergiu: r.auditorDivergiu ?? false,
  responsaveis: r.responsaveis!,
  aprovacoes: r.aprovacoes as AprovacaoPedido[],
  apresentacao: r.apresentacao ?? {},
  solicitante:
    r.solicitanteUsuarioId && r.solicitanteOrganizationId
      ? { organizationId: r.solicitanteOrganizationId, usuarioId: r.solicitanteUsuarioId }
      : null,
  origem: r.origem ?? "privado",
  pedidoAnteriorId: r.pedidoAnteriorId,
  substituidaPor: r.substituidaPor,
  status: r.status,
  motivoEncerramento: r.motivoEncerramento as MotivoEncerramento | null,
  criadoEm: r.criadoEm,
  lembreteEm: r.lembreteEm!,
  subidaEm: r.subidaEm!,
  expiraEm: r.expiraEm!,
});

const daPessoa = (p: Pedido): RefPessoa[] => [
  ...p.responsaveis,
  ...p.aprovacoes.map((a) => ({ organizationId: a.organizationId, usuarioId: a.userId })),
  ...(p.solicitante ? [p.solicitante] : []),
];

const daMudanca = (m: Mudanca): RefPessoa[] => [
  ...(m.usuarioId ? [{ organizationId: m.organizationId, usuarioId: m.usuarioId }] : []),
  ...Object.values(m.configuracao?.responsaveis ?? {}).flat(),
];

/** Muda a Organização da RLS no meio da transação. Quem chama volta à original antes de gravar. */
const trocarContexto = (tx: GovernanceTx, org: string) =>
  tx.execute(sql`select set_config('app.current_organization_id', ${org}, true)`);

/**
 * Relê as pessoas do banco, cada uma na própria Organização: quem é da Máxima não está na do pedido. `for share`
 * faz desativar ou trocar o número esperar a decisão em curso, e a decisão enxergar o que já foi gravado.
 */
async function relerPessoas(tx: GovernanceTx, alvo: string, alvoAtivo: boolean, refs: RefPessoa[]): Promise<Map<string, PessoaRelida>> {
  const lidas = new Map<string, PessoaRelida>();
  const orgs = [...new Set(refs.map((r) => r.organizationId))].sort();
  for (const org of orgs) {
    const ids = [...new Set(refs.filter((r) => r.organizationId === org).map((r) => r.usuarioId))];
    await trocarContexto(tx, org);
    const [registro] = await tx
      .select({ ativa: organizacoes.ativa, tipo: organizacoes.tipo })
      .from(organizacoes)
      .where(eq(organizacoes.id, org));
    if (!registro) continue;
    const pessoas = await tx
      .select()
      .from(usuarios)
      .where(and(eq(usuarios.organizationId, org), inArray(usuarios.id, ids)))
      .orderBy(usuarios.id)
      .for("share");
    const atribuidos = await tx
      .select({
        usuarioId: usuarioPapeis.usuarioId,
        nivelPermissao: papeis.nivelPermissao,
        unidadeIds: papeis.unidadeIds,
        centroCustoIds: papeis.centroCustoIds,
      })
      .from(usuarioPapeis)
      .innerJoin(papeis, and(eq(papeis.organizationId, usuarioPapeis.organizationId), eq(papeis.id, usuarioPapeis.papelId)))
      .where(and(eq(usuarioPapeis.organizationId, org), inArray(usuarioPapeis.usuarioId, ids)));
    const interna = registro.tipo === "interna";
    const daCarteira =
      interna && org !== alvo
        ? await tx
            .select()
            .from(carteiras)
            .where(and(eq(carteiras.organizationId, org), eq(carteiras.targetOrganizationId, alvo), inArray(carteiras.usuarioId, ids)))
        : [];
    for (const u of pessoas) {
      const nivelProprio = maxNivelDosPapeis(
        atribuidos.filter((a) => a.usuarioId === u.id).map((a) => ({ ...a, nivelPermissao: a.nivelPermissao as NivelPermissao })),
      );
      const carteira = daCarteira.find((c) => c.usuarioId === u.id);
      const vinculo = org === alvo ? nivelProprio : ((carteira?.nivelPermissao as NivelPermissao | undefined) ?? null);
      lidas.set(`${org}:${u.id}`, {
        organizationId: org,
        usuarioId: u.id,
        ativa: u.ativo && registro.ativa,
        interna,
        nivel: alvoAtivo ? vinculo : null,
        nivelProprio,
        telefone: u.telefoneWhatsapp,
        email: u.email,
        telefoneVerificado: u.telefoneVerificado,
        elegivelEm: u.elegivelEm,
      });
    }
  }
  await trocarContexto(tx, alvo);
  return lidas;
}

/** Donos do número em qualquer Organização, pela policy `usuarios_identity_lookup` (chave exata, uma por variante). */
export async function donosDoTelefone(tx: GovernanceTx, telefone: string): Promise<RefPessoa[]> {
  const donos: RefPessoa[] = [];
  // Com e sem o 9º dígito são textos diferentes para a chave única: a trava impede os dois ao mesmo tempo.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cadastro:telefone:${telefoneCanonico(telefone)}`}, 0))`);
  for (const variante of gerarVariantesTelefoneBr(telefoneCanonico(telefone))) {
    await tx.execute(sql`select set_config(${LOOKUP_TELEFONE}, ${variante}, true)`);
    donos.push(
      ...(await tx
        .select({ organizationId: usuarios.organizationId, usuarioId: usuarios.id })
        .from(usuarios)
        .where(eq(usuarios.telefoneWhatsapp, variante))),
    );
  }
  await tx.execute(sql`select set_config(${LOOKUP_TELEFONE}, '', true)`);
  return donos;
}

function pedidosDoAlcance(tx: GovernanceTx, org: string, alcance: Alcance, agora: Date): SQL | undefined {
  const corte = new Date(agora.getTime() - AVISO_TARDIO_MS);
  const comFim: (SQL | undefined)[] = alcance.relogio
    ? [
        and(eq(telasVermelhas.status, "expirada"), gt(telasVermelhas.expiraEm, corte)),
        // Liberado sem execução, executando ou terminado há pouco; o do auditor com ação do cliente não executa.
        and(
          eq(telasVermelhas.status, "aprovada"),
          or(eq(telasVermelhas.fase, "cliente"), isNull(telasVermelhas.acaoIrreversivel)),
          notExists(
            tx
              .select({ id: liberacaoExecucoes.id })
              .from(liberacaoExecucoes)
              .where(
                and(
                  eq(liberacaoExecucoes.organizationId, telasVermelhas.organizationId),
                  eq(liberacaoExecucoes.pedidoId, telasVermelhas.id),
                  lte(liberacaoExecucoes.finalizadaEm, corte),
                ),
              ),
          ),
        ),
      ]
    : [];
  return and(
    eq(telasVermelhas.organizationId, org),
    isNotNull(telasVermelhas.payloadHash),
    or(eq(telasVermelhas.status, "aberta"), alcance.pedidoId ? eq(telasVermelhas.id, alcance.pedidoId) : undefined, ...comFim),
  );
}

async function inserirPedido(tx: GovernanceTx, p: Pedido, agora: Date): Promise<void> {
  for (let i = 0; i < 5; i++) {
    const codigo = gerarCodigo();
    const [usado] = await tx
      .select({ id: telasVermelhas.id })
      .from(telasVermelhas)
      .where(
        and(
          eq(telasVermelhas.organizationId, p.organizationId),
          eq(telasVermelhas.codigo, codigo),
          gt(telasVermelhas.expiraEm, new Date(agora.getTime() - REUSO_CODIGO_MS)),
        ),
      )
      .limit(1);
    if (usado) continue;
    // Código aberto em outra Organização, invisível aqui: a restrição global faz o INSERT não gravar.
    const gravados = await tx
      .insert(telasVermelhas)
      .values({
        id: p.id,
        organizationId: p.organizationId,
        workflowRunId: p.workflowRunId,
        agentId: p.agentId,
        sopId: p.sopId,
        motivo: p.motivo,
        acaoIrreversivel: p.acaoIrreversivel,
        resumo: p.resumo,
        payloadExecutor: p.payload,
        parecerAuditor: p.parecerAuditor,
        status: p.status,
        requiredApprovers: p.liberacoesExigidas,
        minNivelAprovador: nivelMinimo(p),
        aprovacoes: p.aprovacoes,
        criadoEm: p.criadoEm,
        atualizadoEm: agora,
        codigo,
        payloadHash: p.payloadHash,
        ferramenta: p.ferramenta,
        referencia: p.referencia,
        valorCentavos: p.valor.centavos,
        valorSituacao: p.valor.situacao,
        solicitanteUsuarioId: p.solicitante?.usuarioId ?? null,
        solicitanteOrganizationId: p.solicitante?.organizationId ?? null,
        origem: p.origem,
        auditorDivergiu: p.auditorDivergiu,
        fase: p.fase,
        pedidoAnteriorId: p.pedidoAnteriorId,
        substituidaPor: p.substituidaPor,
        responsaveis: p.responsaveis,
        apresentacao: p.apresentacao,
        lembreteEm: p.lembreteEm,
        subidaEm: p.subidaEm,
        expiraEm: p.expiraEm,
        motivoEncerramento: p.motivoEncerramento,
      })
      .onConflictDoNothing()
      .returning({ id: telasVermelhas.id });
    if (gravados.length > 0) {
      p.codigo = codigo;
      return;
    }
  }
  throw new GovernanceError("CONFLITO", "Não foi possível gerar o código do pedido. Tente de novo.");
}

export function motorPostgres(ctx: ContextoPostgres): Motor {
  async function carregar(tx: GovernanceTx, org: string, alcance: Alcance, efeitos: Efeito[], eventos: AppendAuditLogInput[]): Promise<Livro> {
    const agora = ctx.now();
    const [registro] = await tx
      .select({ ativa: organizacoes.ativa, tipo: organizacoes.tipo, ficha: organizacoes.parametrosMetodologia })
      .from(organizacoes)
      .where(eq(organizacoes.id, org));
    const config = lerConfig(registro?.ficha);
    const pedidos = (
      await tx.select().from(telasVermelhas).where(pedidosDoAlcance(tx, org, alcance, agora)).orderBy(telasVermelhas.id).for("update")
    ).map(toPedido);
    const ids = pedidos.map((p) => p.id);
    const doPedido = (t: typeof liberacaoEsperas | typeof liberacaoExecucoes | typeof liberacaoAvisos) =>
      and(eq(t.organizationId, org), inArray(t.pedidoId, ids));
    const temPedidos = ids.length > 0;
    const esperas = temPedidos ? await tx.select().from(liberacaoEsperas).where(doPedido(liberacaoEsperas)) : [];
    const execucoes = temPedidos ? await tx.select().from(liberacaoExecucoes).where(doPedido(liberacaoExecucoes)) : [];
    const avisos = temPedidos ? await tx.select().from(liberacaoAvisos).where(doPedido(liberacaoAvisos)) : [];
    const tentativas = alcance.tentativasDe
      ? await tx
          .select()
          .from(liberacaoTentativas)
          .where(
            and(
              eq(liberacaoTentativas.organizationId, org),
              eq(liberacaoTentativas.pessoaId, alcance.tentativasDe),
              gt(liberacaoTentativas.criadaEm, new Date(agora.getTime() - JANELA_TENTATIVAS_MS)),
            ),
          )
      : [];
    const mudancas = alcance.mudancas
      ? await tx
          .select()
          .from(mudancasCadastro)
          .where(
            and(
              eq(mudancasCadastro.organizationId, org),
              or(isNull(mudancasCadastro.encerradaEm), alcance.mudancaId ? eq(mudancasCadastro.id, alcance.mudancaId) : undefined),
            ),
          )
          .orderBy(mudancasCadastro.id)
          .for("update")
      : [];
    const nivel4 = alcance.mudancas
      ? await tx.select({ id: papeis.id }).from(papeis).where(and(eq(papeis.organizationId, org), eq(papeis.nivelPermissao, 4)))
      : [];
    const donos = alcance.telefone ? await donosDoTelefone(tx, alcance.telefone) : [];
    const pessoas = await relerPessoas(tx, org, registro?.ativa ?? false, [
      ...(alcance.pessoas ?? []),
      ...pedidos.flatMap(daPessoa),
      ...mudancas.flatMap(daMudanca),
      ...Object.values(config.responsaveis).flat(),
    ]);
    return {
      organizationId: org,
      agora,
      organizacao: registro ? { interna: registro.tipo === "interna" } : null,
      config,
      pedidos: new Folha(pedidos),
      esperas: new Folha(esperas),
      execucoes: new Folha(execucoes),
      avisos: new Folha(avisos),
      tentativas: new Folha(tentativas),
      mudancas: new Folha(mudancas),
      papeisNivel4: new Set(nivel4.map((p) => p.id)),
      donosDoTelefone: donos,
      pessoa: (r) => pessoas.get(`${r.organizationId}:${r.usuarioId}`),
      efeito: (e) => efeitos.push(e),
      auditar: (e) => eventos.push(e),
    };
  }

  async function gravar(tx: GovernanceTx, l: Livro): Promise<void> {
    const org = l.organizationId;
    for (const p of l.pedidos.alteradas()) {
      await tx
        .update(telasVermelhas)
        .set({
          status: p.status,
          aprovacoes: p.aprovacoes,
          substituidaPor: p.substituidaPor,
          motivoEncerramento: p.motivoEncerramento,
          atualizadoEm: l.agora,
        })
        .where(and(eq(telasVermelhas.organizationId, org), eq(telasVermelhas.id, p.id)));
    }
    for (const p of l.pedidos.incluidas()) await inserirPedido(tx, p, l.agora);
    for (const { id, ...e } of l.esperas.alteradas()) {
      await tx.update(liberacaoEsperas).set(e).where(and(eq(liberacaoEsperas.organizationId, org), eq(liberacaoEsperas.id, id)));
    }
    for (const { id, ...e } of l.execucoes.alteradas()) {
      await tx.update(liberacaoExecucoes).set(e).where(and(eq(liberacaoExecucoes.organizationId, org), eq(liberacaoExecucoes.id, id)));
    }
    for (const { id, ...m } of l.mudancas.alteradas()) {
      await tx.update(mudancasCadastro).set(m).where(and(eq(mudancasCadastro.organizationId, org), eq(mudancasCadastro.id, id)));
    }
    if (l.esperas.incluidas().length > 0) await tx.insert(liberacaoEsperas).values(l.esperas.incluidas());
    if (l.execucoes.incluidas().length > 0) await tx.insert(liberacaoExecucoes).values(l.execucoes.incluidas());
    if (l.avisos.incluidas().length > 0) await tx.insert(liberacaoAvisos).values(l.avisos.incluidas());
    if (l.tentativas.incluidas().length > 0) await tx.insert(liberacaoTentativas).values(l.tentativas.incluidas());
    if (l.mudancas.incluidas().length > 0) await tx.insert(mudancasCadastro).values(l.mudancas.incluidas());
  }

  async function aplicar(tx: GovernanceTx, org: string, e: Efeito): Promise<void> {
    if (e.tipo === "configuracao") {
      await ctx.gravarChaveDaFicha(tx, org, "liberacao", e.valor);
    } else if (e.tipo === "usuario") {
      await tx.update(usuarios).set(e.campos).where(and(eq(usuarios.organizationId, org), eq(usuarios.id, e.usuarioId)));
    } else if (e.tipo === "papel") {
      await tx.insert(usuarioPapeis).values({ organizationId: org, usuarioId: e.usuarioId, papelId: e.papelId }).onConflictDoNothing();
    } else {
      await tx
        .insert(carteiras)
        .values({ organizationId: org, usuarioId: e.usuarioId, targetOrganizationId: e.carteiraDe, nivelPermissao: 4 })
        .onConflictDoUpdate({
          target: [carteiras.organizationId, carteiras.usuarioId, carteiras.targetOrganizationId],
          set: { nivelPermissao: 4 },
        });
    }
  }

  return {
    agora: () => ctx.now(),

    rodar: (org, alcance, operacao) =>
      ctx.withTenant(org, async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`liberacao:${org}`}, 0))`);
        const efeitos: Efeito[] = [];
        const eventos: AppendAuditLogInput[] = [];
        const livro = await carregar(tx, org, alcance, efeitos, eventos);
        const saida = operacao(livro);
        await gravar(tx, livro);
        for (const e of efeitos) await aplicar(tx, org, e);
        for (const e of eventos) await ctx.audit(tx, org, e);
        return saida;
      }),

    lerConfiguracao: (org) =>
      ctx.withTenant(org, async (tx) => {
        const [r] = await tx.select({ ficha: organizacoes.parametrosMetodologia }).from(organizacoes).where(eq(organizacoes.id, org));
        return lerConfig(r?.ficha);
      }),

    organizacoesDaPessoa: (pessoa) =>
      ctx.withTenant(pessoa.organizationId, async (tx) => {
        const alvos = await tx
          .select({ org: carteiras.targetOrganizationId })
          .from(carteiras)
          .where(and(eq(carteiras.organizationId, pessoa.organizationId), eq(carteiras.usuarioId, pessoa.usuarioId)));
        return [pessoa.organizationId, ...alvos.map((a) => a.org)];
      }),

    acharCodigo: (orgs, codigo) =>
      ctx.withTenant(orgs[0]!, async (tx) => {
        const achados: { id: string; organizationId: string; status: Pedido["status"]; expiraEm: Date }[] = [];
        for (const org of orgs) {
          await trocarContexto(tx, org);
          const linhas = await tx
            .select({ id: telasVermelhas.id, status: telasVermelhas.status, expiraEm: telasVermelhas.expiraEm })
            .from(telasVermelhas)
            .where(and(eq(telasVermelhas.organizationId, org), eq(telasVermelhas.codigo, normalizarCodigo(codigo))));
          achados.push(...linhas.map((r) => ({ ...r, organizationId: org, expiraEm: r.expiraEm! })));
        }
        const [achado] = achados.sort(maisAtual);
        return achado ? { organizationId: achado.organizationId, pedidoId: achado.id } : null;
      }),

    // Lê pela policy `liberacao_esperas_da_pessoa`: no contexto da Organização da pessoa, só as esperas dos seus.
    esperasDaPessoa: (pessoa, tipo) =>
      ctx.withTenant(pessoa.organizationId, (tx) =>
        tx
          .select()
          .from(liberacaoEsperas)
          .where(
            and(
              eq(liberacaoEsperas.pessoaOrganizationId, pessoa.organizationId),
              eq(liberacaoEsperas.pessoaId, pessoa.usuarioId),
              eq(liberacaoEsperas.tipo, tipo),
              isNull(liberacaoEsperas.encerradaEm),
            ),
          )
          .orderBy(liberacaoEsperas.criadaEm),
      ),

    // Sem Organização conhecida: o contexto é um id que não existe e só a policy do número exato devolve linha.
    mudancasDoTelefone: (telefone) =>
      ctx.withTenant(randomUUID(), async (tx) => {
        const alvo = telefoneCanonico(telefone);
        await tx.execute(sql`select set_config(${LOOKUP_TELEFONE}, ${alvo}, true)`);
        return tx
          .select({ organizationId: mudancasCadastro.organizationId, mudancaId: mudancasCadastro.id })
          .from(mudancasCadastro)
          .where(and(eq(mudancasCadastro.telefoneNovo, alvo), eq(mudancasCadastro.situacao, "aguardando_posse")));
      }),

    consultar: (org, filtro) =>
      ctx.withTenant(org, async (tx) => {
        const pedidos = (
          await tx
            .select()
            .from(telasVermelhas)
            .where(
              and(
                eq(telasVermelhas.organizationId, org),
                isNotNull(telasVermelhas.payloadHash),
                filtro.pedidoId ? eq(telasVermelhas.id, filtro.pedidoId) : undefined,
                filtro.status ? eq(telasVermelhas.status, filtro.status) : undefined,
              ),
            )
            .orderBy(desc(telasVermelhas.criadoEm), desc(telasVermelhas.id))
            .limit(filtro.limite ?? 100)
        ).map(toPedido);
        const ids = pedidos.map((p) => p.id);
        if (ids.length === 0) return [];
        const execucoes = await tx
          .select()
          .from(liberacaoExecucoes)
          .where(and(eq(liberacaoExecucoes.organizationId, org), inArray(liberacaoExecucoes.pedidoId, ids)));
        const avisos = await tx
          .select()
          .from(liberacaoAvisos)
          .where(and(eq(liberacaoAvisos.organizationId, org), inArray(liberacaoAvisos.pedidoId, ids)))
          .orderBy(liberacaoAvisos.reservadoEm);
        return pedidos.map((pedido) => ({
          pedido,
          execucao: execucoes.find((e) => e.pedidoId === pedido.id) ?? null,
          avisos: avisos.filter((a) => a.pedidoId === pedido.id),
        }));
      }),

    consultarMudancas: (org) =>
      ctx.withTenant(org, (tx) =>
        tx.select().from(mudancasCadastro).where(eq(mudancasCadastro.organizationId, org)).orderBy(desc(mudancasCadastro.criadaEm), desc(mudancasCadastro.id)),
      ),
  };
}
