/**
 * Agendador multi-Organização (ADR-0009) sobre `agendamentos_org`.
 *
 * - Cada tick percorre as Organizações conhecidas e lê SOMENTE os agendamentos
 *   daquela Organização (`listAgendamentos(orgId)`); cada disparo recebe um
 *   `RequestContext` `cron` próprio, sem Carteira e sem `targetOrganizationId` —
 *   portanto nenhum job consegue ler dados de outro tenant.
 * - Deduplicação por minuto com reivindicação atômica no store (uma só instância dispara) e
 *   isolamento de falhas por job.
 * - Rastreador de follow-up: workflow Mastra com `.sleepUntil()` que dispara a
 *   mensagem de acompanhamento na data marcada (durável quando há storage Postgres).
 */
import { randomUUID } from "node:crypto";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { AgendamentoOrgRecord, GovernanceStore } from "@maxima/governance-db";
import type { NivelPermissao, RequestContextData } from "@maxima/shared-types";
import { z } from "zod";
import { getAgentDefinition, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import type { RotinasModo } from "./modo-envio.js";

/** Usuário técnico (não humano) que representa o agendador no audit log. */
export const SYSTEM_CRON_USER_ID = "00000000-0000-4000-8000-00000000c120";

// ---------------------------------------------------------------------------
// Cron (5 campos: minuto hora dia-do-mês mês dia-da-semana) com timezone
// ---------------------------------------------------------------------------
const FIELD_RANGES: ReadonlyArray<[number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

export class CronParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronParseError";
  }
}

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseField(field: string, [min, max]: [number, number]): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new CronParseError(`Passo inválido em '${part}'.`);
    let lo: number;
    let hi: number;
    if (rangePart === "*" || rangePart === undefined) {
      lo = min;
      hi = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-").map(Number);
      lo = a!;
      hi = b!;
    } else {
      lo = Number(rangePart);
      hi = stepPart === undefined ? lo : max;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      throw new CronParseError(`Valor fora do intervalo em '${part}' (${min}-${max}).`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new CronParseError(`Expressão cron deve ter 5 campos: '${expr}'.`);
  const [mi, h, dom, mo, dow] = fields.map((f, i) => parseField(f, FIELD_RANGES[i]!));
  if (dow!.has(7)) dow!.add(0);
  return {
    minutes: mi!,
    hours: h!,
    daysOfMonth: dom!,
    months: mo!,
    daysOfWeek: dow!,
    domRestricted: fields[2] !== "*",
    dowRestricted: fields[4] !== "*",
  };
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? "Sun"] ?? 0,
  };
}

/** Semântica Vixie: se dia-do-mês e dia-da-semana forem restritos, basta um casar. */
export function cronMatches(expr: string | ParsedCron, date: Date, timeZone = "America/Sao_Paulo"): boolean {
  const cron = typeof expr === "string" ? parseCron(expr) : expr;
  const p = zonedParts(date, timeZone);
  if (!cron.minutes.has(p.minute) || !cron.hours.has(p.hour) || !cron.months.has(p.month)) return false;
  const domOk = cron.daysOfMonth.has(p.day);
  const dowOk = cron.daysOfWeek.has(p.weekday);
  if (cron.domRestricted && cron.dowRestricted) return domOk || dowOk;
  return domOk && dowOk;
}

function minuteKey(date: Date): string {
  return date.toISOString().slice(0, 16);
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------
export interface CronJobContext {
  agendamento: AgendamentoOrgRecord;
  requestContext: RequestContextData;
  firedAt: Date;
  /** `automatica` passa pela trava geral (ADR-0024 §2); `manual` é o "Executar agora". */
  origem: "automatica" | "manual";
}

export interface CronJobResult {
  organizationId: string;
  agendamentoId: string;
  agentId: string;
  ok: boolean;
  resposta?: string;
  erro?: string;
}

export interface CronDispatcherOptions {
  store: GovernanceStore;
  /** Organizações conhecidas pelo runtime (o GovernanceStore não lista tenants). */
  listOrganizationIds: () => readonly string[] | Promise<readonly string[]>;
  execute: (job: CronJobContext) => Promise<{ text: string }>;
  /** Modo efetivo da rotina (scheduler/modo-envio.ts). Só `real` dispara; `simulacao` espera a SAA-214. */
  modoEnvio: (agendamento: AgendamentoOrgRecord) => RotinasModo;
  /** Definição EFETIVA do agente no catálogo da Organização (ADR-0012). Padrão: catálogo canônico. */
  resolveDefinition?: (organizationId: string, agentId: string) => Promise<Pick<MaximaAgentDefinition, "minNivelPermissao"> | undefined>;
  now?: () => Date;
  tickMs?: number;
  onError?: (error: unknown, job?: CronJobContext) => void;
}

export class CronDispatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private readonly now: () => Date;

  constructor(private readonly options: CronDispatcherOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** Contexto `cron` isolado: Organização do agendamento, sem Carteira, sem alvo cross-tenant. */
  async buildCronContext(agendamento: AgendamentoOrgRecord, firedAt: Date): Promise<RequestContextData | null> {
    const org = await this.options.store.getOrganizacao(agendamento.organizationId);
    if (!org) return null;
    const def =
      (await this.options.resolveDefinition?.(org.id, agendamento.agentId).catch(() => undefined)) ??
      getAgentDefinition(agendamento.agentId);
    const nivelPayload = Number(agendamento.payload?.nivelPermissao);
    // O agendador nunca opera como Diretoria (Nível 4): Ações Irreversíveis seguem exigindo Tela Vermelha.
    const nivel = Math.min(3, Number.isInteger(nivelPayload) ? nivelPayload : (def?.minNivelPermissao ?? 0)) as NivelPermissao;
    return {
      correlationId: `cron:${agendamento.id}:${minuteKey(firedAt)}:${randomUUID().slice(0, 8)}`,
      organizationId: org.id,
      organizationSlug: org.slug,
      organizationTipo: org.tipo,
      targetOrganizationId: null,
      userId: SYSTEM_CRON_USER_ID,
      userName: "Agendador Máxima",
      channelType: "cron",
      groupId: null,
      unitId: null,
      papeis: [],
      maxNivelPermissao: nivel,
      unitScopes: [],
      costCenterScopes: [],
      carteira: [],
      activeAgentId: agendamento.agentId,
      ...(agendamento.sopId ? { activeSopId: agendamento.sopId } : {}),
    };
  }

  /** Executa um ciclo: dispara todos os agendamentos devidos em `at`, Organização por Organização. */
  async tick(at: Date = this.now()): Promise<CronJobResult[]> {
    if (this.running) return [];
    this.running = true;
    const results: CronJobResult[] = [];
    try {
      const orgIds = await this.options.listOrganizationIds();
      for (const orgId of orgIds) {
        let agendamentos: AgendamentoOrgRecord[];
        try {
          agendamentos = await this.options.store.listAgendamentos(orgId, { somenteAtivos: true });
        } catch (error) {
          this.options.onError?.(error);
          continue;
        }
        for (const ag of agendamentos) {
          // Defesa em profundidade contra vazamento entre tenants.
          if (ag.organizationId !== orgId) continue;
          let due = false;
          try {
            due = cronMatches(ag.cronExpr, at, ag.timezone);
          } catch (error) {
            this.options.onError?.(error);
            continue;
          }
          if (!due) continue;
          // Trava antes da reivindicação: rotina travada não executa nem ocupa o horário.
          if (this.options.modoEnvio(ag) !== "real") continue;
          if (ag.ultimaExecucaoEm && minuteKey(new Date(ag.ultimaExecucaoEm)) === minuteKey(at)) continue;
          const resultado = await this.fire(ag, at);
          if (resultado) results.push(resultado);
        }
      }
    } finally {
      this.running = false;
    }
    return results;
  }

  /** `null` = outra instância já reivindicou este minuto; nada foi executado aqui. */
  private async fire(ag: AgendamentoOrgRecord, at: Date): Promise<CronJobResult | null> {
    const base = { organizationId: ag.organizationId, agendamentoId: ag.id, agentId: ag.agentId };
    const ctx = await this.buildCronContext(ag, at);
    if (!ctx) return { ...base, ok: false, erro: "Organização do agendamento não encontrada." };
    const job: CronJobContext = { agendamento: ag, requestContext: ctx, firedAt: at, origem: "automatica" };
    if (!(await this.options.store.reivindicarExecucaoAgendamento(ag.organizationId, ag.id, at))) return null;
    try {
      const out = await this.options.execute(job);
      await this.options.store.appendAuditLog(ag.organizationId, {
        correlationId: ctx.correlationId,
        agentId: ag.agentId,
        sopId: ag.sopId,
        eventType: "cron.execucao",
        payload: { agendamentoId: ag.id, ok: true },
      });
      return { ...base, ok: true, resposta: out.text };
    } catch (error) {
      this.options.onError?.(error, job);
      const erro = error instanceof Error ? error.message : String(error);
      await this.options.store.appendAuditLog(ag.organizationId, {
        correlationId: ctx.correlationId,
        agentId: ag.agentId,
        sopId: ag.sopId,
        eventType: "cron.execucao",
        payload: { agendamentoId: ag.id, ok: false, erro },
      });
      return { ...base, ok: false, erro };
    }
  }

  start(): void {
    if (this.timer) return;
    const tickMs = this.options.tickMs ?? 60_000;
    this.timer = setInterval(() => {
      void this.tick().catch((error) => this.options.onError?.(error));
    }, tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// ---------------------------------------------------------------------------
// Rastreador de follow-up (workflow com sleepUntil)
// ---------------------------------------------------------------------------
export const FOLLOW_UP_WORKFLOW_ID = "maxima-follow-up";

export const FollowUpInputSchema = z.object({
  correlationId: z.string().min(1),
  organizationId: z.string().uuid(),
  agentId: z.string().min(2),
  sessionId: z.string().min(1),
  chatId: z.string().min(3),
  mensagem: z.string().min(1),
  /** ISO-8601 da data/hora do follow-up. */
  followUpAt: z.string().datetime({ offset: true }),
});
export type FollowUpInput = z.infer<typeof FollowUpInputSchema>;

const FollowUpScheduledSchema = FollowUpInputSchema.extend({ agendadoEm: z.string() });

export const FollowUpOutputSchema = z.object({
  organizationId: z.string(),
  chatId: z.string(),
  enviado: z.boolean(),
  enviadoEm: z.string(),
});

export interface FollowUpDeps {
  store: GovernanceStore;
  send: (msg: { sessionId: string; chatId: string; text: string; correlationId: string }) => Promise<void>;
  /** Modo efetivo na hora do disparo (ADR-0024 §2). Só `real` envia. */
  modoEnvio: (organizationId: string) => RotinasModo;
  now?: () => Date;
}

export function createFollowUpWorkflow(deps: FollowUpDeps) {
  const now = deps.now ?? (() => new Date());
  const registrar = createStep({
    id: "step-1-registrar-follow-up",
    inputSchema: FollowUpInputSchema,
    outputSchema: FollowUpScheduledSchema,
    execute: async ({ inputData }) => {
      await deps.store.appendAuditLog(inputData.organizationId, {
        correlationId: inputData.correlationId,
        agentId: inputData.agentId,
        eventType: "follow_up.agendado",
        payload: { chatId: inputData.chatId, followUpAt: inputData.followUpAt },
      });
      return { ...inputData, agendadoEm: now().toISOString() };
    },
  });
  const disparar = createStep({
    id: "step-2-disparar-follow-up",
    inputSchema: FollowUpScheduledSchema,
    outputSchema: FollowUpOutputSchema,
    execute: async ({ inputData }) => {
      const modo = deps.modoEnvio(inputData.organizationId);
      if (modo !== "real") {
        await deps.store.appendAuditLog(inputData.organizationId, {
          correlationId: inputData.correlationId,
          agentId: inputData.agentId,
          eventType: "follow_up.bloqueado",
          payload: { chatId: inputData.chatId, modo },
        });
        return { organizationId: inputData.organizationId, chatId: inputData.chatId, enviado: false, enviadoEm: now().toISOString() };
      }
      await deps.send({
        sessionId: inputData.sessionId,
        chatId: inputData.chatId,
        text: inputData.mensagem,
        correlationId: inputData.correlationId,
      });
      await deps.store.appendAuditLog(inputData.organizationId, {
        correlationId: inputData.correlationId,
        agentId: inputData.agentId,
        eventType: "follow_up.enviado",
        payload: { chatId: inputData.chatId },
      });
      return { organizationId: inputData.organizationId, chatId: inputData.chatId, enviado: true, enviadoEm: now().toISOString() };
    },
  });
  return createWorkflow({
    id: FOLLOW_UP_WORKFLOW_ID,
    description: "Rastreador de follow-up: aguarda até a data marcada (sleepUntil) e envia o acompanhamento.",
    inputSchema: FollowUpInputSchema,
    outputSchema: FollowUpOutputSchema,
  })
    .then(registrar)
    .sleepUntil(async ({ inputData }) => new Date(inputData.followUpAt))
    .then(disparar)
    .commit();
}
