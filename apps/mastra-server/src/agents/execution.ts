/**
 * Execução padronizada de um agente da hierarquia com `RequestContext`, escopo de
 * memória correto e captura de tripwires (guardrails) — usada pelo runtime e pelo
 * Step 1 do workflow de auditoria em 3 camadas.
 */
import type { Agent } from "@mastra/core/agent";
import type { RequestContextData } from "@maxima/shared-types";
import { buildMastraRequestContext, type RunState } from "../context.js";
import { resolveMemoryScope } from "../memory/memory.js";
import { MAXIMA_HITL_APPROVALS_KEY } from "./factory.js";
import type { HitlApproval } from "@maxima/tool-registry";

export interface AgentRunResult {
  text: string;
  /** Preenchido quando um guardrail (processor) abortou a execução. */
  tripwire: { reason: string; processorId?: string; metadata?: unknown } | null;
  runState: RunState;
}

export interface RunAgentOptions {
  ctx: RequestContextData;
  runState: RunState;
  /** Usa a memória em 2 escopos (apenas agentes com memória configurada). */
  useMemory?: boolean;
  /** Identificador de sessão/thread (Playground) para isolar conversas sem perder continuidade multi-turno. */
  sessionThreadId?: string;
  maxSteps?: number;
  hitlApprovals?: HitlApproval[];
  /** Chaves extras do RequestContext fornecidas pelo servidor (ex.: flags do Playground). */
  extra?: Record<string, unknown>;
}

export async function runAgent(agent: Agent, prompt: string, options: RunAgentOptions): Promise<AgentRunResult> {
  const requestContext = buildMastraRequestContext(options.ctx, {
    runState: options.runState,
    extra: {
      ...(options.extra ?? {}),
      ...(options.hitlApprovals?.length ? { [MAXIMA_HITL_APPROVALS_KEY]: options.hitlApprovals } : {}),
    },
  });
  const scope = resolveMemoryScope(options.ctx, options.sessionThreadId);
  const result = await agent.generate(prompt, {
    requestContext,
    maxSteps: options.maxSteps ?? 8,
    ...(options.useMemory ? { memory: { thread: scope.thread, resource: scope.resource } } : {}),
  });
  const tripwire = (result as { tripwire?: { reason?: string; processorId?: string; metadata?: unknown } }).tripwire;
  return {
    text: result.text ?? "",
    tripwire: tripwire
      ? {
          reason: tripwire.reason ?? "Execução bloqueada por guardrail.",
          ...(tripwire.processorId ? { processorId: tripwire.processorId } : {}),
          ...(tripwire.metadata !== undefined ? { metadata: tripwire.metadata } : {}),
        }
      : null,
    runState: options.runState,
  };
}
