/**
 * De qual ação é a resposta de quem foi cobrado. Regra fixa, sem modelo, nesta ordem: código no texto, mensagem
 * citada, pergunta em aberto, única ação cobrada. Na dúvida, pergunta. Só marca a cobrança como respondida: nada
 * aqui conclui ação.
 */
import { acaoAberta, donoDaAcao, type EnvioRecord, type GovernanceStore } from "@maxima/governance-db";
import { hojeNoFuso, type AcaoRef, type CobrancaAcao, type InboundChannelMessage, type InteracaoPendente } from "@maxima/shared-types";
import type { EntradaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import { limparCampo } from "../conversa/texto.js";
import { codigoDaAcao, lerComandoDeAcao } from "./comandos.js";
import { lerContexto } from "./pendencias.js";
import { conferirCobrancas, enviosJuntados, gravarConferidas } from "./recibos.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import { TEXTOS_DE_ACAO } from "./textos.js";

export interface AcaoRespondida extends AcaoRef {
  codigo: number;
  descricao: string;
}

type ComoAchou = "codigo" | "citacao" | "interacao" | "unica";
export type RespostaACobranca =
  | {
      tipo: "acao";
      acao: AcaoRespondida;
      /** `unica` = a pessoa não disse qual; foi a única que cabia. */
      como: ComoAchou;
      /** Quando a pessoa só respondeu "qual ação?": a mensagem de antes, que é a resposta de verdade. */
      original: { texto: string; mensagemId: string } | null;
    }
  | { tipo: "perguntar"; resposta: RespostaDaConversa }
  /** Não é resposta a uma cobrança: siga adiante. */
  | { tipo: "nenhuma" };

type Store = Pick<GovernanceStore, "acoes" | "envios" | "listUsuarios" | "getOrganizacao">;
type Cobrada = AcaoRespondida & { cobrancas: CobrancaAcao[] };

const DIA_MS = 86_400_000;
/** Ação vencida é cobrada todo dia: mais velha que isto, a cobrança já não é assunto da conversa. */
const JANELA_MS = 7 * DIA_MS;
const VALIDADE_DA_PERGUNTA_MS = 2 * 60 * 60_000;
const CODIGO = /(?<![\p{L}\d])a([1-9]\d{0,6})(?![\p{L}\d])/giu;
const CODIGO_SOLTO = new RegExp(CODIGO.source, "iu");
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

/** Os envios desta pessoa que a mensagem cita: o próprio e as adiadas que ele juntou. */
async function enviosCitados(store: Pick<Store, "envios">, org: string, usuarioId: string, msg: InboundChannelMessage, agora: Date): Promise<string[]> {
  if (!msg.quoted) return [];
  const enviados = await store.envios.listarEnvios(org, { pessoaId: usuarioId, entregas: ["aceita"], desde: new Date(agora.getTime() - JANELA_MS - DIA_MS), limite: 200 });
  const envio = enviados.find((e) => e.sessao === msg.sessionId && e.providerMessageId === msg.quoted?.messageId);
  return envio ? [envio.id, ...enviosJuntados(envio)] : [];
}
const citadasEm = (cobradas: readonly Cobrada[], envios: readonly string[]) => cobradas.filter((a) => a.cobrancas.some((c) => c.envioId !== null && envios.includes(c.envioId)));

/** Ações da cobrança que a mensagem cita (`DepsDaConversaDeAcoes.acoesDaCitacao`). */
export async function acoesDaCitacao({ store, now }: { store: Store; now(): Date }, org: string, usuarioId: string, msg: InboundChannelMessage): Promise<AcaoRef[]> {
  const envios = await enviosCitados(store, org, usuarioId, msg, now());
  if (envios.length === 0) return [];
  const { cobradas } = await acoesDaPessoa(store, org, usuarioId, now());
  return citadasEm(cobradas, envios).map(({ planoId, acaoId }) => ({ planoId, acaoId }));
}

type Achado = { tipo: "uma"; acao: Cobrada; como: ComoAchou } | { tipo: "varias"; acoes: Cobrada[] } | null;
interface Leitura {
  achado: Achado;
  interacoes: InteracaoPendente[];
}

/** Só lê (e confere as cobranças que saíram). Vale no privado e para usuário da própria Organização. */
async function identificar(store: Store, { msg, pessoa, organizationId: org, agora }: EntradaDaConversa): Promise<Leitura | null> {
  if (msg.isGroup || !pessoa || !org || pessoa.organizationId !== org) return null;
  const { cobradas, todas } = await acoesDaPessoa(store, org, pessoa.usuarioId, agora);
  if (todas.length === 0) return null;
  const interacoes = await store.acoes.interacoesAbertas(org, pessoa.usuarioId, agora);
  const de = (acoes: readonly Cobrada[], como: ComoAchou): Leitura => ({
    interacoes,
    achado: acoes.length > 1 ? { tipo: "varias", acoes: [...acoes] } : acoes[0] ? { tipo: "uma", acao: acoes[0], como } : null,
  });

  const codigos = [...new Set([...msg.text.matchAll(CODIGO)].map((m) => Number(m[1])))];
  if (codigos.length > 0) {
    const ditas = todas.filter((a) => codigos.includes(a.codigo));
    // Código que não é dela, ou só parte deles: nunca cai em outra ação no palpite.
    return de(ditas.length === 1 && codigos.length > 1 ? [] : ditas, "codigo");
  }
  if (msg.quoted) return de(citadasEm(cobradas, await enviosCitados(store, org, pessoa.usuarioId, msg, agora)), "citacao");
  const emAberto = interacoes.flatMap((i) => lerContexto(i).acao ?? []);
  if (emAberto.length > 0) return de(emAberto.length === 1 ? todas.filter(mesma(emAberto[0]!)) : [], "interacao");
  return de(cobradas, "unica");
}

/** Texto livre que `atenderAcoes` não tratou. Chame antes do agente. */
export async function lerRespostaDeCobranca(store: Store, entrada: EntradaDaConversa): Promise<RespostaACobranca> {
  const { msg, pessoa, organizationId: org, agora } = entrada;
  const lido = await identificar(store, entrada);
  if (!lido?.achado || !pessoa || !org) return NENHUMA;
  const { achado, interacoes } = lido;
  const { usuarioId } = pessoa;
  const pergunta = interacoes.find((i) => i.tipo === "escolher_acao" && lerContexto(i).acoes);

  if (achado.tipo === "uma") {
    const { cobrancas: _cobrancas, ...acao } = achado.acao;
    await marcar(store, org, await respondidasPor(store, entrada, org, achado), msg.messageId, agora);
    let original: { texto: string; mensagemId: string } | null = null;
    if (pergunta && achado.como === "codigo") {
      const fechada = await store.acoes.fecharInteracao(org, pergunta.id, { usuarioId, desfecho: "confirmada" }, agora);
      const { texto, mensagemId } = fechada?.contexto ?? {};
      if (typeof texto === "string" && typeof mensagemId === "string") original = { texto, mensagemId };
    }
    return { tipo: "acao", acao, como: achado.como, original };
  }

  const { acoes } = achado;
  if (!msg.quoted && !CODIGO_SOLTO.test(msg.text)) {
    const semResposta = acoes.some((a) => a.cobrancas.every((c) => c.respondidaEm === null));
    // Já perguntou e a pessoa mudou de assunto, ou é ela quem pergunta: assunto para o agente.
    if (pergunta || !semResposta || msg.text.trim().endsWith("?")) return NENHUMA;
  }
  const nova = await store.acoes.abrirInteracao(
    org,
    {
      usuarioId,
      sessao: msg.sessionId,
      tipo: "escolher_acao",
      // Sem `mensagem`: texto livre não vira prova quando a pessoa escolher.
      contexto: { acoes: acoes.map((a) => a.codigo), texto: msg.text.slice(0, 1_000), mensagemId: msg.messageId, correlationId: entrada.correlationId },
      expiraEm: new Date(agora.getTime() + VALIDADE_DA_PERGUNTA_MS),
      mensagemOrigem: msg.messageId,
    },
    agora,
  );
  // Uma pergunta por vez, para "1" ter um dono só.
  for (const i of nova.status === "aberta" ? interacoes : []) {
    if (i.id !== nova.id && i.tipo !== "aviso") await store.acoes.fecharInteracao(org, i.id, { usuarioId, desfecho: "descartada" }, agora);
  }
  return { tipo: "perguntar", resposta: { textos: [TEXTOS_DE_ACAO.qual_acao({ acoes })], sigilosa: false } };
}

/**
 * Liga à cobrança a resposta que `atenderAcoes` vai tratar (`feito A17`, foto citando a cobrança). Chame antes dele, que
 * pode concluir a ação. Sem indicação clara de qual ação é, não marca.
 */
export async function marcarRespondida(store: Store, entrada: EntradaDaConversa): Promise<void> {
  const comando = lerComandoDeAcao(entrada.msg.text);
  if (comando && !["codigo", "feito", "prazo", "passar"].includes(comando.tipo)) return;
  const lido = await identificar(store, entrada);
  if (lido?.achado?.tipo !== "uma" || (lido.achado.como === "unica" && comando?.tipo !== "feito")) return;
  const org = entrada.organizationId!;
  const { achado } = lido;
  // Comando sobre a ação ou arquivo para a prova pedida é resposta em qualquer dia.
  const cobrancas = comando || entrada.msg.media ? achado.acao.cobrancas : await respondidasPor(store, entrada, org, achado);
  await marcar(store, org, cobrancas, entrada.msg.messageId, entrada.agora);
}

/** Quem cita a cobrança ou diz o código responde em qualquer dia. Outra mensagem só conta no dia da cobrança. */
async function respondidasPor(store: Store, { agora }: EntradaDaConversa, org: string, { como, acao }: Extract<Achado, { tipo: "uma" }>): Promise<CobrancaAcao[]> {
  if (como === "codigo" || como === "citacao") return acao.cobrancas;
  const hoje = hojeNoFuso(agora, fusoDaOrganizacao((await store.getOrganizacao(org))?.parametrosMetodologia));
  return acao.cobrancas.filter((c) => c.diaLocal === hoje);
}

/** A prova chegou: liga a mensagem dela às cobranças que esta pessoa recebeu sobre a ação. */
export async function marcarPelaProva(store: Store, org: string, usuarioId: string, ref: AcaoRef, mensagemId: string, agora: Date): Promise<void> {
  const recebidas = (await store.acoes.listarCobrancas(org, { planoId: ref.planoId, destinatarioId: usuarioId })).filter(mesma(ref));
  await marcar(store, org, recebidas.filter((c) => c.resultado === "aceita" || c.resultado === "incerta"), mensagemId, agora);
}

async function marcar(store: Store, org: string, cobrancas: readonly CobrancaAcao[], mensagemId: string, agora: Date): Promise<void> {
  const ids = cobrancas.filter((c) => c.respondidaEm === null).map((c) => c.id);
  if (ids.length > 0) await store.acoes.responderCobrancas(org, ids, mensagemId, agora);
}

/** Uma linha para o agente saber de que ação se trata. */
export const contextoDaResposta = ({ acao, original }: Extract<RespostaACobranca, { tipo: "acao" }>): string =>
  [
    `A pessoa está respondendo à cobrança da ação ${codigoDaAcao(acao.codigo)} ("${limparCampo(acao.descricao, 200)}"; planoId ${acao.planoId}, acaoId ${acao.acaoId}).`,
    "A ação segue aberta: só a prova combinada conclui.",
    original ? `O que ela tinha dito antes: "${limparCampo(original.texto, 500)}"` : "",
  ].filter(Boolean).join(" ");
