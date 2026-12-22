/**
 * Montagem comum dos testes da conversa da liberação: store em memória real, relógio injetado e falsos que
 * respeitam os contratos do porteiro e do executor. Sem rede. Telefones, nomes e valores fictícios.
 */
import crypto, { randomBytes, randomInt, randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import {
  type ConfiguracaoProposta,
  type GovernanceStore,
  InMemoryGovernanceStore,
  type NovoPedido,
  type Pedido,
  type RefPessoa,
  type Responsavel,
  type ResultadoExecucao,
} from "@maxima/governance-db";
import type { InboundChannelMessage } from "@maxima/shared-types";
import type { EntradaDaConversa, PessoaDaConversa } from "../conversa/contrato.js";
import { criarAvisos } from "../liberacao/avisar.js";
import type { ExecutorDeLiberacao } from "../liberacao/contrato.js";
import { type DepsDoLeitor, lerLiberacao } from "../liberacao/leitor.js";
import { rodarPrazos } from "../liberacao/prazos.js";
import { HORARIO_PADRAO, type PedidoDeEnvio, PedidoDeEnvioSchema } from "../porteiro/contrato.js";
import { decidirEnvio } from "../porteiro/decidir.js";
import type { Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";

/**
 * O sorteio do código (31 símbolos) alterna número e letra. Sem isso, 1 em cada 200 códigos sai só com números,
 * a gramática o lê como conversa e o teste falha ao acaso.
 */
const sortear = crypto.randomInt.bind(crypto) as (min: number, max?: number) => number;
let par = false;
crypto.randomInt = ((min: number, max?: number) => {
  if (min !== 31 || max !== undefined) return max === undefined ? sortear(min) : sortear(min, max);
  par = !par;
  return par ? sortear(0, 8) : sortear(8, 31);
}) as typeof crypto.randomInt;
syncBuiltinESMExports();

export const MIN = 60_000;
export const HORA = 60 * MIN;
export const DIA = 24 * HORA;
/** 2 de dezembro de 2026, 9h em São Paulo. */
const INICIO = new Date("2026-12-02T12:00:00.000Z");
const SESSAO = "numero-maxima";

export interface Pessoa extends RefPessoa {
  nome: string;
  telefone: string;
}
export interface Saida {
  para: string;
  texto: string;
  pedido: PedidoDeEnvio;
}
type Canal = "aceita" | "falhou" | "incerta";

export const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });

/** Porteiro de mentira sobre `store.envios` e a decisão real: horário, repetição da chave e veto são de verdade. */
function porteiroFalso(store: GovernanceStore, agora: () => Date) {
  const saidas: Saida[] = [];
  /** O que o canal responde às próximas entregas. Vazio = aceita. */
  const canal: Canal[] = [];
  /** Queda do processo: `antes` do canal ou `depois` dele, sem que ninguém receba a resposta. */
  const quedas: ("antes" | "depois")[] = [];

  const enviar: Porteiro["enviar"] = async (pedido, ganchos): Promise<ResultadoDoPorteiro> => {
    const queda = quedas.shift();
    if (queda === "antes") throw new Error("processo caiu");
    if (!PedidoDeEnvioSchema.safeParse(pedido).success || pedido.destino.tipo !== "pessoa") {
      return { tipo: "bloqueado", envioId: null, motivo: "conteudo_invalido" };
    }
    const org = pedido.organizationId;
    const { usuarioId, organizacaoDaPessoa: daPessoa = org } = pedido.destino;
    const usuario = await store.getUsuario(daPessoa, usuarioId);
    const nivel = (await store.resolverNivelEfetivo({ organizationId: daPessoa, userId: usuarioId }, org)) ?? 0;
    const reserva = await store.envios.reservarEnvio(
      org,
      {
        chaveIdempotencia: pedido.chaveIdempotencia,
        classe: pedido.classe,
        origem: pedido.origem,
        correlationId: pedido.correlationId,
        destino: { tipo: "pessoa", id: usuarioId },
        pessoa: { id: usuarioId, organizationId: daPessoa },
        sensivel: pedido.sensivel,
        nivelMinimo: pedido.nivelMinimo,
        referencia: pedido.referencia ?? null,
        conteudo: { texto: pedido.conteudo.texto },
        valeAte: pedido.valeAte ?? new Date(agora().getTime() + DIA),
        agora: agora(),
      },
      (estado) => {
        const d = decidirEnvio(
          pedido,
          {
            operadorAutenticado: false,
            registroAnterior: null,
            destino: usuario ? { tipo: "pessoa", ativo: usuario.ativo, temNumero: Boolean(usuario.telefoneWhatsapp), nivel } : null,
            chatEhGrupo: false,
            preferencia: estado.preferencia,
            horario: HORARIO_PADRAO,
            enviosNaUltimaHora: estado.enviosNaUltimaHora,
          },
          agora(),
        );
        return { efetivo: true, decisao: d };
      },
    );
    const { envio } = reserva;
    if (reserva.tipo === "adiado") return { tipo: "adiado", envioId: envio.id, ate: envio.adiadoAte!, motivo: envio.motivo! };
    if (reserva.tipo === "bloqueado") return { tipo: "bloqueado", envioId: envio.id, motivo: envio.motivo! };
    if (reserva.tipo === "duplicado") return { tipo: "duplicado", envioId: envio.id, entrega: envio.entrega };
    if (reserva.tipo === "registrado") return { tipo: "registrado", envioId: envio.id };
    if (!(await store.envios.iniciarEntrega(org, envio.id, agora()))) return { tipo: "duplicado", envioId: envio.id, entrega: "enviando" };
    if (ganchos?.autorizar && !(await ganchos.autorizar())) {
      await store.envios.concluirEntrega(org, envio.id, { tipo: "cancelada", motivo: "vetada" }, agora());
      return { tipo: "cancelado", envioId: envio.id, motivo: "vetada" };
    }
    await ganchos?.aoComecar?.();
    const resposta = canal.shift() ?? "aceita";
    if (resposta !== "falhou") saidas.push({ para: usuario!.nome, texto: pedido.conteudo.texto, pedido });
    const providerMessageId = `ENVIADA${saidas.length}`;
    await store.envios.concluirEntrega(
      org,
      envio.id,
      resposta === "aceita" ? { tipo: "aceita", sessao: SESSAO, providerMessageId } : { tipo: resposta },
      agora(),
    );
    if (queda === "depois") throw new Error("processo caiu");
    if (resposta === "aceita") return { tipo: "enviado", envioId: envio.id, sessao: SESSAO, providerMessageId };
    return resposta === "falhou" ? { tipo: "falhou", envioId: envio.id, erro: "recusado" } : { tipo: "incerto", envioId: envio.id };
  };
  return { enviar, saidas, canal, quedas };
}

/** Executor de mentira: reserva e conclui no store, e só troca a ferramenta por `ferramenta`. */
function executorFalso(store: GovernanceStore, agora: () => Date) {
  const chamadas: string[] = [];
  const estado = { ferramenta: async (): Promise<ResultadoExecucao> => ({ situacao: "concluido", resultado: "PROT-77" }) };
  const executar: ExecutorDeLiberacao["executar"] = async (org, pedidoId) => {
    const reserva = await store.liberacao.reservarExecucao(org, pedidoId, new Date(agora().getTime() + 5 * MIN));
    if (!reserva) return null;
    if (reserva.tipo === "encerrada") return { pedido: reserva.pedido, execucao: reserva.execucao };
    chamadas.push(pedidoId);
    await store.liberacao.finalizarExecucao(org, pedidoId, await estado.ferramenta());
    const { pedido, execucao } = (await store.liberacao.obterPedido(org, pedidoId))!;
    return { pedido, execucao: execucao! };
  };
  return { executar, chamadas, estado };
}

export type Mundo = Awaited<ReturnType<typeof criarMundo>>;

export async function criarMundo() {
  let relogio = new Date(INICIO.getTime() - DIA);
  const agora = () => relogio;
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: agora });
  const maxima = (await store.createOrganizacao({ slug: "maxima-teste", nome: "Máxima de teste", tipo: "interna" })).id;
  const org = (await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const outraOrg = (await store.createOrganizacao({ slug: "outra-teste", nome: "Outra Fazenda", tipo: "cliente" })).id;
  const papel = async (o: string, nivelPermissao: 1 | 2 | 4) => (await store.createPapel(o, { nome: `Papel ${nivelPermissao}`, nivelPermissao })).id;
  const papeis = { dono: await papel(org, 4), gerente: await papel(org, 2), campo: await papel(org, 1), maxima: await papel(maxima, 4), outra: await papel(outraOrg, 4) };
  let numero = 90_000_000 + randomInt(1_000_000);
  const novoTelefone = () => `55009${String(++numero).slice(-8)}`;
  const pessoa = async (o: string, nome: string, papelId?: string): Promise<Pessoa> => {
    const telefone = novoTelefone();
    const { id } = await store.createUsuario(o, { nome, telefoneWhatsapp: telefone });
    if (papelId) await store.atribuirPapel(o, id, papelId);
    return { organizationId: o, usuarioId: id, nome, telefone };
  };
  const p = {
    dono: await pessoa(org, "João Dono", papeis.dono),
    socia: await pessoa(org, "Inês Sócia", papeis.dono),
    gerente: await pessoa(org, "Rui Gerente", papeis.gerente),
    vaqueiro: await pessoa(org, "Ana Campo", papeis.campo),
    consultor: await pessoa(maxima, "Caio Consultor", papeis.maxima),
    operador: await pessoa(maxima, "Olga Operadora", papeis.maxima),
    donoDaOutra: await pessoa(outraOrg, "Davi Vizinho", papeis.outra),
  };
  for (const u of [p.consultor, p.operador]) {
    await store.createCarteira(maxima, { usuarioId: u.usuarioId, targetOrganizationId: org, nivelPermissao: 4 });
  }
  const operacao = { operador: p.operador.usuarioId, organizacaoDoOperador: maxima, justificativa: "preparo do teste" };
  const provar = async (u: Pessoa, telefoneNovo = u.telefone) => {
    const m = await store.liberacao.proporMudanca(u.organizationId, { tipo: "telefone", usuarioId: u.usuarioId, telefoneNovo, ...operacao });
    const r = await store.liberacao.confirmarMudanca(u.organizationId, m.id, ref(p.consultor));
    if (!r.ok) throw new Error("confirmação recusada");
    await store.liberacao.provarPosse({ telefone: telefoneNovo, codigo: r.codigoDePosse! });
  };
  for (const u of [p.dono, p.socia, p.gerente, p.consultor, p.donoDaOutra]) await provar(u);
  relogio = INICIO;
  /** Troca o número pelo caminho do cadastro e espera o prazo da mudança. */
  const trocarNumero = async (u: Pessoa, telefoneNovo: string) => {
    await provar(u, telefoneNovo);
    relogio = new Date(relogio.getTime() + 2 * DIA);
    await store.liberacao.trabalhoDoRelogio(u.organizationId);
  };
  const configurar = async (configuracao: ConfiguracaoProposta, o = org) => {
    const m = await store.liberacao.proporMudanca(o, { tipo: "configuracao", configuracao, ...operacao });
    return store.liberacao.confirmarMudanca(o, m.id, ref(p.consultor));
  };
  const chave = (ligada: boolean, o = org) => store.liberacao.definirChave(o, { ligada, operador: ref(p.operador) });
  await configurar({ responsaveis: { dono: [ref(p.dono)], gerente: [ref(p.gerente)], equipe_maxima: [ref(p.consultor)] } });
  if (!(await chave(true)).ok) throw new Error("a chave não ligou");

  const porteiro = porteiroFalso(store, agora);
  const executor = executorFalso(store, agora);
  const avisos = criarAvisos({ store, porteiro, agora });
  const deps: DepsDoLeitor = { store, porteiro, avisos, executor };

  const vaga = (r: RefPessoa, campos: Partial<Responsavel> = {}): Responsavel => ({ ...ref(r), fase: "cliente", nivelMinimo: 2, superior: false, ...campos });
  const abrir = async (campos: Partial<NovoPedido> = {}, o = org): Promise<Pedido & { resposta: string }> => {
    const abertura = await store.liberacao.abrirPedido(o, {
      workflowRunId: `run-${randomUUID()}`,
      agentId: "agente-teste",
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Pagar título de teste",
      ferramenta: "pagar_titulo",
      payload: { valor: 12_400, titulo: randomUUID() },
      campoValor: "valor",
      referencia: randomUUID(),
      auditorDivergiu: false,
      responsaveis: [vaga(p.dono)],
      apresentacao: { acao: "Pagamento", destino: "Fornecedor Exemplo", origem: "ERP, 02/12/2026" },
      solicitante: ref(p.vaqueiro),
      origem: "privado",
      ...campos,
    });
    const { respostaAoSolicitante } = await avisos.abertura(o, abertura);
    return { ...abertura.pedido, resposta: respostaAoSolicitante };
  };

  let mensagens = 0;
  const mensagem = (de: Pessoa, texto: string, campos: Partial<InboundChannelMessage> = {}): InboundChannelMessage => {
    const id = `RECEBIDA${++mensagens}`;
    return {
      messageId: id,
      sessionId: SESSAO,
      riskProfile: "farm",
      chatId: `${de.telefone}@c.us`,
      isGroup: false,
      senderPhone: de.telefone,
      text: texto,
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: relogio.toISOString(),
      procedencia: "digitada",
      horarioDoProvedor: true,
      idDoProvedor: id,
      remetenteResolvido: true,
      ...campos,
    };
  };
  const comoPessoa = (de: Pessoa): PessoaDaConversa => ({ ...ref(de), nome: de.nome, telefone: de.telefone, nivel: 4 });
  const entrada = (de: Pessoa, msg: InboundChannelMessage, campos: Partial<EntradaDaConversa> = {}): EntradaDaConversa => ({
    msg,
    pessoa: comoPessoa(de),
    organizationId: de.organizationId,
    correlationId: "corr-teste",
    agora: relogio,
    ...campos,
  });
  /** Textos da resposta, ou `null` quando a mensagem segue para o agente. */
  const ler = async (e: EntradaDaConversa): Promise<string[] | null> => {
    const r = await lerLiberacao(deps, e);
    if (r && !r.sigilosa) throw new Error("resposta de liberação sem sigilo");
    return r?.textos ?? null;
  };
  const escrever = (de: Pessoa, texto: string, campos: Partial<InboundChannelMessage> = {}) => ler(entrada(de, mensagem(de, texto, campos)));
  const liberar = async (de: Pessoa, pedido: Pedido) => {
    await escrever(de, `LIBERA ${pedido.codigo}`);
    return escrever(de, "SIM");
  };

  return {
    ...p,
    maxima, org, outraOrg, papeis, store, porteiro, executor, avisos, deps,
    agora, novoTelefone, trocarNumero, configurar, chave, vaga, abrir, mensagem, entrada, comoPessoa, ler, escrever, liberar,
    avancar: (ms: number) => {
      relogio = new Date(relogio.getTime() + ms);
    },
    irPara: (iso: string) => {
      relogio = new Date(iso);
    },
    ciclo: (haTempo: () => boolean = () => true) => rodarPrazos({ store, avisos, executor }, org, haTempo),
    status: async (pedido: Pedido, o = org) => (await store.liberacao.obterPedido(o, pedido.id))!.pedido.status,
    /** Tira e devolve o que saiu desde a última leitura: `[quem, texto]`. */
    saiu: (): [string, string][] => porteiro.saidas.splice(0).map((s) => [s.para, s.texto]),
    auditoria: async (o = org) => (await store.listAuditLogs(o, { limit: 500 })).filter((e) => e.eventType.startsWith("liberacao.")),
  };
}
