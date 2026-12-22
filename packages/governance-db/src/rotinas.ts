/**
 * Regras das rotinas agendadas compartilhadas pelos dois stores (ADR-0024): a versão do que foi
 * revisado, a comparação na reserva e os textos de auditoria. Funções puras, sem acesso a dados.
 */
import { createHash } from "node:crypto";
import { lerDestinoRotina, ROTINA_COBRANCA_PLANO_ACAO } from "@maxima/shared-types";
import { gerarVariantesTelefoneBr } from "./rules.js";
import type {
  AgendamentoOrgRecord,
  AppendAuditLogInput,
  ExecucaoRotinaRecord,
  GrupoWhatsappRecord,
  MotivoReservaRecusada,
  ReservarExecucaoInput,
  UsuarioRecord,
} from "./types.js";

/** Reserva sem conclusão por mais que isto = processo caído. Maior que o limite da função (300 s). */
export const RESERVA_ROTINA_MS = 6 * 60_000;

/** O que o banco sabe do destino no momento da leitura. */
export interface EstadoDestinoRotina {
  grupos: readonly GrupoWhatsappRecord[];
  usuarios: readonly Pick<UsuarioRecord, "id" | "ativo" | "telefoneWhatsapp">[];
}

type RotinaVersionavel = Pick<AgendamentoOrgRecord, "agentId" | "sopId" | "cronExpr" | "timezone" | "payload">;

/** JSON com chaves em ordem: o `jsonb` do Postgres não preserva a ordem de gravação. */
function canonico(valor: unknown): unknown {
  if (Array.isArray(valor)) return valor.map(canonico);
  if (valor !== null && typeof valor === "object") {
    return Object.fromEntries(
      Object.entries(valor)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonico(v)]),
    );
  }
  return valor;
}

const doGrupo = (g: GrupoWhatsappRecord) => ({
  id: g.id,
  chat: g.wahaGroupId,
  sessao: g.sessionId,
  ativo: g.ativo,
  configurado: g.configuradoEm !== null,
  todas: g.todasAreas,
  areas: [...g.areas].sort(),
});

/** Mesma ordem de desempate do envio: o configurado primeiro vence. */
const porConfiguracao = (a: GrupoWhatsappRecord, b: GrupoWhatsappRecord) =>
  (a.configuradoEm ?? "").localeCompare(b.configuradoEm ?? "") || a.criadoEm.localeCompare(b.criadoEm) || a.id.localeCompare(b.id);

/**
 * Grupo que atende a área: o configurado só para ela vence o "Todas"; no empate, vale o
 * configurado primeiro. Sem área (`null`), só um grupo "Todas". Só grupos ativos e configurados.
 */
export function grupoDaArea(grupos: readonly GrupoWhatsappRecord[], areaId: string | null): GrupoWhatsappRecord | null {
  const elegiveis = grupos.filter((g) => g.ativo && g.configuradoEm !== null).sort(porConfiguracao);
  const especifico = areaId ? elegiveis.find((g) => !g.todasAreas && g.areas.includes(areaId)) : undefined;
  return especifico ?? elegiveis.find((g) => g.todasAreas) ?? null;
}

export const ehCobrancaDePlanos = (payload: Record<string, unknown> | null | undefined): boolean =>
  payload?.rotina === ROTINA_COBRANCA_PLANO_ACAO;

/** Grupo ou pessoa cadastrada por trás de um chat do WhatsApp. */
export function donoDoChat<G extends { wahaGroupId: string }, U extends { telefoneWhatsapp: string | null }>(
  chatId: string,
  estado: { grupos: readonly G[]; usuarios: readonly U[] },
): { grupo: G | null; pessoa: U | null } {
  const grupo = estado.grupos.find((g) => g.wahaGroupId === chatId) ?? null;
  // Só o endereço por telefone diz quem é a pessoa; `@lid`, lista e canal não têm dono conhecido aqui.
  const telefone = /^\+?(\d{10,15})(?:@(?:c\.us|s\.whatsapp\.net))?$/.exec(chatId)?.[1];
  // O WhatsApp endereça alguns celulares sem o 9º dígito: é a mesma pessoa.
  const mesmoNumero = (v: string) => estado.usuarios.find((u) => u.telefoneWhatsapp?.replace(/\D/g, "") === v);
  const pessoa = telefone ? (gerarVariantesTelefoneBr(telefone).map(mesmoNumero).find((u) => u !== undefined) ?? null) : null;
  return { grupo, pessoa };
}

/** Formato antigo `{ sessionId, chatId }`: o endereço vem escrito no conteúdo da rotina. */
export function enderecoEscrito(payload: Record<string, unknown> | null | undefined): { sessionId: string; chatId: string } | null {
  if (ehCobrancaDePlanos(payload)) return null;
  const lido = lerDestinoRotina(payload);
  return lido?.tipo === "endereco" ? { sessionId: lido.sessionId, chatId: lido.chatId } : null;
}

/**
 * Número de WhatsApp por onde a rotina sairia: o escrito no conteúdo (formato antigo ou cobrança com
 * sessão própria) ou o do grupo de destino. `null` = não dá para saber aqui: privado (sai pelo Número da
 * Máxima), área não informada ou sem grupo, e a cobrança, que confere o grupo de cada pessoa ao enviar.
 */
export function sessaoDoDestino(payload: Record<string, unknown> | null | undefined, grupos: readonly GrupoWhatsappRecord[], area: string | null): string | null {
  if (ehCobrancaDePlanos(payload)) return typeof payload?.sessionId === "string" ? payload.sessionId : null;
  const lido = lerDestinoRotina(payload);
  if (lido?.tipo === "endereco") return lido.sessionId;
  if (lido?.tipo === "grupo") return grupos.find((g) => g.id === lido.grupoId)?.sessionId ?? null;
  if (lido?.tipo === "grupo_da_area" && area !== null) return grupoDaArea(grupos, area)?.sessionId ?? null;
  return null;
}

/**
 * O destino da rotina é desta Organização? Devolve o motivo da recusa ou `null`. `sessaoDaOrganizacao` diz
 * se o número de `sessaoDoDestino` a atende. O que depende do cadastro do dia (grupo pausado, área sem
 * grupo, pessoa desativada) é conferido no envio.
 */
export function problemaDoDestino(
  payload: Record<string, unknown> | null | undefined,
  estado: EstadoDestinoRotina,
  sessaoDaOrganizacao: boolean,
): string | null {
  if (!sessaoDaOrganizacao) return "O número de WhatsApp desta rotina não atende esta Organização.";
  if (ehCobrancaDePlanos(payload)) return null;
  const destino = lerDestinoRotina(payload);
  if (!destino) return "O destino da rotina é inválido: escolha o grupo da área, um grupo ou o privado de uma pessoa.";
  if (destino.tipo === "endereco") {
    const { grupo, pessoa } = donoDoChat(destino.chatId, estado);
    return grupo || pessoa ? null : "O destino desta rotina não é um grupo nem uma pessoa cadastrada nesta Organização.";
  }
  if (destino.tipo === "grupo" && !estado.grupos.some((g) => g.id === destino.grupoId)) return "O grupo escolhido como destino não existe nesta Organização.";
  if (destino.tipo === "privado" && !estado.usuarios.some((u) => u.id === destino.usuarioId)) return "A pessoa escolhida como destino não existe nesta Organização.";
  return null;
}

function destinoVersionado(rotina: RotinaVersionavel, estado: EstadoDestinoRotina, area: string | null): unknown {
  const payload = rotina.payload ?? {};
  const cobranca = ehCobrancaDePlanos(payload);
  const destino = lerDestinoRotina(payload);
  // Formato antigo `{ sessionId, chatId }`: o endereço está no conteúdo; o dono dele, no cadastro.
  if (!cobranca && destino?.tipo === "endereco") {
    const { grupo, pessoa } = donoDoChat(destino.chatId, estado);
    return grupo ? doGrupo(grupo) : pessoa ? { pessoa: pessoa.id, ativo: pessoa.ativo } : null;
  }
  if (!cobranca && destino?.tipo === "privado") {
    const u = estado.usuarios.find((x) => x.id === destino.usuarioId);
    return u ? { ativo: u.ativo, telefone: u.telefoneWhatsapp } : "inexistente";
  }
  if (!cobranca && destino?.tipo === "grupo") {
    const g = estado.grupos.find((x) => x.id === destino.grupoId);
    return g ? doGrupo(g) : "inexistente";
  }
  // Grupo da área: contam só os grupos que podem receber. Área desconhecida (e cobrança, que segue a
  // área de cada plano) considera todos os grupos ativos e configurados.
  const semRecorte = cobranca || area === null;
  return estado.grupos
    .filter((g) => g.ativo && g.configuradoEm !== null)
    .filter((g) => semRecorte || g.todasAreas || (area !== "" && g.areas.includes(area!)))
    .sort(porConfiguracao)
    .map(doGrupo);
}

/**
 * Impressão do que a pessoa revisou: conteúdo, horário e destino. Qualquer mudança nesses dados muda a
 * versão. `area` é a área do agente (`""` = agente sem área; `null` = não informada).
 */
export function versaoDaRotina(rotina: RotinaVersionavel, estado: EstadoDestinoRotina, area: string | null): string {
  const dados = {
    agente: rotina.agentId,
    pop: rotina.sopId,
    cron: rotina.cronExpr,
    fuso: rotina.timezone,
    payload: rotina.payload ?? {},
    area,
    destino: destinoVersionado(rotina, estado, area),
  };
  return createHash("sha256").update(JSON.stringify(canonico(dados))).digest("hex").slice(0, 32);
}

/** A rotina ainda é a que foi liberada? Sem versão gravada (liberada por uma versão antiga) = não. */
export function liberacaoVigente(rotina: AgendamentoOrgRecord, estado: EstadoDestinoRotina): boolean {
  return rotina.versaoLiberada !== null && rotina.versaoLiberada === versaoDaRotina(rotina, estado, rotina.areaLiberada);
}

/** O que valia quando a execução foi reservada: conteúdo, destino, rotina ligada e modo. */
export function versaoDaExecucao(rotina: AgendamentoOrgRecord, estado: EstadoDestinoRotina): string {
  return `${versaoDaRotina(rotina, estado, null)}:${rotina.ativo ? "ligada" : "pausada"}:${rotina.modoEnvio}`;
}

/** Ocorrências até este instante (inclusive) não saem mais. `null` = nunca liberada. */
export function rotinaValeDepoisDe(rotina: Pick<AgendamentoOrgRecord, "modoAlteradoEm" | "religadaEm" | "ocorrenciasAte">): string | null {
  const marcos = [rotina.modoAlteradoEm, rotina.religadaEm, rotina.ocorrenciasAte].filter((x): x is string => x !== null);
  return marcos.length === 0 ? null : marcos.sort((a, b) => Date.parse(b) - Date.parse(a))[0]!;
}

/** O destino é escolhido pela área do agente? Só aí mudar a área muda quem recebe. */
export function destinoDependeDaArea(payload: Record<string, unknown> | null | undefined): boolean {
  return !ehCobrancaDePlanos(payload) && lerDestinoRotina(payload)?.tipo === "grupo_da_area";
}

const depois = (a: string, b: string) => Date.parse(a) > Date.parse(b);

/**
 * Decisão única da reserva, sob a trava da Organização. `null` = pode reservar. `emCurso` conta esta
 * rotina e, na cobrança, qualquer outra cobrança da Organização: duas juntas cobrariam a mesma pessoa.
 */
export function motivoParaNaoReservar(
  rotina: AgendamentoOrgRecord,
  execucoes: { emCurso: boolean; ultimoEnvioEncerradoEm: string | null },
  input: ReservarExecucaoInput,
  estado: EstadoDestinoRotina,
  sessaoDaOrganizacao: boolean,
): MotivoReservaRecusada | null {
  if (execucoes.emCurso) return "em_execucao";
  if (input.origem === "manual") {
    const atendido =
      input.pedidoEm && execucoes.ultimoEnvioEncerradoEm && Date.parse(execucoes.ultimoEnvioEncerradoEm) >= input.pedidoEm.getTime();
    if (atendido) return "ja_executada";
    if (problemaDoDestino(rotina.payload, estado, sessaoDaOrganizacao)) return "destino_invalido";
    // O clique vale para o que a pessoa tinha na tela.
    return input.versao !== undefined && input.versao !== versaoDaRotina(rotina, estado, input.area ?? null) ? "desatualizada" : null;
  }
  if (!rotina.ativo) return "pausada";
  if (input.modo === "real" ? rotina.modoEnvio !== "real" : rotina.modoEnvio === "bloqueada") return "bloqueada";
  const outraArea =
    destinoDependeDaArea(rotina.payload) && input.area !== undefined && rotina.areaLiberada !== null && input.area !== rotina.areaLiberada;
  if (outraArea || !liberacaoVigente(rotina, estado)) return "desatualizada";
  if (problemaDoDestino(rotina.payload, estado, sessaoDaOrganizacao)) return "destino_invalido";
  const base = rotinaValeDepoisDe(rotina);
  if (!input.previstaEm || !base || input.previstaEm.getTime() <= Date.parse(base)) return "ja_tratada";
  return null;
}

/** Relê tudo antes de cada envio: a reserva ainda vale e nada mudou desde que ela foi feita. */
export function envioAindaVale(
  execucao: ExecucaoRotinaRecord,
  rotina: AgendamentoOrgRecord | null,
  estado: EstadoDestinoRotina,
  agora: Date,
  sessaoDaOrganizacao: boolean,
): rotina is AgendamentoOrgRecord {
  if (!rotina || execucao.status !== "reservada" || execucao.modo !== "real" || Date.parse(execucao.expiraEm) <= agora.getTime()) return false;
  if (problemaDoDestino(rotina.payload, estado, sessaoDaOrganizacao)) return false;
  // O clique vale para o que a pessoa viu: mudar, pausar ou bloquear a rotina no meio para o envio.
  if (execucao.origem === "manual") return execucao.versao === versaoDaExecucao(rotina, estado);
  const mudouDepois = rotina.modoAlteradoEm !== null && depois(rotina.modoAlteradoEm, execucao.reservadaEm);
  return rotina.ativo && rotina.modoEnvio === "real" && !mudouDepois && liberacaoVigente(rotina, estado);
}

/** O clique manual substitui a próxima ocorrência só quando ela sairia sozinha. */
export function cliquePulaOcorrencia(execucao: ExecucaoRotinaRecord, rotina: AgendamentoOrgRecord): boolean {
  if (execucao.origem !== "manual" || !execucao.previstaEm || !rotina.ativo || rotina.modoEnvio !== "real") return false;
  const base = rotinaValeDepoisDe(rotina);
  return base === null || depois(execucao.previstaEm, base);
}

export function auditDaExecucao(
  rotina: Pick<AgendamentoOrgRecord, "agentId" | "sopId"> | null,
  execucao: ExecucaoRotinaRecord,
  eventType: "rotina.interrompida" | "rotina.pulada",
): AppendAuditLogInput {
  return {
    correlationId: execucao.correlationId,
    eventType,
    agentId: rotina?.agentId ?? null,
    sopId: rotina?.sopId ?? null,
    payload: {
      agendamentoId: execucao.agendamentoId,
      execucaoId: execucao.id,
      origem: execucao.origem,
      previstaEm: execucao.previstaEm,
      envios: execucao.envios,
    },
  };
}

export interface OcorrenciasPerdidas {
  primeira: Date;
  ultima: Date;
  quantidade: number;
  motivo: "atraso" | "substituida";
}

export function auditDaPerda(rotina: AgendamentoOrgRecord, p: OcorrenciasPerdidas): AppendAuditLogInput {
  return {
    correlationId: `rotina-perdida:${rotina.id}:${p.ultima.toISOString()}`,
    eventType: "rotina.perdida",
    agentId: rotina.agentId,
    sopId: rotina.sopId,
    payload: {
      agendamentoId: rotina.id,
      primeira: p.primeira.toISOString(),
      ultima: p.ultima.toISOString(),
      quantidade: p.quantidade,
      motivo: p.motivo,
    },
  };
}
