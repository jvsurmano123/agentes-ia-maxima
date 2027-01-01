/**
 * Agendador multi-Organização (ADR-0009) sobre `agendamentos_org`.
 *
 * - Cada tick percorre as Organizações conhecidas e lê SOMENTE os agendamentos
 *   daquela Organização (`listAgendamentos(orgId)`); cada disparo recebe um
 *   `RequestContext` `cron` próprio, sem Carteira e sem `targetOrganizationId` —
 *   portanto nenhum job consegue ler dados de outro tenant.
 * - Cada ocorrência é reservada no banco antes de sair (uma só execução, com a versão revisada) e
 *   conferida de novo antes de cada envio; uma falha não para as outras rotinas (ADR-0024 §3).
 * - Rastreador de follow-up: workflow Mastra com `.sleepUntil()` que dispara a
 *   mensagem de acompanhamento na data marcada (durável quando há storage Postgres).
 */
import { randomUUID } from "node:crypto";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { AgendamentoOrgRecord, GovernanceStore, GrupoWhatsappRecord } from "@maxima/governance-db";
import { mascararContato, mascararTexto, type ContagensExecucao, type NivelPermissao, type RequestContextData } from "@maxima/shared-types";
import { z } from "zod";
import { getAgentDefinition, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { textoDoErro } from "../env.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import type { CredencialOperador, Porteiro } from "../porteiro/porta.js";
import { temDadoSensivel } from "../porteiro/sensivel.js";
import { destinoDoEndereco } from "../whatsapp/grupos.js";
import type { RotinasModo } from "./modo-envio.js";
import { JANELA_ATRASO_MS, dentroDaFaixaDeEnvio, planejarRotina } from "./ocorrencias.js";

export * from "./cron.js";

/** Usuário técnico (não humano) que representa o agendador no audit log. */
export const SYSTEM_CRON_USER_ID = "00000000-0000-4000-8000-00000000c120";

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
  /** `simulacao` percorre o caminho inteiro com envio falso e ferramentas só de leitura. */
  modo: "real" | "simulacao";
  /** Quem clicou em "Executar agora". Sem ela, a execução manual não envia. */
  credencial?: CredencialOperador;
  /** Área do agente na hora da reserva: se mudar até o destino ser resolvido, nada sai. */
  area?: string;
  /** Grupos lidos na reserva: o destino sai destes dados. */
  grupos?: readonly GrupoWhatsappRecord[];
  /** Chamado logo antes de CADA envio real; `false` = a rotina mudou ou a reserva venceu. */
  autorizarEnvio?: () => Promise<boolean>;
  /** Tempo que resta para começar um envio (ms). Sem ele, conta a partir do início da rotina. */
  tempoRestanteMs?: () => number;
  /** Simulação: recebe cada mensagem que seria enviada (a prévia mostra; a simulação só conta). */
  aoSimular?: (mensagem: MensagemDaRotina) => void;
}

export interface MensagemDaRotina {
  sessionId: string;
  chatId: string;
  text: string;
  correlationId: string;
  mentions?: string[];
  /** Nome do grupo ou da pessoa, só para mostrar na prévia. */
  titulo?: string | null;
}

export interface CronJobOutput {
  text: string;
  /** Mensagens enviadas (ou que seriam enviadas, na simulação). */
  mensagens?: { total: number; caracteres: number };
  contagens?: ContagensExecucao;
  /** A execução terminou, mas com erro: nada saiu ou parou no meio. */
  erro?: string;
  /** Quem não recebe e por quê, quando a rotina segue para os outros. */
  avisos?: string[];
}

/** Mensagem que falhou ou ficou sem confirmação conta como falha da execução. */
export const terminouBem = ({ erro, contagens }: Pick<CronJobOutput, "erro" | "contagens">): boolean =>
  erro === undefined && (contagens?.falhas ?? 0) + (contagens?.incertas ?? 0) === 0;

export interface CronJobResult {
  organizationId: string;
  agendamentoId: string;
  agentId: string;
  ok: boolean;
  modo: "real" | "simulacao";
  resposta?: string;
  erro?: string;
}

export interface CronDispatcherOptions {
  store: GovernanceStore;
  /** Organizações conhecidas pelo runtime (o GovernanceStore não lista tenants). */
  listOrganizationIds: () => readonly string[] | Promise<readonly string[]>;
  execute: (job: CronJobContext) => Promise<CronJobOutput>;
  /** Modo efetivo da rotina (scheduler/modo-envio.ts). */
  modoEnvio: (agendamento: AgendamentoOrgRecord) => RotinasModo | Promise<RotinasModo>;
  /** Prazos da liberação e mensagens que esperam (scheduler/ciclo.ts): todo ciclo começa por eles. */
  antesDasRotinas?: (organizationIds: readonly string[], haTempo: () => boolean) => Promise<void>;
  /** Definição EFETIVA do agente no catálogo da Organização (ADR-0012). Padrão: catálogo canônico. */
  resolveDefinition?: (organizationId: string, agentId: string) => Promise<Pick<MaximaAgentDefinition, "minNivelPermissao"> | undefined>;
  /** Área atual do agente (`""` = sem área). Precisa ser a mesma da liberação. */
  areaDoAgente?: (organizationId: string, agentId: string) => Promise<string>;
  now?: () => Date;
  tickMs?: number;
  /** Tempo do ciclo depois do qual nenhuma rotina nova começa; o resto fica para o próximo. */
  limiteCicloMs?: number;
  /** Tempo do ciclo depois do qual nenhum envio novo começa, mesmo em rotina já iniciada. */
  limiteEnvioMs?: number;
  onError?: (error: unknown, onde: { organizationId?: string; agendamentoId?: string; correlationId?: string }) => void;
}

/** Erro em texto curto, sem segredo e sem telefone, próprio para auditoria e log. */
export function erroSeguro(error: unknown): string {
  return textoDoErro(error).slice(0, 500) || "Falha sem mensagem.";
}

export interface RotinaDevida {
  agendamento: AgendamentoOrgRecord;
  previstaEm: Date;
  modo: "real" | "simulacao";
  fuso: string;
}

/**
 * O que precisa sair agora, em todas as Organizações ativas. Só usa o banco (nem Mastra, nem catálogo): a
 * função agendada decide com isto se vale subir o runtime. De passagem, encerra execuções que caíram e
 * registra o que perdeu a janela. Uma Organização ou rotina com erro não atrapalha as outras.
 */
export async function levantarDevidas(
  { store, modoEnvio, onError }: Pick<CronDispatcherOptions, "store" | "modoEnvio" | "onError">,
  organizationIds: readonly string[],
  agora: () => Date,
): Promise<RotinaDevida[]> {
  const devidas: RotinaDevida[] = [];
  for (const orgId of organizationIds) {
    try {
      const org = await store.getOrganizacao(orgId);
      if (!org?.ativa) continue;
      const instante = agora();
      await store.interromperExecucoesVencidas(orgId, instante);
      const fuso = fusoDaOrganizacao(org.parametrosMetodologia);
      for (const agendamento of await store.listAgendamentos(orgId, { somenteAtivos: true })) {
        // Defesa em profundidade contra vazamento entre tenants.
        if (agendamento.organizationId !== orgId) continue;
        try {
          // Trava antes de tudo: rotina travada não executa nem ocupa o horário.
          const modo = await modoEnvio(agendamento);
          if (modo === "desligado") continue;
          const plano = planejarRotina(agendamento, instante, fuso);
          if (plano.perdidas) await store.registrarOcorrenciasPerdidas(orgId, agendamento.id, plano.perdidas);
          if (plano.enviar) devidas.push({ agendamento, previstaEm: plano.enviar, modo, fuso });
        } catch (error) {
          onError?.(error, { organizationId: orgId, agendamentoId: agendamento.id });
        }
      }
    } catch (error) {
      onError?.(error, { organizationId: orgId });
    }
  }
  return devidas;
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

  /**
   * Executa um ciclo: cada Organização e cada rotina falham sozinhas. A decisão de enviar é da reserva no
   * banco, então dois ciclos ao mesmo tempo, ou um ciclo e um clique, nunca repetem a mesma ocorrência.
   * `jaPassouMs`: tempo da função gasto antes daqui (subir o runtime), que também conta para os limites.
   */
  async tick(at: Date = this.now(), jaPassouMs = 0): Promise<CronJobResult[]> {
    if (this.running) return [];
    this.running = true;
    const inicio = this.now().getTime();
    /** O tempo anda durante o ciclo: a última rotina não pode usar a hora em que a primeira começou. */
    const agora = () => new Date(at.getTime() + Math.max(0, this.now().getTime() - inicio));
    const gasto = () => jaPassouMs + Math.max(0, this.now().getTime() - inicio);
    const { limiteCicloMs, limiteEnvioMs } = this.options;
    const tempoRestanteMs = limiteEnvioMs === undefined ? undefined : () => limiteEnvioMs - gasto();
    const results: CronJobResult[] = [];
    try {
      const organizacoes = await this.options.listOrganizationIds();
      await this.options.antesDasRotinas?.(organizacoes, () => limiteCicloMs === undefined || gasto() < limiteCicloMs);
      const devidas = await levantarDevidas(this.options, organizacoes, agora);
      // A que espera há mais tempo sai primeiro: se o ciclo acabar, o resto ainda está na janela.
      devidas.sort((a, b) => a.previstaEm.getTime() - b.previstaEm.getTime());
      for (const devida of devidas) {
        if (limiteCicloMs !== undefined && gasto() >= limiteCicloMs) break;
        try {
          const resultado = await this.fire(devida, agora, tempoRestanteMs);
          if (resultado) results.push(resultado);
        } catch (error) {
          const { organizationId, id } = devida.agendamento;
          this.options.onError?.(error, { organizationId, agendamentoId: id });
        }
      }
    } finally {
      this.running = false;
    }
    return results;
  }

  /** `null` = nada foi executado aqui (outra instância reservou, a rotina mudou ou o horário passou). */
  private async fire(
    { agendamento, previstaEm, modo, fuso }: RotinaDevida,
    agora: () => Date,
    tempoRestanteMs: (() => number) | undefined,
  ): Promise<CronJobResult | null> {
    const { store } = this.options;
    const { organizationId, id: agendamentoId } = agendamento;
    const inicio = agora();
    // O ciclo pode ter demorado: confere de novo a janela e a faixa do dia.
    if (inicio.getTime() - previstaEm.getTime() > JANELA_ATRASO_MS || !dentroDaFaixaDeEnvio(inicio, fuso)) return null;
    const ctx = await this.buildCronContext(agendamento, previstaEm);
    if (!ctx) return null;
    const { correlationId } = ctx;
    const reserva = await store.reservarExecucaoRotina(organizationId, agendamentoId, {
      origem: "automatica",
      modo,
      previstaEm,
      correlationId,
      agora: inicio,
      ...(this.options.areaDoAgente ? { area: await this.options.areaDoAgente(organizationId, agendamento.agentId) } : {}),
    });
    if (!reserva.ok) {
      // Outra instância ou um clique chegou antes, ou a rotina mudou: a tentativa fica explicada.
      await store.appendAuditLog(organizationId, {
        correlationId,
        agentId: agendamento.agentId,
        sopId: agendamento.sopId,
        eventType: "rotina.nao_executada",
        payload: { agendamentoId, origem: "automatica", previstaEm: previstaEm.toISOString(), motivo: reserva.motivo },
      });
      return null;
    }
    const { rotina, execucao } = reserva;
    const base = { organizationId, agendamentoId, agentId: rotina.agentId, modo };
    let saida: CronJobOutput | null = null;
    let erro: string | undefined;
    let envios = 0;
    try {
      // Refeito com a rotina da reserva: agente, POP e Nível são os revisados, não os da listagem.
      const atual = await this.buildCronContext(rotina, previstaEm);
      if (!atual) throw new Error("Organização do agendamento não encontrada.");
      saida = await this.options.execute({
        agendamento: rotina,
        requestContext: { ...atual, correlationId },
        firedAt: previstaEm,
        origem: "automatica",
        modo,
        grupos: reserva.grupos,
        ...(tempoRestanteMs ? { tempoRestanteMs } : {}),
        autorizarEnvio: async () => {
          const t = agora();
          const pode = dentroDaFaixaDeEnvio(t, fuso) && (await store.autorizarEnvioRotina(organizationId, execucao.id, t));
          if (pode) envios += 1;
          return pode;
        },
      });
      if (saida.erro !== undefined) erro = erroSeguro(saida.erro);
    } catch (error) {
      this.options.onError?.(error, { organizationId, agendamentoId, correlationId });
      erro = erroSeguro(error);
    }
    const ok = terminouBem({ ...saida, ...(erro !== undefined ? { erro } : {}) });
    const fim = agora();
    const emDia = await store.finalizarExecucaoRotina(
      organizationId,
      execucao.id,
      !ok ? "falhou" : modo === "simulacao" ? "simulada" : "concluida",
      fim,
    );
    await store.appendAuditLog(organizationId, {
      correlationId,
      agentId: rotina.agentId,
      sopId: rotina.sopId,
      eventType: modo === "simulacao" ? "rotina.simulada" : "cron.execucao",
      payload: {
        agendamentoId,
        ok,
        origem: "automatica",
        previstaEm: previstaEm.toISOString(),
        duracaoMs: fim.getTime() - inicio.getTime(),
        // Rotina que parou no meio: quantos envios já tinham sido autorizados.
        ...(saida?.mensagens ? { mensagens: saida.mensagens.total, caracteres: saida.mensagens.caracteres } : { envios }),
        ...saida?.contagens,
        ...(erro !== undefined ? { erro } : {}),
        ...(emDia ? {} : { reservaVencida: true }),
      },
    });
    return { ...base, ok, ...(saida ? { resposta: saida.text } : {}), ...(erro !== undefined ? { erro } : {}) };
  }

  start(): void {
    if (this.timer) return;
    const tickMs = this.options.tickMs ?? 60_000;
    this.timer = setInterval(() => {
      void this.tick().catch((error) => this.options.onError?.(error, {}));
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
  porteiro: Pick<Porteiro, "enviar">;
  /** Nível de Permissão que o conteúdo do agente exige de quem recebe. */
  nivelDoAgente: (organizationId: string, agentId: string) => Promise<number>;
  /** Modo efetivo na hora do disparo (ADR-0024 §2). Só `real` envia. */
  modoEnvio: (organizationId: string) => RotinasModo | Promise<RotinasModo>;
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
        payload: { chatId: mascararContato(inputData.chatId), followUpAt: inputData.followUpAt },
      });
      return { ...inputData, agendadoEm: now().toISOString() };
    },
  });
  const disparar = createStep({
    id: "step-2-disparar-follow-up",
    inputSchema: FollowUpScheduledSchema,
    outputSchema: FollowUpOutputSchema,
    execute: async ({ inputData }) => {
      const modo = await deps.modoEnvio(inputData.organizationId);
      const org = await deps.store.getOrganizacao(inputData.organizationId);
      const foraDaFaixa = !dentroDaFaixaDeEnvio(now(), fusoDaOrganizacao(org?.parametrosMetodologia));
      if (modo !== "real" || foraDaFaixa) {
        await deps.store.appendAuditLog(inputData.organizationId, {
          correlationId: inputData.correlationId,
          agentId: inputData.agentId,
          eventType: "follow_up.bloqueado",
          payload: { chatId: mascararContato(inputData.chatId), modo, ...(foraDaFaixa ? { foraDaFaixa } : {}) },
        });
        return { organizationId: inputData.organizationId, chatId: inputData.chatId, enviado: false, enviadoEm: now().toISOString() };
      }
      const { organizationId, agentId, correlationId, chatId, mensagem } = inputData;
      const encerrar = async (eventType: string, enviado: boolean, detalhe: Record<string, unknown> = {}) => {
        await deps.store.appendAuditLog(organizationId, { correlationId, agentId, eventType, payload: { chatId: mascararContato(chatId), ...detalhe } });
        return { organizationId, chatId, enviado, enviadoEm: now().toISOString() };
      };
      const dono = await destinoDoEndereco(deps.store, organizationId, inputData);
      if ("erro" in dono) return encerrar("follow_up.bloqueado", false, { modo, motivo: "destino_invalido" });
      const r = await deps.porteiro.enviar({
        organizationId,
        classe: "follow_up",
        destino: "grupo" in dono ? { tipo: "grupo", grupoId: dono.grupo.id } : { tipo: "pessoa", usuarioId: dono.pessoa.id },
        conteudo: { texto: mensagem },
        referencia: { agentId },
        sensivel: temDadoSensivel(mensagem),
        nivelMinimo: await deps.nivelDoAgente(organizationId, agentId),
        chaveIdempotencia: `follow_up:${correlationId}`,
        origem: `follow_up:${agentId}`,
        correlationId,
      });
      if (r.tipo === "enviado") return encerrar("follow_up.enviado", true);
      if (r.tipo === "adiado") return encerrar("follow_up.adiado", false, { ate: r.ate.toISOString(), motivo: r.motivo });
      return encerrar("follow_up.bloqueado", false, { modo, motivo: "motivo" in r ? r.motivo : r.tipo });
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
