/**
 * A pessoa e as próprias ações na conversa, sem modelo: comandos, prova, perguntas em aberto e respostas do gestor.
 * Roda depois da liberação e das preferências, e antes do agente. `null` = não é assunto daqui.
 */
import type { GovernanceStore } from "@maxima/governance-db";
import type { AcaoRef, InboundChannelMessage, InteracaoPendente } from "@maxima/shared-types";
import { InboundChannelMessageSchema } from "@maxima/shared-types";
import type { DonoDaResposta, InteracaoAberta } from "../conversa/arbitro.js";
import type { EntradaDaConversa, PessoaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import { diaCurto, limparCampo, relogioDeParede } from "../conversa/texto.js";
import { codigoDaAcao, lerComandoDeAcao, lerData, type ComandoDeAcao } from "./comandos.js";
import { lerContexto, listarPendencias, provaCombinada, type ContextoDaInteracao } from "./pendencias.js";
import { NIVEL_DE_GESTOR, opcoesDePessoa, resolverPessoa } from "./pessoas.js";
import { idDaMensagem, legendaDaProva, numeroCombinado, type FalhaDoArquivo } from "./prova.js";
import {
  acaoPorCodigo,
  acoesAbertas,
  concluirComProva,
  decidirPedido,
  lerCadastro,
  nivelNaOrganizacao,
  passarAdiante,
  pedirPrazo,
  reencaminharPedidos,
  type AcaoDaPessoa,
  type DepsDoServico,
  type PedidoFeito,
  type QuemAge,
} from "./servico.js";
import { marcarPelaProva } from "./resposta.js";
import { TEXTOS_DE_ACAO as T, type SituacaoDoAviso } from "./textos.js";

export interface DepsDaConversaDeAcoes extends DepsDoServico {
  /** Resposta imediata no privado de quem escreveu num grupo. `false` = não saiu. */
  responderNoPrivado(entrada: EntradaDaConversa, textos: string[]): Promise<boolean>;
  /** Ações da cobrança que a mensagem cita. */
  acoesDaCitacao(organizationId: string, usuarioId: string, msg: InboundChannelMessage): Promise<AcaoRef[]>;
  /** "Avisa o Fulano": prévia e resposta ficam com quem abriu a pergunta. */
  avisos: {
    previa(interacao: InteracaoPendente): string;
    responder(entrada: EntradaDaConversa, interacao: InteracaoPendente, resposta: "confirmar" | "descartar"): Promise<RespostaDaConversa>;
  };
}

type MinhaAcao = AcaoDaPessoa & { dono: string | null };
type ComAcao = Extract<ComandoDeAcao, { acao: number | null }>;

const VALIDADE_MS = 24 * 60 * 60_000;
/** Texto solto só pode ser prova logo depois do pedido; mais tarde é conversa. */
const PROVA_ESCRITA_MS = 30 * 60_000;
/** Resposta sem código ("1", "sim", um número, uma foto solta) só vale logo depois da pergunta. */
const RESPOSTA_CURTA_MS = 15 * 60_000;
const MAXIMO_DE_OPCOES = 5;

const FALHA_DO_ARQUIVO: Readonly<Record<FalhaDoArquivo, string>> = {
  nao_baixou: "Não consegui receber o arquivo.",
  nao_guardou: "Não consegui guardar o arquivo.",
  grande: "O arquivo é grande demais: o limite é 15 MB.",
  formato: "Vídeo ainda não serve de prova.",
  localizacao: "Não consegui tirar a localização dessa foto, por isso não guardei.",
};
const COMO_REENVIAR: Readonly<Record<FalhaDoArquivo, string>> = {
  nao_baixou: "Mande de novo.",
  nao_guardou: "Mande de novo daqui a pouco.",
  grande: "Mande um menor.",
  formato: "Mande uma foto, um documento, um áudio ou um texto.",
  localizacao: "Mande como foto comum da conversa, não como documento.",
};

/** Textos que faltavam em `TEXTOS_DE_ACAO`. */
export const TEXTOS_DA_CONVERSA = {
  so_no_privado: () => "Isso eu resolvo no privado. Me mande a mesma mensagem lá.",
  privado_falhou: () => "Não consegui te mandar no privado. Me chame lá e escreva *pendências*.",
  arquivo_falhou: (acao: number, motivo: FalhaDoArquivo) =>
    `${FALHA_DO_ARQUIVO[motivo]} A *${codigoDaAcao(acao)}* continua aberta.\n${COMO_REENVIAR[motivo]}`,
  prova_recusada: (acao: number) => `Essa prova já foi recusada. A *${codigoDaAcao(acao)}* continua aberta: mande outra.`,
  sobre_a_acao: (acao: number, descricao: string, prazo: string) => {
    const a = codigoDaAcao(acao);
    return `*${a}* · ${limparCampo(descricao, 80)}, até ${diaCurto(prazo)}\nResponda *feito ${a}*, *prazo ${a} 25/12* ou *passar ${a} Maria*.`;
  },
  ja_e_sua: (acao: number) => `A *${codigoDaAcao(acao)}* já está com você. Nada mudou.`,
  ficou_sua: (acao: number) => `A *${codigoDaAcao(acao)}* agora é sua. Mande *feito ${codigoDaAcao(acao)}* quando terminar.`,
  nomes_iguais: (acao: number) =>
    `Há mais de uma pessoa com esse nome e o mesmo cargo no cadastro. A *${codigoDaAcao(acao)}* continua como está. Peça à equipe Máxima para acertar o cadastro.`,
  ou_nome_e_cargo: (acao: number) => `Responda o número, ou *passar ${codigoDaAcao(acao)}* com nome e cargo.`,
  pergunta_encerrada: () => "Essa pergunta já foi respondida ou passou do prazo. Mande *pendências* para ver o que falta.",
  opcao_invalida: () => "Não entendi. Responda só o código da ação, como *A17*.",
};

const responder = (...textos: string[]): RespostaDaConversa => ({ textos, sigilosa: false });
const textoDe = (msg: InboundChannelMessage): string => msg.text.trim() || (msg.media?.caption ?? "").trim();

/** Uma mensagem de pessoa cadastrada. Em grupo, só pendências, e a lista vai no privado. */
export async function atenderAcoes(deps: DepsDaConversaDeAcoes, entrada: EntradaDaConversa): Promise<RespostaDaConversa | null> {
  const { msg, pessoa } = entrada;
  if (!pessoa) return null;
  const comando = lerComandoDeAcao(textoDe(msg));
  if (msg.isGroup) {
    if (!comando || comando.tipo === "codigo" || (comando.tipo === "feito" && comando.acao === null)) return null;
    if (comando.tipo !== "pendencias") return responder(TEXTOS_DA_CONVERSA.so_no_privado());
    const lista = await new Atendimento(deps, entrada, pessoa).pendencias(comando.filtro);
    const saiu = await deps.responderNoPrivado(entrada, lista.textos).catch(() => false);
    return responder(saiu ? T.pendencias_no_grupo() : TEXTOS_DA_CONVERSA.privado_falhou());
  }
  return new Atendimento(deps, entrada, pessoa).atender(comando);
}

/** Perguntas desta pessoa, no formato do árbitro de "1", "sim" e "não". */
export async function interacoesParaArbitro(
  { store }: Pick<DepsDoServico, "store">,
  entrada: EntradaDaConversa & { pessoa: PessoaDaConversa },
): Promise<InteracaoAberta[]> {
  const { pessoa, agora } = entrada;
  const abertas = await store.acoes.interacoesAbertas(pessoa.organizationId, pessoa.usuarioId, agora);
  const ehRecente = await ultimaPergunta(store, entrada, abertas);
  return abertas.map((i): InteracaoAberta => {
    const recente = ehRecente(i);
    const contexto = lerContexto(i);
    const acao = contexto.acao ? codigoDaAcao(contexto.acao.codigo) : "";
    switch (i.tipo) {
      case "aviso":
        return { id: i.id, tipo: "confirmacao", referencia: "AVISO", paraQue: "mandar o aviso", recente };
      case "confirmar_prova":
        return { id: i.id, tipo: "confirmacao", referencia: acao, paraQue: `confirmar a prova da ${acao}`, recente };
      case "aguardar_prova":
        return { id: i.id, tipo: "conteudo", referencia: acao, paraQue: `mandar a prova da ${acao}`, recente };
      case "escolher_acao":
        return { id: i.id, tipo: "escolha", referencia: contexto.pessoas ? acao : "ACAO", paraQue: contexto.pessoas ? `dizer para quem vai a ${acao}` : "escolher a ação", recente };
    }
  });
}

/**
 * A pergunta ainda é a última coisa que o Max disse a esta pessoa, há no máximo 15 minutos? O histórico guarda as
 * respostas e o que saiu pela porta; pedido de liberação fica só no envio. Depois disso, "1" ou "sim" é de outro assunto.
 */
async function ultimaPergunta(
  store: GovernanceStore,
  { msg, pessoa, organizationId, agora }: EntradaDaConversa & { pessoa: PessoaDaConversa },
  perguntas: readonly InteracaoPendente[],
): Promise<(i: InteracaoPendente) => boolean> {
  const noPrazo = (i: InteracaoPendente) => agora.getTime() - Date.parse(i.criadoEm) <= RESPOSTA_CURTA_MS;
  const candidatas = perguntas.filter(noPrazo);
  if (candidatas.length === 0) return () => false;
  const desde = new Date(Math.min(...candidatas.map((i) => Date.parse(i.criadoEm))));
  const deLiberacao = await store.liberacao.pedidosDaPessoa({ organizationId: pessoa.organizationId, usuarioId: pessoa.usuarioId }, pessoa.telefone);
  const conversas = new Set([pessoa.organizationId, organizationId ?? pessoa.organizationId]);
  const [historicos, envios] = await Promise.all([
    Promise.all([...conversas].map((org) => store.listMensagensRecentesWhatsapp(org, msg.sessionId, msg.replyChatId ?? msg.chatId, { limit: 50 }))),
    Promise.all(
      [...new Set([...conversas, ...deLiberacao.map((p) => p.organizationId)])].map((org) =>
        store.envios.listarEnvios(org, { pessoaId: pessoa.usuarioId, entregas: ["aceita", "incerta"], limite: 50 }),
      ),
    ),
  ]);
  const ditas = [
    ...historicos.flatMap((h) =>
      h
        .filter((m) => m.direcao !== "inbound" && m.statusEntrega !== "falha" && m.statusEntrega !== "nao_enviada")
        .slice(-1)
        .map((m) => ({ em: Date.parse(m.enviadoEm), conversa: m.correlationId })),
    ),
    ...envios.flat().flatMap((e) => (e.enviadoEm ? [{ em: e.enviadoEm.getTime(), conversa: e.correlationId }] : [])),
  ];
  const depois = ditas.filter((d) => d.em >= desde.getTime());
  return (i) => noPrazo(i) && depois.every((d) => d.em < Date.parse(i.criadoEm) || d.conversa === lerContexto(i).correlationId);
}

/** Resposta curta que o árbitro entregou a uma pergunta desta pessoa. */
export async function responderInteracao(
  deps: DepsDaConversaDeAcoes,
  entrada: EntradaDaConversa,
  resposta: Extract<DonoDaResposta, { dono: "interacao" }>,
): Promise<RespostaDaConversa> {
  const { pessoa } = entrada;
  const abertas = pessoa && !entrada.msg.isGroup ? await deps.store.acoes.interacoesAbertas(pessoa.organizationId, pessoa.usuarioId, entrada.agora) : [];
  const interacao = abertas.find((i) => i.id === resposta.id);
  if (!pessoa || !interacao) return responder(TEXTOS_DA_CONVERSA.pergunta_encerrada());
  return new Atendimento(deps, entrada, pessoa).responderPergunta(interacao, resposta);
}

interface OrigemDaPergunta {
  sessao: string;
  mensagem: string | null;
  /** A resposta que leva a pergunta sai com este mesmo id. */
  correlationId: string;
}

/** Abre a espera de prova e devolve o que dizer. É só isto que o agente pode fazer para concluir uma ação. */
export async function pedirProva(
  { store }: Pick<DepsDoServico, "store">,
  pessoa: Pick<PessoaDaConversa, "organizationId" | "usuarioId">,
  acao: AcaoDaPessoa,
  origem: OrigemDaPergunta,
  agora: Date,
): Promise<string> {
  await abrirPergunta({ store }, pessoa, "aguardar_prova", { acao: { ...acao.ref, codigo: acao.codigo } }, origem, agora);
  return T.pedir_prova({ acao: acao.codigo, descricao: acao.acao.oQue, prova: provaCombinada(acao) });
}

/** Uma pergunta por vez: a nova encerra as outras desta frente, para "1" ter um dono só. */
async function abrirPergunta(
  { store }: Pick<DepsDoServico, "store">,
  { organizationId, usuarioId }: Pick<PessoaDaConversa, "organizationId" | "usuarioId">,
  tipo: "escolher_acao" | "aguardar_prova" | "confirmar_prova",
  contexto: ContextoDaInteracao,
  origem: OrigemDaPergunta,
  agora: Date,
): Promise<void> {
  const nova = await store.acoes.abrirInteracao(
    organizationId,
    { usuarioId, sessao: origem.sessao, tipo, contexto: { ...contexto, correlationId: origem.correlationId }, mensagemOrigem: origem.mensagem, expiraEm: new Date(agora.getTime() + VALIDADE_MS) },
    agora,
  );
  // Mensagem reenviada: a pergunta dela já foi respondida e não pode encerrar a de agora.
  if (nova.status !== "aberta") return;
  for (const i of await store.acoes.interacoesAbertas(organizationId, usuarioId, agora)) {
    if (i.id !== nova.id && i.tipo !== "aviso") await store.acoes.fecharInteracao(organizationId, i.id, { usuarioId, desfecho: "descartada" }, agora);
  }
}

class Atendimento {
  private readonly org: string;
  private readonly quem: QuemAge;

  constructor(
    private readonly deps: DepsDaConversaDeAcoes,
    private readonly entrada: EntradaDaConversa,
    private readonly pessoa: PessoaDaConversa,
  ) {
    // Só o cadastro diz de quem é a ação: a Organização é a da pessoa, mesmo atendendo outra pela Carteira.
    this.org = pessoa.organizationId;
    this.quem = {
      organizationId: this.org,
      organizacaoDaPessoa: this.org,
      usuarioId: pessoa.usuarioId,
      nome: pessoa.nome,
      correlationId: entrada.correlationId,
      agora: entrada.agora,
    };
  }

  async atender(comando: ComandoDeAcao | null): Promise<RespostaDaConversa | null> {
    const { media } = this.entrada.msg;
    // Arquivo com "A17" na legenda é a prova da A17.
    if (media && comando?.tipo === "codigo") return this.provaDaAcao(comando.acao, null);
    if (media && !comando) return this.arquivoSolto();
    switch (comando?.tipo) {
      case undefined:
        return this.textoSolto();
      case "um_por_vez":
        return responder(T.um_por_vez());
      case "pendencias":
        return this.pendencias(comando.filtro);
      case "mostrar": {
        const { confirmacoes } = await this.listar();
        return responder(...(confirmacoes.length ? confirmacoes.slice(0, 3).map((c) => c.texto) : [T.nada_para_mostrar()]));
      }
      case "aceita":
      case "recusa":
        return this.decidir(comando.pedido, comando.tipo === "aceita", comando.tipo === "recusa" ? comando.motivo : null);
      case "codigo":
        return this.soCodigo(comando.acao);
      case "feito":
        return this.provaDaAcao(comando.acao, comando.prova);
      case "prazo":
        return this.prazo(comando);
      case "passar":
        return this.passar(comando);
    }
  }

  private async listar() {
    // Quem herdou o pedido de um gestor que saiu já o vê na lista.
    await reencaminharPedidos(this.deps, this.quem);
    return listarPendencias({ store: this.deps.store, previaDoAviso: this.deps.avisos.previa }, this.pessoa, this.entrada.agora);
  }
  async pendencias(filtro: "liberar" | "confirmar" | "fazer" | null): Promise<RespostaDaConversa> {
    return responder(T.pendencias({ ...(await this.listar()), filtro, agora: this.entrada.agora }));
  }

  // ---- Prova ----------------------------------------------------------------
  /** "feito" com ou sem código; `null` com nenhuma ação cobrada segue para o agente. */
  private async provaDaAcao(codigo: number | null, texto: string | null): Promise<RespostaDaConversa | null> {
    const temProva = this.entrada.msg.media !== undefined || texto !== null;
    if (codigo !== null) {
      const acao = await this.minhaAcao(codigo);
      if (!acao) return this.naoEncontrada(codigo);
      return temProva ? this.concluir(acao, { msg: this.entrada.msg, texto }) : this.pedirProva(acao);
    }
    const candidatas = await this.citadasOuCobradas();
    const [unica, ...outras] = candidatas;
    if (!unica) return null;
    if (outras.length) return this.perguntarQual(candidatas, temProva);
    return temProva ? this.concluir(unica, { msg: this.entrada.msg, texto }) : this.pedirProva(unica);
  }

  /** Arquivo sem dizer de que ação é: citação, prova pedida ou ação cobrada. Fora disso é conversa. */
  private async arquivoSolto(): Promise<RespostaDaConversa | null> {
    const { msg } = this.entrada;
    const texto = textoDe(msg) || null;
    const serve = (a: MinhaAcao, pedida: boolean) =>
      msg.media?.kind !== "audio" || a.tipoProva === "audio" || (pedida && (a.tipoProva === "livre" || a.tipoProva === "indefinido"));
    const citadas = (await this.citadas()).filter((a) => serve(a, false));
    if (citadas.length === 0) {
      const esperada = await this.acaoEsperandoProva();
      if (esperada && serve(esperada.acao, true)) {
        const direta = (await this.citaAPergunta(esperada.pergunta)) || (!msg.quoted && this.logoDepois(esperada.pergunta) && legendaDaProva(texto, esperada.acao));
        return direta ? this.concluir(esperada.acao, { msg, texto }) : this.perguntarSeEProva(esperada.acao);
      }
    }
    const candidatas = citadas.length ? citadas : (await this.cobradas()).filter((a) => serve(a, false));
    const [unica, ...outras] = candidatas;
    if (!unica) return null;
    if (outras.length) return this.perguntarQual(candidatas, true);
    return citadas.length ? this.concluir(unica, { msg, texto }) : this.perguntarSeEProva(unica);
  }

  /** Texto depois do pedido de prova, ou o nome que faltava num repasse. O resto é do agente. */
  private async textoSolto(): Promise<RespostaDaConversa | null> {
    const { msg, agora } = this.entrada;
    const texto = textoDe(msg);
    if (!texto || texto.includes("?")) return null;
    const escolha = (await this.perguntas()).find((i) => i.tipo === "escolher_acao");
    const { acao, pessoas } = escolha ? lerContexto(escolha) : {};
    if (acao && pessoas) {
      const { ficha, usuarios } = await lerCadastro(this.deps.store, this.org);
      const r = resolverPessoa(texto, usuarios, ficha);
      if (r.tipo !== "uma" || !pessoas.includes(r.id)) return null;
      return (await this.aindaVale(escolha!)) ? this.passarPara(acao.codigo, r.id) : this.perguntarPessoa(acao.codigo, pessoas);
    }
    const esperada = await this.acaoEsperandoProva();
    if (!esperada) return null;
    const { acao: pedida, pergunta } = esperada;
    const { tipoProva } = pedida;
    if (tipoProva === "numero" && numeroCombinado(texto, pedida)) {
      return (await this.aindaVale(pergunta)) || (await this.citaAPergunta(pergunta)) ? this.concluir(pedida, { msg, texto }) : this.perguntarSeEProva(pedida);
    }
    if (agora.getTime() - Date.parse(pergunta.criadoEm) > PROVA_ESCRITA_MS) return null;
    if (tipoProva === "numero" && /\d/.test(texto)) return this.perguntarSeEProva(pedida);
    return tipoProva === "texto" || tipoProva === "livre" ? this.perguntarSeEProva(pedida) : null;
  }

  private async concluir(acao: MinhaAcao, original: { msg: InboundChannelMessage; texto: string | null }): Promise<RespostaDaConversa> {
    const { codigo } = acao;
    const r = await concluirComProva(this.deps, this.quem, acao, original);
    if (r.tipo === "arquivo") {
      // A pessoa vai mandar de novo: o próximo arquivo já cai nesta ação.
      await this.pedirProva(acao);
      return responder(TEXTOS_DA_CONVERSA.arquivo_falhou(codigo, r.motivo));
    }
    await this.encerrarPerguntas(codigo);
    if (r.tipo === "nao_encontrada") return this.naoEncontrada(codigo);
    await marcarPelaProva(this.deps.store, this.org, this.quem.usuarioId, acao.ref, original.msg.messageId, this.entrada.agora);
    if (r.tipo === "recusada") return responder(TEXTOS_DA_CONVERSA.prova_recusada(codigo));
    if (r.tipo === "pedido") return this.pedidoFeito(codigo, r, (gestor, aviso) => T.prova_em_analise({ acao: codigo, gestor, aviso }));
    return responder(T.concluida({ acao: codigo, descricao: acao.acao.oQue }));
  }

  private async pedirProva(acao: MinhaAcao): Promise<RespostaDaConversa> {
    return responder(await pedirProva(this.deps, this.pessoa, acao, this.origem(), this.entrada.agora));
  }

  private async perguntarSeEProva(acao: MinhaAcao): Promise<RespostaDaConversa> {
    await this.abrir("confirmar_prova", { acao: { ...acao.ref, codigo: acao.codigo }, mensagem: this.guardarMensagem() });
    return responder(T.confirmar_prova({ acao: acao.codigo, descricao: acao.acao.oQue }));
  }

  private async perguntarQual(acoes: readonly MinhaAcao[], temProva: boolean): Promise<RespostaDaConversa> {
    await this.abrir("escolher_acao", { acoes: acoes.map((a) => a.codigo), ...(temProva ? { mensagem: this.guardarMensagem() } : {}) });
    return responder(T.qual_acao({ acoes: acoes.map((a) => ({ codigo: a.codigo, descricao: a.acao.oQue })) }));
  }

  // ---- Prazo e repasse ------------------------------------------------------
  private async prazo({ acao: codigo, quando }: Extract<ComAcao, { tipo: "prazo" }>): Promise<RespostaDaConversa> {
    const acao = await this.minhaAcao(codigo);
    if (!acao) return this.naoEncontrada(codigo);
    if (!quando) return responder(T.pedir_data({ acao: codigo }));
    const { fuso } = await lerCadastro(this.deps.store, this.org);
    const data = lerData(quando, relogioDeParede(this.entrada.agora, fuso).dia);
    if (!data.ok) return responder(data.motivo === "passada" ? T.data_passada({ acao: codigo }) : T.pedir_data({ acao: codigo }));
    const r = await pedirPrazo(this.deps, this.quem, acao, data.dia);
    if (r.tipo === "nao_encontrada") return this.naoEncontrada(codigo);
    if (r.tipo === "feita") return responder(T.prazo_mudou({ acao: codigo, novoPrazo: data.dia }));
    return this.pedidoFeito(codigo, r, (gestor, aviso) => T.pedido_enviado({ acao: codigo, gestor, aviso, mudanca: { tipo: "prazo", novoPrazo: data.dia } }));
  }

  private async passar({ acao: codigo, para }: Extract<ComAcao, { tipo: "passar" }>): Promise<RespostaDaConversa> {
    if (!(await this.acaoParaPassar(codigo))) return this.naoEncontrada(codigo);
    if (!para) return responder(T.pedir_pessoa({ acao: codigo }));
    const { ficha, usuarios } = await lerCadastro(this.deps.store, this.org);
    const r = resolverPessoa(para, usuarios, ficha);
    if (r.tipo === "nenhuma") return responder(T.pessoa_nao_encontrada({ acao: codigo, nome: para }));
    return r.tipo === "uma" ? this.passarPara(codigo, r.id) : this.perguntarPessoa(codigo, r.ids);
  }

  private async perguntarPessoa(codigo: number, ids: readonly string[]): Promise<RespostaDaConversa> {
    const acao = await this.acaoParaPassar(codigo);
    if (!acao) return this.naoEncontrada(codigo);
    const { ficha, usuarios } = await lerCadastro(this.deps.store, this.org);
    const opcoes = opcoesDePessoa(ids, usuarios, ficha);
    if (!opcoes) return responder(TEXTOS_DA_CONVERSA.nomes_iguais(codigo));
    const mostradas = opcoes.slice(0, MAXIMO_DE_OPCOES);
    await this.abrir("escolher_acao", { acao: { ...acao.ref, codigo }, pessoas: ids.slice(0, MAXIMO_DE_OPCOES) });
    return responder(`${T.qual_pessoa({ opcoes: mostradas })}\n${TEXTOS_DA_CONVERSA.ou_nome_e_cargo(codigo)}`);
  }

  private async passarPara(codigo: number, usuarioId: string): Promise<RespostaDaConversa> {
    const acao = await this.acaoParaPassar(codigo);
    if (!acao) return this.naoEncontrada(codigo);
    if (acao.dono === usuarioId) return responder(TEXTOS_DA_CONVERSA.ja_e_sua(codigo));
    const { usuarios } = await lerCadastro(this.deps.store, this.org);
    const para = usuarios.find((u) => u.id === usuarioId && u.ativo)?.nome;
    if (!para) return responder(T.pedir_pessoa({ acao: codigo }));
    const r = await passarAdiante(this.deps, this.quem, acao, usuarioId);
    await this.encerrarPerguntas(codigo);
    if (r.tipo === "nao_encontrada") return this.naoEncontrada(codigo);
    if (r.tipo === "feita") return responder(r.aviso ? T.passada_adiante({ acao: codigo, para, aviso: r.aviso }) : TEXTOS_DA_CONVERSA.ficou_sua(codigo));
    return this.pedidoFeito(codigo, r, (gestor, aviso) => T.pedido_enviado({ acao: codigo, gestor, aviso, mudanca: { tipo: "passar", para } }));
  }

  // ---- Gestor ---------------------------------------------------------------
  private async decidir(pedido: number, aceita: boolean, motivo: string | null): Promise<RespostaDaConversa> {
    // A equipe Máxima responde, pela Carteira, ao pedido que ficou sem gestor na fazenda em atendimento.
    const organizacoes = new Set([this.org, this.entrada.organizationId ?? this.org]);
    for (const organizationId of organizacoes) {
      const r = await decidirPedido(this.deps, { ...this.quem, organizationId }, pedido, { aceita, motivo });
      if (r.tipo === "encerrado") return responder(T.pedido_ja_respondido({ pedido }));
      if (r.tipo === "decidido") {
        return responder(T.decisao_registrada({ pedido, aceito: aceita, solicitante: r.solicitante, aviso: r.aviso }));
      }
    }
    return responder(T.pedido_nao_encontrado({ pedido }));
  }

  private pedidoFeito(codigo: number, r: PedidoFeito, comGestor: (gestor: string, aviso: SituacaoDoAviso) => string): RespostaDaConversa {
    return responder(r.gestor === null ? T.pedido_sem_gestor({ acao: codigo, aviso: r.aviso }) : comGestor(r.gestor, r.aviso));
  }

  // ---- Perguntas em aberto --------------------------------------------------
  private async soCodigo(codigo: number): Promise<RespostaDaConversa> {
    const escolha = (await this.perguntas()).find((i) => i.tipo === "escolher_acao");
    const contexto = escolha && lerContexto(escolha);
    if (contexto?.pessoas && contexto.acao?.codigo === codigo) return this.perguntarPessoa(codigo, contexto.pessoas);
    if (contexto?.acoes) return this.escolherAcao(codigo, contexto);
    const acao = await this.minhaAcao(codigo);
    return acao ? responder(TEXTOS_DA_CONVERSA.sobre_a_acao(codigo, acao.acao.oQue, acao.acao.quando)) : this.naoEncontrada(codigo);
  }

  private async escolherAcao(codigo: number, { mensagem }: ContextoDaInteracao): Promise<RespostaDaConversa> {
    const acao = await this.minhaAcao(codigo);
    if (!acao) return this.naoEncontrada(codigo);
    const original = mensagem && this.recuperarMensagem(mensagem);
    return original ? this.concluir(acao, original) : this.pedirProva(acao);
  }

  async responderPergunta(i: InteracaoPendente, r: Extract<DonoDaResposta, { dono: "interacao" }>): Promise<RespostaDaConversa> {
    const contexto = lerContexto(i);
    const resposta = "resposta" in r ? r.resposta : null;
    if (i.tipo === "aviso" || i.tipo === "confirmar_prova") {
      if (resposta !== "confirmar" && resposta !== "descartar") return responder(T.resposta_invalida({ referencia: contexto.acao ? codigoDaAcao(contexto.acao.codigo) : "AVISO" }));
      if (i.tipo === "aviso") return this.deps.avisos.responder(this.entrada, i, resposta);
      if (resposta === "descartar") {
        await this.deps.store.acoes.fecharInteracao(this.org, i.id, { usuarioId: this.quem.usuarioId, desfecho: "descartada" }, this.entrada.agora);
        return responder(T.descartado());
      }
      return contexto.acao ? this.escolherAcao(contexto.acao.codigo, contexto) : responder(TEXTOS_DA_CONVERSA.pergunta_encerrada());
    }
    const numero = "numero" in r ? r.numero : 0;
    if (i.tipo === "aguardar_prova") {
      const acao = contexto.acao && (await this.minhaAcao(contexto.acao.codigo));
      if (!acao) return responder(TEXTOS_DA_CONVERSA.pergunta_encerrada());
      return acao.tipoProva === "numero" ? this.concluir(acao, { msg: this.entrada.msg, texto: textoDe(this.entrada.msg) }) : this.pedirProva(acao);
    }
    const { acao, pessoas, acoes = [] } = contexto;
    const pessoa = pessoas?.[numero - 1];
    if (acao && pessoa) return this.passarPara(acao.codigo, pessoa);
    const escolhida = acoes[numero - 1];
    if (escolhida !== undefined && numero <= MAXIMO_DE_OPCOES) return this.escolherAcao(escolhida, contexto);
    // A lista de novo, para o número seguinte responder à última mensagem.
    return acao && pessoas ? this.perguntarPessoa(acao.codigo, pessoas) : responder(TEXTOS_DA_CONVERSA.opcao_invalida());
  }

  private perguntas(): Promise<InteracaoPendente[]> {
    return this.deps.store.acoes.interacoesAbertas(this.org, this.quem.usuarioId, this.entrada.agora);
  }
  private origem() {
    return { sessao: this.entrada.msg.sessionId, mensagem: idDaMensagem(this.entrada.msg), correlationId: this.entrada.correlationId };
  }
  private abrir(tipo: "escolher_acao" | "confirmar_prova", contexto: ContextoDaInteracao): Promise<void> {
    return abrirPergunta(this.deps, this.pessoa, tipo, contexto, this.origem(), this.entrada.agora);
  }
  /** A ação foi resolvida: as perguntas sobre ela, ou sobre "qual ação", perdem o sentido. */
  private async encerrarPerguntas(codigo: number): Promise<void> {
    const { store } = this.deps;
    for (const i of await this.perguntas()) {
      const daAcao = lerContexto(i).acao?.codigo;
      if (i.tipo !== "aviso" && (daAcao === codigo || daAcao === undefined)) {
        await store.acoes.fecharInteracao(this.org, i.id, { usuarioId: this.quem.usuarioId, desfecho: "confirmada" }, this.entrada.agora);
      }
    }
  }

  /** Sem remetente nem bytes: o arquivo é baixado de novo do provedor quando a pessoa confirmar. */
  private guardarMensagem(): NonNullable<ContextoDaInteracao["mensagem"]> {
    const { messageId, sessionId, idDoProvedor, timestamp, media } = this.entrada.msg;
    const id = idDoProvedor ?? messageId;
    return {
      messageId: id,
      sessionId,
      idDoProvedor: id,
      timestamp,
      texto: textoDe(this.entrada.msg) || null,
      ...(media
        ? { media: { kind: media.kind, mimeType: media.mimeType, ...(media.url ? { url: media.url } : {}), ...(media.mediaMessageId ? { mediaMessageId: media.mediaMessageId } : {}) } }
        : {}),
    };
  }
  /** A resposta vem da mesma conversa: o chat é o da mensagem de agora. */
  private recuperarMensagem({ texto, ...guardada }: NonNullable<ContextoDaInteracao["mensagem"]>): { msg: InboundChannelMessage; texto: string | null } {
    const { rawPayload: _bruto, media: _midia, quoted: _citada, ...atual } = this.entrada.msg;
    return { msg: InboundChannelMessageSchema.parse({ ...atual, ...guardada, text: texto ?? "" }), texto };
  }

  // ---- Ações da pessoa --------------------------------------------------------
  private async minhaAcao(codigo: number): Promise<MinhaAcao | null> {
    const { store } = this.deps;
    const acao = await acaoPorCodigo(store, this.org, codigo, await store.listUsuarios(this.org));
    return acao?.dono === this.quem.usuarioId ? acao : null;
  }
  /** A própria ação ou, com Nível 2, a que ficou sem dono confirmado. */
  private async acaoParaPassar(codigo: number): Promise<MinhaAcao | null> {
    const { store } = this.deps;
    const acao = await acaoPorCodigo(store, this.org, codigo, await store.listUsuarios(this.org));
    if (!acao || acao.dono === this.quem.usuarioId) return acao;
    return acao.dono === null && (await nivelNaOrganizacao(store, this.quem, this.org)) >= NIVEL_DE_GESTOR ? acao : null;
  }
  private async minhasAcoes(): Promise<MinhaAcao[]> {
    const { store } = this.deps;
    return (await acoesAbertas(store, this.org, await store.listUsuarios(this.org), this.entrada.agora)).filter((a) => a.dono === this.quem.usuarioId);
  }
  private async citadas(): Promise<MinhaAcao[]> {
    if (!this.entrada.msg.quoted) return [];
    const refs = await this.deps.acoesDaCitacao(this.org, this.quem.usuarioId, this.entrada.msg);
    if (refs.length === 0) return [];
    return (await this.minhasAcoes()).filter((a) => refs.some((r) => r.planoId === a.ref.planoId && r.acaoId === a.ref.acaoId));
  }
  /** Ações ainda abertas que a pessoa já recebeu numa cobrança. */
  private async cobradas(): Promise<MinhaAcao[]> {
    const cobrancas = await this.deps.store.acoes.listarCobrancas(this.org, { destinatarioId: this.quem.usuarioId });
    const recebidas = cobrancas.filter((c) => !c.escalada && (c.resultado === "aceita" || c.resultado === "incerta"));
    if (recebidas.length === 0) return [];
    return (await this.minhasAcoes()).filter((a) => recebidas.some((c) => c.planoId === a.ref.planoId && c.acaoId === a.ref.acaoId));
  }
  private async citadasOuCobradas(): Promise<MinhaAcao[]> {
    const citadas = await this.citadas();
    return citadas.length ? citadas : this.cobradas();
  }
  private async acaoEsperandoProva(): Promise<{ acao: MinhaAcao; pergunta: InteracaoPendente } | null> {
    const espera = (await this.perguntas()).find((i) => i.tipo === "aguardar_prova");
    const codigo = espera && lerContexto(espera).acao?.codigo;
    const acao = codigo === undefined ? null : await this.minhaAcao(codigo);
    return espera && acao ? { acao, pergunta: espera } : null;
  }
  /** A mesma regra do árbitro, para a resposta curta que ele não lê ("350 kg", um nome). */
  private async aindaVale(pergunta: InteracaoPendente): Promise<boolean> {
    return (await ultimaPergunta(this.deps.store, { ...this.entrada, pessoa: this.pessoa }, [pergunta]))(pergunta);
  }
  private logoDepois(pergunta: InteracaoPendente): boolean {
    return this.entrada.agora.getTime() - Date.parse(pergunta.criadoEm) <= RESPOSTA_CURTA_MS;
  }
  /** A mensagem cita a resposta em que o Max fez esta pergunta. */
  private async citaAPergunta(pergunta: InteracaoPendente): Promise<boolean> {
    const { msg, organizationId } = this.entrada;
    const { correlationId } = lerContexto(pergunta);
    if (!msg.quoted || !correlationId) return false;
    for (const org of new Set([this.org, organizationId ?? this.org])) {
      const historico = await this.deps.store.listMensagensRecentesWhatsapp(org, msg.sessionId, msg.replyChatId ?? msg.chatId, { limit: 200 });
      if (historico.some((m) => m.direcao !== "inbound" && m.correlationId === correlationId && m.providerMessageId === msg.quoted?.messageId)) return true;
    }
    return false;
  }
  private naoEncontrada(acao: number): RespostaDaConversa {
    return responder(T.acao_nao_encontrada({ acao }));
  }
}
