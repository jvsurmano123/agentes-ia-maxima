/**
 * De qual ação é a resposta de quem foi cobrado. Regra fixa, sem modelo, nesta ordem: código no texto, mensagem
 * citada, pergunta em aberto, única ação cobrada. Na dúvida, pergunta. Só marca a cobrança como respondida: nada
 * aqui conclui ação.
 */
import { acaoAberta, donoDaAcao, type EnvioRecord, type GovernanceStore } from "@maxima/governance-db";
import type { AcaoRef, CobrancaAcao, InteracaoPendente } from "@maxima/shared-types";
import type { EntradaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import { limparCampo } from "../conversa/texto.js";
import { codigoDaAcao } from "./comandos.js";
import { conferirCobrancas, enviosJuntados, gravarConferidas } from "./recibos.js";
import { TEXTOS_DE_ACAO } from "./textos.js";

export interface AcaoRespondida extends AcaoRef {
  codigo: number;
  descricao: string;
}

export type RespostaACobranca =
  | {
      tipo: "acao";
      acao: AcaoRespondida;
      /** `unica` = a pessoa não disse qual; foi a única que cabia. */
      como: "codigo" | "citacao" | "interacao" | "unica";
      /** Quando a pessoa só respondeu "qual ação?": a mensagem de antes, que é a resposta de verdade. */
      original: { texto: string; mensagemId: string } | null;
    }
  | { tipo: "perguntar"; resposta: RespostaDaConversa }
  /** Não é resposta a uma cobrança: siga adiante. */
  | { tipo: "nenhuma" };

type Store = Pick<GovernanceStore, "acoes" | "envios" | "listUsuarios">;
type Cobrada = AcaoRespondida & { cobrancas: CobrancaAcao[] };

const DIA_MS = 86_400_000;
/** Ação vencida é cobrada todo dia: mais velha que isto, a cobrança já não é assunto da conversa. */
const JANELA_MS = 7 * DIA_MS;
const VALIDADE_DA_PERGUNTA_MS = 2 * 60 * 60_000;
const CODIGO = /(?<![\p{L}\d])a([1-9]\d{0,6})(?![\p{L}\d])/giu;
const NENHUMA: RespostaACobranca = { tipo: "nenhuma" };

const mesma = (a: AcaoRef) => (b: AcaoRef) => a.planoId === b.planoId && a.acaoId === b.acaoId;

/** Ações abertas da pessoa e as que ela foi cobrada como superior, com as cobranças que saíram há pouco. */
async function acoesDaPessoa(store: Store, org: string, usuarioId: string, agora: Date): Promise<{ cobradas: Cobrada[]; todas: Cobrada[] }> {
  const recentes = (await store.acoes.listarCobrancas(org, { destinatarioId: usuarioId })).filter((c) => Date.parse(c.em) > agora.getTime() - JANELA_MS);
  const conferidas = await conferirCobrancas(store, org, recentes);
  // Mensagem que esperou o horário e já saiu: a cobrança passa a contar aqui.
  await gravarConferidas(store, org, conferidas, agora);
  const sairam = conferidas.filter((c) => c.resultado === "aceita" || c.resultado === "incerta").map((c) => c.cobranca);

  const planos = await store.acoes.listarRetratos(org);
  const abertas = planos.flatMap((p) => p.acoes.filter(acaoAberta).map((acao) => ({ planoId: p.id, acaoId: acao.id, acao })));
  if (abertas.length === 0) return { cobradas: [], todas: [] };
  const [usuarios, detalhes] = await Promise.all([store.listUsuarios(org), store.acoes.detalhes(org, [...new Set(abertas.map((a) => a.planoId))], agora)]);
  const todas = abertas.flatMap(({ acao, ...ref }): Cobrada[] => {
    const detalhe = detalhes.find(mesma(ref));
    const ehDono = donoDaAcao(acao, detalhe, usuarios) === usuarioId;
    const cobrancas = sairam.filter(mesma(ref)).filter((c) => c.escalada || ehDono);
    return detalhe && (ehDono || cobrancas.length > 0) ? [{ ...ref, codigo: detalhe.codigo, descricao: acao.oQue, cobrancas }] : [];
  });
  return { todas, cobradas: todas.filter((a) => a.cobrancas.length > 0) };
}

async function envioCitado(store: Store, org: string, usuarioId: string, sessao: string, mensagemId: string, agora: Date): Promise<EnvioRecord | null> {
  const enviados = await store.envios.listarEnvios(org, { pessoaId: usuarioId, entregas: ["aceita"], desde: new Date(agora.getTime() - JANELA_MS - DIA_MS), limite: 200 });
  return enviados.find((e) => e.sessao === sessao && e.providerMessageId === mensagemId) ?? null;
}

const acaoDaInteracao = (i: InteracaoPendente): AcaoRef | null => {
  const { planoId, acaoId } = i.contexto;
  return typeof planoId === "string" && typeof acaoId === "string" ? { planoId, acaoId } : null;
};

/**
 * Chame antes do agente, depois da liberação, da preferência de envio e dos comandos escritos por inteiro
 * (`feito A17`). Só vale no privado e para usuário da própria Organização.
 */
export async function lerRespostaDeCobranca(store: Store, { msg, pessoa, organizationId: org, agora }: EntradaDaConversa): Promise<RespostaACobranca> {
  if (msg.isGroup || !pessoa || !org || pessoa.organizationId !== org) return NENHUMA;
  const { usuarioId } = pessoa;
  const { cobradas, todas } = await acoesDaPessoa(store, org, usuarioId, agora);
  if (todas.length === 0) return NENHUMA;
  const interacoes = await store.acoes.interacoesAbertas(org, usuarioId, agora);
  const pergunta = interacoes.find((i) => i.tipo === "escolher_acao");

  const responder = async (a: Cobrada, como: "codigo" | "citacao" | "interacao" | "unica"): Promise<RespostaACobranca> => {
    await marcar(store, org, a.cobrancas, msg.messageId, agora);
    let original: { texto: string; mensagemId: string } | null = null;
    if (pergunta && como === "codigo") {
      const fechada = await store.acoes.fecharInteracao(org, pergunta.id, { usuarioId, desfecho: "confirmada" }, agora);
      const { texto, mensagemId } = fechada?.contexto ?? {};
      if (typeof texto === "string" && typeof mensagemId === "string") original = { texto, mensagemId };
    }
    const { cobrancas: _cobrancas, ...acao } = a;
    return { tipo: "acao", acao, como, original };
  };
  const perguntar = async (opcoes: readonly Cobrada[]): Promise<RespostaACobranca> => {
    await store.acoes.abrirInteracao(
      org,
      {
        usuarioId,
        sessao: msg.sessionId,
        tipo: "escolher_acao",
        contexto: { acoes: opcoes.map(({ planoId, acaoId, codigo }) => ({ planoId, acaoId, codigo })), texto: msg.text.slice(0, 1_000), mensagemId: msg.messageId },
        expiraEm: new Date(agora.getTime() + VALIDADE_DA_PERGUNTA_MS),
        mensagemOrigem: msg.messageId,
      },
      agora,
    );
    return { tipo: "perguntar", resposta: { textos: [TEXTOS_DE_ACAO.qual_acao({ acoes: opcoes })], sigilosa: false } };
  };

  const codigos = [...new Set([...msg.text.matchAll(CODIGO)].map((m) => Number(m[1])))];
  if (codigos.length > 0) {
    const ditas = todas.filter((a) => codigos.includes(a.codigo));
    if (ditas.length > 1) return perguntar(ditas);
    // Código que não é dela, ou só parte deles: nunca cai em outra ação no palpite.
    return ditas[0] && codigos.length === 1 ? responder(ditas[0], "codigo") : NENHUMA;
  }

  if (msg.quoted) {
    const envio = await envioCitado(store, org, usuarioId, msg.sessionId, msg.quoted.messageId, agora);
    if (!envio) return NENHUMA;
    const levados = [envio.id, ...enviosJuntados(envio)];
    const citadas = cobradas.filter((a) => a.cobrancas.some((c) => c.envioId !== null && levados.includes(c.envioId)));
    if (citadas.length > 1) return perguntar(citadas);
    return citadas[0] ? responder(citadas[0], "citacao") : NENHUMA;
  }

  const emAberto = interacoes.map(acaoDaInteracao).filter((r) => r !== null);
  if (emAberto.length > 0) {
    const daInteracao = emAberto.length === 1 && todas.find(mesma(emAberto[0]!));
    return daInteracao ? responder(daInteracao, "interacao") : NENHUMA;
  }
  // Já perguntou e a pessoa mudou de assunto: não insiste.
  if (pergunta) return NENHUMA;

  if (cobradas.length === 1) return responder(cobradas[0]!, "unica");
  const semResposta = cobradas.some((a) => a.cobrancas.every((c) => c.respondidaEm === null));
  // Pergunta da pessoa é assunto para o agente, não retorno da cobrança.
  if (!semResposta || cobradas.length === 0 || msg.text.trim().endsWith("?")) return NENHUMA;
  return perguntar(cobradas);
}

async function marcar(store: Store, org: string, cobrancas: readonly CobrancaAcao[], mensagemId: string, agora: Date): Promise<void> {
  const ids = cobrancas.filter((c) => c.respondidaEm === null).map((c) => c.id);
  if (ids.length > 0) await store.acoes.responderCobrancas(org, ids, mensagemId, agora);
}

/** Para o comando que já diz a ação (`feito A17`): liga a resposta às cobranças dela. */
export async function marcarRespondida(
  store: Store,
  r: AcaoRef & { organizationId: string; usuarioId: string; mensagemId: string; agora: Date },
): Promise<void> {
  const cobrancas = await store.acoes.listarCobrancas(r.organizationId, { planoId: r.planoId, destinatarioId: r.usuarioId });
  const sairam = cobrancas.filter((c) => c.acaoId === r.acaoId && (c.resultado === "aceita" || c.resultado === "incerta"));
  await marcar(store, r.organizationId, sairam, r.mensagemId, r.agora);
}

/** Código da ação escolhida pelo número da lista (`arbitrar` devolve o número). `null` = fora da lista. */
export function codigoDaEscolha(pergunta: InteracaoPendente, numero: number): string | null {
  const { acoes } = pergunta.contexto;
  const codigo = Array.isArray(acoes) ? (acoes[numero - 1] as { codigo?: unknown } | undefined)?.codigo : undefined;
  return typeof codigo === "number" ? codigoDaAcao(codigo) : null;
}

/** Uma linha para o agente saber de que ação se trata. */
export const contextoDaResposta = ({ acao, original }: Extract<RespostaACobranca, { tipo: "acao" }>): string =>
  [
    `A pessoa está respondendo à cobrança da ação ${codigoDaAcao(acao.codigo)} ("${limparCampo(acao.descricao, 200)}"; planoId ${acao.planoId}, acaoId ${acao.acaoId}).`,
    "A ação segue aberta: só a prova combinada conclui.",
    original ? `O que ela tinha dito antes: "${limparCampo(original.texto, 500)}"` : "",
  ].filter(Boolean).join(" ");
