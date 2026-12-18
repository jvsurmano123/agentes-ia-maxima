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
  /**
   * Playground ao vivo: quando presente, executa com `agent.stream()` e repassa SOMENTE os
   * deltas de texto do agente de topo (saídas de subagentes chegam como `tool-output` e
   * são ignoradas). O texto final continua sendo o de `getFullOutput()`.
   */
  onTextDelta?: (delta: string) => void;
  /** Cancela a execução (ex.: cliente do Playground desconectou). */
  abortSignal?: AbortSignal;
}

type TripwireLike = { reason?: string; processorId?: string; metadata?: unknown } | undefined;

export async function runAgent(agent: Agent, prompt: string, options: RunAgentOptions): Promise<AgentRunResult> {
  const requestContext = buildMastraRequestContext(options.ctx, {
    runState: options.runState,
    extra: {
      ...(options.extra ?? {}),
      ...(options.hitlApprovals?.length ? { [MAXIMA_HITL_APPROVALS_KEY]: options.hitlApprovals } : {}),
    },
  });
  const scope = resolveMemoryScope(options.ctx, options.sessionThreadId);
  const execOptions = {
    requestContext,
    maxSteps: options.maxSteps ?? 8,
    ...(options.useMemory ? { memory: { thread: scope.thread, resource: scope.resource } } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  };
  let text: string;
  let tripwire: TripwireLike;
  if (options.onTextDelta) {
    const onTextDelta = options.onTextDelta;
    const stream = await agent.stream(prompt, execOptions);
    const reader = stream.fullStream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        // Somente o texto do agente de topo; chunks de subagentes vêm embrulhados em `tool-output`.
        if (value.type === "text-delta") {
          const delta = (value.payload as { text?: unknown }).text;
          if (typeof delta === "string" && delta.length > 0) {
            try {
              onTextDelta(delta);
            } catch {
              // ouvinte do transporte falhou — a execução segue.
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    const full = await stream.getFullOutput();
    text = full.text ?? "";
    tripwire = (full as { tripwire?: TripwireLike }).tripwire ?? (stream as { tripwire?: TripwireLike }).tripwire;
  } else {
    const result = await agent.generate(prompt, execOptions);
    text = result.text ?? "";
    tripwire = (result as { tripwire?: TripwireLike }).tripwire;
  }
  return {
    text,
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
