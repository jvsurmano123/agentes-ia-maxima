/**
 * Formulário de Rotina (agendamento) do Admin — lógica pura, testável sem navegador.
 *
 * Dois tipos de Rotina:
 * - `agente`: o agente roda no horário, com POP opcional e payload livre (JSON);
 * - `cobranca`: Cobrança Ativa dos Planos de Ação — determinística, sem LLM, payload fixo
 *   `{ rotina: "cobranca_plano_acao" }` (ADR-0011).
 */
import {
  ehRotinaCobranca,
  ROTINA_COBRANCA_PLANO_ACAO,
  type AgendamentoResponse,
  type CreateAgendamentoRequest,
} from "@maxima/shared-types";
import { FUSO_PADRAO, PRESETS_ROTINA, PRESET_PERSONALIZADO, normalizarCron, presetDaExpressao } from "./cron";

export type TipoRotina = "agente" | "cobranca";

/** Agente que assina a Cobrança Ativa por padrão (vai no audit log de cada envio), por frente. */
export const AGENTE_COBRANCA_PADRAO = { cliente: "fazenda-pdca-resultado", interna: "max-pdca-carteira" } as const;

export interface FormRotina {
  tipo: TipoRotina;
  agentId: string;
  sopId: string;
  preset: string;
  cronExpr: string;
  timezone: string;
  payload: string;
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
  ativo: true,
};

/** Formulário de edição a partir da Rotina gravada (o tipo vem do payload). */
export function formDeAgendamento(agendamento: AgendamentoResponse): FormRotina {
  const preset = presetDaExpressao(agendamento.cronExpr);
  const cobranca = ehRotinaCobranca(agendamento.payload);
  return {
    tipo: cobranca ? "cobranca" : "agente",
    agentId: agendamento.agentId,
    sopId: agendamento.sopId ?? "",
    preset: preset?.id ?? PRESET_PERSONALIZADO,
    cronExpr: normalizarCron(agendamento.cronExpr),
    timezone: agendamento.timezone,
    payload: !cobranca && Object.keys(agendamento.payload).length > 0 ? JSON.stringify(agendamento.payload, null, 2) : "",
    ativo: agendamento.ativo,
  };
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
 * são preservadas. Na edição, payload vazio vai como `{}` para limpar o anterior.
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
    payload = lido.valor;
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
