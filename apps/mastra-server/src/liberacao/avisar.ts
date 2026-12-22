import {
  type AberturaPedido,
  type ConfigLiberacao,
  type GovernanceStore,
  type Pedido,
  type PedidoCaido,
  type PedidoDetalhado,
  type RefPessoa,
  type TipoAviso,
  type TrabalhoDoRelogio,
  ehB2b,
  lerResultado,
  telefoneCanonico,
} from "@maxima/governance-db";
import { formatarDataHora, formatarPrazo, limparCampo } from "../conversa/texto.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import type { Porteiro } from "../porteiro/porta.js";
import type { AvisosDeLiberacao, DesfechoDaExecucao } from "./contrato.js";
import { type EquipeMaxima, type MotivoDaTrava, NOME_DA_ACAO, type PedidoNoTexto, TEXTOS_DE_LIBERACAO as T } from "./textos.js";
import type { Valor } from "./valor.js";

const MINUTO = 60_000;
const DIA_MS = 24 * 60 * MINUTO;
/** Depois disto, quem pediu fica sabendo da negativa mesmo sem o motivo. */
const ESPERA_DO_MOTIVO_MS = 10 * MINUTO;

/** `execucao.resultado` de uma solicitação de pagamento criada e ainda não paga: nunca é dado como concluído. */
export const AGUARDANDO_BANCO = "aguardando_banco";

/** Textos que a especificação não previa. */
export const TEXTOS_DO_AVISO = {
  decide_a_equipe: () => "Essa ação precisa da liberação da equipe Máxima antes de seguir. Nada foi feito ainda.",
  ainda_nao_avisei: () =>
    "Essa ação precisa de liberação e ainda não consegui avisar o responsável. Vou tentar de novo. Nada foi feito ainda.",
  /** Sem código: quem pediu depois pode não ser do mesmo grupo de quem pediu primeiro. */
  ja_pedido: () =>
    "Outra pessoa já fez um pedido igual, e ele ainda espera a liberação. Não abri outro, e nada foi feito ainda.\nO resultado vai para quem pediu primeiro.",
  perdeu_a_validade: (d: { codigo: string }) =>
    `O pedido *${d.codigo}* não vale mais, porque algo mudou depois que ele nasceu. Nada foi feito. Você não precisa responder.`,
  peca_de_novo: (d: { codigo: string }) =>
    `O pedido *${d.codigo}* não vale mais, porque algo mudou depois que ele nasceu. Nada foi feito.\nSe ainda for preciso, é só pedir de novo.`,
};

/** À equipe Máxima, sem código, valor nem telefone. */
export const TEXTOS_DA_EQUIPE = {
  sem_responsavel: (organizacao: string) =>
    `*${organizacao}*: um pedido de liberação ficou sem responsável com número confirmado. Nada foi feito. Confira quem responde pelas liberações.`,
  resultado_incerto: (organizacao: string) =>
    `*${organizacao}*: um pedido foi liberado e não sei se a ação concluiu. Não vou repetir. Confira no sistema de origem antes de alguém pedir de novo.`,
  codigos_errados: (organizacao: string, nome: string) =>
    `*${organizacao}*: ${nome} mandou 5 códigos de liberação errados em 1 hora. Nenhum deles liberou nada. Confirme com a pessoa se foi ela mesma.`,
};

/** Resultados internos da execução, ditos em português. */
const FALHAS: Readonly<Record<string, string>> = {
  conteudo_nao_confere: "o conteúdo mudou depois do pedido",
  solicitante_inativo: "quem pediu não está mais ativo",
};
const SO_CODIGO_TECNICO = /^[A-Z0-9_]+$|^[a-z0-9]+(?:_[a-z0-9]+)+$/;

export interface DepsDosAvisos {
  store: Pick<GovernanceStore, "liberacao" | "getUsuario" | "getOrganizacao">;
  porteiro: Pick<Porteiro, "enviar">;
  agora: () => Date;
}

export type QuemFalta = { tipo: "pessoa" | "responsavel_da_organizacao"; nome: string } | null;

/** O contrato comum e o que só a conversa e o relógio usam. */
export interface AvisosDaConversa extends AvisosDeLiberacao {
  /** M11 a quem pediu. `motivo: null` = não informado. `true` = ele foi avisado. */
  negativa(organizationId: string, pedido: Pedido, motivo: string | null): Promise<boolean>;
  /** M17: a primeira liberação está registrada. Avisa quem falta e diz quem é. */
  faltaOutra(organizationId: string, pedido: Pedido, quem: RefPessoa): Promise<QuemFalta>;
  /** O auditor foi resolvido e nasceu o pedido do cliente: avisa os responsáveis e quem pediu. */
  seguinte(organizationId: string, proximo: Pedido): Promise<void>;
  /** M06 fora da resposta: a pessoa mudou de assunto com a confirmação aberta. */
  confirmacaoCancelada(pedido: Pedido, quem: RefPessoa, idDaMensagem: string): Promise<void>;
  /** Muitos códigos errados seguidos: a equipe Máxima fica sabendo. Quem errou não é avisado disso. */
  codigosErrados(quem: RefPessoa, organizacoes: string[]): Promise<void>;
  doRelogio(organizationId: string, trabalho: Exclude<TrabalhoDoRelogio, { tipo: "executar" }>): Promise<void>;
  /** Decisões e quedas das últimas horas cujo aviso faltou, e negativas sem motivo há 10 min. */
  decisoesPendentes(organizationId: string, haTempo: () => boolean): Promise<void>;
}

// ---- O pedido em palavras ------------------------------------------------------
/** Só `apresentacao` chega à pessoa: o conteúdo da ação pode ter conta, documento ou chave. */
export const acaoDoPedido = (p: Pedido): string =>
  p.apresentacao.acao ?? (p.acaoIrreversivel ? NOME_DA_ACAO[p.acaoIrreversivel] : "Decisão fora de uma regra");

export function valorNoTexto({ valor }: Pedido): Valor {
  if (valor.situacao === "legivel" && valor.centavos !== null) return { situacao: "legivel", centavos: BigInt(valor.centavos) };
  return { situacao: valor.situacao === "nao_se_aplica" ? "nao_se_aplica" : "ilegivel", centavos: null };
}

/** Na fase do auditor a trava é a discordância; resolvida, o cliente decide pela ação. */
export function motivoDaTrava(p: Pedido): MotivoDaTrava {
  if (p.fase === "auditor") return "divergencia_cross_model";
  return p.motivo === "divergencia_cross_model" ? "acao_irreversivel_hitl" : p.motivo;
}

export interface PedidoVisto extends PedidoNoTexto {
  organizacao: string;
  origem: string;
  fuso: string;
}

export async function verPedido(store: Pick<GovernanceStore, "getOrganizacao">, p: Pedido, agora: Date): Promise<PedidoVisto> {
  const org = await store.getOrganizacao(p.organizationId);
  const fuso = fusoDaOrganizacao(org?.parametrosMetodologia);
  return {
    codigo: p.codigo,
    acao: acaoDoPedido(p),
    valor: valorNoTexto(p),
    destino: p.apresentacao.destino ?? null,
    motivo: motivoDaTrava(p),
    prazo: formatarPrazo(p.expiraEm, agora, fuso),
    organizacao: org?.nome ?? "",
    origem: p.apresentacao.origem ?? "",
    fuso,
  };
}

/** M21, ou a queda quando não há hora certa para contar. */
export async function textoDoEncerrado(store: Pick<GovernanceStore, "getOrganizacao" | "liberacao">, p: Pedido, agora: Date): Promise<string> {
  const { fuso } = await verPedido(store, p, agora);
  const quando = async (): Promise<Date | null> => {
    if (p.status === "expirada") return p.expiraEm;
    if (p.status === "substituida") {
      return p.substituidaPor ? ((await store.liberacao.obterPedido(p.organizationId, p.substituidaPor))?.pedido.criadoEm ?? null) : null;
    }
    const ultima = p.aprovacoes.at(-1);
    return ultima ? new Date(ultima.decididoEm) : null;
  };
  const em = await quando();
  if (!em || p.status === "aberta") return TEXTOS_DO_AVISO.peca_de_novo(p);
  const decisao = ({ aprovada: "liberado", rejeitada: "negado", expirada: "expirado", substituida: "substituído" } as const)[p.status];
  return T.M21({ codigo: p.codigo, decisao, dataHora: formatarDataHora(em, fuso) });
}

export const mesmaPessoa = (a: RefPessoa, b: RefPessoa): boolean =>
  a.usuarioId === b.usuarioId && a.organizationId === b.organizationId;
const semRepetir = <P extends RefPessoa>(pessoas: P[]): P[] => pessoas.filter((r, i) => pessoas.findIndex((x) => mesmaPessoa(x, r)) === i);
const foiReservado = (d: PedidoDetalhado, r: RefPessoa, ...tipos: TipoAviso[]): boolean =>
  d.avisos.some((a) => a.pessoaId === r.usuarioId && tipos.includes(a.tipo));
const soube = (d: PedidoDetalhado, r: RefPessoa): boolean => foiReservado(d, r, "aviso", "subida");
/** Responsáveis desta fase que já podem decidir: o superior só entra depois da subida. */
export const responsaveisAgora = (p: Pedido, agora: Date) =>
  semRepetir(p.responsaveis.filter((r) => r.fase === p.fase && (!r.superior || agora >= p.subidaEm)));
const jaLiberou = (p: Pedido, r: RefPessoa): boolean => p.aprovacoes.some((a) => a.userId === r.usuarioId);

/** Só o tipo do erro: a mensagem do banco pode trazer o código digitado. */
export function registrarFalha(etapa: string, correlationId: string, erro: unknown): void {
  const tipo = erro instanceof Error ? erro.name : typeof erro;
  console.error(`[liberacao] ${etapa} não terminou [correlationId=${correlationId}]: ${tipo}`);
}

/**
 * - `saiu`: enviada, ou pode ter saído. Não repita.
 * - `depois`: não saiu ainda; o relógio volta com a mesma chave.
 * - `nao_sai`: o porteiro recusou este destino.
 */
type Saida = "saiu" | "depois" | "nao_sai";

export function criarAvisos({ store, porteiro, agora }: DepsDosAvisos): AvisosDaConversa {
  const { liberacao } = store;

  const nomeDe = async (r: RefPessoa): Promise<string> => (await store.getUsuario(r.organizationId, r.usuarioId))?.nome ?? "Responsável";

  /** Aviso com valor e código só vai a número que provou posse (M02). O nível, o porteiro confere. */
  async function numeroProvado(r: RefPessoa): Promise<boolean> {
    const u = await store.getUsuario(r.organizationId, r.usuarioId);
    if (!u?.ativo || !u.telefoneVerificado || !u.elegivelEm || agora() < new Date(u.elegivelEm)) return false;
    try {
      return telefoneCanonico(u.telefoneVerificado) === telefoneCanonico(u.telefoneWhatsapp);
    } catch {
      return false;
    }
  }
  async function alcancaveis<P extends RefPessoa>(pessoas: P[]): Promise<P[]> {
    const provados = await Promise.all(pessoas.map(numeroProvado));
    return pessoas.filter((_, i) => provados[i]);
  }

  interface Mensagem {
    pedido: Pedido;
    para: RefPessoa;
    texto: string;
    /** Completa a chave do porteiro, dona da entrega. */
    chave: string;
    /** Marca do store: diz ao relógio que não falta mais. */
    marca?: Exclude<TipoAviso, "reenvio">;
    nivelMinimo?: number;
    peloRelogio?: boolean;
    /** Só faz sentido com o pedido aberto e a pessoa ainda podendo responder. */
    soAberto?: boolean;
  }

  /**
   * Envia primeiro e marca depois. Uma queda no meio faz o relógio repetir a chamada, e a chave do porteiro
   * impede a segunda entrega; marcar antes deixaria a pessoa sem aviso para sempre.
   */
  async function mandar(m: Mensagem): Promise<Saida> {
    const { pedido: p, para } = m;
    const org = p.organizationId;
    const inicio = agora();
    const valeAte = m.soAberto ? p.expiraEm : new Date(inicio.getTime() + DIA_MS);
    if (inicio >= valeAte) return "nao_sai";
    try {
      const r = await porteiro.enviar(
        {
          organizationId: org,
          classe: m.peloRelogio ? "liberacao_relogio" : "liberacao",
          destino: { tipo: "pessoa", usuarioId: para.usuarioId, organizacaoDaPessoa: para.organizationId },
          conteudo: { texto: m.texto },
          referencia: { pedidoId: p.id },
          valeAte,
          sensivel: true,
          nivelMinimo: m.nivelMinimo ?? 0,
          chaveIdempotencia: `liberacao:${p.id}:${para.usuarioId}:${m.chave}`,
          origem: `liberacao:${p.id}`,
          correlationId: p.workflowRunId,
        },
        {
          autorizar: async () => {
            if ((await liberacao.caminhoDaDecisao(org)) !== "whatsapp") return false;
            if (!m.soAberto) return true;
            const atual = (await liberacao.obterPedido(org, p.id))?.pedido;
            return atual?.status === "aberta" && agora() < atual.expiraEm && !jaLiberou(atual, para);
          },
        },
      );
      const saida = situacaoDaSaida(r);
      if (saida === "saiu" && m.marca) await liberacao.reservarAviso(org, p.id, para.usuarioId, m.marca);
      return saida;
    } catch (erro) {
      registrarFalha("aviso", p.workflowRunId, erro);
      return "depois";
    }
  }

  function situacaoDaSaida(r: Awaited<ReturnType<Porteiro["enviar"]>>): Saida {
    if (r.tipo === "enviado" || r.tipo === "incerto") return "saiu";
    if (r.tipo === "bloqueado" || r.tipo === "cancelado") return "nao_sai";
    if (r.tipo !== "duplicado") return "depois";
    if (r.entrega === "aceita" || r.entrega === "incerta") return "saiu";
    return r.entrega === null || r.entrega === "cancelada" ? "nao_sai" : "depois";
  }

  /** `null` = a Organização não decide pelo WhatsApp: nada sai. */
  async function ligada(org: string): Promise<ConfigLiberacao | null> {
    const config = await liberacao.lerConfiguracao(org);
    return config.ligada ? config : null;
  }
  const detalhe = async (p: Pedido): Promise<PedidoDetalhado> =>
    (await liberacao.obterPedido(p.organizationId, p.id)) ?? { pedido: p, execucao: null, avisos: [] };

  // ---- M01
  async function chamar(p: Pedido, pessoas: RefPessoa[], config: ConfigLiberacao, ordem?: number): Promise<Saida[]> {
    const visto = await verPedido(store, p, agora());
    const solicitante = p.solicitante ? await nomeDe(p.solicitante) : p.origem === "rotina" ? null : "";
    const texto = T.M01({
      ...visto,
      solicitante,
      b2b: ehB2b(p) && p.fase === "cliente",
      pessoas: p.liberacoesExigidas > 1 ? 2 : 1,
      limiteCentavos: BigInt(config.limiteCentavos),
    });
    const saidas: Saida[] = [];
    for (const para of pessoas) {
      saidas.push(
        await mandar({
          pedido: p,
          para,
          texto,
          chave: ordem === undefined ? "aviso" : `reenvio:${ordem}`,
          marca: "aviso",
          nivelMinimo: nivelMinimo(p, para),
          soAberto: true,
        }),
      );
    }
    return saidas;
  }
  const nivelMinimo = (p: Pedido, r: RefPessoa): number =>
    Math.min(...p.responsaveis.filter((x) => x.fase === p.fase && mesmaPessoa(x, r)).map((x) => x.nivelMinimo), 4);

  // ---- M26 e quedas
  async function avisarQueda(antigo: Pedido, novo: Pedido | null, avisadosDoNovo: RefPessoa[]): Promise<void> {
    const d = await detalhe(antigo);
    for (const para of semRepetir(antigo.responsaveis.filter((r) => soube(d, r)))) {
      if (foiReservado(d, para, "substituicao")) continue;
      const temNovo = novo !== null && avisadosDoNovo.some((r) => mesmaPessoa(r, para));
      const texto = temNovo ? T.M26(antigo) : TEXTOS_DO_AVISO.perdeu_a_validade(antigo);
      await mandar({ pedido: antigo, para, texto, chave: "substituicao", marca: "substituicao" });
    }
    const quemPediu = antigo.solicitante;
    // Quem fez o pedido novo já sabe; quem fez só o antigo espera um resultado que não virá.
    const jaSabe = novo && (!novo.solicitante || !quemPediu || mesmaPessoa(novo.solicitante, quemPediu));
    if (jaSabe || !quemPediu || foiReservado(d, quemPediu, "substituicao")) return;
    await mandar({ pedido: antigo, para: quemPediu, texto: TEXTOS_DO_AVISO.peca_de_novo(antigo), chave: "substituicao", marca: "substituicao" });
  }

  // ---- Equipe Máxima
  /**
   * Avisa os responsáveis da equipe pela porta, uma vez por assunto e dia. O assunto leva o id do pedido ou da
   * pessoa, nunca o código. Basta um avisado para dizer que a equipe sabe.
   */
  async function avisarEquipe(org: string, assunto: string, texto: string, exceto?: RefPessoa): Promise<EquipeMaxima> {
    const correlationId = `liberacao:equipe:${assunto}`;
    let situacao: EquipeMaxima = "sem_aviso";
    try {
      const equipe = semRepetir((await liberacao.lerConfiguracao(org)).responsaveis.equipe_maxima ?? []);
      for (const para of equipe.filter((r) => !exceto || !mesmaPessoa(r, exceto))) {
        const pedido: Parameters<Porteiro["enviar"]>[0] = {
          organizationId: org,
          classe: "aviso_sistema",
          destino: { tipo: "pessoa", usuarioId: para.usuarioId, organizacaoDaPessoa: para.organizationId },
          conteudo: { texto, assunto: "Aviso sobre liberações" },
          sensivel: true,
          nivelMinimo: 0,
          chaveIdempotencia: `${correlationId}:${para.usuarioId}:${agora().toISOString().slice(0, 10)}`,
          origem: correlationId,
          correlationId,
        };
        const r = await porteiro.enviar(pedido, { autorizar: async () => (await liberacao.caminhoDaDecisao(org)) === "whatsapp" });
        if (r.tipo === "enviado" || (r.tipo === "duplicado" && r.entrega === "aceita")) situacao = "avisada";
        else if (situacao === "sem_aviso" && (r.tipo === "adiado" || (r.tipo === "duplicado" && r.entrega === "pendente"))) situacao = "na_fila";
      }
    } catch (erro) {
      registrarFalha("aviso à equipe", correlationId, erro);
    }
    return situacao;
  }
  const nomeDaOrganizacao = async (org: string): Promise<string> => limparCampo((await store.getOrganizacao(org))?.nome ?? "Organização", 60);

  // ---- M07, M08 e M09
  async function textoDoResultado({ pedido: p, execucao }: DesfechoDaExecucao, para: RefPessoa, equipe: EquipeMaxima): Promise<string | null> {
    const { situacao } = execucao;
    const { texto: resultado } = lerResultado(execucao.resultado);
    if (situacao === "executando") return null;
    if (resultado === AGUARDANDO_BANCO && (situacao === "concluido" || situacao === "incerto")) return T.aguardando_banco(p);
    if (situacao === "sem_acao") return T.sem_acao(p);
    if (situacao === "incerto") return T.M08_incerto({ codigo: p.codigo, onde: p.apresentacao.onde ?? "no sistema de origem", equipe });
    if (situacao === "falhou") {
      const erro = resultado && (FALHAS[resultado] ?? (SO_CODIGO_TECNICO.test(resultado) ? null : resultado));
      return T.M08_falhou({ codigo: p.codigo, erro: erro || "o sistema recusou a ação" });
    }
    const visto = await verPedido(store, p, agora());
    if (jaLiberou(p, para)) return T.M07({ ...visto, protocolo: resultado });
    const ultimo = p.aprovacoes.at(-1);
    const aprovador = ultimo ? await nomeDe({ organizationId: ultimo.organizationId, usuarioId: ultimo.userId }) : "Responsável";
    return T.M09({ ...visto, aprovador, protocolo: resultado });
  }

  async function entregarResultado(desfecho: DesfechoDaExecucao, pessoas: RefPessoa[]): Promise<void> {
    const { pedido: p, execucao } = desfecho;
    const d = await detalhe(p);
    const semResposta = execucao.situacao === "incerto" && lerResultado(execucao.resultado).texto !== AGUARDANDO_BANCO;
    const equipe = semResposta
      ? await avisarEquipe(p.organizationId, `resultado:${p.id}`, TEXTOS_DA_EQUIPE.resultado_incerto(await nomeDaOrganizacao(p.organizationId)))
      : "sem_aviso";
    for (const para of semRepetir(pessoas)) {
      if (foiReservado(d, para, "resultado")) continue;
      const texto = await textoDoResultado(desfecho, para, equipe);
      if (texto) await mandar({ pedido: desfecho.pedido, para, texto, chave: "resultado", marca: "resultado" });
    }
  }

  // ---- M18
  async function contarDecisao(d: PedidoDetalhado, quem: RefPessoa): Promise<void> {
    const p = d.pedido;
    const liberou = p.status === "aprovada";
    if (!liberou && p.status !== "rejeitada") return;
    const outros = semRepetir(p.responsaveis).filter(
      (r) =>
        soube(d, r) &&
        !foiReservado(d, r, "decisao") &&
        !mesmaPessoa(r, quem) &&
        !(p.solicitante && mesmaPessoa(r, p.solicitante)) &&
        // Quem também liberou recebe o resultado, que diz mais.
        !(liberou && jaLiberou(p, r)),
    );
    if (outros.length === 0) return;
    const texto = T.M18({ codigo: p.codigo, aprovador: await nomeDe(quem), decisao: liberou ? "liberou" : "negou" });
    for (const para of outros) await mandar({ pedido: p, para, texto, chave: "decisao", marca: "decisao" });
  }

  // ---- M14 e M15
  async function subir(p: Pedido, pessoas: RefPessoa[]): Promise<void> {
    const visto = await verPedido(store, p, agora());
    const daFase = p.responsaveis.filter((r) => r.fase === p.fase);
    const ehSuperior = (r: RefPessoa) => daFase.some((x) => x.superior && mesmaPessoa(x, r)) && !daFase.some((x) => !x.superior && mesmaPessoa(x, r));
    const calado = daFase.find((r) => !r.superior && !jaLiberou(p, r));
    const aprovador = calado ? await nomeDe(calado) : "O responsável";
    const horas = Math.round((p.subidaEm.getTime() - p.criadoEm.getTime()) / (6 * MINUTO)) / 10;
    const relogio = { chave: "subida", marca: "subida", peloRelogio: true, soAberto: true } as const;
    let faltaChamar = false;
    for (const para of pessoas.filter(ehSuperior)) {
      const texto = T.M14({ ...visto, aprovador, horas });
      if ((await mandar({ pedido: p, para, texto, nivelMinimo: nivelMinimo(p, para), ...relogio })) === "depois") faltaChamar = true;
    }
    // M15 só depois que o superior recebeu de fato.
    if (faltaChamar) return;
    const d = await detalhe(p);
    const superior = daFase.find((r) => ehSuperior(r) && foiReservado(d, r, "subida"));
    const texto = superior ? T.M15({ ...visto, superior: await nomeDe(superior) }) : T.M13(visto);
    for (const para of pessoas.filter((r) => !ehSuperior(r))) {
      await mandar({ pedido: p, para, texto, nivelMinimo: nivelMinimo(p, para), ...relogio });
    }
  }

  const avisos: AvisosDaConversa = {
    async abertura(org, { pedido: p, substituidos, aptos, pedidoDeOutro }: AberturaPedido) {
      const config = await ligada(org);
      if (!config) return { respostaAoSolicitante: TEXTOS_DO_AVISO.decide_a_equipe() };
      for (const antigo of substituidos) await avisarQueda(antigo, p, aptos);
      const d = await detalhe(p);
      const faltam = semRepetir(aptos).filter((r) => !foiReservado(d, r, "aviso"));
      const saidas = await chamar(p, faltam, config);
      const chamados = aptos.filter((r) => !faltam.some((f, i) => mesmaPessoa(f, r) && saidas[i] !== "saiu"));
      if (chamados.length === 0) {
        if (saidas.includes("depois")) return { respostaAoSolicitante: TEXTOS_DO_AVISO.ainda_nao_avisei() };
        const equipe = await avisarEquipe(org, `responsavel:${p.id}`, TEXTOS_DA_EQUIPE.sem_responsavel(await nomeDaOrganizacao(org)));
        return { respostaAoSolicitante: T.M22({ equipe }) };
      }
      if (pedidoDeOutro) return { respostaAoSolicitante: TEXTOS_DO_AVISO.ja_pedido() };
      if (p.fase === "auditor") return { respostaAoSolicitante: T.auditor_discordou() };
      if (p.origem !== "privado") return { respostaAoSolicitante: T.M04() };
      const [unico, ...outros] = semRepetir(chamados);
      const aprovador = unico && outros.length === 0 ? await nomeDe(unico) : "os responsáveis";
      return { respostaAoSolicitante: T.M03({ codigo: p.codigo, aprovador }) };
    },

    async seguinte(org, proximo) {
      if (!(await ligada(org))) return;
      const aptos = await alcancaveis(responsaveisAgora(proximo, proximo.criadoEm));
      const { respostaAoSolicitante: texto } = await avisos.abertura(org, { pedido: proximo, reutilizado: false, substituidos: [], aptos });
      const para = proximo.solicitante;
      if (!para || aptos.some((r) => mesmaPessoa(r, para))) return;
      await mandar({ pedido: proximo, para, texto, chave: "abertura" });
    },

    async codigosErrados(quem, organizacoes) {
      const nome = limparCampo(await nomeDe(quem), 60);
      for (const org of new Set(organizacoes)) {
        if (!(await ligada(org))) continue;
        await avisarEquipe(org, `codigos:${quem.usuarioId}`, TEXTOS_DA_EQUIPE.codigos_errados(await nomeDaOrganizacao(org), nome), quem);
      }
    },

    async decisao(org, pedido, quem) {
      if (await ligada(org)) await contarDecisao(await detalhe(pedido), quem);
    },

    async negativa(org, pedido, motivo) {
      const para = pedido.solicitante;
      const negou = pedido.aprovacoes.find((a) => a.decisao === "rejeitada");
      if (!para || !negou || negou.userId === para.usuarioId || !(await ligada(org))) return false;
      if (foiReservado(await detalhe(pedido), para, "decisao")) return false;
      const aprovador = await nomeDe({ organizationId: negou.organizationId, usuarioId: negou.userId });
      const texto = T.M11({ codigo: pedido.codigo, aprovador, justificativa: motivo });
      return (await mandar({ pedido, para, texto, chave: "decisao", marca: "decisao" })) === "saiu";
    },

    async faltaOutra(org, p, quem) {
      if (!(await ligada(org))) return null;
      const b2b = ehB2b(p) && p.fase === "cliente";
      const doOutroLado = (r: RefPessoa) => !b2b || (r.organizationId === p.organizationId) !== (quem.organizationId === p.organizationId);
      const esperados = await alcancaveis(responsaveisAgora(p, agora()).filter((r) => !jaLiberou(p, r) && doOutroLado(r)));
      const visto = await verPedido(store, p, agora());
      const texto = T.M17_falta_voce({ ...visto, primeiro: await nomeDe(quem) });
      for (const para of esperados) await mandar({ pedido: p, para, texto, chave: "falta", nivelMinimo: nivelMinimo(p, para), soAberto: true });
      const [unico, ...outros] = esperados;
      if (!unico) return null;
      if (b2b) return { tipo: "responsavel_da_organizacao", nome: (await store.getOrganizacao(unico.organizationId))?.nome ?? "outra Organização" };
      return outros.length === 0 ? { tipo: "pessoa", nome: await nomeDe(unico) } : null;
    },

    async confirmacaoCancelada(p, quem, idDaMensagem) {
      const texto = T.M06(await verPedido(store, p, agora()));
      await mandar({ pedido: p, para: quem, texto, chave: `cancelada:${idDaMensagem}`, soAberto: true });
    },

    async resultado(org, desfecho) {
      if (!(await ligada(org))) return;
      const { aprovacoes, solicitante } = desfecho.pedido;
      const aprovadores = aprovacoes.map((a) => ({ organizationId: a.organizationId, usuarioId: a.userId }));
      await entregarResultado(desfecho, [...aprovadores, ...(solicitante ? [solicitante] : [])]);
    },

    async caidos(_org, caidos: PedidoCaido[]) {
      for (const { pedido, novo } of caidos) {
        // A Carteira de uma pessoa derruba pedidos de várias Organizações na mesma chamada.
        const config = await ligada(pedido.organizationId);
        if (!config) continue;
        const aptos = novo ? await alcancaveis(responsaveisAgora(novo, agora())) : [];
        await avisarQueda(pedido, novo, aptos);
        if (novo) await chamar(novo, aptos, config);
      }
    },

    async reenviar(org, pedidoId, operadorId) {
      const ordem = await liberacao.reservarReenvio(org, pedidoId, operadorId);
      const config = await ligada(org);
      const p = (await liberacao.obterPedido(org, pedidoId))?.pedido;
      if (ordem === null || !config || !p) return false;
      const esperados = await alcancaveis(responsaveisAgora(p, agora()).filter((r) => !jaLiberou(p, r)));
      await chamar(p, esperados, config, ordem);
      return true;
    },

    async doRelogio(org, { tipo, pedido: p, pessoas, execucao }) {
      const config = await ligada(org);
      if (!config) return;
      if (tipo === "aviso") await chamar(p, pessoas, config);
      else if (tipo === "subida") await subir(p, pessoas);
      else if (tipo === "resultado") {
        if (execucao) await entregarResultado({ pedido: p, execucao }, pessoas);
      } else {
        const lembrete = tipo === "lembrete";
        const texto = lembrete ? T.M13(await verPedido(store, p, agora())) : T.M16(p);
        for (const para of pessoas) {
          await mandar({ pedido: p, para, texto, chave: tipo, marca: tipo, peloRelogio: true, soAberto: lembrete });
        }
      }
    },

    async decisoesPendentes(org, haTempo) {
      if (!(await ligada(org))) return;
      for (const status of ["rejeitada", "aprovada", "substituida"] as const) {
        for (const d of await liberacao.listarPedidos(org, { status })) {
          if (!haTempo()) return;
          const p = d.pedido;
          if (status === "substituida") {
            if (p.motivoEncerramento === "chave_mudou" || agora() >= p.expiraEm) continue;
            const novo = p.substituidaPor ? ((await liberacao.obterPedido(org, p.substituidaPor))?.pedido ?? null) : null;
            const abertoAgora = novo?.status === "aberta" ? await alcancaveis(responsaveisAgora(novo, agora())) : [];
            await avisarQueda(p, novo, abertoAgora);
            continue;
          }
          const ultima = p.aprovacoes.at(-1);
          const idade = ultima ? agora().getTime() - Date.parse(ultima.decididoEm) : DIA_MS;
          if (ultima?.via !== "whatsapp" || idade >= DIA_MS) continue;
          await contarDecisao(d, { organizationId: ultima.organizationId, usuarioId: ultima.userId });
          if (status === "rejeitada" && idade >= ESPERA_DO_MOTIVO_MS) await avisos.negativa(org, p, null);
        }
      }
    },
  };
  return avisos;
}
