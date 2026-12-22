import type { GovernanceStore, Pedido, RefPessoa, ResultadoComando } from "@maxima/governance-db";
import { type InboundChannelMessage, ehChatDeGrupo } from "@maxima/shared-types";
import { textoDaPergunta } from "../conversa/arbitro.js";
import type { EntradaDaConversa, PessoaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import type { Porteiro } from "../porteiro/porta.js";
import { type AvisosDaConversa, acaoDoPedido, registrarFalha, textoDoEncerrado, valorNoTexto, verPedido } from "./avisar.js";
import type { ExecutorDeLiberacao } from "./contrato.js";
import { type DepsDosDetalhes, enviarDetalhes } from "./detalhes.js";
import {
  type ComandoDeLiberacao,
  type MotivoDaRecusa,
  type ProcedenciaDaMensagem,
  lerComandoDeLiberacao,
  lerMotivo,
  podeDecidir,
} from "./gramatica.js";
import { TEXTOS_DE_LIBERACAO as T } from "./textos.js";

/** Quanto a pessoa espera pelo resultado antes de receber só a confirmação. */
export const PACIENCIA_MS = 4_000;

export const TEXTOS_DO_LEITOR = {
  nao_consegui: () => "Não consegui registrar sua resposta agora. Espere alguns minutos e mande o comando de novo.",
  registrada: (d: { codigo: string }) =>
    `A liberação do pedido *${d.codigo}* está registrada. A ação ainda não terminou. Te aviso o resultado aqui.`,
  conferencia_registrada: (d: { codigo: string }) =>
    `A conferência do pedido *${d.codigo}* está registrada. *Nada foi feito ainda.* Agora falta a liberação do responsável do cliente.`,
};

/** De quem é um `SIM` ou `NÃO` sem código. A resposta pronta é a pergunta "qual deles?". */
export type DonoDaRespostaSolta = "liberacao" | "outra_frente" | RespostaDaConversa;

export interface DepsDoLeitor {
  store: Pick<GovernanceStore, "liberacao" | "envios" | "getOrganizacao" | "getUsuario" | "tryClaimInboundMessage" | "appendAuditLog">;
  porteiro: Pick<Porteiro, "enviar">;
  avisos: AvisosDaConversa;
  executor: ExecutorDeLiberacao;
  /**
   * Árbitro entre frentes. Só recebe `SIM` ou `NÃO` sem código que já passou por `podeDecidir`.
   * Ausente = só a liberação espera respostas.
   */
  arbitrarResposta?: (entrada: EntradaDaConversa) => Promise<DonoDaRespostaSolta>;
  /** Mantém viva a tarefa depois da resposta (`waitUntil`). Ausente = a resposta espera o fim da execução. */
  emSegundoPlano?: (tarefa: Promise<unknown>) => void;
  gerarPdf?: DepsDosDetalhes["gerarPdf"];
}

const responder = (...textos: string[]): RespostaDaConversa => ({ textos, sigilosa: true });
const SILENCIO: RespostaDaConversa = { textos: [], sigilosa: true };

type Quem = PessoaDaConversa & RefPessoa;
/** Mensagem de uma pessoa cadastrada, com o número que o canal resolveu. */
interface Conversa {
  deps: DepsDoLeitor;
  entrada: EntradaDaConversa;
  pessoa: Quem;
  ref: RefPessoa;
  telefone: string;
}

const emGrupo = (m: InboundChannelMessage): boolean => m.isGroup || ehChatDeGrupo(m.chatId);

const procedenciaDe = (m: InboundChannelMessage): ProcedenciaDaMensagem => ({
  procedencia: m.procedencia ?? "desconhecida",
  temCitacao: m.quoted !== undefined || m.isReplyToBot,
  temMidia: m.media !== undefined,
  privado: !emGrupo(m),
  horarioDoProvedor: m.horarioDoProvedor === true,
  idDoProvedor: m.idDoProvedor ?? null,
  remetenteResolvido: m.remetenteResolvido === true,
  enviadaEm: new Date(m.timestamp),
});

/** `LIBERA K7Q2`, `SIM K7Q2` ou um comando disfarçado: nunca segue para o agente. */
const codigoDe = (c: ComandoDeLiberacao): string | null => ("codigo" in c ? c.codigo : null);
const ehExplicito = (c: ComandoDeLiberacao | null): c is ComandoDeLiberacao =>
  c !== null && (codigoDe(c) !== null || c.tipo === "recusado");
/** `SIM A234` e `NÃO P234` respondem a uma ação ou a um pedido ao gestor: pedido de liberação nunca tem esse código. */
const ehDeOutraFrente = (c: ComandoDeLiberacao): boolean => (c.tipo === "sim" || c.tipo === "nao") && /^[AP]\d+$/.test(c.codigo ?? "");

function conversar(deps: DepsDoLeitor, entrada: EntradaDaConversa): Conversa | null {
  const { pessoa, msg } = entrada;
  // `@lid` sem telefone: os dígitos podem coincidir com o número de outra pessoa.
  if (!pessoa || msg.remetenteResolvido !== true) return null;
  const { organizationId, usuarioId } = pessoa;
  return { deps, entrada, pessoa, ref: { organizationId, usuarioId }, telefone: msg.senderPhone };
}

/**
 * Lê a liberação antes de tudo, inclusive do agente e de recusar quem não tem cadastro. `null` = não é com a
 * liberação, siga adiante.
 */
export async function lerLiberacao(deps: DepsDoLeitor, entrada: EntradaDaConversa): Promise<RespostaDaConversa | null> {
  const { msg, agora, correlationId } = entrada;
  if (/@(?:broadcast|newsletter)$/i.test(msg.chatId)) return SILENCIO;
  const lido = lerComandoDeLiberacao(msg.text);
  const comando = lido && ehDeOutraFrente(lido) ? null : lido;
  const conversa = conversar(deps, entrada);
  try {
    if (emGrupo(msg)) return ehExplicito(comando) ? await responderAoGrupo(conversa, entrada, deps, comando) : null;
    if (!conversa) {
      if (!ehExplicito(comando)) return null;
      await auditarRecusa(deps, entrada, entrada.pessoa ? "remetente_nao_resolvido" : "sem_cadastro");
      return responder(T.M20({ codigo: codigoDe(comando) }));
    }
    const decide = podeDecidir(procedenciaDe(msg), agora);
    if (lido && !comando) return null;
    if (!comando) return await outraMensagem(conversa, decide.ok);
    if (!decide.ok) return await recusarProcedencia(conversa, comando, decide.motivo);
    if (comando.tipo === "sim" || comando.tipo === "nao") {
      if (comando.codigo === null && deps.arbitrarResposta) {
        const dono = await deps.arbitrarResposta(entrada);
        if (dono === "outra_frente") return null;
        if (dono !== "liberacao") return dono;
      }
      return await tratarResposta(conversa, comando.tipo, comando.codigo);
    }
    if (comando.tipo === "sem_codigo") return await pedirCodigo(conversa);
    if (!(await primeiraVez(conversa))) return SILENCIO;
    if (comando.tipo === "recusado") {
      const canceladas = await cancelar(conversa);
      return canceladas ?? (await pedirCodigo(conversa)) ?? responder(T.M20({ codigo: null }));
    }
    return await comandar(conversa, comando.tipo, codigoDe(comando) ?? "");
  } catch (erro) {
    registrarFalha("comando", correlationId, erro);
    if (!comando) return null;
    return emGrupo(msg) ? SILENCIO : responder(TEXTOS_DO_LEITOR.nao_consegui());
  }
}

/**
 * Trata um `SIM` ou `NÃO` que o árbitro já deu à liberação. `null` = nada esperava por ele.
 * Confere de novo a procedência: quem chama não consegue pular essa trava.
 */
export async function responderConfirmacao(
  deps: DepsDoLeitor,
  entrada: EntradaDaConversa,
  { resposta, codigo }: { resposta: "sim" | "nao"; codigo: string | null },
): Promise<RespostaDaConversa | null> {
  const conversa = conversar(deps, entrada);
  if (!conversa || !podeDecidir(procedenciaDe(entrada.msg), entrada.agora).ok) return null;
  try {
    return await tratarResposta(conversa, resposta, codigo);
  } catch (erro) {
    registrarFalha("confirmação", entrada.correlationId, erro);
    return responder(TEXTOS_DO_LEITOR.nao_consegui());
  }
}

/** Áudio já transcrito: nunca decide. M24 se a pessoa ditou um comando e tem pedido aberto. */
export async function lerTranscricao(deps: DepsDoLeitor, entrada: EntradaDaConversa, transcricao: string): Promise<RespostaDaConversa | null> {
  const conversa = conversar(deps, entrada);
  const comando = lerComandoDeLiberacao(transcricao);
  if (!conversa || emGrupo(entrada.msg) || !comando || (codigoDe(comando) === null && (comando.tipo === "sim" || comando.tipo === "nao"))) return null;
  try {
    const abertos = await meusAbertos(conversa);
    return abertos.length > 0 ? responder(T.M24({ codigo: seForMeu(abertos, codigoDe(comando)) })) : null;
  } catch (erro) {
    registrarFalha("transcrição", entrada.correlationId, erro);
    return null;
  }
}

/** Reação a uma mensagem do Max. */
export interface EntradaDaReacao {
  sessionId: string;
  chatId: string;
  isGroup: boolean;
  /** Mensagem que recebeu a reação. */
  messageId: string;
  /** `null` = a pessoa retirou a reação. */
  emoji: string | null;
  senderPhone: string;
  remetenteResolvido: boolean;
  idDoProvedor: string | null;
}

/** Reação ao aviso de um pedido aberto: M24, no privado. Nunca decide. */
export async function lerReacao(
  deps: DepsDoLeitor,
  reacao: EntradaDaReacao,
  pessoa: PessoaDaConversa | null,
  correlationId: string,
): Promise<RespostaDaConversa | null> {
  if (!pessoa || !reacao.emoji || !reacao.remetenteResolvido || reacao.isGroup || ehChatDeGrupo(reacao.chatId)) return null;
  const ref = { organizationId: pessoa.organizationId, usuarioId: pessoa.usuarioId };
  try {
    const abertos = await deps.store.liberacao.pedidosDaPessoa(ref, reacao.senderPhone);
    const alvo = await pedidoDaMensagem(deps, ref, abertos, reacao.messageId);
    if (!alvo) return null;
    if (reacao.idDoProvedor && !(await reivindicar(deps, ref, reacao.sessionId, reacao.idDoProvedor))) return SILENCIO;
    return responder(T.M24({ codigo: alvo.codigo }));
  } catch (erro) {
    registrarFalha("reação", correlationId, erro);
    return null;
  }
}

// ---- Leituras de apoio -----------------------------------------------------------
const meusAbertos = ({ deps, ref, telefone }: Conversa): Promise<Pedido[]> => deps.store.liberacao.pedidosDaPessoa(ref, telefone);
/** Só confirma um código à pessoa quando o pedido é dela. */
const seForMeu = (abertos: Pedido[], codigo: string | null): string | null => abertos.find((p) => p.codigo === codigo)?.codigo ?? null;

/** Nome próprio: a deduplicação geral do webhook usa a mesma tabela com o nome da sessão. */
const reivindicar = (deps: DepsDoLeitor, ref: RefPessoa, sessao: string, id: string): Promise<boolean> =>
  deps.store.tryClaimInboundMessage(ref.organizationId, `liberacao:${sessao}`, id);

/** A mesma mensagem entregue de novo não decide nem responde outra vez. Se o banco falhar, lança: nada é decidido. */
async function primeiraVez({ deps, entrada: { msg }, ref }: Conversa): Promise<boolean> {
  return msg.idDoProvedor ? reivindicar(deps, ref, msg.sessionId, msg.idDoProvedor) : true;
}

async function pedidoDaMensagem(deps: DepsDoLeitor, ref: RefPessoa, abertos: Pedido[], messageId: string): Promise<Pedido | null> {
  for (const org of new Set(abertos.map((p) => p.organizationId))) {
    const envios = await deps.store.envios.listarEnvios(org, { classes: ["liberacao", "liberacao_relogio"], pessoaId: ref.usuarioId });
    const pedidoId = envios.find((e) => e.providerMessageId === messageId)?.referencia?.pedidoId;
    const achado = abertos.find((p) => p.id === pedidoId);
    if (achado) return achado;
  }
  return null;
}

/** Pedido aberto a que a mensagem responde, pelo id do aviso ou pelo código no texto citado. */
async function pedidoCitado(c: Conversa): Promise<{ abertos: Pedido[]; citado: Pedido | null }> {
  const { quoted } = c.entrada.msg;
  if (!quoted) return { abertos: [], citado: null };
  const abertos = await meusAbertos(c);
  const citado = abertos.find((p) => quoted.text?.includes(`LIBERA ${p.codigo}`));
  return { abertos, citado: citado ?? (await pedidoDaMensagem(c.deps, c.ref, abertos, quoted.messageId)) };
}

/** Sem telefone, código nem texto. Sem Organização conhecida não há onde registrar. */
async function auditarRecusa(deps: DepsDoLeitor, { pessoa, organizationId, correlationId }: EntradaDaConversa, motivo: string): Promise<void> {
  const org = pessoa?.organizationId ?? organizationId;
  if (!org) return;
  await deps.store
    .appendAuditLog(org, {
      correlationId,
      eventType: "liberacao.comando_recusado",
      // Remetente não resolvido não é a pessoa cadastrada, mesmo que os dígitos coincidam.
      userId: motivo === "remetente_nao_resolvido" ? null : (pessoa?.usuarioId ?? null),
      payload: { motivo },
    })
    .catch((erro: unknown) => registrarFalha("auditoria", correlationId, erro));
}

const listarAbertos = (abertos: Pedido[]): string =>
  T.M19({ abertos: abertos.map((p) => ({ codigo: p.codigo, acao: acaoDoPedido(p), valor: valorNoTexto(p) })) });

/** M19, ou `null` se nada espera por ela: "pode liberar" também é conversa. */
async function pedirCodigo(c: Conversa): Promise<RespostaDaConversa | null> {
  const abertos = await meusAbertos(c);
  return abertos.length > 0 ? responder(listarAbertos(abertos)) : null;
}

const naoLiberei = async ({ deps: { store }, entrada: { agora } }: Conversa, pedidos: Pedido[]): Promise<string[]> =>
  Promise.all(
    pedidos.map(async (p) => {
      if (p.status !== "aberta") return textoDoEncerrado(store, p, agora);
      return agora < p.expiraEm ? T.M06(await verPedido(store, p, agora)) : textoDoEncerrado(store, { ...p, status: "expirada" }, agora);
    }),
  );

/** `null` = nenhuma confirmação estava aberta. */
async function cancelar(c: Conversa): Promise<RespostaDaConversa | null> {
  const canceladas = await c.deps.store.liberacao.cancelarConfirmacoes(c.ref);
  return canceladas.length > 0 ? responder(...(await naoLiberei(c, canceladas))) : null;
}

// ---- O que não decide ---------------------------------------------------------------
async function responderAoGrupo(
  c: Conversa | null,
  entrada: EntradaDaConversa,
  deps: DepsDoLeitor,
  comando: ComandoDeLiberacao,
): Promise<RespostaDaConversa> {
  if (c && !(await primeiraVez(c))) return SILENCIO;
  await auditarRecusa(deps, entrada, "grupo");
  if (!c) return SILENCIO;
  const abertos = await meusAbertos(c);
  const codigo = seForMeu(abertos, codigoDe(comando));
  // Quem não é responsável não recebe nada, nem no privado.
  return codigo || (comando.tipo === "recusado" && abertos.length > 0) ? responder(T.M25({ codigo })) : SILENCIO;
}

async function recusarProcedencia(c: Conversa, comando: ComandoDeLiberacao, motivo: MotivoDaRecusa): Promise<RespostaDaConversa | null> {
  const solta = codigoDe(comando) === null && (comando.tipo === "sim" || comando.tipo === "nao");
  if (solta) {
    const { abertos, citado } = await pedidoCitado(c);
    const cancelada = await cancelar(c);
    if (cancelada) return cancelada;
    if (!citado) return null;
    return responder(motivo === "midia" ? T.M24({ codigo: citado.codigo }) : listarAbertos(abertos));
  }
  const abertos = await meusAbertos(c);
  if (comando.tipo === "sem_codigo" && abertos.length === 0) return null;
  if (!(await primeiraVez(c))) return SILENCIO;
  await auditarRecusa(c.deps, c.entrada, motivo);
  if (motivo === "midia") return responder(T.M24({ codigo: seForMeu(abertos, codigoDe(comando)) }));
  return responder(T.digite_de_novo());
}

/** Texto comum: pode ser o motivo de uma negativa e sempre desfaz uma confirmação aberta. */
async function outraMensagem(c: Conversa, decide: boolean): Promise<RespostaDaConversa | null> {
  const { deps, entrada, ref, pessoa } = c;
  const { msg } = entrada;
  const motivo = decide ? lerMotivo(msg.text) : null;
  if (motivo?.tipo === "motivo") {
    const anotado = await deps.store.liberacao.registrarMotivo(ref, motivo.texto);
    if (anotado) {
      const avisado = await deps.avisos.negativa(anotado.pedido.organizationId, anotado.pedido, anotado.motivo).catch(() => false);
      const { solicitante } = anotado.pedido;
      const nome = avisado && solicitante ? ((await deps.store.getUsuario(solicitante.organizationId, solicitante.usuarioId))?.nome ?? null) : null;
      const canceladas = await cancelar(c);
      return responder(T.M12({ solicitante: nome }), ...(canceladas?.textos ?? []));
    }
  }
  if (msg.media) {
    const { citado } = await pedidoCitado(c);
    if (citado) {
      const canceladas = await cancelar(c);
      return responder(T.M24({ codigo: citado.codigo }), ...(canceladas?.textos ?? []));
    }
  }
  for (const p of await deps.store.liberacao.cancelarConfirmacoes(ref)) {
    await deps.avisos
      .confirmacaoCancelada(p, pessoa, msg.idDoProvedor ?? msg.messageId)
      .catch((erro: unknown) => registrarFalha("aviso", entrada.correlationId, erro));
  }
  return null;
}

// ---- O que decide ---------------------------------------------------------------------
async function comandar(c: Conversa, tipo: "libera" | "nega" | "detalhes", codigo: string): Promise<RespostaDaConversa | null> {
  const { liberacao } = c.deps.store;
  const pedido = { pessoa: c.ref, telefone: c.telefone, codigo };
  if (tipo === "libera") return contar(c, await liberacao.registrarLibera(pedido), codigo);
  if (tipo === "nega") return contar(c, await liberacao.negar(pedido), codigo);
  return contar(c, await liberacao.consultarDetalhes(pedido), codigo);
}

async function tratarResposta(c: Conversa, resposta: "sim" | "nao", codigo: string | null): Promise<RespostaDaConversa | null> {
  const { deps, ref, telefone } = c;
  const { liberacao } = deps.store;
  if (!(await primeiraVez(c))) return SILENCIO;
  if (resposta === "sim") return contar(c, await liberacao.confirmarSim({ pessoa: ref, telefone, codigo }), codigo);

  const canceladas = await cancelar(c);
  if (canceladas) return canceladas;
  if (codigo !== null) return semConfirmacao(c, codigo);
  // Depois do NEGA, "não" quer dizer que a pessoa não vai informar o motivo.
  const negado = await liberacao.registrarMotivo(ref, "não informado");
  if (!negado) return null;
  await deps.avisos.negativa(negado.pedido.organizationId, negado.pedido, null).catch(() => false);
  return responder(T.M12({ solicitante: null }));
}

/** `SIM K7Q2` ou `NÃO K7Q2` sem `LIBERA` antes. */
async function semConfirmacao(c: Conversa, codigo: string): Promise<RespostaDaConversa> {
  const meu = (await meusAbertos(c)).find((p) => p.codigo === codigo);
  return responder(...(meu ? await naoLiberei(c, [meu]) : [T.M20({ codigo })]));
}

/** Daqui em diante a decisão já está gravada: uma falha não pode virar "não consegui registrar". */
async function contar(c: Conversa, r: ResultadoComando, codigo: string | null): Promise<RespostaDaConversa | null> {
  const { deps, entrada, ref, telefone } = c;
  const { store, avisos } = deps;
  switch (r.tipo) {
    case "nao_encontrado":
      if (r.alertar) {
        await depois(c, "alerta", async () => {
          // Quem é da Máxima não tem equipe na própria Organização: vale a das fazendas com pedido aberto para ela.
          const abertos = await meusAbertos(c);
          await avisos.codigosErrados(ref, [ref.organizationId, ...abertos.map((p) => p.organizationId)]);
        });
      }
      return responder(T.M20({ codigo }));
    case "encerrado":
      if (r.pedido.status === "substituida" && !r.pedido.substituidaPor) {
        await depois(c, "queda", () => avisos.caidos(r.pedido.organizationId, [{ pedido: r.pedido, novo: null }]));
      }
      return responder(await textoDoEncerrado(store, r.pedido, entrada.agora));
    case "confirmar":
      return responder(T.M05(await verPedido(store, r.pedido, entrada.agora)));
    case "detalhes":
      return responder(
        ...(await enviarDetalhes(deps, {
          pedido: r.pedido,
          pessoa: ref,
          telefone,
          idDaMensagem: entrada.msg.idDoProvedor ?? entrada.msg.messageId,
          agora: entrada.agora,
        })),
      );
    case "falta_outra": {
      const falta = await avisos.faltaOutra(r.pedido.organizationId, r.pedido, ref).catch((erro: unknown) => {
        registrarFalha("aviso", entrada.correlationId, erro);
        return null;
      });
      return responder(T.M17_registrada({ codigo: r.pedido.codigo, falta }));
    }
    case "negado":
      await depois(c, "decisão", () => avisos.decisao(r.pedido.organizationId, r.pedido, ref));
      return responder(T.M10(r.pedido));
    case "liberado":
      return liberado(c, r.pedido, r.proximo);
    case "ambiguo":
      return responder(textoDaPergunta({ liberacoes: r.pedidos.map((p) => p.codigo), interacoes: [], escolhaDeFazenda: false }));
    case "confirmacao_vencida":
      return responder(...(await naoLiberei(c, [r.pedido])));
    case "sem_espera":
      return codigo === null ? null : semConfirmacao(c, codigo);
  }
}

/** O que falhar aqui, o relógio refaz com a mesma chave. */
async function depois(c: Conversa, etapa: string, fazer: () => Promise<unknown>): Promise<void> {
  const tarefa = fazer().catch((erro: unknown) => registrarFalha(etapa, c.entrada.correlationId, erro));
  if (c.deps.emSegundoPlano) c.deps.emSegundoPlano(tarefa);
  else await tarefa;
}

async function liberado(c: Conversa, pedido: Pedido, proximo: Pedido | null): Promise<RespostaDaConversa> {
  const { avisos, executor, store, emSegundoPlano } = c.deps;
  const org = pedido.organizationId;
  await depois(c, "decisão", () => avisos.decisao(org, pedido, c.ref));
  if (proximo) {
    await depois(c, "pedido seguinte", () => avisos.seguinte(org, proximo));
    return responder(TEXTOS_DO_LEITOR.conferencia_registrada(pedido));
  }

  /** `true` = o resultado já chegou a quem liberou, e não falta dizer mais nada. */
  const executar = async (): Promise<boolean> => {
    const desfecho = await executor.executar(org, pedido.id);
    if (!desfecho) return false;
    await avisos.resultado(org, desfecho);
    const detalhe = await store.liberacao.obterPedido(org, pedido.id);
    return detalhe?.avisos.some((a) => a.tipo === "resultado" && a.pessoaId === c.ref.usuarioId) ?? false;
  };
  const tarefa = executar().catch((erro: unknown) => {
    registrarFalha("execução", c.entrada.correlationId, erro);
    return false;
  });
  emSegundoPlano?.(tarefa);
  const chegou = emSegundoPlano ? await comPaciencia(tarefa) : await tarefa;
  return chegou ? SILENCIO : responder(TEXTOS_DO_LEITOR.registrada(pedido));
}

async function comPaciencia(tarefa: Promise<boolean>): Promise<boolean> {
  let relogio: NodeJS.Timeout | undefined;
  const limite = new Promise<boolean>((resolver) => {
    relogio = setTimeout(() => resolver(false), PACIENCIA_MS);
  });
  try {
    return await Promise.race([tarefa, limite]);
  } finally {
    clearTimeout(relogio);
  }
}
