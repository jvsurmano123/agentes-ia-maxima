/**
 * Pedidos de Agente (ADR-0012): a fazenda pede ao Max um agente novo; o Max registra o pedido
 * (sem LLM) e a equipe Máxima atende ou recusa na fila "Pedidos das fazendas" do Admin. Ao
 * concluir, o Max avisa quem pediu pelo Número da Máxima (ADR-0015): no grupo de origem,
 * marcando a pessoa; se o pedido veio do privado, no privado. Sem número ou sem telefone, o
 * aviso fica pendente e o Admin mostra "avise manualmente".
 */
import { GovernanceError, type GovernanceStore, type PedidoAgenteRecord } from "@maxima/governance-db";
import {
  AtualizarPedidoAgenteResponseSchema,
  PedidoAgenteSchema,
  type AtualizarPedidoAgenteRequest,
  type AtualizarPedidoAgenteResponse,
  type EscopoRegistro,
  type PedidoAgente,
  type PedidoAgenteStatus,
} from "@maxima/shared-types";
import { textoDoErro } from "../env.js";
import { escolherSessao } from "../metodologia/cobranca.js";
import { grupoAtendido, numeroDaMaxima, recusaDoNumeroDoGrupo } from "../whatsapp/grupos.js";
import type { DynamicAgentManager } from "./dynamic-manager.js";

/** Envio de mensagem pelo canal WhatsApp (mesmo contrato da Cobrança Ativa). */
export type EnviarMensagem = (msg: {
  sessionId: string;
  chatId: string;
  text: string;
  correlationId: string;
  mentions?: string[];
}) => Promise<unknown>;

export interface PedidosDeps {
  store: GovernanceStore;
  manager: DynamicAgentManager;
  send: EnviarMensagem;
  /** Chat privado de um telefone no formato do provedor (padrão `<dígitos>@c.us`). */
  chatPrivado?: (telefone: string) => string;
  now?: () => Date;
}

/** Limite de caracteres da descrição (igual ao do banco). */
const DESCRICAO_MAX = 2000;
/** Pedido igual do mesmo solicitante ainda em aberto nesta janela não é duplicado. */
const JANELA_DUPLICADO_MS = 24 * 60 * 60 * 1000;
const STATUS_FINAIS: readonly PedidoAgenteStatus[] = ["atendido", "recusado"];

const primeiroNome = (nome: string | null | undefined) => nome?.trim().split(/\s+/)[0] ?? "";
const protocoloDe = (id: string) => id.slice(0, 8).toUpperCase();
const normalizar = (texto: string) => texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function trecho(descricao: string, max = 90): string {
  const limpo = descricao.replace(/\s+/g, " ").trim();
  return limpo.length > max ? `${limpo.slice(0, max - 1).trimEnd()}…` : limpo;
}

// ---------------------------------------------------------------------------
// Registro pelo Max da fazenda
// ---------------------------------------------------------------------------
export interface RegistrarPedidoInput {
  organizationId: string;
  descricao: string;
  canal: "whatsapp_dm" | "whatsapp_group" | "admin_web";
  solicitanteUsuarioId: string | null;
  solicitanteNome: string | null;
  solicitanteTelefone: string | null;
  chatId: string | null;
  sessionId: string | null;
  correlationId: string;
  /** Playground: responde como responderia, mas não grava na fila. */
  simulacao: boolean;
}

export interface RegistrarPedidoResultado {
  pedido: PedidoAgenteRecord | null;
  duplicado: boolean;
  resposta: string;
}

/** Resposta fixa do Max ao registrar (ou reconhecer) um pedido. */
export function respostaPedidoRegistrado(input: { nome: string | null; protocolo: string | null; duplicado: boolean }): string {
  const nome = primeiroNome(input.nome);
  const vocativo = nome ? `, ${nome}` : "";
  if (!input.protocolo) {
    return (
      "Simulação do Playground: numa conversa real eu registraria este pedido de agente novo para a equipe " +
      "Máxima analisar. Nada foi registrado."
    );
  }
  if (input.duplicado) {
    return (
      `Esse pedido já está registrado${vocativo} (protocolo ${input.protocolo}) e a equipe Máxima vai analisar. ` +
      "Assim que houver resposta, eu te aviso por aqui."
    );
  }
  return (
    `Anotei o seu pedido de agente novo${vocativo}. Quem cria e ajusta os agentes da fazenda é a equipe Máxima: ` +
    `ela vai analisar e eu te aviso por aqui quando houver resposta. Protocolo: ${input.protocolo}.`
  );
}

/**
 * Registra o pedido na fila da fazenda (um pedido igual e ainda em aberto do mesmo solicitante,
 * nas últimas 24 h, é reaproveitado) e devolve a resposta fixa do Max.
 */
export async function registrarPedidoAgente(
  store: GovernanceStore,
  input: RegistrarPedidoInput,
  now: () => Date = () => new Date(),
): Promise<RegistrarPedidoResultado> {
  if (input.simulacao) {
    return { pedido: null, duplicado: false, resposta: respostaPedidoRegistrado({ nome: input.solicitanteNome, protocolo: null, duplicado: false }) };
  }
  const descricao = input.descricao.trim().slice(0, DESCRICAO_MAX);
  if (input.solicitanteUsuarioId) {
    const desde = now().getTime() - JANELA_DUPLICADO_MS;
    const abertos = await store.listPedidosAgente(input.organizationId, { status: "novo", limit: 50 });
    const igual = abertos.find(
      (p) =>
        p.solicitanteUsuarioId === input.solicitanteUsuarioId &&
        Date.parse(p.criadoEm) >= desde &&
        normalizar(p.descricao) === normalizar(descricao),
    );
    if (igual) {
      return {
        pedido: igual,
        duplicado: true,
        resposta: respostaPedidoRegistrado({ nome: input.solicitanteNome, protocolo: protocoloDe(igual.id), duplicado: true }),
      };
    }
  }
  const pedido = await store.criarPedidoAgente(input.organizationId, {
    descricao,
    canal: input.canal,
    solicitanteUsuarioId: input.solicitanteUsuarioId,
    solicitanteNome: input.solicitanteNome,
    solicitanteTelefone: input.solicitanteTelefone,
    chatId: input.chatId,
    sessionId: input.sessionId,
    correlationId: input.correlationId,
  });
  return {
    pedido,
    duplicado: false,
    resposta: respostaPedidoRegistrado({ nome: input.solicitanteNome, protocolo: protocoloDe(pedido.id), duplicado: false }),
  };
}

// ---------------------------------------------------------------------------
// Fila no Admin
// ---------------------------------------------------------------------------
function paraApi(p: PedidoAgenteRecord, organizacaoNome?: string): PedidoAgente {
  const { correlationId: _correlationId, ...resto } = p;
  return PedidoAgenteSchema.parse({ ...resto, ...(organizacaoNome ? { organizacaoNome } : {}) });
}

export interface FiltroPedidos {
  status?: PedidoAgenteStatus;
  limit?: number;
}

/** Pedidos de uma fazenda. */
export async function listarPedidosDaFazenda(deps: Pick<PedidosDeps, "store">, organizationId: string, filtro: FiltroPedidos = {}): Promise<PedidoAgente[]> {
  const org = await deps.store.getOrganizacao(organizationId);
  if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  if (org.tipo !== "cliente") return [];
  const pedidos = await deps.store.listPedidosAgente(organizationId, filtro);
  return pedidos.map((p) => paraApi(p, org.nome));
}

/** Fila "Pedidos das fazendas": as fazendas que o operador pode ler (`podeLer`), mais recentes primeiro. */
export async function listarPedidosDasFazendas(
  deps: Pick<PedidosDeps, "store" | "manager">,
  operador: string | null,
  podeLer: (organizationId: string) => Promise<boolean>,
  filtro: FiltroPedidos = {},
): Promise<PedidoAgente[]> {
  const visiveis = await deps.manager.fazendasVisiveis(operador);
  const lidas = await Promise.all(visiveis.map((f) => podeLer(f.id)));
  const fazendas = visiveis.filter((_, i) => lidas[i]);
  const listas = await Promise.all(
    fazendas.map(async (f) => (await deps.store.listPedidosAgente(f.id, filtro)).map((p) => paraApi(p, f.nome))),
  );
  const todos = listas.flat().sort((a, b) => b.criadoEm.localeCompare(a.criadoEm) || b.id.localeCompare(a.id));
  return filtro.limit ? todos.slice(0, filtro.limit) : todos;
}

/** O agente que atendeu precisa existir na camada informada (ou é localizado nela). */
async function resolverAgenteDoPedido(
  manager: DynamicAgentManager,
  organizationId: string,
  agenteId: string,
  escopo: EscopoRegistro | undefined,
): Promise<{ agenteId: string; agenteEscopo: EscopoRegistro; nome: string }> {
  if (escopo === "modelo_fazenda") {
    const dono = await manager.donoDoModelo();
    const modelo = dono ? await manager.getCatalog(dono, { escopo: "modelo_fazenda" }) : null;
    const def = modelo?.byId.get(agenteId);
    if (!def) throw new GovernanceError("ENTRADA_INVALIDA", `O agente '${agenteId}' não existe no Modelo Fazenda.`);
    return { agenteId, agenteEscopo: "modelo_fazenda", nome: def.nome };
  }
  const fazenda = await manager.getCatalog(organizationId);
  const def = fazenda.byId.get(agenteId);
  if (!def) throw new GovernanceError("ENTRADA_INVALIDA", `O agente '${agenteId}' não existe nesta fazenda.`);
  // Herdado do Modelo (ou do padrão) = atendido no Modelo; criado na fazenda = exclusivo dela.
  const nasceuNaFazenda = fazenda.origem.get(agenteId) === "organizacao";
  if (escopo === "organizacao" && !nasceuNaFazenda) {
    throw new GovernanceError("ENTRADA_INVALIDA", `O agente '${agenteId}' vem do Modelo Fazenda: informe o escopo modelo_fazenda.`);
  }
  return { agenteId, agenteEscopo: nasceuNaFazenda ? "organizacao" : "modelo_fazenda", nome: def.nome };
}

/** Mensagem do Max a quem pediu quando o pedido é concluído. */
export function mensagemConclusao(
  pedido: Pick<PedidoAgenteRecord, "id" | "descricao" | "status" | "motivo" | "solicitanteNome">,
  agenteNome: string | null,
  /** No grupo, a marcação `@<dígitos>` de quem pediu no lugar do nome. */
  marcacao?: string,
): string {
  const nome = marcacao ?? primeiroNome(pedido.solicitanteNome);
  const saudacao = nome ? `${nome}, aqui é o Max, da Máxima.` : "Aqui é o Max, da Máxima.";
  const sobre = `Sobre o seu pedido de agente "${trecho(pedido.descricao)}" (protocolo ${protocoloDe(pedido.id)}):`;
  if (pedido.status === "recusado") {
    return [
      saudacao,
      `${sobre} a equipe Máxima analisou e não vai criar esse agente agora.`,
      `Motivo: ${pedido.motivo ?? "não informado"}.`,
      "Se quiser, me conte mais detalhes que eu registro um novo pedido.",
    ].join(" ");
  }
  const atendido = agenteNome
    ? `${sobre} foi atendido! O agente ${agenteNome} já está disponível para a sua fazenda. É só me chamar por aqui que eu encaminho.`
    : `${sobre} foi atendido pela equipe Máxima.`;
  return [saudacao, atendido, ...(pedido.motivo ? [`Observação: ${pedido.motivo}.`] : [])].join(" ");
}

type ResultadoAviso = Pick<AtualizarPedidoAgenteResponse, "aviso" | "avisoMotivo">;

/**
 * Envia o aviso de conclusão: no grupo de origem marcando quem pediu (ADR-0015); do privado (ou
 * com o grupo pausado), no privado; sem telefone, no chat de origem.
 */
async function enviarAviso(deps: PedidosDeps, pedido: PedidoAgenteRecord, agenteNome: string | null): Promise<ResultadoAviso> {
  if (pedido.canal === "admin_web") return { aviso: "nao_aplicavel", avisoMotivo: null };
  const telefone = pedido.solicitanteTelefone?.replace(/\D/g, "") ?? "";
  const noGrupo = pedido.canal === "whatsapp_group" && pedido.chatId ? pedido.chatId : null;
  const dono = noGrupo ? await deps.store.findGrupoByWahaGroupId(noGrupo).catch(() => null) : null;
  // O grupo pode ter passado para outra Organização depois do pedido: aí o aviso não vai mais para ele.
  const deOutra = dono !== null && dono.organizationId !== pedido.organizationId;
  const grupo = noGrupo && !deOutra ? await grupoAtendido(deps.store, noGrupo) : null;
  const destino: { sessionId: string | null; chatId: string; text: string; mentions?: string[] } | null = grupo
    ? {
        sessionId: grupo.sessionId,
        chatId: grupo.wahaGroupId,
        text: mensagemConclusao(pedido, agenteNome, telefone ? `@${telefone}` : undefined),
        ...(telefone ? { mentions: [telefone] } : {}),
      }
    : telefone
      ? { sessionId: null, chatId: deps.chatPrivado?.(telefone) ?? `${telefone}@c.us`, text: mensagemConclusao(pedido, agenteNome) }
      : noGrupo && !deOutra
        ? { sessionId: null, chatId: noGrupo, text: mensagemConclusao(pedido, agenteNome) }
        : null;
  if (!destino) return { aviso: "pendente", avisoMotivo: "O pedido não tem o telefone de quem pediu." };
  const sessionId =
    destino.sessionId ??
    (await numeroDaMaxima(deps.store))?.sessionName ??
    pedido.sessionId ??
    escolherSessao(await deps.store.listSessoesWaha(pedido.organizationId), "cliente");
  if (!sessionId) return { aviso: "pendente", avisoMotivo: "Nenhuma sessão de WhatsApp conectada: conecte o Número da Máxima." };
  if (!(await deps.store.sessaoAtendeOrganizacao(pedido.organizationId, sessionId))) {
    return { aviso: "pendente", avisoMotivo: grupo ? recusaDoNumeroDoGrupo(grupo.nome) : "O número de WhatsApp do pedido não atende esta Organização." };
  }
  try {
    await deps.send({
      sessionId,
      chatId: destino.chatId,
      text: destino.text,
      correlationId: `pedido-agente:${pedido.id}`,
      ...(destino.mentions ? { mentions: destino.mentions } : {}),
    });
    return { aviso: "enviado", avisoMotivo: null };
  } catch (error) {
    const detalhe = textoDoErro(error).slice(0, 200);
    return { aviso: "pendente", avisoMotivo: `O envio pelo WhatsApp falhou (${detalhe}).` };
  }
}

async function gravarAviso(
  deps: PedidosDeps,
  pedido: PedidoAgenteRecord,
  agenteNome: string | null,
  atorUserId: string | null,
): Promise<{ pedido: PedidoAgenteRecord } & ResultadoAviso> {
  const resultado = await enviarAviso(deps, pedido, agenteNome);
  if (resultado.aviso === "nao_aplicavel") return { pedido, ...resultado };
  const now = deps.now ?? (() => new Date());
  const atualizado = await deps.store.atualizarPedidoAgente(pedido.organizationId, pedido.id, {
    avisoStatus: resultado.aviso,
    avisoEm: resultado.aviso === "enviado" ? now().toISOString() : null,
    atorUserId,
  });
  return { pedido: atualizado, ...resultado };
}

async function nomeDoAgente(manager: DynamicAgentManager, pedido: PedidoAgenteRecord): Promise<string | null> {
  if (!pedido.agenteId) return null;
  const catalogo = await manager.getCatalog(pedido.organizationId).catch(() => null);
  return catalogo?.byId.get(pedido.agenteId)?.nome ?? null;
}

/**
 * Atendimento de um pedido (Novo → Em análise → Atendido | Recusado). Ao concluir, o Max avisa
 * quem pediu; a resposta diz se o aviso foi enviado ou ficou pendente.
 */
export async function atualizarPedido(
  deps: PedidosDeps,
  organizationId: string,
  pedidoId: string,
  req: AtualizarPedidoAgenteRequest,
  operador: string | null,
): Promise<AtualizarPedidoAgenteResponse> {
  const atual = await deps.store.getPedidoAgente(organizationId, pedidoId);
  if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de agente não encontrado.");
  const { atorUserId } = await deps.manager.autorizarAcaoStudio(organizationId, { operador }, "Atender Pedidos de Agente", req.ator);
  const agente = req.agenteId ? await resolverAgenteDoPedido(deps.manager, organizationId, req.agenteId, req.agenteEscopo) : null;
  const pedido = await deps.store.atualizarPedidoAgente(organizationId, pedidoId, {
    status: req.status,
    ...(req.motivo !== undefined ? { motivo: req.motivo } : {}),
    ...(agente ? { agenteId: agente.agenteId, agenteEscopo: agente.agenteEscopo } : {}),
    atorUserId,
  });
  const concluiuAgora = STATUS_FINAIS.includes(pedido.status) && !STATUS_FINAIS.includes(atual.status);
  if (!concluiuAgora) {
    return AtualizarPedidoAgenteResponseSchema.parse({ pedido: paraApi(pedido), aviso: "nao_aplicavel", avisoMotivo: null });
  }
  const comAviso = await gravarAviso(deps, pedido, agente?.nome ?? (await nomeDoAgente(deps.manager, pedido)), atorUserId);
  return AtualizarPedidoAgenteResponseSchema.parse({ pedido: paraApi(comAviso.pedido), aviso: comAviso.aviso, avisoMotivo: comAviso.avisoMotivo });
}

/** "Avisar de novo": reenvia o aviso de um pedido concluído cujo aviso ficou pendente. */
export async function reenviarAviso(
  deps: PedidosDeps,
  organizationId: string,
  pedidoId: string,
  operador: string | null,
): Promise<AtualizarPedidoAgenteResponse> {
  const pedido = await deps.store.getPedidoAgente(organizationId, pedidoId);
  if (!pedido) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de agente não encontrado.");
  if (!STATUS_FINAIS.includes(pedido.status)) {
    throw new GovernanceError("CONFLITO", "Só pedidos atendidos ou recusados têm aviso para quem pediu.");
  }
  if (pedido.avisoStatus === "enviado") {
    throw new GovernanceError("CONFLITO", "O aviso deste pedido já foi enviado.");
  }
  const { atorUserId } = await deps.manager.autorizarAcaoStudio(organizationId, { operador }, "Atender Pedidos de Agente");
  const comAviso = await gravarAviso(deps, pedido, await nomeDoAgente(deps.manager, pedido), atorUserId);
  return AtualizarPedidoAgenteResponseSchema.parse({ pedido: paraApi(comAviso.pedido), aviso: comAviso.aviso, avisoMotivo: comAviso.avisoMotivo });
}
