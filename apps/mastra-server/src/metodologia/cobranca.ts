/**
 * Cobrança ativa do Plano de Ação (a IA é ativa): rotina determinística, sem LLM.
 *
 * Disparada por um agendamento com `payload.rotina = "cobranca_plano_acao"`. Junta as ações que
 * vencem hoje ou estão atrasadas (e ainda não foram cobradas hoje) e manda UMA mensagem por
 * pessoa, com até 5 ações e "mais N", sempre no privado e pelo porteiro. O destino é usuário ativo
 * cadastrado: telefone anotado na ação ou no organograma nunca recebe.
 *
 * A partir da 3ª cobrança sem conclusão, a ação vai também para quem está acima no organograma. Se o
 * dono não tem cadastro ou pediu silêncio, vai só para quem está acima e fica uma exceção; sem superior
 * que possa receber, fica só a exceção.
 *
 * O dia de cada ação é reservado antes do envio: queda ou resposta perdida nunca viram uma segunda
 * mensagem no mesmo dia. Só conta como cobrada a ação listada numa mensagem que o canal aceitou.
 */
import { createHash } from "node:crypto";
import { acaoAberta, donoDaAcao, type EnvioRecord, type GovernanceStore, type PessoaRef, type SessaoWahaRecord, type UsuarioRecord } from "@maxima/governance-db";
import {
  codigoDaAcao,
  escaladaSuspensa,
  ROTINA_COBRANCA_PLANO_ACAO,
  type AcaoRef,
  type CobrancaAcao,
  type ExcecaoCobranca,
  type FichaOrganizacao,
  type OrganizacaoTipo,
  type PedidoAcao,
} from "@maxima/shared-types";
import { excecoesDePedidos } from "../acoes/excecoes.js";
import { superiorDe } from "../acoes/pessoas.js";
import { conferirCobrancas, gravarConferidas } from "../acoes/recibos.js";
import { cortar, limparCampo } from "../conversa/texto.js";
import type { CredencialOperador, Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";
import { numeroDaMaxima } from "../whatsapp/grupos.js";
import { carregarFicha } from "./ficha.js";
import {
  acoesParaCobrar,
  cobrancasDoCiclo,
  fusoDaOrganizacao,
  hojeNoFuso,
  listarPlanos,
  type AcaoParaCobrar,
  type AutorEvento,
} from "./plano-acao.js";

/** Reexportado de shared-types (o Admin usa o mesmo valor para criar a rotina). */
export { ROTINA_COBRANCA_PLANO_ACAO };

export interface CobrancaDeps {
  store: GovernanceStore;
  porteiro: Pick<Porteiro, "enviar" | "enviarComoOperador" | "podeReceber">;
  /** Prévia e simulação: recebe cada mensagem montada. Nada sai. */
  mostrar?(msg: { sessionId: string; chatId: string; text: string; correlationId: string }): Promise<unknown>;
  /** A execução ainda pode enviar? Conferida colada a cada envio; `false` para tudo. */
  autorizar?(): Promise<boolean>;
  /** Ainda dá tempo de cobrar mais uma pessoa? `false` deixa o resto para a próxima execução. */
  haTempo?(): boolean;
  /** Chat privado de um telefone no formato do provedor, só para a prévia (padrão `<dígitos>@c.us`). */
  chatPrivado?(telefone: string): string;
}

/** Ações listadas numa mensagem; o resto vira "mais N". */
export const MAX_ACOES_POR_MENSAGEM = 5;
/** Pessoas por execução automática. */
export const MAX_PESSOAS_POR_EXECUCAO = 10;
/** Lugares garantidos às ações da equipe quando a pessoa também tem as próprias. */
const LUGARES_DA_EQUIPE = 2;
/** Uma adiada espera até 7 dias; o aviso tardio de falha chega bem antes disso. */
const DIAS_DE_CONFERENCIA = 8;
const DIA_MS = 86_400_000;
const EVENTO_SEM_DESTINO = "cobranca.sem_destino";

/** O envio deixou de ser permitido no meio da execução (rotina mudou ou reserva venceu): para tudo. */
export class EnvioNaoAutorizadoError extends Error {
  /** Na cobrança, o que já tinha acontecido até parar. */
  parcial?: CobrancaResultado;
  constructor(message = "O envio parou: a rotina mudou, saiu do horário ou a execução venceu.") {
    super(message);
    this.name = "EnvioNaoAutorizadoError";
  }
}

export interface CobrancaInput {
  organizationId: string;
  correlationId: string;
  /** UUID técnico do agendador (audit log). */
  userId: string;
  agentId: string;
  agora: Date;
  /** De onde partiu: `cobranca:<agendamento>` ou, com credencial, `admin:<rota>`. */
  origem: string;
  /** "Executar agora": quem clicou. */
  credencial?: CredencialOperador;
  /** Fuso do agendamento (padrão: fuso da Organização). */
  timezone?: string;
  /** Sessão mostrada na prévia (padrão: o Número da Máxima; sem ele, a sessão ativa da Organização). */
  sessionId?: string;
  /** Limite de pessoas (execução automática). Sem ele, cobra todas. */
  maxPessoas?: number;
  /** Simulação e prévia: monta e mostra, mas não envia nem registra cobrança. */
  simular?: boolean;
}

export interface CobrancaEnvio extends AcaoRef {
  para: string;
  escalada: boolean;
}

export type MotivoSemDestino = ExcecaoCobranca["motivo"];
/** Ação que não pôde ir ao dono. `superiorId` = quem recebe no lugar. */
export interface SemDestino extends AcaoRef {
  usuarioId: string | null;
  motivo: MotivoSemDestino;
  superiorId: string | null;
}

export interface CobrancaResultado {
  hoje: string;
  pendentes: number;
  /** Mensagens que o canal aceitou: uma por pessoa. */
  mensagens: number;
  caracteres: number;
  /** Ações listadas nas mensagens (só estas contam como cobradas). */
  enviadas: CobrancaEnvio[];
  /** Pessoas que ficaram para a próxima execução, pelo limite de pessoas ou de tempo. */
  adiadas: number;
  /** Pessoas com a mensagem guardada até o horário permitido. Ainda não conta como cobrança. */
  aguardando: number;
  /** Pessoas que saíram da lista durante a execução: ação concluída, repassada ou já cobrada, contato alterado. */
  dispensadas: number;
  /** Ações que não foram ao superior porque um pedido do dono está em análise. */
  suspensas: number;
  semDestino: SemDestino[];
  /** `incerta`: o provedor não confirmou; a mensagem pode ter chegado e não se repete hoje. */
  falhas: Array<AcaoRef & { erro: string; incerta?: true }>;
  /** Mensagens (uma por pessoa) que não saíram e que ficaram sem confirmação. `falhas` é por ação. */
  semEntrega: { falhas: number; incertas: number };
  /** Cobranças feitas mais cedo no mesmo dia, uma por mensagem. Não se repetem hoje. */
  jaHoje: { aceitas: number; incertas: number; aguardando: number };
  semSessao: boolean;
}

// ---------------------------------------------------------------------------
// Quem recebe
// ---------------------------------------------------------------------------
const normalizar = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const chaveDaAcao = ({ planoId, acaoId }: AcaoRef): string => `${planoId}:${acaoId}`;

export interface Destinatario {
  usuarioId: string;
  nome: string;
  /** Só para mostrar o chat na prévia. Quem envia recebe o `usuarioId`. */
  telefone: string;
}

export interface ItemDeCobranca extends AcaoParaCobrar {
  codigo: number;
  /** Dono por usuário cadastrado; `null` = sem cadastro ou sem confirmação de quem é. */
  donoId: string | null;
}

const SEM_USUARIO = "sem-usuario";
/**
 * Superior de quem não tem usuário: pela linha dele no organograma, se o nome aparecer uma vez só. O nome não dá
 * posse de nada: só serve para achar quem está acima.
 */
function superiorPeloOrganograma(nome: string, ficha: FichaOrganizacao | null, usuarios: readonly UsuarioRecord[]): string | null {
  const linhas = ficha?.organograma.filter((p) => normalizar(p.nome) === normalizar(nome)) ?? [];
  const [linha] = linhas;
  if (!ficha || !linha || linhas.length > 1) return null;
  const organograma = ficha.organograma.map((p) => (p === linha ? { ...p, usuarioId: SEM_USUARIO } : p));
  return superiorDe(SEM_USUARIO, { organograma }, usuarios);
}

export function resolverDestinatarios(
  item: Pick<ItemDeCobranca, "acao" | "donoId">,
  ficha: FichaOrganizacao | null,
  usuarios: readonly UsuarioRecord[],
): { donoId: string | null; superiorId: string | null; falaComIa: boolean; semDono: "sem_cadastro" | "sem_dono_confirmado" } {
  const { quem } = item.acao;
  const ativos = usuarios.filter((u) => u.ativo);
  const anotado = ativos.find((u) => u.id === quem.usuarioId);
  const linha = ficha?.organograma.find((p) => anotado && p.usuarioId === anotado.id) ?? ficha?.organograma.find((p) => normalizar(p.nome) === normalizar(quem.nome));
  const achado = (anotado && superiorDe(anotado.id, ficha, usuarios)) ?? superiorPeloOrganograma(quem.nome, ficha, usuarios);
  // Sem saber qual dos homônimos é o dono, nenhum deles recebe a cobrança como superior.
  const superior = ativos.find((u) => u.id === achado && u.id !== quem.usuarioId && (item.donoId !== null || normalizar(u.nome) !== normalizar(quem.nome)));
  return {
    donoId: item.donoId,
    superiorId: superior?.id ?? null,
    falaComIa: linha?.falaComIa !== false,
    semDono: anotado || ativos.some((u) => normalizar(u.nome) === normalizar(quem.nome)) ? "sem_dono_confirmado" : "sem_cadastro",
  };
}

export function escolherSessao(sessoes: readonly SessaoWahaRecord[], tipo: OrganizacaoTipo): string | null {
  const preferido = tipo === "cliente" ? "farm" : "internal";
  const ativas = sessoes.filter((s) => s.status === "WORKING");
  const escolhida =
    ativas.find((s) => s.riskProfile === preferido) ?? ativas[0] ?? sessoes.find((s) => s.riskProfile === preferido) ?? sessoes[0];
  return escolhida?.sessionName ?? null;
}

// ---------------------------------------------------------------------------
// Mensagens (curtas, humanas, com próximo passo)
// ---------------------------------------------------------------------------
const primeiroNome = (nome: string) => nome.trim().split(/\s+/)[0] ?? nome;
const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Mensagem ao responsável com uma ação só. */
export function mensagemResponsavel(item: ItemDeCobranca, nome = item.acao.quem.nome): string {
  const { acao, plano } = item;
  const evid = acao.evidenciaEsperada ? ` com a evidência (${acao.evidenciaEsperada})` : "";
  const baixa = `Para dar baixa: *feito ${codigoDaAcao(item.codigo)}*.`;
  if (item.situacao === "vence_hoje") {
    return `${primeiroNome(nome)}, lembrete do plano "${plano.titulo}": ${acao.oQue} — o prazo é hoje (${dataBr(acao.quando)}). Quando concluir, me responda aqui${evid}. Se travou em algo, me diga o motivo.\n${baixa}`;
  }
  const dias = item.diasAtraso === 1 ? "1 dia" : `${item.diasAtraso} dias`;
  return `${primeiroNome(nome)}, a ação "${acao.oQue}" do plano "${plano.titulo}" venceu em ${dataBr(acao.quando)} (${dias} de atraso). Conseguiu fazer? Me responda${evid} ou diga o que está impedindo e qual o novo prazo.\n${baixa}`;
}

/** `sem_contato`: o dono não recebe mensagem do Max. O motivo nunca é dito ao superior. */
export interface AcaoDaEquipe {
  item: ItemDeCobranca;
  motivo: "escalada" | "sem_contato";
}

export function mensagemSuperior({ item, motivo }: AcaoDaEquipe, superior: Pick<Destinatario, "nome">): string {
  const { acao, plano } = item;
  const codigo = codigoDaAcao(item.codigo);
  const prazo = item.situacao === "vence_hoje" ? `vence hoje (${dataBr(acao.quando)})` : `está atrasada desde ${dataBr(acao.quando)}`;
  if (motivo === "sem_contato") {
    return `${primeiroNome(superior.nome)}, a ação *${codigo}* "${acao.oQue}" do plano "${plano.titulo}" é de ${acao.quem.nome} e ${prazo}. Pode confirmar com ${primeiroNome(acao.quem.nome)} e me retornar se foi feita${acao.evidenciaEsperada ? ` (evidência: ${acao.evidenciaEsperada})` : ""}?`;
  }
  return `${primeiroNome(superior.nome)}, preciso do seu apoio: a ação *${codigo}* "${acao.oQue}" (${acao.quem.nome}) do plano "${plano.titulo}" ${prazo}, já foi cobrada ${cobrancasDoCiclo(acao).length} vezes e segue aberta. Pode ajudar a destravar?`;
}

const situacaoCurta = (item: AcaoParaCobrar): string => {
  if (item.situacao === "vence_hoje") return `vence hoje (${dataBr(item.acao.quando)})`;
  return `venceu em ${dataBr(item.acao.quando)} (${item.diasAtraso === 1 ? "1 dia" : `${item.diasAtraso} dias`} de atraso)`;
};

const linhaPropria = (item: ItemDeCobranca, n: number): string =>
  `${n}. *${codigoDaAcao(item.codigo)}* ${item.acao.oQue} (plano "${item.plano.titulo}"): ${situacaoCurta(item)}.${item.acao.evidenciaEsperada ? ` Evidência: ${item.acao.evidenciaEsperada}.` : ""}`;

function linhaDaEquipe({ item, motivo }: AcaoDaEquipe, n: number): string {
  const nota = motivo === "sem_contato" ? "pode confirmar com a pessoa?" : `já cobrada ${cobrancasDoCiclo(item.acao).length} vezes e segue aberta.`;
  return `${n}. *${codigoDaAcao(item.codigo)}* ${item.acao.oQue}, de ${item.acao.quem.nome} (plano "${item.plano.titulo}"): ${situacaoCurta(item)}; ${nota}`;
}

/** Mensagem única da pessoa. `total` inclui o que não coube na lista. */
export function mensagemDaPessoa(
  dest: Pick<Destinatario, "nome">,
  proprias: readonly ItemDeCobranca[],
  daEquipe: readonly AcaoDaEquipe[],
  total: number,
): string {
  const listadas = proprias.length + daEquipe.length;
  if (total === 1 && proprias[0]) return mensagemResponsavel(proprias[0], dest.nome);
  if (total === 1 && daEquipe[0]) return mensagemSuperior(daEquipe[0], dest);
  const saudacao = primeiroNome(dest.nome);
  const blocos: string[] = [];
  if (proprias.length > 0) {
    blocos.push(`${saudacao}, estas ações são suas:\n${proprias.map((item, i) => linhaPropria(item, i + 1)).join("\n")}`);
  }
  if (daEquipe.length > 0) {
    const abertura = proprias.length > 0 ? "E preciso do seu apoio com a equipe:" : `${saudacao}, preciso do seu apoio com a equipe:`;
    blocos.push(`${abertura}\n${daEquipe.map((a, i) => linhaDaEquipe(a, proprias.length + i + 1)).join("\n")}`);
  }
  if (total > listadas) blocos.push(`E mais ${total - listadas}, que mando depois.`);
  blocos.push("Me responda aqui, com o código da ação, o que já foi feito, o que travou e o novo prazo.");
  return blocos.join("\n\n");
}

/** Uma linha com todos os códigos: é o que aparece se a mensagem esperar e sair junto com outras. */
function assuntoDaMensagem(itens: readonly ItemDeCobranca[]): string {
  const codigos = itens.map((i) => codigoDaAcao(i.codigo));
  if (itens.length === 1) return cortar(`Ação ${codigos[0]}, ${situacaoCurta(itens[0]!)}: ${limparCampo(itens[0]!.acao.oQue, 100)}`, 160);
  return `Ações ${codigos.slice(0, -1).join(", ")} e ${codigos.at(-1)} esperando seu retorno`;
}

// ---------------------------------------------------------------------------
// Rotina
// ---------------------------------------------------------------------------
interface Pessoa {
  dest: Destinatario;
  proprias: ItemDeCobranca[];
  daEquipe: AcaoDaEquipe[];
}

/** Tudo que decide quem recebe o quê, lido de uma vez. */
interface Quadro {
  itens: ItemDeCobranca[];
  ficha: FichaOrganizacao | null;
  usuarios: UsuarioRecord[];
  pedidos: PedidoAcao[];
}

/** Primeiro o que está há mais tempo sem cobrança (nunca cobrado vem antes); empate mantém a prioridade. */
const ultimaCobrancaDaAcao = (item: AcaoParaCobrar): string => item.acao.cobrancas.filter((c) => c.resultado !== "falhou").at(-1)?.em ?? "";
const porTempoSemCobranca = (a: AcaoParaCobrar, b: AcaoParaCobrar) => ultimaCobrancaDaAcao(a).localeCompare(ultimaCobrancaDaAcao(b));

/** O que cabe na mensagem: até 5, com lugar garantido para a equipe quando há os dois tipos. */
function escolherAcoes(p: Pessoa): Pick<Pessoa, "proprias" | "daEquipe"> {
  const proprias = [...p.proprias].sort(porTempoSemCobranca);
  const daEquipe = [...p.daEquipe].sort((a, b) => porTempoSemCobranca(a.item, b.item));
  const reservados = Math.min(LUGARES_DA_EQUIPE, daEquipe.length);
  const minhas = proprias.slice(0, MAX_ACOES_POR_MENSAGEM - reservados);
  return { proprias: minhas, daEquipe: daEquipe.slice(0, MAX_ACOES_POR_MENSAGEM - minhas.length) };
}

const paraDestino = (ref: AcaoRef, usuarioId: string): string => `${chaveDaAcao(ref)}:${usuarioId}`;
const refDe = (item: AcaoParaCobrar): AcaoRef => ({ planoId: item.plano.id, acaoId: item.acao.id });

/** Bloqueio que vem da pessoa ou do cadastro dela: a cobrança sobe. Os outros são defeito e ficam como falha. */
const MOTIVO_DA_PESSOA: Readonly<Record<string, MotivoSemDestino>> = {
  pessoa_pediu_parar: "pediu_parar",
  pessoa_pausou: "pausou",
  destino_invalido: "sem_cadastro",
  destino_inativo: "sem_cadastro",
  sem_permissao: "sem_cadastro",
};

/** Uma instância por execução: guarda o que já se sabe de cada pessoa e o que já foi tentado. */
class Execucao {
  readonly resultado: CobrancaResultado;
  private readonly org: string;
  private readonly store: GovernanceStore;
  private readonly autor: AutorEvento;
  /** `null` = pode receber. */
  private readonly impedimentos = new Map<string, MotivoSemDestino | null>();
  /** Ação e pessoa que não se repetem hoje: mensagem ainda na fila, saída hoje ou já tentada nesta execução. */
  private readonly naoRepetir = new Set<string>();
  private readonly suspensas = new Set<string>();
  private readonly semDestino = new Map<string, SemDestino>();
  private readonly semDestinoGravado = new Map<string, MotivoSemDestino>();

  constructor(
    private readonly deps: CobrancaDeps,
    private readonly input: CobrancaInput,
    private readonly fuso: string,
    private readonly hoje: string,
  ) {
    this.org = input.organizationId;
    this.store = deps.store;
    this.autor = { correlationId: input.correlationId, userId: input.userId, agentId: input.agentId, nome: "Cobrança automática" };
    this.resultado = {
      hoje, pendentes: 0, mensagens: 0, caracteres: 0, enviadas: [], adiadas: 0, aguardando: 0, dispensadas: 0, suspensas: 0, semDestino: [], falhas: [], semEntrega: { falhas: 0, incertas: 0 },
      jaHoje: { aceitas: 0, incertas: 0, aguardando: 0 }, semSessao: false,
    };
  }

  async rodar(tipoDaOrganizacao: OrganizacaoTipo): Promise<CobrancaResultado> {
    const { input, resultado, store } = this;
    const abertos = (await listarPlanos(store, this.org)).filter((p) => p.acoes.some(acaoAberta)).map((p) => p.id);
    const cobrancas = abertos.length > 0 ? await store.acoes.listarCobrancas(this.org, { planoId: abertos }) : [];
    await this.conferirAnteriores(cobrancas);

    const quadro = await this.ler();
    resultado.pendentes = quadro.itens.length;
    if (quadro.itens.length === 0) return resultado;
    const sessionId =
      input.sessionId ?? (await numeroDaMaxima(store))?.sessionName ?? escolherSessao(await store.listSessoesWaha(this.org), tipoDaOrganizacao);
    if (!sessionId) {
      resultado.semSessao = true;
      return resultado;
    }

    const pessoas = await this.agrupar(quadro);
    const ultima = this.ultimaPorPessoa(quadro, cobrancas);
    const naOrdem = [...pessoas.values()].sort((a, b) => ultima(a).localeCompare(ultima(b)));
    const daVez = naOrdem.slice(0, input.maxPessoas ?? naOrdem.length);
    resultado.adiadas = naOrdem.length - daVez.length;
    // Os responsáveis recebem antes de quem está acima deles.
    daVez.sort((a, b) => Number(a.proprias.length === 0) - Number(b.proprias.length === 0));

    const fila = daVez.map((p) => p.dest.usuarioId);
    /** As ações que a pessoa não pôde receber passam a quem está acima dela, ainda nesta execução. */
    const passarAdiante = (de: Pessoa, i: number, atuais: Map<string, Pessoa>) => {
      const dela = new Set([...de.proprias, ...de.daEquipe.map((a) => a.item)].map((item) => chaveDaAcao(refDe(item))));
      for (const { dest, daEquipe } of atuais.values()) {
        const recebe = daEquipe.some(({ item, motivo }) => motivo === "sem_contato" && dela.has(chaveDaAcao(refDe(item))));
        if (recebe && !fila.includes(dest.usuarioId, i + 1)) fila.push(dest.usuarioId);
      }
    };
    for (let i = 0; i < fila.length; i += 1) {
      if (this.deps.haTempo?.() === false) {
        resultado.adiadas += fila.length - i;
        break;
      }
      const id = fila[i]!;
      const antes = pessoas.get(id);
      if (input.simular) {
        await this.mostrar(antes!, sessionId);
        continue;
      }
      // O ciclo leva minutos: nesse tempo a ação pode ser concluída, repassada ou cobrada por outra rotina, e a
      // pessoa pode pedir silêncio.
      this.impedimentos.delete(id);
      const atuais = await this.agrupar(await this.ler());
      const p = atuais.get(id);
      if (!p) {
        resultado.dispensadas += 1;
        if (antes) passarAdiante(antes, i, atuais);
        continue;
      }
      const bloqueio = await this.enviar(p);
      if (bloqueio) {
        this.impedimentos.set(id, bloqueio);
        passarAdiante(p, i, await this.agrupar(await this.ler()));
      }
    }
    resultado.suspensas = this.suspensas.size;
    resultado.semDestino = [...this.semDestino.values()];
    return resultado;
  }

  /** Quem seria procurado se todos pudessem receber. */
  async destinatarios(): Promise<string[]> {
    const quadro = await this.ler();
    for (const u of quadro.usuarios) this.impedimentos.set(u.id, null);
    return [...(await this.agrupar(quadro)).keys()];
  }

  /** Adiada que saiu, foi bloqueada ou ainda espera; falha que o provedor avisou depois. */
  private async conferirAnteriores(cobrancas: readonly CobrancaAcao[]): Promise<void> {
    const desde = this.input.agora.getTime() - DIAS_DE_CONFERENCIA * DIA_MS;
    const recentes = cobrancas.filter((c) => Date.parse(c.em) >= desde && c.resultado !== "falhou" && c.resultado !== "bloqueada");
    const conferidas = await conferirCobrancas(this.store, this.org, recentes);
    if (!this.input.simular) await gravarConferidas(this.store, this.org, conferidas, this.input.agora);
    const mensagens = new Map<string, "aceitas" | "incertas" | "aguardando">();
    for (const { cobranca, envio, resultado } of conferidas) {
      const naFila = envio?.decisao === "adiar" && resultado === "aguardando";
      const saiuHoje = resultado === "aceita" && envio?.enviadoEm && hojeNoFuso(envio.enviadoEm, this.fuso) === this.hoje;
      if (naFila || saiuHoje) this.naoRepetir.add(paraDestino(cobranca, cobranca.destinatarioId));
      const doDia = hojeNoFuso(new Date(cobranca.em), this.fuso) === this.hoje;
      if (resultado === "falhou" || resultado === "bloqueada" || !(naFila || saiuHoje || doDia)) continue;
      // Reserva sem resposta do envio (queda no meio) também não se repete hoje.
      mensagens.set(`${cobranca.destinatarioId}:${cobranca.em}`, naFila ? "aguardando" : resultado === "aceita" ? "aceitas" : "incertas");
    }
    for (const situacao of mensagens.values()) this.resultado.jaHoje[situacao] += 1;
  }

  private async ler(): Promise<Quadro> {
    const { store, org, input } = this;
    const [{ ficha }, planos, usuarios, pedidos] = await Promise.all([
      carregarFicha(store, org),
      listarPlanos(store, org),
      store.listUsuarios(org),
      store.acoes.listarPedidos(org, { status: "aberto" }),
    ]);
    // As cobranças desta execução não contam: a do responsável tiraria a ação da mensagem do superior.
    const desta = input.agora.toISOString();
    const semEsta = planos.map((plano) => ({
      ...plano,
      acoes: plano.acoes.map((a) => ({ ...a, cobrancas: a.cobrancas.filter((c) => c.em !== desta) })),
    }));
    const pendentes = acoesParaCobrar(semEsta, this.hoje, { timeZone: this.fuso });
    const planoIds = [...new Set(pendentes.map((i) => i.plano.id))];
    const detalhes = new Map((planoIds.length ? await store.acoes.detalhes(org, planoIds, input.agora) : []).map((d) => [chaveDaAcao(d), d]));
    const itens = pendentes.map((i) => {
      const detalhe = detalhes.get(chaveDaAcao(refDe(i)));
      return { ...i, codigo: detalhe?.codigo ?? 0, donoId: donoDaAcao(i.acao, detalhe, usuarios) };
    });
    return { itens, ficha, usuarios, pedidos };
  }

  /** Por que esta pessoa não pode receber agora; `null` = pode. */
  private async impedimento(usuarioId: string): Promise<MotivoSemDestino | null> {
    const sabido = this.impedimentos.get(usuarioId);
    if (sabido !== undefined) return sabido;
    let motivo: MotivoSemDestino | null = null;
    if (!(await this.deps.porteiro.podeReceber(this.org, { usuarioId }))) {
      const p = await this.store.envios.lerPreferencia(this.org, usuarioId);
      motivo = p?.paradoEm ? "pediu_parar" : p?.pausadoAte && p.pausadoAte > this.input.agora ? "pausou" : "sem_cadastro";
    }
    this.impedimentos.set(usuarioId, motivo);
    return motivo;
  }

  /** Uma entrada por usuário: quem é responsável por umas ações e superior em outras recebe uma mensagem só. */
  private async agrupar({ itens, ficha, usuarios, pedidos }: Quadro): Promise<Map<string, Pessoa>> {
    const pessoas = new Map<string, Pessoa>();
    const pessoaDe = (id: string): Pessoa => {
      const { nome, telefoneWhatsapp } = usuarios.find((u) => u.id === id)!;
      const p = pessoas.get(id) ?? { dest: { usuarioId: id, nome, telefone: telefoneWhatsapp.replace(/\D/g, "") }, proprias: [], daEquipe: [] };
      pessoas.set(id, p);
      return p;
    };
    for (const item of itens) {
      const ref = refDe(item);
      const { donoId, superiorId, falaComIa, semDono } = resolverDestinatarios(item, ficha, usuarios);
      const impedido = donoId === null ? semDono : await this.impedimento(donoId);
      const cobraDono = impedido === null && falaComIa;
      if (cobraDono && !this.naoRepetir.has(paraDestino(ref, donoId!))) pessoaDe(donoId!).proprias.push(item);
      if (cobraDono && !item.escalar) continue;
      if (escaladaSuspensa(pedidos, ref, this.input.agora)) {
        this.suspensas.add(chaveDaAcao(ref));
        continue;
      }
      const superiorPode = superiorId !== null && (await this.impedimento(superiorId)) === null;
      if (superiorPode && !this.naoRepetir.has(paraDestino(ref, superiorId))) {
        pessoaDe(superiorId).daEquipe.push({ item, motivo: cobraDono ? "escalada" : "sem_contato" });
      }
      // Quem não conversa com o Max é cobrado pelo superior por combinado: só é exceção se o superior também não puder.
      if (cobraDono || (superiorPode && impedido === null)) continue;
      const motivo = superiorPode ? impedido! : superiorId === null ? "sem_superior" : "superior_parou";
      this.semDestino.set(chaveDaAcao(ref), { ...ref, usuarioId: item.acao.quem.usuarioId ?? null, motivo, superiorId: superiorPode ? superiorId : null });
    }
    await this.registrarSemDestino();
    return pessoas;
  }

  /** Quem está há mais tempo sem cobrança vem primeiro. A que falhou também conta: número com defeito não segura a vez dos outros. */
  private ultimaPorPessoa({ itens }: Quadro, cobrancas: readonly CobrancaAcao[]): (p: Pessoa) => string {
    const ultimas = new Map<string, string>();
    const anotar = (quem: string, em: string) => {
      if (em > (ultimas.get(quem) ?? "")) ultimas.set(quem, em);
    };
    for (const c of cobrancas) anotar(c.destinatarioId, c.em);
    // Cobrança da versão anterior, que só guardava o nome.
    for (const { em, para } of itens.flatMap((i) => i.acao.cobrancas)) anotar(normalizar(para), em);
    return ({ dest }) => [ultimas.get(dest.usuarioId) ?? "", ultimas.get(normalizar(dest.nome)) ?? ""].sort().at(-1)!;
  }

  private async mostrar(p: Pessoa, sessionId: string): Promise<void> {
    const { proprias, daEquipe } = escolherAcoes(p);
    const chatPrivado = this.deps.chatPrivado ?? ((telefone: string) => `${telefone}@c.us`);
    const text = mensagemDaPessoa(p.dest, proprias, daEquipe, p.proprias.length + p.daEquipe.length);
    await this.deps.mostrar?.({
      sessionId,
      chatId: chatPrivado(p.dest.telefone),
      text,
      correlationId: this.input.correlationId,
    });
    this.contarEnviadas(p.dest, proprias, daEquipe, text);
  }

  private contarEnviadas(dest: Destinatario, proprias: readonly ItemDeCobranca[], daEquipe: readonly AcaoDaEquipe[], texto: string): void {
    this.resultado.mensagens += 1;
    this.resultado.caracteres += texto.length;
    for (const item of proprias) this.resultado.enviadas.push({ ...refDe(item), para: dest.nome, escalada: false });
    for (const { item } of daEquipe) this.resultado.enviadas.push({ ...refDe(item), para: dest.nome, escalada: true });
  }

  /** Reserva o dia, envia pelo porteiro e grava o que houve. Devolve o motivo quando a pessoa deixou de poder receber. */
  private async enviar(p: Pessoa): Promise<MotivoSemDestino | null> {
    const { input, deps, store, org, resultado } = this;
    const { dest } = p;
    const escolhidas = escolherAcoes(p);
    const pedidas = [
      ...escolhidas.proprias.map((item) => ({ ...refDe(item), escalada: false })),
      ...escolhidas.daEquipe.map(({ item }) => ({ ...refDe(item), escalada: true })),
    ];
    for (const ref of pedidas) this.naoRepetir.add(paraDestino(ref, dest.usuarioId));
    const falhar = (refs: readonly AcaoRef[], erro: string, incerta = false) => {
      resultado.semEntrega[incerta ? "incertas" : "falhas"] += 1;
      for (const { planoId, acaoId } of refs) resultado.falhas.push({ planoId, acaoId, erro, ...(incerta ? { incerta: true as const } : {}) });
    };

    let reservadas: CobrancaAcao[];
    try {
      ({ reservadas } = await store.acoes.reservarCobranca(org, { destinatarioId: dest.usuarioId, itens: pedidas, fuso: this.fuso }, this.autor, input.agora));
    } catch (error) {
      falhar(pedidas, error instanceof Error ? error.message : String(error));
      return null;
    }
    if (reservadas.length === 0) {
      resultado.dispensadas += 1;
      return null;
    }
    const ficou = new Set(reservadas.map(chaveDaAcao));
    const proprias = escolhidas.proprias.filter((item) => ficou.has(chaveDaAcao(refDe(item))));
    const daEquipe = escolhidas.daEquipe.filter(({ item }) => ficou.has(chaveDaAcao(refDe(item))));
    const total = p.proprias.length + p.daEquipe.length - (pedidas.length - reservadas.length);

    let vetada = false;
    const pedido = {
      organizationId: org,
      classe: input.credencial ? ("operador_manual" as const) : ("cobranca" as const),
      destino: { tipo: "pessoa" as const, usuarioId: dest.usuarioId },
      conteudo: {
        texto: mensagemDaPessoa(dest, proprias, daEquipe, total),
        assunto: assuntoDaMensagem([...proprias, ...daEquipe.map((a) => a.item)]),
      },
      referencia: { cobrancas: reservadas.map((c) => c.id), acoes: reservadas.map(({ planoId, acaoId, escalada }) => ({ planoId, acaoId, escalada })) },
      sensivel: true,
      nivelMinimo: 0,
      chaveIdempotencia: `cobranca:${dest.usuarioId}:${this.hoje}:${hashDasAcoes(reservadas)}`,
      origem: input.origem,
      correlationId: input.correlationId,
    };
    const ganchos = {
      autorizar: async () => {
        vetada = (await deps.autorizar?.()) === false;
        return !vetada;
      },
    };
    let r: ResultadoDoPorteiro;
    try {
      r = input.credencial ? await deps.porteiro.enviarComoOperador(input.credencial, pedido, ganchos) : await deps.porteiro.enviar(pedido, ganchos);
    } catch (error) {
      // Não se sabe se saiu: a reserva fica e nada se repete hoje.
      falhar(reservadas, error instanceof Error ? error.message : String(error), true);
      return null;
    }

    const conferidas = await this.gravarResultado(reservadas, r.envioId);
    if (vetada) throw new EnvioNaoAutorizadoError();
    switch (r.tipo) {
      case "enviado":
        if (conferidas === "falhou") falhar(reservadas, "O WhatsApp avisou que a mensagem não chegou.");
        else this.contarEnviadas(dest, proprias, daEquipe, pedido.conteudo.texto);
        return null;
      case "adiado":
        resultado.aguardando += 1;
        return null;
      case "duplicado":
        resultado.dispensadas += 1;
        return null;
      case "incerto":
        falhar(reservadas, "O WhatsApp não confirmou o envio.", true);
        return null;
      case "falhou":
        falhar(reservadas, r.erro);
        return null;
      case "registrado":
        falhar(reservadas, "A Organização está só medindo: nada saiu.");
        return null;
      case "bloqueado":
      case "cancelado": {
        const motivo = MOTIVO_DA_PESSOA[r.motivo];
        if (motivo) return motivo;
        falhar(reservadas, `O porteiro não deixou sair (${r.motivo}).`);
        return null;
      }
    }
  }

  /** O envio é quem sabe: assim o recibo que chegou no meio do caminho também vale. Sem conseguir gravar, a reserva fica. */
  private async gravarResultado(reservadas: readonly CobrancaAcao[], envioId: string | null): Promise<CobrancaAcao["resultado"] | null> {
    const { store, org, input } = this;
    try {
      if (envioId === null) {
        await store.acoes.resolverCobrancas(org, reservadas.map((c) => c.id), { resultado: "bloqueada", envioId }, this.autor, input.agora);
        return "bloqueada";
      }
      const conferidas = await conferirCobrancas(store, org, reservadas.map((c) => ({ ...c, envioId })));
      const resultado = conferidas[0]?.resultado ?? "aguardando";
      await store.acoes.resolverCobrancas(org, reservadas.map((c) => c.id), { resultado, envioId }, this.autor, input.agora);
      return resultado;
    } catch {
      return null;
    }
  }

  /** Grava as exceções novas ou que mudaram, antes de qualquer envio. É de onde `listarExcecoes` lê. */
  private async registrarSemDestino(): Promise<void> {
    const novas = [...this.semDestino].filter(([chave, e]) => this.semDestinoGravado.get(chave) !== e.motivo).map(([, e]) => e);
    if (this.input.simular || novas.length === 0) return;
    const { correlationId, userId, agentId } = this.autor;
    await this.store.appendAuditLog(this.org, {
      correlationId, userId, agentId, eventType: EVENTO_SEM_DESTINO,
      payload: { em: this.input.agora.toISOString(), excecoes: novas },
    });
    for (const e of novas) this.semDestinoGravado.set(chaveDaAcao(e), e.motivo);
  }
}

const hashDasAcoes = (cobrancas: readonly CobrancaAcao[]): string =>
  createHash("sha256").update(cobrancas.map((c) => `${chaveDaAcao(c)}:${c.escalada}`).sort().join("|")).digest("hex").slice(0, 16);

export async function executarCobrancaPlanos(deps: CobrancaDeps, input: CobrancaInput): Promise<CobrancaResultado> {
  const org = await deps.store.getOrganizacao(input.organizationId);
  const fuso = input.timezone ?? fusoDaOrganizacao(org?.parametrosMetodologia);
  const execucao = new Execucao(deps, input, fuso, hojeNoFuso(input.agora, fuso));
  try {
    return org ? await execucao.rodar(org.tipo) : execucao.resultado;
  } catch (erro) {
    if (erro instanceof EnvioNaoAutorizadoError) erro.parcial = execucao.resultado;
    throw erro;
  }
}

/** Quem a cobrança procuraria agora, inclusive quem pediu para parar (`EnviosRoutesDeps.destinatariosDaCobranca`). Só leitura. */
export async function destinatariosDaCobranca(
  deps: Pick<CobrancaDeps, "store" | "porteiro">,
  { organizationId, agentId, timezone, agora }: Pick<CobrancaInput, "organizationId" | "agentId" | "timezone" | "agora">,
): Promise<PessoaRef[]> {
  const input = { organizationId, agentId, agora, correlationId: "destinatarios", userId: "", origem: "", simular: true };
  const org = await deps.store.getOrganizacao(organizationId);
  const fuso = timezone ?? fusoDaOrganizacao(org?.parametrosMetodologia);
  const ids = org ? await new Execucao(deps, input, fuso, hojeNoFuso(agora, fuso)).destinatarios() : [];
  return ids.map((id) => ({ id, organizationId }));
}

/**
 * A mensagem que esperou ainda faz sentido? Todas as ações dela seguem abertas, vencidas e com o mesmo dono. Se uma
 * mudou, a adiada não sai e a próxima execução monta outra.
 */
export async function cobrancaAindaVale(store: GovernanceStore, envio: Pick<EnvioRecord, "id" | "organizationId" | "decididoEm">, agora: Date): Promise<boolean> {
  const org = envio.organizationId;
  const cobrancas = await store.acoes.listarCobrancas(org, { envioId: envio.id });
  if (cobrancas.length === 0) return true;
  const planoIds = [...new Set(cobrancas.map((c) => c.planoId))];
  const [planos, usuarios, detalhes, pedidos, { org: organizacao }] = await Promise.all([
    listarPlanos(store, org),
    store.listUsuarios(org),
    store.acoes.detalhes(org, planoIds, agora),
    store.acoes.listarPedidos(org, { status: "aberto", planoId: planoIds }),
    carregarFicha(store, org),
  ]);
  const hoje = hojeNoFuso(agora, fusoDaOrganizacao(organizacao?.parametrosMetodologia));
  return cobrancas.every((c) => {
    const acao = planos.find((p) => p.id === c.planoId)?.acoes.find((a) => a.id === c.acaoId);
    if (!acao || !acaoAberta(acao) || acao.quando > hoje || (acao.cobrancaDesde ?? "") > c.em) return false;
    if (c.escalada) return !escaladaSuspensa(pedidos, c, agora);
    return donoDaAcao(acao, detalhes.find((d) => chaveDaAcao(d) === chaveDaAcao(c)), usuarios) === c.destinatarioId;
  });
}

// ---------------------------------------------------------------------------
// Exceções e resumo
// ---------------------------------------------------------------------------
const lerSemDestino = (payload: Record<string, unknown>): Array<SemDestino & { em: string }> =>
  (payload.excecoes as SemDestino[]).map((e) => ({ ...e, em: payload.em as string }));

/** Cobranças sem destino e pedidos sem quem responda, do mais novo ao mais antigo. */
export async function listarExcecoes(deps: Pick<CobrancaDeps, "store">, organizationId: string): Promise<ExcecaoCobranca[]> {
  const [cobrancas, pedidos] = await Promise.all([excecoesDasCobrancas(deps, organizationId), excecoesDePedidos(deps, organizationId)]);
  return [...cobrancas, ...pedidos].sort((a, b) => b.em.localeCompare(a.em) || a.id.localeCompare(b.id));
}

/** Ações abertas que ficaram sem destino. Sai da lista quando o dono volta a ser cobrado. */
async function excecoesDasCobrancas({ store }: Pick<CobrancaDeps, "store">, organizationId: string): Promise<ExcecaoCobranca[]> {
  const eventos = await store.listAuditLogs(organizationId, { eventType: EVENTO_SEM_DESTINO, limit: 200 });
  const ultimas = new Map<string, SemDestino & { em: string }>();
  for (const e of eventos.flatMap((l) => lerSemDestino(l.payload))) {
    const atual = ultimas.get(chaveDaAcao(e));
    // Do mais novo ao mais antigo: no mesmo instante, vale o que foi gravado por último.
    if (!atual || e.em > atual.em) ultimas.set(chaveDaAcao(e), e);
  }
  if (ultimas.size === 0) return [];
  const planoIds = [...new Set([...ultimas.values()].map((e) => e.planoId))];
  const [planos, usuarios, cobrancas] = await Promise.all([
    listarPlanos(store, organizationId),
    store.listUsuarios(organizationId),
    store.acoes.listarCobrancas(organizationId, { planoId: planoIds }),
  ]);
  const nomeDe = (id: string | null) => usuarios.find((u) => u.id === id)?.nome ?? null;
  return [...ultimas.values()]
    .flatMap((e): ExcecaoCobranca[] => {
      const acao = planos.find((p) => p.id === e.planoId)?.acoes.find((a) => a.id === e.acaoId);
      // Novo prazo, novo responsável ou reabertura começam outro ciclo.
      if (!acao || !acaoAberta(acao) || (acao.cobrancaDesde ?? "") > e.em) return [];
      const voltou = cobrancas.some((c) => chaveDaAcao(c) === chaveDaAcao(e) && !c.escalada && c.resultado === "aceita" && c.em > e.em);
      if (voltou) return [];
      return [{
        id: chaveDaAcao(e),
        acao: limparCampo(acao.oQue, 200),
        responsavel: limparCampo(nomeDe(e.usuarioId) ?? acao.quem.nome, 120),
        motivo: e.motivo,
        subiuPara: nomeDe(e.superiorId),
        em: e.em,
        usuarioId: e.usuarioId,
      }];
    });
}

/** Resumo legível para o resultado do agendamento. */
export function resumoCobranca(r: CobrancaResultado): string {
  const { aceitas, incertas: semConfirmacao, aguardando } = r.jaHoje;
  if (r.mensagens + r.aguardando + r.semEntrega.falhas + r.semEntrega.incertas === 0 && aceitas + semConfirmacao + aguardando > 0) {
    const partes = [`${aceitas} ${aceitas === 1 ? "aceita" : "aceitas"}`, `${semConfirmacao} sem confirmação`];
    if (aguardando > 0) partes.push(`${aguardando} ${aguardando === 1 ? "guardada" : "guardadas"} para o próximo horário permitido`);
    const resto = r.adiadas > 0 ? ` ${r.adiadas} pessoa(s) ficam para a próxima execução.` : "";
    return `Cobrança de planos (${r.hoje}): hoje já foi cobrado: ${partes.join(", ")}. Não se repete hoje.${resto}`;
  }
  if (r.pendentes === 0) return `Cobrança de planos (${r.hoje}): nenhuma ação vencendo ou atrasada.`;
  if (r.semSessao) return `Cobrança de planos (${r.hoje}): ${r.pendentes} ação(ões) a cobrar, mas a Organização não tem sessão de WhatsApp ativa.`;
  const partes = [`Cobrança de planos (${r.hoje}): ${r.mensagens} mensagem(ns) enviada(s) para ${r.pendentes} ação(ões)`];
  const escaladas = r.enviadas.filter((e) => e.escalada).length;
  if (escaladas > 0) partes.push(`${escaladas} escalada(s) ao superior`);
  if (r.aguardando > 0) partes.push(`${r.aguardando} pessoa(s) recebem no próximo horário permitido`);
  if (r.adiadas > 0) partes.push(`${r.adiadas} pessoa(s) ficam para a próxima execução`);
  if (r.dispensadas > 0) partes.push(`${r.dispensadas} pessoa(s) saíram da lista durante a execução`);
  if (r.suspensas > 0) partes.push(`${r.suspensas} ação(ões) sem escalar, com pedido em análise`);
  const semNinguem = r.semDestino.filter((e) => e.superiorId === null).length;
  if (r.semDestino.length > semNinguem) partes.push(`${r.semDestino.length - semNinguem} ação(ões) foram ao superior porque o dono não pode receber`);
  if (semNinguem > 0) partes.push(`${semNinguem} ação(ões) sem ninguém cadastrado que possa receber`);
  const { incertas, falhas } = r.semEntrega;
  if (incertas > 0) partes.push(`${incertas} mensagem(ns) sem confirmação do WhatsApp (podem ter chegado; não se repetem hoje)`);
  if (falhas > 0) partes.push(`${falhas} mensagem(ns) com falha de envio`);
  return `${partes.join("; ")}.`;
}
