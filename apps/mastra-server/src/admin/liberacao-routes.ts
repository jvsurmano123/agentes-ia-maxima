/** Pedidos de liberação no Admin (ADR-0019): lista, detalhe, decisão com a chave desligada, reenvio e chave. */
import {
  ehB2b,
  faltaOCliente,
  GovernanceError,
  isUuid,
  lerResultado,
  telefoneCanonico,
  type GovernanceStore,
  type Impedimento,
  type OrganizacaoRecord,
  type Pedido,
  type PedidoCaido,
  type PedidoDetalhado,
  type RefPessoa,
  type UsuarioRecord,
} from "@maxima/governance-db";
import {
  ChaveLiberacaoSchema,
  DecidirLiberacaoSchema,
  mascararContato,
  mascararTexto,
  SituacaoLiberacaoSchema,
  type ConfiguracaoLiberacaoResposta,
  type LiberacaoDetalhe,
  type LiberacaoResumo,
  type LiberacoesResposta,
  type PapelResponsavel,
  type PessoaResumo,
  type SituacaoLiberacao,
} from "@maxima/shared-types";
import type { Context, Hono } from "hono";
import { avisarCaidos } from "../liberacao/cadastro.js";
import type { AvisosDeLiberacao, ExecutorDeLiberacao } from "../liberacao/contrato.js";
import { RESULTADO_AGUARDA_BANCO } from "../liberacao/execucao.js";
import { responsaveisDosAbertos } from "../liberacao/responsaveis.js";
import { NOME_DA_ACAO, type MotivoDaTrava } from "../liberacao/textos.js";
import type { CredencialOperador, Porteiro } from "../porteiro/porta.js";
import type { MaximaRuntime } from "../runtime.js";
import type { BodyReader } from "./product-routes.js";
import { requireLeitura, requireNivel } from "./require-nivel.js";

/** O que as rotas usam para enviar e executar. Nada aqui fala direto com o canal. */
export interface OperacaoDoAdmin {
  porteiro: Porteiro;
  /** `credencialDoOperador`: recusa quem não está identificado. */
  credencial(c: Context): CredencialOperador;
  executor: ExecutorDeLiberacao;
  avisos: AvisosDeLiberacao;
}

export interface OperacaoRoutesDeps {
  now(): Date;
  requireOrg(orgId: string): Promise<OrganizacaoRecord>;
  operacao: OperacaoDoAdmin;
}

/** Quem escreve na liberação e no cadastro fica registrado: desenvolvimento sem login também é recusado. */
export function operadorIdentificado(c: Context): RefPessoa {
  const operador = c.get("operadorResolvido");
  if (operador?.tipo !== "equipe") throw new GovernanceError("NAO_AUTORIZADO", "Esta ação exige um operador identificado. Entre com o seu login.");
  return { organizationId: operador.ref.organizationId, usuarioId: operador.ref.userId };
}

/** Único teste de quem decide. As rotas antigas de decisão também passam por aqui. */
export async function exigirDecisaoPeloAdmin(store: Pick<GovernanceStore, "liberacao">, organizationId: string): Promise<void> {
  if ((await store.liberacao.caminhoDaDecisao(organizationId)) === "whatsapp") {
    throw new GovernanceError("CONFLITO", "Esta Organização decide pelo WhatsApp. O responsável responde no privado do Max.");
  }
}

/** Pessoas pelo cadastro, com uma leitura por pessoa. */
export function leitorDePessoas(store: Pick<GovernanceStore, "getUsuario">) {
  const lidas = new Map<string, Promise<UsuarioRecord | null>>();
  const usuario = ({ organizationId, usuarioId }: RefPessoa): Promise<UsuarioRecord | null> => {
    const chave = `${organizationId}:${usuarioId}`;
    const lida = lidas.get(chave) ?? store.getUsuario(organizationId, usuarioId);
    lidas.set(chave, lida);
    return lida;
  };
  const resumo = async (ref: RefPessoa): Promise<PessoaResumo> => {
    const u = await usuario(ref);
    return resumirPessoa(ref.usuarioId, u);
  };
  return { usuario, resumo };
}

export const resumirPessoa = (id: string, u: UsuarioRecord | null): PessoaResumo => ({
  id,
  nome: u?.nome ?? "Pessoa excluída",
  telefoneMascarado: u ? mascararContato(u.telefoneWhatsapp) : null,
});

export const numeroVerificado = (u: UsuarioRecord): boolean =>
  Boolean(u.telefoneVerificado) && telefoneCanonico(u.telefoneVerificado!) === telefoneCanonico(u.telefoneWhatsapp);

const NOME_DO_PAPEL: Record<PapelResponsavel, string> = {
  dono: "dono",
  segunda_pessoa: "segunda pessoa",
  gerente: "gerente",
  equipe_maxima: "equipe Máxima",
  gestor_maxima: "gestor da Máxima",
};
export const nomeDoPapel = (papel: PapelResponsavel): string => NOME_DO_PAPEL[papel];

export function descreverImpedimentos(pessoas: ReturnType<typeof leitorDePessoas>, impedimentos: Impedimento[]): Promise<string[]> {
  return Promise.all(
    impedimentos.map(async (i) =>
      i.motivo === "sem_responsavel"
        ? `Falta escolher o responsável: ${NOME_DO_PAPEL[i.papel]}.`
        : `${(await pessoas.resumo(i.pessoa)).nome} (${NOME_DO_PAPEL[i.papel]}) ainda não pode decidir: precisa de cadastro ativo, Nível suficiente e número verificado há 24 horas.`,
    ),
  );
}

/** Roda uma mudança de cadastro e avisa sobre os pedidos abertos que ela derrubou nestas Organizações. */
export async function avisandoCaidos<T>(
  store: Pick<GovernanceStore, "liberacao">,
  avisos: Pick<AvisosDeLiberacao, "caidos">,
  organizacoes: string[],
  mudar: () => Promise<T>,
): Promise<T> {
  const abertos: Pedido[] = [];
  for (const org of new Set(organizacoes.filter(isUuid))) {
    abertos.push(...(await store.liberacao.listarPedidos(org, { status: "aberta", limite: LIMITE_ABERTOS })).map((d) => d.pedido));
  }
  const saida = await mudar();
  const caidos: PedidoCaido[] = [];
  for (const { organizationId, id } of abertos) {
    const agora = (await store.liberacao.obterPedido(organizationId, id))?.pedido;
    if (agora?.status === "substituida" && agora.motivoEncerramento === "responsavel_mudou") caidos.push({ pedido: agora, novo: null });
  }
  await avisarCaidos(avisos, caidos);
  return saida;
}

const LIMITE_ABERTOS = 500;
const LIMITE_RECENTES = 200;
const INTERVALO_DE_REENVIO_MS = 10 * 60_000;

const POR_QUE_TRAVOU: Readonly<Record<MotivoDaTrava, string>> = {
  acao_irreversivel_hitl: "Esse tipo de ação sempre precisa de liberação.",
  violacao_margem_minima: "Margem abaixo do piso combinado.",
  violacao_regra_deterministica: "Fora de uma regra combinada.",
  dupla_aprovacao_b2b: "Pedido entre fazenda e fábrica precisa dos dois lados.",
  divergencia_cross_model: "O auditor discordou: os números não bateram na conferência.",
  aprovacao_agente_sandbox: "Agente novo precisa de liberação antes de atender.",
};
const POR_QUE_CAIU: Record<NonNullable<Pedido["motivoEncerramento"]>, string> = {
  prazo: "Venceu sem resposta. Nada foi feito.",
  conteudo_mudou: "Perdeu a validade: o conteúdo mudou.",
  responsavel_mudou: "Perdeu a validade: o cadastro de um responsável mudou.",
  regra_mudou: "Perdeu a validade: a regra da liberação mudou.",
  chave_mudou: "Trocado por um pedido igual, com o mesmo prazo, porque a liberação foi ligada ou desligada.",
};
const AVISO: Record<PedidoDetalhado["avisos"][number]["tipo"], string> = {
  aviso: "Pedido enviado ao responsável",
  lembrete: "Lembrete enviado ao responsável",
  subida: "Pedido enviado ao superior",
  expiracao: "Aviso de prazo encerrado",
  resultado: "Resultado avisado",
  decisao: "Decisão avisada",
  substituicao: "Aviso de que o pedido perdeu a validade",
  reenvio: "Reenvio pedido no Admin",
};
const ROTULO: Record<string, string> = { acao: "Ação", destino: "Para", origem: "De onde veio o valor", onde: "Onde conferir", processo: "Processo de origem" };
const rotulo = (chave: string): string => ROTULO[chave] ?? chave.replace(/_/g, " ").replace(/^./, (l) => l.toUpperCase());

const aprovadas = (p: Pedido) => p.aprovacoes.filter((a) => a.decisao === "aprovada");
/** O auditor da Máxima resolveu a discordância e nasceu o pedido do cliente: este não executa. */
const virouPedidoDoCliente = (p: Pedido): boolean => p.status === "aprovada" && faltaOCliente(p);

export function registerLiberacaoRoutes(
  admin: Hono,
  runtime: Pick<MaximaRuntime, "store" | "agentManager">,
  body: BodyReader,
  { now, requireOrg, operacao }: OperacaoRoutesDeps,
): void {
  const { store } = runtime;
  const { liberacao } = store;
  const { executor, avisos } = operacao;
  const nivelDeps = { store, manager: runtime.agentManager };
  const ler = (acao: string) => requireLeitura(nivelDeps, acao);
  type Pessoas = ReturnType<typeof leitorDePessoas>;

  /** Falta mais de uma liberação: precisa haver gente apta, e diferente, para todas. */
  async function temQuemDecida(pessoas: Pessoas, p: Pedido, agora: Date): Promise<boolean> {
    const jaLiberou = new Set(aprovadas(p).map((a) => a.userId));
    const aptas = new Set<string>();
    for (const r of p.responsaveis.filter((x) => x.fase === p.fase)) {
      const u = await pessoas.usuario(r);
      if (!u?.ativo || !numeroVerificado(u) || !u.elegivelEm || agora < new Date(u.elegivelEm)) continue;
      const nivel = await store.resolverNivelEfetivo({ userId: r.usuarioId, organizationId: r.organizationId }, p.organizationId);
      if ((nivel ?? 0) >= r.nivelMinimo && !jaLiberou.has(r.usuarioId)) aptas.add(r.usuarioId);
    }
    return aptas.size >= Math.max(1, p.liberacoesExigidas - jaLiberou.size);
  }

  async function situacaoDe(pessoas: Pessoas, { pedido: p, execucao }: PedidoDetalhado, ligada: boolean, agora: Date): Promise<SituacaoLiberacao> {
    switch (p.status) {
      case "aberta":
        if (agora >= p.expiraEm) return "vencido";
        if (ligada && !(await temQuemDecida(pessoas, p, agora))) return "sem_responsavel";
        return aprovadas(p).length > 0 ? "parcial" : "aguardando";
      case "rejeitada":
        return "negado";
      case "expirada":
        return "vencido";
      case "substituida":
        return "substituido";
      case "aprovada":
        if (virouPedidoDoCliente(p)) return "substituido";
        if (!execucao) return "executando";
        if (execucao.situacao === "concluido") return "executado";
        return execucao.situacao === "executando" && agora >= execucao.leaseAte ? "incerto" : execucao.situacao;
    }
  }

  async function resumir(pessoas: Pessoas, d: PedidoDetalhado, ligada: boolean, agora: Date): Promise<LiberacaoResumo> {
    const p = d.pedido;
    const { solicitante } = p;
    return {
      id: p.id,
      acao: mascararTexto(p.apresentacao.acao ?? (p.acaoIrreversivel ? NOME_DA_ACAO[p.acaoIrreversivel] : "Decisão fora de uma regra")),
      valorCentavos: p.valor.centavos,
      valorSituacao: p.valor.situacao,
      destino: p.apresentacao.destino ? mascararTexto(p.apresentacao.destino) : null,
      situacao: await situacaoDe(pessoas, d, ligada, agora),
      fase: p.fase,
      liberacoes: aprovadas(p).length,
      liberacoesExigidas: p.liberacoesExigidas,
      responsaveis: await Promise.all(p.responsaveis.filter((r) => r.fase === p.fase).map(pessoas.resumo)),
      solicitante: solicitante && (await pessoas.resumo(solicitante)),
      autoliberacao: solicitante !== null && aprovadas(p).some((a) => a.userId === solicitante.usuarioId && a.organizationId === solicitante.organizationId),
      b2b: ehB2b(p),
      criadoEm: p.criadoEm.toISOString(),
      expiraEm: p.expiraEm.toISOString(),
    };
  }

  async function linhaDoTempo(pessoas: Pessoas, { pedido: p, execucao, avisos: enviados }: PedidoDetalhado, agora: Date) {
    const nome = async (ref: RefPessoa) => (await pessoas.resumo(ref)).nome;
    const linhas: { em: Date; texto: string; quem: string | null }[] = [
      { em: p.criadoEm, texto: p.origem === "rotina" ? "Pedido aberto por uma rotina" : "Pedido aberto", quem: p.solicitante && (await nome(p.solicitante)) },
    ];
    for (const a of enviados) {
      const destino = [...p.responsaveis, ...(p.solicitante ? [p.solicitante] : [])].find((r) => r.usuarioId === a.pessoaId);
      linhas.push({ em: a.reservadoEm, texto: AVISO[a.tipo], quem: destino ? await nome(destino) : null });
    }
    for (const a of p.aprovacoes) {
      const via = a.via === "whatsapp" ? "pelo WhatsApp" : "pelo Admin";
      const motivo = a.justificativa ? `: ${mascararTexto(a.justificativa)}` : "";
      linhas.push({
        em: new Date(a.decididoEm),
        texto: `${a.decisao === "aprovada" ? "Liberou" : "Negou"} ${via}${motivo}`,
        quem: await nome({ organizationId: a.organizationId, usuarioId: a.userId }),
      });
    }
    if (p.status === "expirada" || (p.status === "aberta" && agora >= p.expiraEm)) linhas.push({ em: p.expiraEm, texto: POR_QUE_CAIU.prazo, quem: null });
    if (p.status === "substituida") {
      const encerradoEm = (await store.getTelaVermelha(p.organizationId, p.id))?.atualizadoEm;
      linhas.push({ em: encerradoEm ? new Date(encerradoEm) : agora, texto: POR_QUE_CAIU[p.motivoEncerramento ?? "conteudo_mudou"], quem: null });
    }
    if (virouPedidoDoCliente(p)) {
      linhas.push({ em: new Date(p.aprovacoes.at(-1)?.decididoEm ?? p.criadoEm), texto: "Conferência resolvida: um novo pedido foi aberto para o responsável do cliente.", quem: null });
    }
    if (execucao) {
      linhas.push({ em: execucao.iniciadaEm, texto: "Execução iniciada", quem: null });
      if (execucao.finalizadaEm) linhas.push({ em: execucao.finalizadaEm, texto: "Execução encerrada", quem: null });
    }
    return linhas.sort((a, b) => a.em.getTime() - b.em.getTime()).map((l) => ({ ...l, em: l.em.toISOString() }));
  }

  async function detalhar(c: Context, d: PedidoDetalhado): Promise<LiberacaoDetalhe> {
    const agora = now();
    const p = d.pedido;
    const ligada = (await liberacao.caminhoDaDecisao(p.organizationId)) === "whatsapp";
    const pessoas = leitorDePessoas(store);
    const resumo = await resumir(pessoas, d, ligada, agora);
    const aberto = p.status === "aberta" && agora < p.expiraEm;
    const operador = c.get("operadorResolvido");

    const naoDecide = async (): Promise<string | null> => {
      if (!aberto) return "Este pedido já foi encerrado.";
      if (ligada) return "Esta Organização decide pelo WhatsApp.";
      if (resumo.b2b) return "Pedido entre fazenda e fábrica só anda com a liberação pelo WhatsApp ligada.";
      if (operador?.tipo !== "equipe") return "Entre com o seu login para decidir.";
      return (await store.resolverNivelEfetivo(operador.ref, p.organizationId)) === 4 ? null : "Decidir exige Nível 4 nesta Organização.";
    };
    const naoReenvia = (): string | null => {
      if (!aberto) return "Este pedido já foi encerrado.";
      if (!ligada) return "A liberação pelo WhatsApp está desligada.";
      if (resumo.situacao === "sem_responsavel") return "Nenhum responsável tem número verificado para receber.";
      const ultimo = Math.max(0, ...d.avisos.filter((a) => a.tipo === "reenvio").map((a) => a.reservadoEm.getTime()));
      if (agora.getTime() - ultimo < INTERVALO_DE_REENVIO_MS) return "O aviso foi reenviado há menos de 10 minutos.";
      return operador?.tipo === "equipe" ? null : "Entre com o seu login para reenviar.";
    };
    const { texto, confirmacao } = lerResultado(d.execucao?.resultado ?? null);
    const [motivoDecidir, motivoReenviar] = [await naoDecide(), naoReenvia()];
    return {
      ...resumo,
      porQueTravou: POR_QUE_TRAVOU[p.motivo],
      campos: Object.entries(p.apresentacao).map(([chave, valor]) => ({ rotulo: rotulo(chave), valor: mascararTexto(String(valor)) })),
      resultado: texto === RESULTADO_AGUARDA_BANCO ? "A solicitação de pagamento foi criada; falta confirmar no aplicativo do banco." : texto && mascararTexto(texto),
      confirmacaoNoBanco: confirmacao,
      linhaDoTempo: await linhaDoTempo(pessoas, d, agora),
      acoes: {
        decidir: { pode: motivoDecidir === null, motivo: motivoDecidir },
        reenviar: { pode: motivoReenviar === null, motivo: motivoReenviar },
      },
    };
  }

  async function exigirPedido(orgId: string, id: string): Promise<PedidoDetalhado> {
    await requireOrg(orgId);
    const d = await liberacao.obterPedido(orgId, id);
    if (!d) throw new GovernanceError("NAO_ENCONTRADO", "Pedido não encontrado nesta Organização.");
    return d;
  }

  admin.get("/organizacoes/:orgId/liberacoes", ler("Listar pedidos de liberação"), async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const pedida = c.req.query("situacao");
    const filtro = pedida === undefined ? null : SituacaoLiberacaoSchema.safeParse(pedida);
    if (filtro && !filtro.success) throw new GovernanceError("ENTRADA_INVALIDA", "Situação desconhecida.");
    const agora = now();
    const ligada = (await liberacao.caminhoDaDecisao(orgId)) === "whatsapp";
    // Os abertos entram sempre, mesmo atrás de muitos encerrados mais novos.
    const linhas = new Map<string, PedidoDetalhado>();
    for (const d of await liberacao.listarPedidos(orgId, { status: "aberta", limite: LIMITE_ABERTOS })) linhas.set(d.pedido.id, d);
    for (const d of await liberacao.listarPedidos(orgId, { limite: LIMITE_RECENTES })) linhas.set(d.pedido.id, d);
    const pessoas = leitorDePessoas(store);
    const pedidos: LiberacaoResumo[] = [];
    for (const d of linhas.values()) pedidos.push(await resumir(pessoas, d, ligada, agora));
    pedidos.sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
    const contagens: LiberacoesResposta["contagens"] = {};
    for (const { situacao } of pedidos) contagens[situacao] = (contagens[situacao] ?? 0) + 1;
    const resposta: LiberacoesResposta = { ligada, pedidos: filtro ? pedidos.filter((p) => p.situacao === filtro.data) : pedidos, contagens };
    return c.json(resposta);
  });

  admin.get("/organizacoes/:orgId/liberacoes/:id", ler("Ver pedido de liberação"), async (c) =>
    c.json(await detalhar(c, await exigirPedido(c.req.param("orgId"), c.req.param("id")))),
  );

  admin.post(
    "/organizacoes/:orgId/liberacoes/:id/decidir",
    requireNivel(4, nivelDeps, { acao: "Decidir pedido de liberação", regra: "efetivo", organizationId: (c) => c.req.param("orgId")! }),
    async (c) => {
      const orgId = c.req.param("orgId");
      const operador = operadorIdentificado(c);
      const { decisao, justificativa } = await body(c, DecidirLiberacaoSchema);
      const { pedido } = await exigirPedido(orgId, c.req.param("id"));
      await exigirDecisaoPeloAdmin(store, orgId);
      const r = await liberacao.decidirPeloAdmin(orgId, { pedidoId: pedido.id, operador, decisao, ...(justificativa ? { justificativa } : {}) });
      switch (r.tipo) {
        case "nao_encontrado":
          throw new GovernanceError("NAO_ENCONTRADO", "Pedido não encontrado nesta Organização.");
        case "decide_no_whatsapp":
          throw new GovernanceError("CONFLITO", "Esta Organização decide pelo WhatsApp. O responsável responde no privado do Max.");
        case "b2b_parado":
          throw new GovernanceError("CONFLITO", "Pedido entre fazenda e fábrica só anda com a liberação pelo WhatsApp ligada.");
        case "sem_permissao":
          throw new GovernanceError("NAO_AUTORIZADO", "Seu cadastro não permite decidir pedidos desta Organização.");
        case "encerrado":
          throw new GovernanceError("CONFLITO", "Este pedido já foi encerrado. Atualize a página para ver o que houve.");
        case "liberado":
        case "negado": {
          // A decisão já vale: falha de aviso ou de execução aparece no detalhe, não como erro da decisão.
          const desfecho = r.tipo === "liberado" && !r.proximo ? await executor.executar(orgId, pedido.id) : null;
          await Promise.allSettled([avisos.decisao(orgId, r.pedido, operador), ...(desfecho ? [avisos.resultado(orgId, desfecho)] : [])]);
          break;
        }
        case "falta_outra":
          break;
      }
      return c.json(await detalhar(c, await exigirPedido(orgId, pedido.id)));
    },
  );

  admin.post(
    "/organizacoes/:orgId/liberacoes/:id/reenviar-aviso",
    requireNivel(2, nivelDeps, { acao: "Reenviar aviso de liberação", nivelNaInterna: 2, organizationId: (c) => c.req.param("orgId")! }),
    async (c) => {
      const orgId = c.req.param("orgId");
      const operador = operadorIdentificado(c);
      const { pedido } = await exigirPedido(orgId, c.req.param("id"));
      if ((await liberacao.caminhoDaDecisao(orgId)) === "admin") {
        throw new GovernanceError("CONFLITO", "A liberação pelo WhatsApp está desligada nesta Organização: não há aviso para reenviar.");
      }
      if (!(await avisos.reenviar(orgId, pedido.id, operador.usuarioId))) {
        throw new GovernanceError("CONFLITO", "O aviso não foi reenviado: o pedido já encerrou ou o último reenvio tem menos de 10 minutos.");
      }
      return c.json(await detalhar(c, await exigirPedido(orgId, pedido.id)));
    },
  );

  async function configuracao(orgId: string): Promise<ConfiguracaoLiberacaoResposta> {
    const agora = now();
    const config = await liberacao.lerConfiguracao(orgId);
    const pessoas = leitorDePessoas(store);
    const responsaveis: ConfiguracaoLiberacaoResposta["responsaveis"] = [];
    for (const [papel, refs] of Object.entries(config.responsaveis) as [PapelResponsavel, RefPessoa[]][]) {
      for (const ref of refs) {
        const u = await pessoas.usuario(ref);
        responsaveis.push({ papel, pessoa: resumirPessoa(ref.usuarioId, u), organizationId: ref.organizationId, verificado: u !== null && numeroVerificado(u) });
      }
    }
    const internas = (await store.listAllOrganizacoes()).filter((o) => o.tipo === "interna" && o.ativa).map((o) => o.id);
    const candidatos: ConfiguracaoLiberacaoResposta["candidatos"] = [];
    for (const org of new Set([orgId, ...internas])) {
      for (const u of await store.listUsuarios(org)) {
        const nivel = u.ativo ? ((await store.resolverNivelEfetivo({ userId: u.id, organizationId: org }, orgId)) ?? 0) : 0;
        if (nivel < 2) continue;
        candidatos.push({ pessoa: resumirPessoa(u.id, u), organizationId: org, interna: internas.includes(org), nivel, verificado: numeroVerificado(u) });
      }
    }
    const abertos = await liberacao.listarPedidos(orgId, { status: "aberta", limite: LIMITE_ABERTOS });
    return {
      ligada: config.ligada,
      responsaveis,
      candidatos,
      limiteCentavos: config.limiteCentavos,
      prazos: config.prazos,
      impedimentos: await descreverImpedimentos(pessoas, await liberacao.impedimentosParaLigar(orgId)),
      abertos: abertos.filter((d) => agora < d.pedido.expiraEm).length,
    };
  }

  admin.get("/organizacoes/:orgId/liberacao/configuracao", ler("Ver regras da liberação"), async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    return c.json(await configuracao(orgId));
  });

  admin.put("/organizacoes/:orgId/liberacao/chave", requireNivel(4, nivelDeps, { acao: "Ligar ou desligar a liberação pelo WhatsApp" }), async (c) => {
    const orgId = c.req.param("orgId");
    const operador = operadorIdentificado(c);
    const { ligada } = await body(c, ChaveLiberacaoSchema);
    await requireOrg(orgId);
    const r = await liberacao.definirChave(orgId, { ligada, operador, responsaveis: await responsaveisDosAbertos(store, orgId) });
    if (!r.ok) {
      const impedimentos = await descreverImpedimentos(leitorDePessoas(store), r.impedimentos);
      return c.json({ error: "CONFLITO", mensagem: "Ainda não dá para ligar a liberação pelo WhatsApp.", impedimentos }, 409);
    }
    await avisarCaidos(avisos, r.caidos);
    return c.json(await configuracao(orgId));
  });
}
