/**
 * Workflow crítico de Auditoria em 3 Camadas + trava HITL (ADR-0007), em Mastra nativo:
 *
 * 1. `step-1-executor` — executa o agente alvo (orquestrador → Diretor → Especialista,
 *    ou um Diretor/Especialista direto) com o `RequestContext` da requisição.
 * 2. `step-2-deterministic-validator` — validação em TypeScript puro.
 * 3. `step-3-cross-model-auditor` — `auditor-cross-model` em OUTRA família de modelo,
 *    recebendo SOMENTE regras do POP + saídas brutas + rascunho (zero histórico).
 * 4. `step-4-hitl-gate` — divergência, violação determinística ou Ação Irreversível ⇒ abre um
 *    Pedido de Liberação por ação travada e termina o turno em `aguardando`.
 *
 * O run não fica suspenso: a decisão chega depois, em outra instância, e quem executa o que foi
 * liberado é `liberacao/execucao.ts`. Este workflow nunca dispara uma escrita guardada.
 */
import type { Agent } from "@mastra/core/agent";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import type { AberturaPedido, GovernanceStore } from "@maxima/governance-db";
import {
  AcaoIrreversivelTipoSchema,
  RequestContextDataSchema,
  type PlaygroundStreamStage,
  type RequestContextData,
  type SkillPopDocument,
} from "@maxima/shared-types";
import { z } from "zod";
import { runAgent } from "../agents/execution.js";
import { AUDITOR_OUTPUT_CONTRACT } from "../agents/factory.js";
import {
  attachRunEmitter,
  createRunState,
  effectiveOrganizationId,
  getWorkflowEmitter,
  MAXIMA_PLAYGROUND_KEY,
  safeEmit,
  type RoutingDecision,
  type ToolExecutionRecord,
} from "../context.js";
import { getAgentDefinition, requireAgentDefinition, type MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { abrirPedidosDoTurno, porQueNaoAbriu } from "../liberacao/abrir.js";
import type { MaximaMemory } from "../memory/memory.js";
import type { ModelDescription, ModelResolver } from "../models/model-resolver.js";
import { roleForAgent } from "../models/model-resolver.js";
import { enforceAntiHallucination } from "../processors/guardrails.js";
import { validateDeterministically } from "./deterministic-validator.js";

export const THREE_LAYER_AUDIT_WORKFLOW_ID = "maxima-three-layer-audit";
export const HITL_GATE_STEP_ID = "step-4-hitl-gate";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
const ToolRecordSchema = z.object({
  agentId: z.string(),
  toolId: z.string(),
  input: z.unknown(),
  output: z.unknown(),
  organizationId: z.string(),
  at: z.string(),
  error: z.string().optional(),
});

const ModelDescriptionSchema = z.object({ modelId: z.string(), family: z.string() });

export const CriticalWorkflowInputSchema = z.object({
  correlationId: z.string().min(1),
  /** Agente que executa a demanda (padrão: `orquestrador`, que delega na hierarquia). */
  executorAgentId: z.string().min(2),
  /** Especialista alvo (POP auditado). */
  specialistId: z.string().nullable(),
  directorId: z.string().nullable(),
  prompt: z.string().min(1),
  requestedAction: AcaoIrreversivelTipoSchema.nullable().default(null),
  contexto: RequestContextDataSchema,
  useMemory: z.boolean().default(false),
  /** Conversa do Playground: `<operador>:<id recebido>`. */
  sessionThreadId: z.string().min(1).max(400).optional(),
  /** Playground (teste direto): permite executar um agente em `sandbox`. */
  allowSandbox: z.boolean().default(false),
  /** Grupo de Área (ADR-0015): regras do grupo, como mensagem de sistema desta execução. */
  sistemaGrupo: z.string().max(4_000).optional(),
  /** Grupo de Área: conversa recente, só como contexto (fora da memória e do pedido). */
  contextoGrupo: z.array(z.string().max(20_000)).max(2).optional(),
  /** Teste do Playground: o pedido fica identificado e não chama nenhum responsável. */
  teste: z.object({ operadorId: z.string().nullable() }).optional(),
});
export type CriticalWorkflowInput = z.input<typeof CriticalWorkflowInputSchema>;

/** Raio-X do executor (Playground do Agent Studio): POPs carregados, resoluções e eventos de guardrail. */
const ExecutorXRaySchema = z.object({
  loadedSkills: z.array(
    z.object({
      name: z.string(),
      agentId: z.string(),
      version: z.string(),
      source: z.enum(["canonical_git", "organization_override", "architect_sandbox"]),
    }),
  ),
  toolResolutions: z.array(
    z.object({ agentId: z.string(), organizationId: z.string(), toolIds: z.array(z.string()), missing: z.array(z.string()) }),
  ),
  guardrailEvents: z.array(z.object({ guard: z.string(), agentId: z.string(), motivo: z.string() })),
  /** Chamadas de modelo da execução (Central de IA): quem respondeu e quem falhou. */
  modelCalls: z
    .array(
      z.object({
        agentId: z.string(),
        funcao: z.enum(["roteador", "executor", "auditor", "transcricao", "fala"]),
        origem: z.enum(["agente", "principal", "reserva", "ambiente"]),
        routerId: z.string(),
        conexaoNome: z.string().nullable(),
        ok: z.boolean(),
        erro: z.string().nullable(),
        em: z.string(),
      }),
    )
    .optional(),
});
export type ExecutorXRay = z.infer<typeof ExecutorXRaySchema>;

const ExecutorOutputSchema = CriticalWorkflowInputSchema.extend({
  executorText: z.string(),
  executorModel: ModelDescriptionSchema,
  trail: z.array(z.string()),
  toolLog: z.array(ToolRecordSchema),
  bloqueio: z.string().nullable(),
  xray: ExecutorXRaySchema.optional(),
});

const ViolationSchema = z.object({ code: z.string(), motivoTela: z.string(), detalhe: z.string() });
const HitlRequestSchema = z.object({
  agentId: z.string(),
  toolId: z.string(),
  toolKey: z.string().nullable(),
  acaoIrreversivel: AcaoIrreversivelTipoSchema.nullable(),
  payload: z.unknown(),
  payloadHash: z.string().nullable(),
  destino: z.string().optional(),
  organizationId: z.string(),
});
const ValidationSchema = z.object({
  ok: z.boolean(),
  violations: z.array(ViolationSchema),
  irreversibleAction: AcaoIrreversivelTipoSchema.nullable(),
  hitlRequests: z.array(HitlRequestSchema),
});

const ValidatorOutputSchema = ExecutorOutputSchema.extend({ validacao: ValidationSchema });

const AuditSchema = z.object({
  executada: z.boolean(),
  veredito: z.enum(["APROVADO", "DIVERGENTE", "NAO_APLICAVEL"]),
  divergencias: z.array(z.string()),
  parecer: z.string(),
  auditorModel: ModelDescriptionSchema,
  familiasDistintas: z.boolean(),
  historicoExecutorCompartilhado: z.literal(false),
});

const AuditorOutputSchema = ValidatorOutputSchema.extend({ auditoria: AuditSchema });

const DecisaoSchema = z.enum(["aprovado_automatico", "aguardando", "bloqueado_guardrail"]);

const GateOutputSchema = AuditorOutputSchema.extend({
  decisao: DecisaoSchema,
  pedidoIds: z.array(z.string()),
});

export const CriticalWorkflowOutputSchema = z.object({
  /** `aguardando`: a resposta ficou retida e há Pedido de Liberação aberto em `pedidoIds`. */
  status: DecisaoSchema,
  resposta: z.string(),
  executorText: z.string(),
  /** Primeiro pedido aberto (Admin e registros antigos leem um só). */
  telaVermelhaId: z.string().nullable(),
  pedidoIds: z.array(z.string()),
  trail: z.array(z.string()),
  validacao: ValidationSchema,
  auditoria: AuditSchema,
});
export type CriticalWorkflowOutput = z.infer<typeof CriticalWorkflowOutputSchema>;

/** Resposta de reserva: a de verdade, com o código do pedido, sai de `AvisosDeLiberacao.abertura`. */
export const RESPOSTA_RETIDA = "Isso precisa de liberação antes de seguir. Nada foi feito ainda.";

// ---------------------------------------------------------------------------
// Dependências
// ---------------------------------------------------------------------------
export interface ThreeLayerAuditDeps {
  store: GovernanceStore;
  modelResolver: ModelResolver;
  canonicalSkills: readonly SkillPopDocument[];
  /** Agente a executar — org-aware: recebe o contexto para usar o grafo EFETIVO da Organização. */
  getAgent: (agentId: string, contexto?: RequestContextData) => Agent | Promise<Agent>;
  /** Definição efetiva (agentes customizados/overrides da Organização). Padrão: catálogo canônico. */
  resolveDefinition?: (
    agentId: string,
    contexto: RequestContextData,
  ) => MaximaAgentDefinition | undefined | Promise<MaximaAgentDefinition | undefined>;
  /** Descrição do modelo efetivo (modelo explícito do agente). Padrão: `modelResolver.describe`. */
  describeAgentModel?: (agentId: string, contexto: RequestContextData) => ModelDescription | Promise<ModelDescription>;
  /** Verifica rapidamente se existe credencial configurada para o auditor (evita retries longos sem chave do 2º provedor). */
  hasAuditorCredentials?: (contexto: RequestContextData, auditorModelId: string) => Promise<boolean>;
  memory?: MaximaMemory | null;
  /** Cada pedido aberto, em memória: `codigo` só existe aqui e não pode ir para o snapshot do run. */
  aoAbrir?: (correlationId: string, organizationId: string, abertura: AberturaPedido) => void;
}

async function describeModel(deps: ThreeLayerAuditDeps, agentId: string, contexto: RequestContextData): Promise<ModelDescription> {
  if (deps.describeAgentModel) return deps.describeAgentModel(agentId, contexto);
  const def = requireAgentDefinition(agentId);
  return deps.modelResolver.describe({ role: roleForAgent(def), agent: def });
}

async function resolveDef(
  deps: ThreeLayerAuditDeps,
  agentId: string | null,
  contexto: RequestContextData,
): Promise<MaximaAgentDefinition | undefined> {
  if (!agentId) return undefined;
  if (deps.resolveDefinition) return (await deps.resolveDefinition(agentId, contexto)) ?? undefined;
  return getAgentDefinition(agentId);
}

/** Extrai o primeiro objeto JSON do texto do auditor (fail-safe: DIVERGENTE). */
export function parseAuditorVerdict(text: string): { veredito: "APROVADO" | "DIVERGENTE"; divergencias: string[]; parecer: string } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const veredito = String(raw.veredito ?? "").toUpperCase() === "APROVADO" ? "APROVADO" : "DIVERGENTE";
      const divergencias = Array.isArray(raw.divergencias) ? raw.divergencias.map(String) : [];
      return { veredito, divergencias, parecer: String(raw.parecer ?? "") };
    } catch {
      // cai no fail-safe
    }
  }
  return { veredito: "DIVERGENTE", divergencias: ["Parecer do auditor ilegível."], parecer: text.slice(0, 500) };
}

/** Prompt do auditor: SOMENTE POP + saídas brutas + rascunho (nenhuma mensagem do usuário/histórico). */
export function buildAuditorPrompt(args: {
  skills: readonly SkillPopDocument[];
  toolLog: readonly ToolExecutionRecord[];
  executorText: string;
  specialistId: string | null;
}): string {
  const pops = args.skills
    .map((s) => `### POP ${s.frontmatter.name} (v${s.frontmatter.version})\n${s.instructions}`)
    .join("\n\n");
  const brutos = args.toolLog.map((r) => ({ tool: r.toolId, input: r.input, output: r.output, erro: r.error ?? null }));
  return [
    `# Auditoria Cross-Model — agente ${args.specialistId ?? "desconhecido"}`,
    "## Regras do POP",
    pops || "(nenhum POP canônico associado — aplique a metodologia Tool-First)",
    "## Saídas brutas das ferramentas",
    "```json",
    JSON.stringify(brutos, null, 2),
    "```",
    "## Rascunho do executor",
    args.executorText || "(vazio)",
    "## Tarefa",
    AUDITOR_OUTPUT_CONTRACT,
  ].join("\n");
}

/**
 * Playground ao vivo: etapa do workflow para o ouvinte registrado pelo runtime
 * (`registerWorkflowEmitter`). Sem ouvinte (WhatsApp, resume), é no-op.
 */
function emitStage(correlationId: string, stage: PlaygroundStreamStage, state: "running" | "done"): void {
  safeEmit(getWorkflowEmitter(correlationId), { type: "stage", stage, state });
}

// ---------------------------------------------------------------------------
// Workflow
// ---------------------------------------------------------------------------
export function createThreeLayerAuditWorkflow(deps: ThreeLayerAuditDeps) {
  const step1 = createStep({
    id: "step-1-executor",
    description: "Executa o agente alvo (Diretor/Especialista) com RequestContext.",
    inputSchema: CriticalWorkflowInputSchema,
    outputSchema: ExecutorOutputSchema,
    execute: async ({ inputData }) => {
      const routing: RoutingDecision = {
        directorId: inputData.directorId,
        specialistId: inputData.specialistId,
        architect: false,
        score: 0,
        motivo: "Workflow crítico de 3 camadas.",
      };
      emitStage(inputData.correlationId, "executor", "running");
      const runState = createRunState(inputData.correlationId, routing);
      // Delegações/POPs/ferramentas do executor ao vivo — o TEXTO nunca (só após auditoria).
      const live = getWorkflowEmitter(inputData.correlationId);
      if (live) attachRunEmitter(runState, live);
      const specialistDef = await resolveDef(deps, inputData.specialistId, inputData.contexto);
      runState.routedSpecialist = specialistDef ? { front: specialistDef.front, parentDirectorId: specialistDef.parentDirectorId } : null;
      const agent = await deps.getAgent(inputData.executorAgentId, inputData.contexto);
      const ctx: RequestContextData = { ...inputData.contexto, activeAgentId: inputData.specialistId ?? inputData.executorAgentId };
      const result = await runAgent(agent, inputData.prompt, {
        ctx,
        runState,
        useMemory: inputData.useMemory && inputData.executorAgentId !== "auditor-cross-model",
        ...(inputData.sessionThreadId ? { sessionThreadId: inputData.sessionThreadId } : {}),
        ...(inputData.allowSandbox ? { extra: { [MAXIMA_PLAYGROUND_KEY]: { allowSandbox: true } } } : {}),
        ...(inputData.sistemaGrupo ? { system: inputData.sistemaGrupo } : {}),
        ...(inputData.contextoGrupo?.length ? { context: inputData.contextoGrupo } : {}),
      });
      const safe = enforceAntiHallucination(result.text, runState.toolLog);
      if (live) {
        if (result.tripwire) {
          safeEmit(live, { type: "guardrail", guard: result.tripwire.processorId ?? "tripwire", agentId: inputData.executorAgentId, motivo: result.tripwire.reason });
        }
        if (safe.rewritten) {
          safeEmit(live, { type: "guardrail", guard: "antiHallucinationOutputGuard", agentId: inputData.executorAgentId, motivo: safe.result.motivo ?? "reescrita" });
        }
      }
      emitStage(inputData.correlationId, "executor", "done");
      return {
        ...inputData,
        executorText: result.tripwire ? result.tripwire.reason : safe.text,
        executorModel: await describeModel(deps, inputData.specialistId ?? inputData.executorAgentId, inputData.contexto),
        trail: runState.trail,
        toolLog: JSON.parse(JSON.stringify(runState.toolLog)) as ToolExecutionRecord[],
        bloqueio: result.tripwire ? result.tripwire.reason : null,
        xray: {
          loadedSkills: [...runState.loadedSkills],
          toolResolutions: [...runState.toolResolutions],
          modelCalls: [...(runState.modelCalls ?? [])],
          guardrailEvents: [
            ...runState.guardrailEvents,
            ...(result.tripwire ? [{ guard: result.tripwire.processorId ?? "tripwire", agentId: inputData.executorAgentId, motivo: result.tripwire.reason }] : []),
            ...(safe.rewritten ? [{ guard: "antiHallucinationOutputGuard", agentId: inputData.executorAgentId, motivo: safe.result.motivo ?? "reescrita" }] : []),
          ],
        },
      };
    },
  });

  const step2 = createStep({
    id: "step-2-deterministic-validator",
    description: "Validação determinística em TypeScript puro (campos, margem, balança, Tool-First, HITL).",
    inputSchema: ExecutorOutputSchema,
    outputSchema: ValidatorOutputSchema,
    execute: async ({ inputData }) => {
      const specialist = (await resolveDef(deps, inputData.specialistId, inputData.contexto)) ?? null;
      const validacao = inputData.bloqueio
        ? { ok: true, violations: [], irreversibleAction: null, hitlRequests: [] }
        : validateDeterministically({
            executorText: inputData.executorText,
            toolLog: inputData.toolLog,
            specialist,
            requestedAction: inputData.requestedAction,
          });
      return { ...inputData, validacao };
    },
  });

  const step3 = createStep({
    id: "step-3-cross-model-auditor",
    description: "Auditor independente em outra família de modelo, sem histórico do executor.",
    inputSchema: ValidatorOutputSchema,
    outputSchema: AuditorOutputSchema,
    execute: async ({ inputData }) => {
      emitStage(inputData.correlationId, "auditor", "running");
      try {
        return await auditar(inputData);
      } finally {
        emitStage(inputData.correlationId, "auditor", "done");
      }
    },
  });

  async function auditar(inputData: z.infer<typeof ValidatorOutputSchema>): Promise<z.infer<typeof AuditorOutputSchema>> {
    const auditorModel = await describeModel(deps, "auditor-cross-model", inputData.contexto);
    const familiasDistintas = auditorModel.family !== inputData.executorModel.family;
    const specialist = await resolveDef(deps, inputData.specialistId, inputData.contexto);
    if (inputData.bloqueio) {
      return {
        ...inputData,
        auditoria: {
          executada: false,
          veredito: "NAO_APLICAVEL" as const,
          divergencias: [],
          parecer: "Execução bloqueada por guardrail antes de qualquer ferramenta.",
          auditorModel,
          familiasDistintas,
          historicoExecutorCompartilhado: false as const,
        },
      };
    }
    const skills = deps.canonicalSkills.filter((s) => specialist?.skillIds.includes(s.frontmatter.name));
    const prompt = buildAuditorPrompt({
      skills,
      toolLog: inputData.toolLog,
      executorText: inputData.executorText,
      specialistId: inputData.specialistId,
    });
    // Contexto novo e isolado: nenhum histórico, nenhuma memória, nenhuma trilha do executor.
    const auditRun = createRunState(`${inputData.correlationId}:auditoria`);
    const handleAuditorUnavailable = (semCredencial: boolean, msg: string) => {
      const realToolCalls = inputData.toolLog.filter((t) => t.toolId !== "verificar_ferramenta_disponivel");
      const conceitualSemDados =
        semCredencial &&
        realToolCalls.length === 0 &&
        inputData.requestedAction === null &&
        inputData.validacao.ok &&
        inputData.validacao.irreversibleAction === null;
      if (conceitualSemDados) {
        return {
          ...inputData,
          auditoria: {
            executada: false,
            veredito: "NAO_APLICAVEL" as const,
            divergencias: [],
            parecer:
              "Auditoria Cross-Model pendente: a função Auditor está sem modelo utilizável (Central de IA → Uso da IA); resposta conceitual sem cálculos ou ações irreversíveis.",
            auditorModel,
            familiasDistintas,
            historicoExecutorCompartilhado: false as const,
          },
        };
      }
      return {
        ...inputData,
        auditoria: {
          executada: false,
          veredito: "DIVERGENTE" as const,
          divergencias: [
            semCredencial
              ? "Auditor Cross-Model indisponível: escolha um modelo de outra família para a função Auditor na Central de IA."
              : `Falha ao acionar o Auditor Cross-Model: ${msg.slice(0, 200)}`,
          ],
          parecer: "Falha segura (ADR-0007): demanda crítica retida para revisão humana porque o auditor independente não pôde validar a saída.",
          auditorModel,
          familiasDistintas,
          historicoExecutorCompartilhado: false as const,
        },
      };
    };
    if (deps.hasAuditorCredentials && !(await deps.hasAuditorCredentials(inputData.contexto, auditorModel.modelId))) {
      return handleAuditorUnavailable(true, "Chave de API do auditor não configurada.");
    }
    let resultText: string;
    try {
      const result = await runAgent(await deps.getAgent("auditor-cross-model", inputData.contexto), prompt, {
        ctx: { ...inputData.contexto, activeAgentId: "auditor-cross-model" },
        runState: auditRun,
        useMemory: false,
        maxSteps: 1,
      });
      resultText = result.text;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const semCredencial = /api.?key|missing.*key|credentials|unauthorized|401|not configured|GOOGLE_GENERATIVE_AI_API_KEY|OPENAI_API_KEY/i.test(msg);
      return handleAuditorUnavailable(semCredencial, msg);
    }
    const parsed = parseAuditorVerdict(resultText);
    const divergencias = [...parsed.divergencias];
    if (!familiasDistintas) divergencias.push("Auditor e executor na MESMA família de modelo: independência violada.");
    return {
      ...inputData,
      auditoria: {
        executada: true,
        veredito: familiasDistintas ? parsed.veredito : ("DIVERGENTE" as const),
        divergencias,
        parecer: parsed.parecer,
        auditorModel,
        familiasDistintas,
        historicoExecutorCompartilhado: false as const,
      },
    };
  }

  const step4 = createStep({
    id: HITL_GATE_STEP_ID,
    description: "Abre um Pedido de Liberação por ação travada em divergência, violação ou Ação Irreversível.",
    inputSchema: AuditorOutputSchema,
    outputSchema: GateOutputSchema,
    execute: async ({ inputData, runId }) => {
      if (inputData.bloqueio) return { ...inputData, decisao: "bloqueado_guardrail" as const, pedidoIds: [] };
      emitStage(inputData.correlationId, "aprovacao_humana", "running");
      const { auditoria, contexto, validacao } = inputData;
      const naoAbriu = porQueNaoAbriu(inputData.toolLog);
      if (naoAbriu && validacao.hitlRequests.length === 0) {
        // Um pedido sem a ação por trás pareceria liberável e não faria nada.
        emitStage(inputData.correlationId, "aprovacao_humana", "done");
        return { ...inputData, executorText: naoAbriu, decisao: "bloqueado_guardrail" as const, pedidoIds: [] };
      }
      const divergente = auditoria.veredito === "DIVERGENTE";
      if (!divergente && validacao.ok && validacao.irreversibleAction === null && validacao.hitlRequests.length === 0) {
        emitStage(inputData.correlationId, "aprovacao_humana", "done");
        return { ...inputData, decisao: "aprovado_automatico" as const, pedidoIds: [] };
      }
      const specialist = await resolveDef(deps, inputData.specialistId, contexto);
      const aberturas = await abrirPedidosDoTurno(deps.store, {
        contexto,
        runId,
        agentId: inputData.specialistId ?? inputData.executorAgentId,
        sopId: specialist?.skillIds[0] ?? null,
        duplaAprovacao: specialist?.requiresDualApproval === true,
        validacao,
        auditoria: { divergente, divergencias: auditoria.divergencias, parecer: auditoria.parecer },
        executorText: inputData.executorText,
        toolLog: inputData.toolLog,
        ...(inputData.teste ? { teste: inputData.teste } : {}),
      });
      for (const a of aberturas) deps.aoAbrir?.(inputData.correlationId, effectiveOrganizationId(contexto), a);
      // A etapa fica `running` para o Playground: ainda falta a pessoa decidir.
      return { ...inputData, decisao: "aguardando" as const, pedidoIds: aberturas.map((a) => a.pedido.id) };
    },
  });

  const step5 = createStep({
    id: "step-5-resposta",
    description: "Consolida a resposta: a do agente, ou a retida enquanto o pedido espera decisão.",
    inputSchema: GateOutputSchema,
    outputSchema: CriticalWorkflowOutputSchema,
    execute: async ({ inputData }) => {
      const aguardando = inputData.decisao === "aguardando";
      if (!aguardando) emitStage(inputData.correlationId, "finalizacao", "running");
      const saida = {
        status: inputData.decisao,
        resposta: aguardando ? RESPOSTA_RETIDA : inputData.executorText,
        executorText: inputData.executorText,
        telaVermelhaId: inputData.pedidoIds[0] ?? null,
        pedidoIds: inputData.pedidoIds,
        trail: inputData.trail,
        validacao: inputData.validacao,
        auditoria: inputData.auditoria,
      };
      if (!aguardando) emitStage(inputData.correlationId, "finalizacao", "done");
      return saida;
    },
  });

  return createWorkflow({
    id: THREE_LAYER_AUDIT_WORKFLOW_ID,
    description: "Auditoria em 3 camadas (Executor → Validador Determinístico → Auditor Cross-Model) com trava HITL.",
    inputSchema: CriticalWorkflowInputSchema,
    outputSchema: CriticalWorkflowOutputSchema,
  })
    .then(step1)
    .then(step2)
    .then(step3)
    .then(step4)
    .then(step5)
    .commit();
}

export type ThreeLayerAuditWorkflow = ReturnType<typeof createThreeLayerAuditWorkflow>;
