/**
 * Cobrança ativa do Plano de Ação (a IA é ativa): rotina determinística, sem LLM.
 *
 * Disparada por um agendamento com `payload.rotina = "cobranca_plano_acao"`. Junta as ações que
 * vencem hoje ou estão atrasadas (e ainda não foram cobradas hoje) e manda UMA mensagem por
 * pessoa, com até 5 ações e "mais N". A partir da 3ª cobrança sem conclusão (ou se a pessoa não
 * conversa com a IA), a ação vai para quem está acima no organograma (`reportaA`), também numa
 * mensagem só. Só o que foi listado vira `cobranca_registrada` no histórico do plano; o resto
 * entra na próxima, começando pelo que está há mais tempo sem cobrança. O registro é gravado colado ao
 * envio, antes dele: queda ou resposta perdida nunca viram uma segunda mensagem no mesmo dia.
 *
 * Pelo Número da Máxima (ADR-0015): a pessoa é marcada no Grupo de Área quando todas as ações da
 * mensagem são daquele grupo e ela participa dele; senão, no privado. O que é da equipe dela vai
 * sempre no privado.
 */
import { gerarVariantesTelefoneBr } from "@maxima/governance-db";
import type { GovernanceStore, GrupoWhatsappRecord, SessaoWahaRecord, UsuarioRecord } from "@maxima/governance-db";
import { ROTINA_COBRANCA_PLANO_ACAO, type FichaOrganizacao, type OrganizacaoTipo, type PessoaOrganograma } from "@maxima/shared-types";
import { carregarFicha } from "./ficha.js";
import {
  acoesParaCobrar,
  cobrancasDoCiclo,
  fusoDaOrganizacao,
  hojeNoFuso,
  listarPlanos,
  registrarCobrancas,
  type AcaoParaCobrar,
  type AutorEvento,
  type ResultadoCobranca,
} from "./plano-acao.js";
import { grupoDaArea, numeroDaMaxima, recusaDoNumeroDoGrupo, SessaoNaoAtendeError } from "../whatsapp/grupos.js";

/** Reexportado de shared-types (o Admin usa o mesmo valor para criar a rotina). */
export { ROTINA_COBRANCA_PLANO_ACAO };

export interface CobrancaDeps {
  store: GovernanceStore;
  /** `antesDeSair` grava a cobrança e precisa ser chamado colado ao envio; se lançar, nada pode sair. */
  send: (
    msg: { sessionId: string; chatId: string; text: string; correlationId: string; mentions?: string[] },
    antesDeSair: () => Promise<void>,
  ) => Promise<unknown>;
  /** Ainda dá tempo de cobrar mais uma pessoa? `false` deixa o resto para a próxima execução. */
  haTempo?: () => boolean;
  /** Área (id do Diretor) do agente que criou o plano: escolhe o Grupo de Área da cobrança. */
  areaDoAgente?: (agentId: string) => Promise<string | null>;
  /** Chat privado de um telefone no formato do provedor (padrão `<dígitos>@c.us`). */
  chatPrivado?: (telefone: string) => string;
  /**
   * Ponto de ligação do porteiro (Missão 5): quem não pode receber sai antes do limite de pessoas.
   * Sem ele, todos podem.
   */
  podeReceber?: (contato: { nome: string; telefone: string }) => Promise<boolean>;
}

/** Ações listadas numa mensagem; o resto vira "mais N". */
export const MAX_ACOES_POR_MENSAGEM = 5;
/** Pessoas por execução automática. */
export const MAX_PESSOAS_POR_EXECUCAO = 10;
/** Lugares garantidos às ações da equipe quando a pessoa também tem as próprias. */
const LUGARES_DA_EQUIPE = 2;

/** O envio deixou de ser permitido no meio da execução (rotina mudou ou reserva venceu): para tudo. */
export class EnvioNaoAutorizadoError extends Error {
  constructor(message = "O envio parou: a rotina mudou, saiu do horário ou a execução venceu.") {
    super(message);
    this.name = "EnvioNaoAutorizadoError";
  }
}

/**
 * Respostas dadas antes de o provedor tentar enviar: chave recusada, acesso negado, instância inexistente.
 * As outras 4xx não servem: a Evolution devolve 400 para qualquer erro do envio, até depois da entrega.
 */
const RECUSA_ANTES_DO_ENVIO: ReadonlySet<number> = new Set([401, 403, 404]);

/** O provedor recusou de saída ou nem foi alcançado: a mensagem certamente não saiu. Na dúvida, `false`. */
export function certamenteNaoSaiu(error: unknown): boolean {
  for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i += 1) {
    const { status, code } = e as { status?: unknown; code?: unknown };
    if (typeof status === "number") return RECUSA_ANTES_DO_ENVIO.has(status);
    if (typeof code === "string" && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) return true;
  }
  return false;
}

export interface CobrancaInput {
  organizationId: string;
  correlationId: string;
  /** UUID técnico do agendador (audit log). */
  userId: string;
  agentId: string;
  agora: Date;
  /** Fuso do agendamento (padrão: fuso da Organização). */
  timezone?: string;
  /** Sessão explícita (padrão: o Número da Máxima; sem ele, a sessão ativa da Organização). */
  sessionId?: string;
  /** Limite de pessoas (execução automática). Sem ele, cobra todas. */
  maxPessoas?: number;
  /** Simulação e prévia: monta e "envia", mas não registra cobrança. */
  simular?: boolean;
}

export interface CobrancaEnvio {
  planoId: string;
  acaoId: string;
  para: string;
  escalada: boolean;
  /** Grupo de Área onde a pessoa foi marcada (`undefined` = privado). */
  grupo?: string;
}

export interface CobrancaResultado {
  hoje: string;
  pendentes: number;
  /** Mensagens que saíram: uma por pessoa. */
  mensagens: number;
  /** Ações listadas nas mensagens (só estas contam como cobradas). */
  enviadas: CobrancaEnvio[];
  /** Pessoas que ficaram para a próxima execução, pelo limite de pessoas ou de tempo. */
  adiadas: number;
  /** Pessoas que saíram da lista durante a execução: ação concluída, repassada ou já cobrada, contato alterado. */
  dispensadas: number;
  semContato: Array<{ planoId: string; acaoId: string; responsavel: string }>;
  /**
   * `incerta`: o provedor não confirmou; a mensagem pode ter chegado e não se repete hoje.
   * `numeroDoGrupo`: o número do grupo dessa pessoa não atende a Organização; só ela fica sem a mensagem.
   */
  falhas: Array<{ planoId: string; acaoId: string; erro: string; incerta?: true; numeroDoGrupo?: { grupo: string; para: string } }>;
  semSessao: boolean;
}

// ---------------------------------------------------------------------------
// Resolução de destinatários
// ---------------------------------------------------------------------------
function normalizar(s: string | undefined | null): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function digitos(s: string | undefined | null): string | undefined {
  const escrito = (s ?? "").replace(/\D/g, "");
  // Zeros de discagem (0 + DDD, 00 + país, 55 + 0 + DDD) não fazem parte do número.
  const d = escrito.replace(/^0+/, "").replace(/^550+(?=[1-9]\d{9,10}$)/, "55");
  // Sem o 55 na frente (DDD + número), o mesmo telefone pareceria de outra pessoa. Com 00, o país já veio.
  const comPais = !escrito.startsWith("00") && /^[1-9]\d{9,10}$/.test(d) ? `55${d}` : d;
  return /^\d{12,15}$/.test(comPais) ? comPais : undefined;
}

/** O mesmo celular com e sem o 9º dígito é uma pessoa só. */
const chaveDoTelefone = (telefone: string): string => [...gerarVariantesTelefoneBr(telefone)].sort((a, b) => b.length - a.length)[0]!;
const mesmoTelefone = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && chaveDoTelefone(a) === chaveDoTelefone(b);

export interface Destinatario {
  nome: string;
  telefone: string;
}

function telefoneDe(pessoa: { nome: string; usuarioId?: string; telefone?: string } | undefined, usuarios: readonly UsuarioRecord[]): string | undefined {
  if (!pessoa) return undefined;
  const doNome = usuarios.filter((x) => normalizar(x.nome) === normalizar(pessoa.nome));
  const ativos = doNome.filter((x) => x.ativo);
  const u = usuarios.find((x) => x.id === pessoa.usuarioId) ?? ativos[0] ?? doNome[0];
  // Duas pessoas com o mesmo nome e nada que diga qual é: melhor não enviar do que errar.
  if (!pessoa.usuarioId && !pessoa.telefone && ativos.length > 1) return undefined;
  const telefone = digitos(pessoa.telefone) ?? digitos(u?.telefoneWhatsapp);
  // Quem foi desativado no cadastro não recebe, nem pelo telefone anotado na ficha ou na ação.
  const desativada = u?.ativo === false || usuarios.some((x) => !x.ativo && mesmoTelefone(digitos(x.telefoneWhatsapp), telefone));
  return desativada ? undefined : telefone;
}

export function resolverDestinatarios(
  item: AcaoParaCobrar,
  ficha: FichaOrganizacao | null,
  usuarios: readonly UsuarioRecord[],
): { responsavel: Destinatario | null; superior: Destinatario | null; responsavelFalaComIa: boolean } {
  const quem = item.acao.quem;
  const pessoa: PessoaOrganograma | undefined = ficha?.organograma.find(
    (p) => (quem.usuarioId && p.usuarioId === quem.usuarioId) || normalizar(p.nome) === normalizar(quem.nome),
  );
  const usuarioId = quem.usuarioId ?? pessoa?.usuarioId;
  const telefone = digitos(quem.telefone) ?? pessoa?.telefone;
  const telResp = telefoneDe({ nome: quem.nome, ...(usuarioId ? { usuarioId } : {}), ...(telefone ? { telefone } : {}) }, usuarios);
  const cargoSuperior = pessoa?.reportaA;
  const superiorPessoa = cargoSuperior ? ficha?.organograma.find((p) => normalizar(p.cargo) === normalizar(cargoSuperior)) : undefined;
  const telSup = telefoneDe(superiorPessoa, usuarios);
  return {
    responsavel: telResp ? { nome: quem.nome, telefone: telResp } : null,
    superior: superiorPessoa && telSup ? { nome: superiorPessoa.nome, telefone: telSup } : null,
    responsavelFalaComIa: pessoa?.falaComIa !== false,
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

/** Mensagem ao responsável. `saudacao`: o primeiro nome (privado) ou a marcação `@<dígitos>` (grupo). */
export function mensagemResponsavel(item: AcaoParaCobrar, saudacao = primeiroNome(item.acao.quem.nome)): string {
  const { acao, plano } = item;
  const evid = acao.evidenciaEsperada ? ` com a evidência (${acao.evidenciaEsperada})` : "";
  if (item.situacao === "vence_hoje") {
    return `${saudacao}, lembrete do plano "${plano.titulo}": ${acao.oQue} — o prazo é hoje (${dataBr(acao.quando)}). Quando concluir, me responda aqui${evid}. Se travou em algo, me diga o motivo.`;
  }
  const dias = item.diasAtraso === 1 ? "1 dia" : `${item.diasAtraso} dias`;
  return `${saudacao}, a ação "${acao.oQue}" do plano "${plano.titulo}" venceu em ${dataBr(acao.quando)} (${dias} de atraso). Conseguiu fazer? Me responda${evid} ou diga o que está impedindo e qual o novo prazo.`;
}

export function mensagemSuperior(item: AcaoParaCobrar, superior: Destinatario, motivo: "escalada" | "nao_fala_com_ia"): string {
  const { acao, plano } = item;
  const prazo = item.situacao === "vence_hoje" ? `vence hoje (${dataBr(acao.quando)})` : `está atrasada desde ${dataBr(acao.quando)}`;
  if (motivo === "nao_fala_com_ia") {
    return `${primeiroNome(superior.nome)}, a ação "${acao.oQue}" do plano "${plano.titulo}" é de ${acao.quem.nome} e ${prazo}. Pode confirmar com ${primeiroNome(acao.quem.nome)} e me retornar se foi feita${acao.evidenciaEsperada ? ` (evidência: ${acao.evidenciaEsperada})` : ""}?`;
  }
  return `${primeiroNome(superior.nome)}, preciso do seu apoio: a ação "${acao.oQue}" (${acao.quem.nome}) do plano "${plano.titulo}" ${prazo} e já foi cobrada ${cobrancasDoCiclo(acao).length} vezes sem retorno. Pode ajudar a destravar?`;
}

const situacaoCurta = (item: AcaoParaCobrar): string => {
  if (item.situacao === "vence_hoje") return `vence hoje (${dataBr(item.acao.quando)})`;
  return `venceu em ${dataBr(item.acao.quando)} (${item.diasAtraso === 1 ? "1 dia" : `${item.diasAtraso} dias`} de atraso)`;
};

const linhaPropria = (item: AcaoParaCobrar, n: number): string =>
  `${n}. ${item.acao.oQue} (plano "${item.plano.titulo}"): ${situacaoCurta(item)}.${item.acao.evidenciaEsperada ? ` Evidência: ${item.acao.evidenciaEsperada}.` : ""}`;

function linhaDaEquipe({ item, motivo }: AcaoDaEquipe, n: number): string {
  const vezes = cobrancasDoCiclo(item.acao).length;
  const nota = motivo === "nao_fala_com_ia" ? "pode confirmar com a pessoa?" : `já cobrada ${vezes} vezes sem retorno.`;
  return `${n}. ${item.acao.oQue}, de ${item.acao.quem.nome} (plano "${item.plano.titulo}"): ${situacaoCurta(item)}; ${nota}`;
}

export interface AcaoDaEquipe {
  item: AcaoParaCobrar;
  motivo: "escalada" | "nao_fala_com_ia";
}

/** Mensagem única da pessoa. `total` inclui o que não coube na lista. */
export function mensagemDaPessoa(
  dest: Destinatario,
  proprias: readonly AcaoParaCobrar[],
  daEquipe: readonly AcaoDaEquipe[],
  total: number,
  saudacao = primeiroNome(dest.nome),
): string {
  const listadas = proprias.length + daEquipe.length;
  if (total === 1 && proprias[0]) return mensagemResponsavel(proprias[0], saudacao);
  if (total === 1 && daEquipe[0]) return mensagemSuperior(daEquipe[0].item, dest, daEquipe[0].motivo);
  const blocos: string[] = [];
  if (proprias.length > 0) {
    blocos.push(`${saudacao}, estas ações são suas:\n${proprias.map((item, i) => linhaPropria(item, i + 1)).join("\n")}`);
  }
  if (daEquipe.length > 0) {
    const abertura = proprias.length > 0 ? "E preciso do seu apoio com a equipe:" : `${saudacao}, preciso do seu apoio com a equipe:`;
    blocos.push(`${abertura}\n${daEquipe.map((a, i) => linhaDaEquipe(a, proprias.length + i + 1)).join("\n")}`);
  }
  if (total > listadas) blocos.push(`E mais ${total - listadas}, que mando depois.`);
  blocos.push("Me responda aqui o que já foi feito, o que travou e o novo prazo.");
  return blocos.join("\n\n");
}

// ---------------------------------------------------------------------------
// Rotina
// ---------------------------------------------------------------------------
interface Pessoa {
  dest: Destinatario;
  proprias: AcaoParaCobrar[];
  daEquipe: AcaoDaEquipe[];
}

/** Primeiro o que está há mais tempo sem cobrança (nunca cobrado vem antes); empate mantém a prioridade. */
const ultimaCobrancaDaAcao = (item: AcaoParaCobrar): string => item.acao.cobrancas.filter((c) => c.resultado !== "falhou").at(-1)?.em ?? "";
const porTempoSemCobranca = (a: AcaoParaCobrar, b: AcaoParaCobrar) => ultimaCobrancaDaAcao(a).localeCompare(ultimaCobrancaDaAcao(b));

/** Uma entrada por telefone: quem é responsável por umas ações e superior em outras recebe uma mensagem só. */
function agruparPorPessoa(pendentes: readonly AcaoParaCobrar[], ficha: FichaOrganizacao | null, usuarios: readonly UsuarioRecord[]) {
  const pessoas = new Map<string, Pessoa>();
  const semContato: CobrancaResultado["semContato"] = [];
  const pessoaDe = (dest: Destinatario): Pessoa => {
    const chave = chaveDoTelefone(dest.telefone);
    let p = pessoas.get(chave);
    if (!p) pessoas.set(chave, (p = { dest, proprias: [], daEquipe: [] }));
    return p;
  };
  for (const item of pendentes) {
    const { responsavel, superior, responsavelFalaComIa } = resolverDestinatarios(item, ficha, usuarios);
    const cobraResponsavel = responsavelFalaComIa && responsavel !== null;
    const avisaSuperior = (!cobraResponsavel || item.escalar) && superior !== null && !mesmoTelefone(superior.telefone, responsavel?.telefone);
    if (!cobraResponsavel && !avisaSuperior) {
      semContato.push({ planoId: item.plano.id, acaoId: item.acao.id, responsavel: item.acao.quem.nome });
      continue;
    }
    if (cobraResponsavel) pessoaDe(responsavel).proprias.push(item);
    if (avisaSuperior) pessoaDe(superior).daEquipe.push({ item, motivo: cobraResponsavel ? "escalada" : "nao_fala_com_ia" });
  }
  return { pessoas, semContato };
}

/** O que cabe na mensagem: até 5, com lugar garantido para a equipe quando há os dois tipos. */
function escolherAcoes(p: Pessoa): Pick<Pessoa, "proprias" | "daEquipe"> {
  const proprias = [...p.proprias].sort(porTempoSemCobranca);
  const daEquipe = [...p.daEquipe].sort((a, b) => porTempoSemCobranca(a.item, b.item));
  const reservados = Math.min(LUGARES_DA_EQUIPE, daEquipe.length);
  const minhas = proprias.slice(0, MAX_ACOES_POR_MENSAGEM - reservados);
  return { proprias: minhas, daEquipe: daEquipe.slice(0, MAX_ACOES_POR_MENSAGEM - minhas.length) };
}

export async function executarCobrancaPlanos(deps: CobrancaDeps, input: CobrancaInput): Promise<CobrancaResultado> {
  const { store } = deps;
  const orgId = input.organizationId;
  const { org, ficha } = await carregarFicha(store, orgId);
  const timeZone = input.timezone ?? fusoDaOrganizacao(org?.parametrosMetodologia);
  const hoje = hojeNoFuso(input.agora, timeZone);
  const resultado: CobrancaResultado = { hoje, pendentes: 0, mensagens: 0, enviadas: [], adiadas: 0, dispensadas: 0, semContato: [], falhas: [], semSessao: false };
  if (!org) return resultado;
  const planos = await listarPlanos(store, orgId);
  const pendentes = acoesParaCobrar(planos, hoje, { timeZone });
  resultado.pendentes = pendentes.length;
  if (pendentes.length === 0) return resultado;

  const sessionId =
    input.sessionId ?? (await numeroDaMaxima(store))?.sessionName ?? escolherSessao(await store.listSessoesWaha(orgId), org.tipo);
  if (!sessionId) {
    resultado.semSessao = true;
    return resultado;
  }
  const autor: AutorEvento = { correlationId: input.correlationId, userId: input.userId, agentId: input.agentId, nome: "Cobrança automática" };
  const chatPrivado = deps.chatPrivado ?? ((telefone: string) => `${telefone}@c.us`);

  const { pessoas, semContato } = agruparPorPessoa(pendentes, ficha, await store.listUsuarios(orgId));
  resultado.semContato = semContato;

  // Quem está há mais tempo sem ser cobrado vem primeiro; quem nunca foi, antes de todos. Tentativa que
  // falhou também conta aqui: um número com defeito não segura a vez dos outros.
  const ultimaPorNome = new Map<string, string>();
  for (const { em, para } of planos.flatMap((p) => p.acoes.flatMap((a) => a.cobrancas))) {
    const nome = normalizar(para);
    if (em > (ultimaPorNome.get(nome) ?? "")) ultimaPorNome.set(nome, em);
  }
  const ultima = (p: Pessoa) => ultimaPorNome.get(normalizar(p.dest.nome)) ?? "";
  const elegiveis: Pessoa[] = [];
  for (const p of pessoas.values()) if (!deps.podeReceber || (await deps.podeReceber(p.dest))) elegiveis.push(p);
  elegiveis.sort((a, b) => ultima(a).localeCompare(ultima(b)));
  const daVez = elegiveis.slice(0, input.maxPessoas ?? elegiveis.length);
  resultado.adiadas = elegiveis.length - daVez.length;
  // Os responsáveis recebem antes de quem está acima deles.
  daVez.sort((a, b) => Number(a.proprias.length === 0) - Number(b.proprias.length === 0));

  // Grupo de Área do assunto (área do agente que criou o plano) e participação de cada pessoa.
  const grupos = (await store.listGruposWhatsapp(orgId).catch(() => [])).filter((g) => g.ativo && g.configuradoEm !== null);
  const areas = new Map<string, string | null>();
  const grupoDoPlano = async (item: AcaoParaCobrar): Promise<GrupoWhatsappRecord | null> => {
    if (grupos.length === 0) return null;
    const agentId = item.plano.agentId;
    if (agentId && deps.areaDoAgente && !areas.has(agentId)) areas.set(agentId, await deps.areaDoAgente(agentId).catch(() => null));
    return grupoDaArea(grupos, agentId ? (areas.get(agentId) ?? null) : null);
  };
  const grupoDaMensagem = async (telefone: string, proprias: readonly AcaoParaCobrar[], daEquipe: readonly AcaoDaEquipe[]) => {
    if (daEquipe.length > 0) return null;
    const candidatos = await Promise.all(proprias.map(grupoDoPlano));
    const grupo = candidatos[0] ?? null;
    if (!grupo || candidatos.some((g) => g?.id !== grupo.id)) return null;
    const participacoes = await store.listParticipacoesPorTelefone(orgId, telefone).catch(() => []);
    return participacoes.some((x) => x.grupoId === grupo.id) ? grupo : null;
  };

  /**
   * A lista desta pessoa como está agora: o ciclo leva minutos, e nesse tempo a ação pode ser concluída,
   * repassada ou cobrada por outra rotina. As cobranças desta mesma execução não contam, senão a do
   * responsável tiraria a ação da mensagem do superior.
   */
  const relerPessoa = async (p: Pessoa): Promise<Pessoa | undefined> => {
    if (input.simular) return p;
    const desta = input.agora.toISOString();
    const [atual, planosAgora, usuarios] = await Promise.all([carregarFicha(store, orgId), listarPlanos(store, orgId), store.listUsuarios(orgId)]);
    const semEsta = planosAgora.map((plano) => ({
      ...plano,
      acoes: plano.acoes.map((a) => ({ ...a, cobrancas: a.cobrancas.filter((c) => c.em !== desta) })),
    }));
    return agruparPorPessoa(acoesParaCobrar(semEsta, hoje, { timeZone }), atual.ficha, usuarios).pessoas.get(chaveDoTelefone(p.dest.telefone));
  };

  for (const [indice, daLista] of daVez.entries()) {
    if (deps.haTempo?.() === false) {
      resultado.adiadas += daVez.length - indice;
      break;
    }
    const p = await relerPessoa(daLista);
    if (!p) {
      resultado.dispensadas += 1;
      continue;
    }
    const { dest } = p;
    const { proprias, daEquipe } = escolherAcoes(p);
    const total = p.proprias.length + p.daEquipe.length;
    const itens = [...proprias.map((item) => ({ item, escalada: false })), ...daEquipe.map(({ item }) => ({ item, escalada: true }))].map(
      ({ item, escalada }) => ({ planoId: item.plano.id, acaoId: item.acao.id, escalada }),
    );
    let registrada = false;
    let grupo: GrupoWhatsappRecord | null = null;
    const registrar = async (situacao: ResultadoCobranca) => {
      if (input.simular) return;
      await registrarCobrancas(store, orgId, itens, { para: dest.nome, resultado: situacao }, autor, input.agora);
      registrada = true;
    };
    try {
      grupo = await grupoDaMensagem(dest.telefone, proprias, daEquipe);
      const mensagem = {
        ...(grupo
          ? {
              sessionId: grupo.sessionId,
              chatId: grupo.wahaGroupId,
              text: mensagemDaPessoa(dest, proprias, daEquipe, total, `@${dest.telefone}`),
              mentions: [dest.telefone],
            }
          : { sessionId, chatId: chatPrivado(dest.telefone), text: mensagemDaPessoa(dest, proprias, daEquipe, total) }),
        correlationId: input.correlationId,
      };
      await deps.send(mensagem, () => registrar("enviada"));
      if (!registrada) await registrar("enviada");
      resultado.mensagens += 1;
      for (const i of itens) resultado.enviadas.push({ ...i, para: dest.nome, ...(grupo ? { grupo: grupo.nome } : {}) });
    } catch (error) {
      if (error instanceof EnvioNaoAutorizadoError) throw error;
      // Pelo número do grupo, só esta pessoa fica sem (nunca vai para o privado: não foi o que se revisou).
      // Pelo número da própria cobrança, ninguém receberia: para tudo.
      const semNumero = error instanceof SessaoNaoAtendeError;
      if (semNumero && !grupo) throw error;
      const numeroDoGrupo = semNumero && grupo ? { grupo: grupo.nome, para: dest.nome } : null;
      const incerta = registrada && !certamenteNaoSaiu(error);
      // Se esta correção falhar, fica a cobrança já gravada: melhor não repetir do que repetir.
      await registrar(incerta ? "incerta" : "falhou").catch(() => undefined);
      const erro = numeroDoGrupo ? recusaDoNumeroDoGrupo(numeroDoGrupo.grupo) : error instanceof Error ? error.message : String(error);
      for (const { planoId, acaoId } of itens) {
        resultado.falhas.push({ planoId, acaoId, erro, ...(incerta ? { incerta: true as const } : {}), ...(numeroDoGrupo ? { numeroDoGrupo } : {}) });
      }
    }
  }
  return resultado;
}

/** Uma linha por grupo com número que não atende a Organização, com quem ficou sem a mensagem. */
export function avisosDeGrupo(r: CobrancaResultado): string[] {
  const porGrupo = new Map<string, Set<string>>();
  for (const { numeroDoGrupo: n } of r.falhas) if (n) porGrupo.set(n.grupo, (porGrupo.get(n.grupo) ?? new Set()).add(n.para));
  return [...porGrupo].map(([grupo, pessoas]) => `Sem mensagem para ${[...pessoas].join(", ")}. ${recusaDoNumeroDoGrupo(grupo)}`);
}

/** Resumo legível para o resultado do agendamento. */
export function resumoCobranca(r: CobrancaResultado): string {
  if (r.pendentes === 0) return `Cobrança de planos (${r.hoje}): nenhuma ação vencendo ou atrasada.`;
  if (r.semSessao) return `Cobrança de planos (${r.hoje}): ${r.pendentes} ação(ões) a cobrar, mas a Organização não tem sessão de WhatsApp ativa.`;
  const partes = [`Cobrança de planos (${r.hoje}): ${r.mensagens} mensagem(ns) enviada(s) para ${r.pendentes} ação(ões)`];
  const escaladas = r.enviadas.filter((e) => e.escalada).length;
  if (escaladas > 0) partes.push(`${escaladas} escalada(s) ao superior`);
  const emGrupo = r.enviadas.filter((e) => e.grupo).length;
  if (emGrupo > 0) partes.push(`${emGrupo} no grupo da área`);
  if (r.adiadas > 0) partes.push(`${r.adiadas} pessoa(s) ficam para a próxima execução`);
  if (r.dispensadas > 0) partes.push(`${r.dispensadas} pessoa(s) saíram da lista durante a execução`);
  if (r.semContato.length > 0) partes.push(`sem contato: ${r.semContato.map((s) => s.responsavel).join(", ")}`);
  const incertas = r.falhas.filter((f) => f.incerta).length;
  if (incertas > 0) partes.push(`${incertas} sem confirmação do WhatsApp (podem ter chegado; não se repetem hoje)`);
  if (r.falhas.length > incertas) partes.push(`${r.falhas.length - incertas} falha(s) de envio`);
  return [`${partes.join("; ")}.`, ...avisosDeGrupo(r)].join(" ");
}
