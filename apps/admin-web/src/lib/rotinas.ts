/**
 * Formulário de Rotina (agendamento) do Admin — lógica pura, testável sem navegador.
 *
 * Dois tipos de Rotina:
 * - `agente`: o agente roda no horário, com POP opcional, destino da mensagem (ADR-0015) e
 *   payload livre (JSON);
 * - `cobranca`: Cobrança Ativa dos Planos de Ação — determinística, sem LLM, payload fixo
 *   `{ rotina: "cobranca_plano_acao" }` (ADR-0011).
 *
 * O destino vive em `payload.destino` e é escolhido num seletor, nunca no JSON: grupo da área
 * (padrão), um grupo escolhido ou o privado de uma pessoa. O formato antigo
 * `{ sessionId, chatId }` (sem `destino`) continua valendo até o operador trocar.
 */
import {
  DESTINO_ROTINA_LABELS,
  DestinoRotinaSchema,
  ehRotinaCobranca,
  ROTINA_COBRANCA_PLANO_ACAO,
  type AgendamentoResponse,
  type CreateAgendamentoRequest,
  type DestinoRotina,
} from "@maxima/shared-types";
import { FUSO_PADRAO, PRESETS_ROTINA, PRESET_PERSONALIZADO, normalizarCron, presetDaExpressao } from "./cron";

export type TipoRotina = "agente" | "cobranca";

/** Destino no formulário: os três do contrato (ids ainda vazios enquanto não escolhidos) ou o antigo. */
export type DestinoForm =
  | { tipo: "grupo_da_area" }
  | { tipo: "grupo"; grupoId: string }
  | { tipo: "privado"; usuarioId: string }
  | { tipo: "legado"; sessionId: string; chatId: string };

export const DESTINO_PADRAO: DestinoForm = { tipo: "grupo_da_area" };

/** Chaves do payload que o seletor de destino controla (não podem ir no JSON livre). */
const CHAVES_DESTINO = ["destino", "sessionId", "chatId"] as const;

/** Agente que assina a Cobrança Ativa por padrão (vai no audit log de cada envio), por frente. */
export const AGENTE_COBRANCA_PADRAO = { cliente: "fazenda-pdca-resultado", interna: "max-pdca-carteira" } as const;

export interface FormRotina {
  tipo: TipoRotina;
  agentId: string;
  sopId: string;
  preset: string;
  cronExpr: string;
  timezone: string;
  /** JSON livre, sem as chaves do destino. */
  payload: string;
  destino: DestinoForm;
  ativo: boolean;
}

export const FORM_INICIAL: FormRotina = {
  tipo: "agente",
  agentId: "",
  sopId: "",
  preset: PRESETS_ROTINA[0]!.id,
  cronExpr: PRESETS_ROTINA[0]!.cron,
  timezone: FUSO_PADRAO,
  payload: "",
  destino: DESTINO_PADRAO,
  ativo: true,
};

function textoNaoVazio(valor: unknown): valor is string {
  return typeof valor === "string" && valor.trim().length > 0;
}

/**
 * Separa o destino do resto do payload: `destino` válido do contrato, o formato antigo
 * `{ sessionId, chatId }` sem `destino`, ou o padrão (grupo da área). Um `destino` inválido
 * cai no padrão — o servidor recusaria a execução com ele. `sessionId`/`chatId` soltos (sem o
 * par) não têm efeito numa Rotina de agente e saem do payload.
 */
export function destinoDoPayload(payload: Record<string, unknown> | null | undefined): {
  destino: DestinoForm;
  resto: Record<string, unknown>;
} {
  const resto: Record<string, unknown> = { ...(payload ?? {}) };
  const bruto = resto.destino;
  const sessionId = resto.sessionId;
  const chatId = resto.chatId;
  for (const chave of CHAVES_DESTINO) delete resto[chave];
  if (bruto === undefined && textoNaoVazio(sessionId) && textoNaoVazio(chatId)) {
    return { destino: { tipo: "legado", sessionId, chatId }, resto };
  }
  if (bruto === undefined) return { destino: DESTINO_PADRAO, resto };
  const lido = DestinoRotinaSchema.safeParse(bruto);
  return { destino: lido.success ? lido.data : DESTINO_PADRAO, resto };
}

/** Formulário de edição a partir da Rotina gravada (o tipo vem do payload). */
export function formDeAgendamento(agendamento: AgendamentoResponse): FormRotina {
  const preset = presetDaExpressao(agendamento.cronExpr);
  const cobranca = ehRotinaCobranca(agendamento.payload);
  const { destino, resto } = cobranca ? { destino: DESTINO_PADRAO, resto: {} } : destinoDoPayload(agendamento.payload);
  return {
    tipo: cobranca ? "cobranca" : "agente",
    agentId: agendamento.agentId,
    sopId: agendamento.sopId ?? "",
    preset: preset?.id ?? PRESET_PERSONALIZADO,
    cronExpr: normalizarCron(agendamento.cronExpr),
    timezone: agendamento.timezone,
    payload: Object.keys(resto).length > 0 ? JSON.stringify(resto, null, 2) : "",
    destino,
    ativo: agendamento.ativo,
  };
}

/** Destino pronto para o payload (`null` quando falta escolher o grupo ou a pessoa). */
export function destinoParaPayload(destino: DestinoForm): DestinoRotina | null {
  if (destino.tipo === "grupo") return destino.grupoId ? { tipo: "grupo", grupoId: destino.grupoId } : null;
  if (destino.tipo === "privado") return destino.usuarioId ? { tipo: "privado", usuarioId: destino.usuarioId } : null;
  return { tipo: "grupo_da_area" };
}

/** Texto curto do destino para a lista de Rotinas (`null` na Cobrança, que fala com cada responsável). */
export function resumoDestino(
  payload: Record<string, unknown> | null | undefined,
  contexto: { grupos?: ReadonlyArray<{ id: string; nome: string }>; pessoas?: ReadonlyArray<{ id: string; nome: string }> } = {},
): string | null {
  if (ehRotinaCobranca(payload ?? {})) return null;
  const bruto = payload?.destino;
  if (bruto !== undefined && !DestinoRotinaSchema.safeParse(bruto).success) return "Destino inválido";
  const { destino } = destinoDoPayload(payload);
  if (destino.tipo === "legado") return `Destino antigo: sessão ${destino.sessionId}, conversa ${destino.chatId}`;
  if (destino.tipo === "grupo") {
    const grupo = contexto.grupos?.find((item) => item.id === destino.grupoId);
    return grupo ? `Grupo ${grupo.nome}` : "Grupo escolhido";
  }
  if (destino.tipo === "privado") {
    const pessoa = contexto.pessoas?.find((item) => item.id === destino.usuarioId);
    return pessoa ? `Privado de ${pessoa.nome}` : DESTINO_ROTINA_LABELS.privado;
  }
  return "Grupo da área";
}

export function lerPayload(texto: string): { ok: true; valor?: Record<string, unknown> } | { ok: false; erro: string } {
  const limpo = texto.trim();
  if (!limpo) return { ok: true };
  try {
    const valor: unknown = JSON.parse(limpo);
    if (typeof valor !== "object" || valor === null || Array.isArray(valor)) {
      return { ok: false, erro: "O payload deve ser um objeto JSON, ex.: { \"foco\": \"estoque\" }." };
    }
    return { ok: true, valor: valor as Record<string, unknown> };
  } catch {
    return { ok: false, erro: "JSON inválido no payload." };
  }
}

/**
 * Troca o tipo da Rotina. Na Cobrança, pré-seleciona o agente da metodologia da frente
 * (se a Organização o tiver) e tira o POP — a Cobrança não roda POP.
 */
export function aplicarTipoRotina(
  form: FormRotina,
  tipo: TipoRotina,
  contexto: { orgTipo: string; agentesDisponiveis: readonly string[] },
): FormRotina {
  if (tipo === "agente") return { ...form, tipo };
  const padrao = AGENTE_COBRANCA_PADRAO[contexto.orgTipo === "cliente" ? "cliente" : "interna"];
  const agentId = form.agentId || (contexto.agentesDisponiveis.includes(padrao) ? padrao : "");
  return { ...form, tipo, agentId, sopId: "" };
}

export type CorpoRotina = Pick<CreateAgendamentoRequest, "agentId" | "sopId" | "cronExpr" | "timezone" | "ativo" | "payload">;

/**
 * Corpo enviado à API. Na Cobrança o payload leva `rotina: "cobranca_plano_acao"`; ao editar
 * uma Cobrança, as demais chaves gravadas pela API (ex.: `sessionId` da sessão do WhatsApp)
 * são preservadas. Na Rotina de agente, o payload leva o destino escolhido (ou o formato
 * antigo, enquanto o operador não troca) junto com o JSON livre.
 */
export function montarCorpoRotina(
  form: FormRotina,
  original: AgendamentoResponse | null,
): { ok: true; corpo: CorpoRotina } | { ok: false; erro: string } {
  const cobranca = form.tipo === "cobranca";
  let payload: Record<string, unknown> | undefined;
  if (cobranca) {
    const anterior = original && ehRotinaCobranca(original.payload) ? original.payload : {};
    payload = { ...anterior, rotina: ROTINA_COBRANCA_PLANO_ACAO };
  } else {
    const lido = lerPayload(form.payload);
    if (!lido.ok) return lido;
    const livre = lido.valor ?? {};
    const chave = CHAVES_DESTINO.find((item) => item in livre);
    if (chave) return { ok: false, erro: `Escolha o destino no campo “Destino”, não no JSON (tire a chave “${chave}”).` };
    if (form.destino.tipo === "legado") {
      payload = { ...livre, sessionId: form.destino.sessionId, chatId: form.destino.chatId };
    } else {
      const destino = destinoParaPayload(form.destino);
      if (!destino) {
        return {
          ok: false,
          erro: form.destino.tipo === "grupo" ? "Escolha o grupo que recebe a mensagem." : "Escolha a pessoa que recebe a mensagem.",
        };
      }
      payload = { ...livre, destino };
    }
  }
  return {
    ok: true,
    corpo: {
      agentId: form.agentId,
      sopId: cobranca ? null : form.sopId || null,
      cronExpr: normalizarCron(form.cronExpr),
      timezone: form.timezone.trim(),
      ativo: form.ativo,
      ...(payload ? { payload } : original ? { payload: {} } : {}),
    },
  };
}
