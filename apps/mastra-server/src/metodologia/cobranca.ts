/**
 * Cobrança ativa do Plano de Ação (a IA é ativa): rotina determinística, sem LLM.
 *
 * Disparada por um agendamento com `payload.rotina = "cobranca_plano_acao"`. Para cada ação
 * que vence hoje ou está atrasada (e ainda não foi cobrada hoje), envia WhatsApp ao
 * responsável; a partir da 3ª cobrança sem conclusão (ou se a pessoa não conversa com a IA),
 * escala para quem está acima no organograma (`reportaA`). Cada envio vira um evento
 * `cobranca_registrada` no histórico do plano.
 */
import type { GovernanceStore, SessaoWahaRecord, UsuarioRecord } from "@maxima/governance-db";
import { ROTINA_COBRANCA_PLANO_ACAO, type FichaOrganizacao, type OrganizacaoTipo, type PessoaOrganograma } from "@maxima/shared-types";
import { carregarFicha } from "./ficha.js";
import {
  acoesParaCobrar,
  cobrancasDoCiclo,
  fusoDaOrganizacao,
  hojeNoFuso,
  listarPlanos,
  registrarCobranca,
  type AcaoParaCobrar,
  type AutorEvento,
} from "./plano-acao.js";

/** Reexportado de shared-types (o Admin usa o mesmo valor para criar a rotina). */
export { ROTINA_COBRANCA_PLANO_ACAO };

export interface CobrancaDeps {
  store: GovernanceStore;
  send: (msg: { sessionId: string; chatId: string; text: string; correlationId: string }) => Promise<unknown>;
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
  /** Sessão WAHA explícita (padrão: sessão ativa da Organização). */
  sessionId?: string;
}

export interface CobrancaEnvio {
  planoId: string;
  acaoId: string;
  para: string;
  escalada: boolean;
}

export interface CobrancaResultado {
  hoje: string;
  pendentes: number;
  enviadas: CobrancaEnvio[];
  semContato: Array<{ planoId: string; acaoId: string; responsavel: string }>;
  falhas: Array<{ planoId: string; acaoId: string; erro: string }>;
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
  const d = (s ?? "").replace(/\D/g, "");
  return /^\d{10,15}$/.test(d) ? d : undefined;
}

export interface Destinatario {
  nome: string;
  telefone: string;
}

function telefoneDe(pessoa: { nome: string; usuarioId?: string; telefone?: string } | undefined, usuarios: readonly UsuarioRecord[]): string | undefined {
  if (!pessoa) return undefined;
  if (pessoa.telefone) return digitos(pessoa.telefone);
  const u = usuarios.find((x) => (pessoa.usuarioId && x.id === pessoa.usuarioId) || normalizar(x.nome) === normalizar(pessoa.nome));
  return digitos(u?.telefoneWhatsapp);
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
  const telResp = digitos(quem.telefone) ?? telefoneDe(pessoa, usuarios) ?? telefoneDe({ nome: quem.nome, ...(quem.usuarioId ? { usuarioId: quem.usuarioId } : {}) }, usuarios);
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

export function mensagemResponsavel(item: AcaoParaCobrar): string {
  const { acao, plano } = item;
  const evid = acao.evidenciaEsperada ? ` com a evidência (${acao.evidenciaEsperada})` : "";
  if (item.situacao === "vence_hoje") {
    return `${primeiroNome(acao.quem.nome)}, lembrete do plano "${plano.titulo}": ${acao.oQue} — o prazo é hoje (${dataBr(acao.quando)}). Quando concluir, me responda aqui${evid}. Se travou em algo, me diga o motivo.`;
  }
  const dias = item.diasAtraso === 1 ? "1 dia" : `${item.diasAtraso} dias`;
  return `${primeiroNome(acao.quem.nome)}, a ação "${acao.oQue}" do plano "${plano.titulo}" venceu em ${dataBr(acao.quando)} (${dias} de atraso). Conseguiu fazer? Me responda${evid} ou diga o que está impedindo e qual o novo prazo.`;
}

export function mensagemSuperior(item: AcaoParaCobrar, superior: Destinatario, motivo: "escalada" | "nao_fala_com_ia"): string {
  const { acao, plano } = item;
  const prazo = item.situacao === "vence_hoje" ? `vence hoje (${dataBr(acao.quando)})` : `está atrasada desde ${dataBr(acao.quando)}`;
  if (motivo === "nao_fala_com_ia") {
    return `${primeiroNome(superior.nome)}, a ação "${acao.oQue}" do plano "${plano.titulo}" é de ${acao.quem.nome} e ${prazo}. Pode confirmar com ${primeiroNome(acao.quem.nome)} e me retornar se foi feita${acao.evidenciaEsperada ? ` (evidência: ${acao.evidenciaEsperada})` : ""}?`;
  }
  return `${primeiroNome(superior.nome)}, preciso do seu apoio: a ação "${acao.oQue}" (${acao.quem.nome}) do plano "${plano.titulo}" ${prazo} e já foi cobrada ${cobrancasDoCiclo(acao).length} vezes sem retorno. Pode ajudar a destravar?`;
}

// ---------------------------------------------------------------------------
// Rotina
// ---------------------------------------------------------------------------
export async function executarCobrancaPlanos(deps: CobrancaDeps, input: CobrancaInput): Promise<CobrancaResultado> {
  const { store } = deps;
  const orgId = input.organizationId;
  const { org, ficha } = await carregarFicha(store, orgId);
  const timeZone = input.timezone ?? fusoDaOrganizacao(org?.parametrosMetodologia);
  const hoje = hojeNoFuso(input.agora, timeZone);
  const resultado: CobrancaResultado = { hoje, pendentes: 0, enviadas: [], semContato: [], falhas: [], semSessao: false };
  if (!org) return resultado;
  const pendentes = acoesParaCobrar(await listarPlanos(store, orgId), hoje, { timeZone });
  resultado.pendentes = pendentes.length;
  if (pendentes.length === 0) return resultado;

  const sessionId = input.sessionId ?? escolherSessao(await store.listSessoesWaha(orgId), org.tipo);
  if (!sessionId) {
    resultado.semSessao = true;
    return resultado;
  }
  const usuarios = await store.listUsuarios(orgId);
  const autor: AutorEvento = { correlationId: input.correlationId, userId: input.userId, agentId: input.agentId, nome: "Cobrança automática" };

  for (const item of pendentes) {
    const { responsavel, superior, responsavelFalaComIa } = resolverDestinatarios(item, ficha, usuarios);
    const envios: Array<{ dest: Destinatario; texto: string; escalada: boolean }> = [];
    if (responsavelFalaComIa && responsavel) envios.push({ dest: responsavel, texto: mensagemResponsavel(item), escalada: false });
    const precisaSuperior = !responsavelFalaComIa || !responsavel || item.escalar;
    if (precisaSuperior && superior && superior.telefone !== responsavel?.telefone) {
      envios.push({ dest: superior, texto: mensagemSuperior(item, superior, responsavelFalaComIa && responsavel ? "escalada" : "nao_fala_com_ia"), escalada: true });
    }
    if (envios.length === 0) {
      resultado.semContato.push({ planoId: item.plano.id, acaoId: item.acao.id, responsavel: item.acao.quem.nome });
      continue;
    }
    for (const envio of envios) {
      try {
        await deps.send({ sessionId, chatId: `${envio.dest.telefone}@c.us`, text: envio.texto, correlationId: input.correlationId });
        await registrarCobranca(store, orgId, item.plano.id, item.acao.id, { para: envio.dest.nome, escalada: envio.escalada }, autor, input.agora);
        resultado.enviadas.push({ planoId: item.plano.id, acaoId: item.acao.id, para: envio.dest.nome, escalada: envio.escalada });
      } catch (error) {
        resultado.falhas.push({ planoId: item.plano.id, acaoId: item.acao.id, erro: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return resultado;
}

/** Resumo legível para o resultado do agendamento. */
export function resumoCobranca(r: CobrancaResultado): string {
  if (r.pendentes === 0) return `Cobrança de planos (${r.hoje}): nenhuma ação vencendo ou atrasada.`;
  if (r.semSessao) return `Cobrança de planos (${r.hoje}): ${r.pendentes} ação(ões) a cobrar, mas a Organização não tem sessão de WhatsApp ativa.`;
  const partes = [`Cobrança de planos (${r.hoje}): ${r.enviadas.length} mensagem(ns) enviada(s) para ${r.pendentes} ação(ões)`];
  const escaladas = r.enviadas.filter((e) => e.escalada).length;
  if (escaladas > 0) partes.push(`${escaladas} escalada(s) ao superior`);
  if (r.semContato.length > 0) partes.push(`sem contato: ${r.semContato.map((s) => s.responsavel).join(", ")}`);
  if (r.falhas.length > 0) partes.push(`${r.falhas.length} falha(s) de envio`);
  return `${partes.join("; ")}.`;
}
