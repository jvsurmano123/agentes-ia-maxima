/**
 * O que a pessoa faz com as próprias ações: concluir com prova, pedir prazo, passar adiante e responder a pedidos.
 * Toda decisão roda dentro de `store.acoes.mutar`, síncrona e com a Organização travada; arquivo, modelo e aviso
 * ficam fora dela. Aviso a outra pessoa sai só pela função recebida.
 */
import { acaoAberta, donoDaAcao, nivelMaximoDosPapeis, type EdicaoAcoes, type GovernanceStore, type UsuarioRecord } from "@maxima/governance-db";
import {
  provaConclui,
  type AcaoPlano,
  type AcaoRef,
  type FichaOrganizacao,
  type InboundChannelMessage,
  type MotivoDuvida,
  type PedidoAcao,
  type ProvaAcao,
  type TipoProvaCombinada,
} from "@maxima/shared-types";
import { formatarDataHora, limparCampo } from "../conversa/texto.js";
import { carregarFicha } from "../metodologia/ficha.js";
import { atualizarAcaoNaEdicao, fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import type { Porteiro } from "../porteiro/porta.js";
import { codigoDaAcao } from "./comandos.js";
import type { GuardaDeProvas } from "./guarda.js";
import { cargoDe, gestorDe, NIVEL_DE_GESTOR, superioresDe } from "./pessoas.js";
import { capturarProva, idDaMensagem, perguntarAoModelo, type BaixarMidia, type DuvidaDoModelo, type FalhaDoArquivo } from "./prova.js";
import { TEXTOS_DE_ACAO } from "./textos.js";

export interface AvisoDeAcao {
  organizationId: string;
  usuarioId: string;
  acao: AcaoRef;
  texto: string;
  /** Uma linha, para quando o aviso espera e sai junto com outros. */
  assunto: string;
  chave: string;
  correlationId: string;
}
/** `false` = com certeza não chega agora: a resposta não pode dizer que avisou. */
export type AvisarPessoa = (aviso: AvisoDeAcao) => Promise<boolean>;

/** Aviso pela única porta de saída. Fora do horário fica adiado e sai depois. */
export const avisoPeloPorteiro =
  (porteiro: Pick<Porteiro, "enviar">): AvisarPessoa =>
  async ({ organizationId, usuarioId, acao, texto, assunto, chave, correlationId }) => {
    const r = await porteiro.enviar({
      organizationId,
      classe: "aviso_sistema",
      destino: { tipo: "pessoa", usuarioId },
      conteudo: { texto, assunto },
      sensivel: false,
      nivelMinimo: 0,
      chaveIdempotencia: chave,
      origem: `acao:${acao.planoId}/${acao.acaoId}`,
      correlationId,
    });
    return r.tipo === "enviado" || r.tipo === "adiado" || (r.tipo === "duplicado" && r.entrega !== "falhou");
  };

export interface DepsDoServico {
  store: GovernanceStore;
  guarda: GuardaDeProvas;
  baixarMidia: BaixarMidia;
  avisar: AvisarPessoa;
  duvidaDoModelo?: DuvidaDoModelo;
}

/** Quem age, já resolvido pelo telefone cadastrado, e a Organização das ações. */
export interface QuemAge {
  organizationId: string;
  usuarioId: string;
  /** Organização do cadastro; é outra quando a equipe Máxima atende uma fazenda. */
  organizacaoDaPessoa: string;
  nome: string;
  correlationId: string;
  agora: Date;
}

export interface AcaoDaPessoa {
  ref: AcaoRef;
  codigo: number;
  acao: AcaoPlano;
  tipoProva: TipoProvaCombinada;
}

export interface CadastroDaOrganizacao {
  ficha: FichaOrganizacao | null;
  fuso: string;
  usuarios: UsuarioRecord[];
}

export async function lerCadastro(store: GovernanceStore, organizationId: string): Promise<CadastroDaOrganizacao> {
  const [{ org, ficha }, usuarios] = await Promise.all([carregarFicha(store, organizationId), store.listUsuarios(organizationId)]);
  return { ficha, fuso: fusoDaOrganizacao(org?.parametrosMetodologia), usuarios };
}

/** Nível relido do banco: o da conversa pode ser de outra Organização. */
export async function nivelNaOrganizacao(store: GovernanceStore, quem: Pick<QuemAge, "usuarioId" | "organizacaoDaPessoa">, organizationId: string): Promise<number> {
  if (quem.organizacaoDaPessoa === organizationId) return nivelMaximoDosPapeis(await store.listPapeisDoUsuario(organizationId, quem.usuarioId));
  return (await store.resolverNivelEfetivo({ userId: quem.usuarioId, organizationId: quem.organizacaoDaPessoa }, organizationId)) ?? 0;
}

/** Gestor da pessoa, com o nível de cada superior relido do banco. */
export async function acharGestor(store: GovernanceStore, organizationId: string, usuarioId: string, { ficha, usuarios }: CadastroDaOrganizacao): Promise<string | null> {
  const niveis = new Map<string, number>();
  for (const id of superioresDe(usuarioId, ficha, usuarios)) niveis.set(id, await nivelNaOrganizacao(store, { usuarioId: id, organizacaoDaPessoa: organizationId }, organizationId));
  return gestorDe(usuarioId, ficha, usuarios.map(({ id, ativo }) => ({ id, ativo, nivel: niveis.get(id) ?? 0 })));
}

/** Todas as ações abertas da Organização, com código e dono confirmado (`null` = ninguém confirmou de quem é). */
export async function acoesAbertas(
  store: GovernanceStore,
  organizationId: string,
  usuarios: readonly UsuarioRecord[],
  agora: Date,
): Promise<(AcaoDaPessoa & { dono: string | null })[]> {
  const planos = (await store.acoes.listarRetratos(organizationId)).filter((p) => p.acoes.some(acaoAberta));
  if (planos.length === 0) return [];
  const detalhes = await store.acoes.detalhes(organizationId, planos.map((p) => p.id), agora);
  const porAcao = new Map(detalhes.map((d) => [`${d.planoId}/${d.acaoId}`, d]));
  return planos.flatMap((p) =>
    p.acoes.filter(acaoAberta).flatMap((acao) => {
      const d = porAcao.get(`${p.id}/${acao.id}`);
      if (!d) return [];
      return [{ ref: { planoId: p.id, acaoId: acao.id }, codigo: d.codigo, acao, tipoProva: d.tipoProva, dono: donoDaAcao(acao, d, usuarios) }];
    }),
  );
}

/** Ação aberta pelo código, com o dono de agora. `null` = não existe ou já foi encerrada. */
export async function acaoPorCodigo(store: GovernanceStore, organizationId: string, codigo: number, usuarios: readonly UsuarioRecord[]): Promise<(AcaoDaPessoa & { dono: string | null }) | null> {
  const d = await store.acoes.acaoPorCodigo(organizationId, codigo);
  if (!d) return null;
  const [plano] = await store.acoes.listarRetratos(organizationId, { planoId: d.planoId });
  const acao = plano?.acoes.find((a) => a.id === d.acaoId);
  if (!acao || !acaoAberta(acao)) return null;
  return { ref: { planoId: d.planoId, acaoId: d.acaoId }, codigo, acao, tipoProva: d.tipoProva, dono: donoDaAcao(acao, d, usuarios) };
}

const autor = (q: QuemAge) => ({ correlationId: q.correlationId, userId: q.usuarioId, agentId: null, nome: q.nome });
const nomeDe = (id: string | null, usuarios: readonly UsuarioRecord[]): string => usuarios.find((u) => u.id === id)?.nome ?? "a equipe Máxima";

/** A pessoa ainda é dona desta ação aberta? Conferido dentro da mudança, com o estado relido. */
const ehMinha = (e: EdicaoAcoes, ref: AcaoRef, usuarioId: string): boolean => {
  const acao = e.acao(ref);
  return acao !== undefined && acaoAberta(acao) && e.dono(ref) === usuarioId;
};

function trocarDono(e: EdicaoAcoes, ref: AcaoRef, para: string, por: string, { ficha, usuarios }: CadastroDaOrganizacao): number {
  const cargo = cargoDe(para, ficha);
  const { plano } = atualizarAcaoNaEdicao(e, ref.planoId, ref.acaoId, { quem: { nome: nomeDe(para, usuarios), usuarioId: para, ...(cargo ? { cargo } : {}) } });
  e.confirmarDono(ref, para, por);
  return plano.versao;
}

// ---------------------------------------------------------------------------
// Resultados
// ---------------------------------------------------------------------------
/** `gestor: null` = sem gestor cadastrado: exceção da equipe Máxima. */
export interface PedidoFeito {
  tipo: "pedido";
  gestor: string | null;
  avisado: boolean;
}
export type ResultadoDaProva = { tipo: "concluida" } | { tipo: "recusada" } | { tipo: "nao_encontrada" } | { tipo: "arquivo"; motivo: FalhaDoArquivo } | PedidoFeito;
export type ResultadoDaMudanca = { tipo: "feita"; avisado: boolean } | { tipo: "nao_encontrada" } | PedidoFeito;
export type ResultadoDaDecisao =
  | { tipo: "nao_encontrado" }
  | { tipo: "encerrado" }
  | { tipo: "decidido"; pedido: PedidoAcao; solicitante: string; avisado: boolean };

const DUVIDAS: Readonly<Record<MotivoDuvida, string>> = {
  tipo_diferente: "não é o tipo de prova combinado",
  tipo_indefinido: "não sei conferir sozinho o que foi combinado",
  repetida: "já foi usada em outra ação",
  anterior: "é de antes de a ação existir",
  modelo: "o conteúdo pode não ser desta ação",
};
const NOME_DO_TIPO: Readonly<Record<ProvaAcao["tipo"], string>> = { foto: "foto", documento: "documento", audio: "áudio", numero: "número", texto: "texto" };

function mudancaDoPedido(p: PedidoAcao, usuarios: readonly UsuarioRecord[]) {
  if (p.valor.quando) return { tipo: "prazo" as const, novoPrazo: p.valor.quando };
  return p.valor.paraUsuarioId ? { tipo: "passar" as const, para: nomeDe(p.valor.paraUsuarioId, usuarios) } : { tipo: "prova" as const };
}

/** O pedido como o gestor lê, no aviso e em `mostrar`. */
export function textoDoPedido(
  pedido: PedidoAcao,
  d: { codigo: number; acao: AcaoPlano; prova: ProvaAcao | null; cadastro: CadastroDaOrganizacao },
): string {
  const { usuarios, fuso } = d.cadastro;
  const texto = TEXTOS_DE_ACAO.pedido_ao_gestor({
    acao: d.codigo,
    pedido: pedido.codigo,
    solicitante: nomeDe(pedido.solicitanteId, usuarios),
    descricao: d.acao.oQue,
    mudanca: mudancaDoPedido(pedido, usuarios),
    duvida: d.prova && d.prova.duvidas.map((x) => DUVIDAS[x]).join("; "),
  });
  if (!d.prova) return texto;
  const conteudo = d.prova.texto ? `: "${limparCampo(d.prova.texto, 100)}"` : "";
  return `${texto}\nProva: ${NOME_DO_TIPO[d.prova.tipo]} de ${formatarDataHora(new Date(d.prova.mensagemEm), fuso)}${conteudo}`;
}

/** Avisa o gestor de um pedido. A chave é do pedido: repetir a mensagem de quem pediu não avisa de novo. */
async function avisarGestor(
  deps: DepsDoServico,
  quem: QuemAge,
  pedido: PedidoAcao,
  d: { codigo: number; acao: AcaoPlano; prova: ProvaAcao | null; cadastro: CadastroDaOrganizacao },
): Promise<PedidoFeito> {
  if (!pedido.gestorId) return { tipo: "pedido", gestor: null, avisado: false };
  const avisado = await deps
    .avisar({
      organizationId: quem.organizationId,
      usuarioId: pedido.gestorId,
      acao: { planoId: pedido.planoId, acaoId: pedido.acaoId },
      texto: textoDoPedido(pedido, d),
      assunto: `${quem.nome} espera sua resposta sobre a ${codigoDaAcao(d.codigo)}`,
      chave: `acoes:pedido:${pedido.id}`,
      correlationId: quem.correlationId,
    })
    .catch(() => false);
  return { tipo: "pedido", gestor: nomeDe(pedido.gestorId, d.cadastro.usuarios), avisado };
}

// ---------------------------------------------------------------------------
// Concluir com prova
// ---------------------------------------------------------------------------
/**
 * Liga a mensagem original à ação. Sem dúvida, conclui; com dúvida, o gestor confere e a ação segue aberta. A mesma
 * mensagem, reenviada, devolve o que já aconteceu.
 */
export async function concluirComProva(
  deps: DepsDoServico,
  quem: QuemAge,
  alvo: Pick<AcaoDaPessoa, "ref" | "codigo" | "acao">,
  original: { msg: InboundChannelMessage; texto: string | null },
): Promise<ResultadoDaProva> {
  const { store } = deps;
  const { organizationId: org, usuarioId, agora } = quem;
  const { ref } = alvo;
  const cadastro = await lerCadastro(store, org);
  const daMensagem = (p: ProvaAcao) =>
    p.acaoId === ref.acaoId && p.usuarioId === usuarioId && p.sessao === original.msg.sessionId && p.providerMessageId === idDaMensagem(original.msg);
  let prova = (await store.acoes.listarProvas(org, ref.planoId)).find(daMensagem);
  let pedido: PedidoAcao | null = null;

  if (!prova) {
    const capturada = await capturarProva(deps, org, original.msg, original.texto);
    if (!capturada.ok) return { tipo: "arquivo", motivo: capturada.motivo };
    const { dados, arquivo } = capturada;
    const duvidaDoModelo = await perguntarAoModelo(deps.duvidaDoModelo, {
      acao: alvo.acao.oQue,
      combinado: alvo.acao.evidenciaEsperada ?? null,
      tipo: dados.tipo,
      texto: dados.texto ?? null,
      arquivo,
    });
    const gestorId = await acharGestor(store, org, usuarioId, cadastro);
    const provaIgual = { sessao: dados.sessao, providerMessageId: dados.providerMessageId, sha256: dados.sha256 ?? null };
    const gravado = await store.acoes.mutar(org, { autor: autor(quem), agora, planoIds: [ref.planoId], provaIgual }, (e) => {
      if (!ehMinha(e, ref, usuarioId)) {
        // Outra instância já tratou esta mesma mensagem.
        const anterior = e.provas(ref).find(daMensagem);
        return anterior ? { prova: anterior, pedido: null } : null;
      }
      const { prova: registrada } = e.registrarProva({ ...dados, ...ref, usuarioId, duvidaDoModelo });
      if (provaConclui(registrada)) {
        const evidencia = `${NOME_DO_TIPO[registrada.tipo]} de ${formatarDataHora(new Date(registrada.mensagemEm), cadastro.fuso)}`;
        atualizarAcaoNaEdicao(e, ref.planoId, ref.acaoId, { status: "concluida", evidencia });
        return { prova: registrada, pedido: null };
      }
      const aberto = registrada.situacao === "em_analise" ? e.pedir({ ...ref, tipo: "prova", provaId: registrada.id, solicitanteId: usuarioId, gestorId, fuso: cadastro.fuso }).pedido : null;
      return { prova: registrada, pedido: aberto };
    });
    if (!gravado) return { tipo: "nao_encontrada" };
    ({ prova, pedido } = gravado);
  }

  if (prova.situacao === "aceita") return { tipo: "concluida" };
  if (prova.situacao === "recusada") return { tipo: "recusada" };
  const provaId = prova.id;
  pedido ??= (await store.acoes.listarPedidos(org, { planoId: ref.planoId, status: "aberto" })).find((p) => p.valor.provaId === provaId) ?? null;
  if (!pedido) return { tipo: "nao_encontrada" };
  return avisarGestor(deps, quem, pedido, { ...alvo, prova, cadastro });
}

// ---------------------------------------------------------------------------
// Prazo e repasse
// ---------------------------------------------------------------------------
/** `dia` já conferido por `lerData`. Com Nível 2 vale na hora; senão o gestor responde e nada muda até lá. */
export async function pedirPrazo(deps: DepsDoServico, quem: QuemAge, alvo: Pick<AcaoDaPessoa, "ref" | "codigo" | "acao">, dia: string): Promise<ResultadoDaMudanca> {
  const { store } = deps;
  const { organizationId: org, usuarioId, agora } = quem;
  const { ref } = alvo;
  const cadastro = await lerCadastro(store, org);
  const decide = (await nivelNaOrganizacao(store, quem, org)) >= NIVEL_DE_GESTOR;
  const gestorId = decide ? null : await acharGestor(store, org, usuarioId, cadastro);
  const r = await store.acoes.mutar(org, { autor: autor(quem), agora, planoIds: [ref.planoId] }, (e) => {
    if (!ehMinha(e, ref, usuarioId)) return "nao_encontrada" as const;
    if (e.acao(ref)?.quando === dia) return "feita" as const;
    if (!decide) return e.pedir({ ...ref, tipo: "prazo", quando: dia, solicitanteId: usuarioId, gestorId, fuso: cadastro.fuso }).pedido;
    atualizarAcaoNaEdicao(e, ref.planoId, ref.acaoId, { quando: dia });
    return "feita" as const;
  });
  if (typeof r === "string") return r === "feita" ? { tipo: "feita", avisado: true } : { tipo: r };
  return avisarGestor(deps, quem, r, { ...alvo, prova: null, cadastro });
}

/**
 * Passa a ação para outro usuário ativo. Com Nível 2 vale na hora, e vale também para a ação que ficou sem dono
 * confirmado: é assim que se diz de quem ela é.
 */
export async function passarAdiante(deps: DepsDoServico, quem: QuemAge, alvo: Pick<AcaoDaPessoa, "ref" | "codigo" | "acao">, paraUsuarioId: string): Promise<ResultadoDaMudanca> {
  const { store } = deps;
  const { organizationId: org, usuarioId, agora } = quem;
  const { ref } = alvo;
  const cadastro = await lerCadastro(store, org);
  const decide = (await nivelNaOrganizacao(store, quem, org)) >= NIVEL_DE_GESTOR;
  const gestorId = decide ? null : await acharGestor(store, org, usuarioId, cadastro);
  const r = await store.acoes.mutar(org, { autor: autor(quem), agora, planoIds: [ref.planoId] }, (e) => {
    const acao = e.acao(ref);
    const semDono = decide && acao !== undefined && acaoAberta(acao) && e.dono(ref) === null;
    if (!semDono && !ehMinha(e, ref, usuarioId)) return null;
    if (decide) return trocarDono(e, ref, paraUsuarioId, usuarioId, cadastro);
    return e.pedir({ ...ref, tipo: "passar", paraUsuarioId, solicitanteId: usuarioId, gestorId, fuso: cadastro.fuso }).pedido;
  });
  if (r === null) return { tipo: "nao_encontrada" };
  if (typeof r !== "number") return avisarGestor(deps, quem, r, { ...alvo, prova: null, cadastro });
  if (paraUsuarioId === usuarioId) return { tipo: "feita", avisado: true };
  return { tipo: "feita", avisado: await avisarQuemRecebeu(deps, quem, { ...alvo, para: paraUsuarioId, de: quem.nome, versao: r }) };
}

async function avisarQuemRecebeu(
  deps: DepsDoServico,
  quem: QuemAge,
  d: Pick<AcaoDaPessoa, "ref" | "codigo" | "acao"> & { para: string; de: string; versao: number },
): Promise<boolean> {
  return deps
    .avisar({
      organizationId: quem.organizationId,
      usuarioId: d.para,
      acao: d.ref,
      texto: TEXTOS_DE_ACAO.recebeu_acao({ acao: d.codigo, de: d.de, descricao: d.acao.oQue, prazo: d.acao.quando }),
      assunto: `${d.de} passou a ${codigoDaAcao(d.codigo)} para você`,
      chave: `acoes:repasse:${d.ref.planoId}:${d.ref.acaoId}:${d.versao}`,
      correlationId: quem.correlationId,
    })
    .catch(() => false);
}

// ---------------------------------------------------------------------------
// Resposta do gestor
// ---------------------------------------------------------------------------
/**
 * Aceita ou recusa, uma vez só. Responde o gestor do pedido, se ainda tiver Nível 2. O pedido sem gestor é exceção:
 * só a equipe Máxima, com Nível 2 naquela Organização. Ninguém decide o próprio pedido.
 */
export async function decidirPedido(deps: DepsDoServico, quem: QuemAge, codigo: number, resposta: { aceita: boolean; motivo: string | null }): Promise<ResultadoDaDecisao> {
  const { store } = deps;
  const { organizationId: org, usuarioId, agora } = quem;
  const lido = await store.acoes.pedidoPorCodigo(org, codigo);
  const daMaxima = quem.organizacaoDaPessoa !== org;
  if (!lido || (lido.gestorId === null ? !daMaxima : lido.gestorId !== usuarioId)) return { tipo: "nao_encontrado" };
  if ((await nivelNaOrganizacao(store, quem, org)) < NIVEL_DE_GESTOR) return { tipo: "nao_encontrado" };
  const cadastro = await lerCadastro(store, org);
  const ref: AcaoRef = { planoId: lido.planoId, acaoId: lido.acaoId };

  const r = await store.acoes.mutar(org, { autor: autor(quem), agora, planoIds: [ref.planoId] }, (e) => {
    const acao = e.acao(ref);
    const d = e.decidir(codigo, { por: usuarioId, aceita: resposta.aceita, fuso: cadastro.fuso, ...(resposta.motivo ? { motivo: resposta.motivo } : {}) });
    if (!d.ok) return { d, versao: 0, acao, codigoDaAcao: e.detalhe(ref)?.codigo };
    let versao = 0;
    if (resposta.aceita) {
      const { quando, paraUsuarioId, provaId } = d.pedido.valor;
      if (quando) atualizarAcaoNaEdicao(e, ref.planoId, ref.acaoId, { quando });
      if (paraUsuarioId) versao = trocarDono(e, ref, paraUsuarioId, usuarioId, cadastro);
      if (provaId) atualizarAcaoNaEdicao(e, ref.planoId, ref.acaoId, { status: "concluida", evidencia: `prova conferida por ${quem.nome}` });
    }
    return { d, versao, acao, codigoDaAcao: e.detalhe(ref)?.codigo };
  });

  const { d, acao } = r;
  if (!d.ok && d.motivo !== "caiu") return { tipo: d.motivo === "ja_decidido" ? "encerrado" : "nao_encontrado" };
  if (!("pedido" in d) || !acao || r.codigoDaAcao === undefined) return { tipo: "encerrado" };
  const { pedido } = d;
  const mudanca = mudancaDoPedido(pedido, cadastro.usuarios);
  const base = { acao: r.codigoDaAcao, gestor: quem.nome };
  const texto = !d.ok
    ? textoDoPedidoCaido(r.codigoDaAcao)
    : resposta.aceita
      ? TEXTOS_DE_ACAO.pedido_aceito({ ...base, mudanca })
      : TEXTOS_DE_ACAO.pedido_recusado({ ...base, motivo: resposta.motivo });
  const avisado = await deps
    .avisar({
      organizationId: org,
      usuarioId: pedido.solicitanteId,
      acao: ref,
      texto,
      assunto: `Resposta do seu pedido na ${codigoDaAcao(r.codigoDaAcao)}`,
      chave: `acoes:resposta:${pedido.id}`,
      correlationId: quem.correlationId,
    })
    .catch(() => false);
  if (!d.ok) return { tipo: "encerrado" };
  const solicitante = nomeDe(pedido.solicitanteId, cadastro.usuarios);
  if (resposta.aceita && pedido.valor.paraUsuarioId) {
    await avisarQuemRecebeu(deps, quem, { ref, codigo: r.codigoDaAcao, acao, para: pedido.valor.paraUsuarioId, de: solicitante, versao: r.versao });
  }
  return { tipo: "decidido", pedido, solicitante, avisado };
}

export const textoDoPedidoCaido = (codigo: number): string =>
  `Seu pedido na *${codigoDaAcao(codigo)}* não vale mais: a ação mudou antes da resposta. Se ainda precisar, peça de novo.`;
