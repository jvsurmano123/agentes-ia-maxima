/**
 * Execução padronizada de um agente da hierarquia com `RequestContext`, escopo de
 * memória correto e captura de tripwires (guardrails) — usada pelo runtime e pelo
 * Step 1 do workflow de auditoria em 3 camadas.
 */
import type { Agent } from "@mastra/core/agent";
import type { InboundMediaAttachment } from "@maxima/channel-whatsapp";
import type { RequestContextData } from "@maxima/shared-types";
import { buildMastraRequestContext, type RunState } from "../context.js";
import { resolveMemoryScope } from "../memory/memory.js";
import { MAXIMA_HITL_APPROVALS_KEY, MAXIMA_SOMENTE_LEITURA_KEY } from "./factory.js";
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
  /** Anexos multimodais (imagens / PDFs recebidos pelo WhatsApp). */
  attachments?: readonly InboundMediaAttachment[];
  /** Cancela a execução (ex.: cliente do Playground desconectou). */
  abortSignal?: AbortSignal;
  /** Instrução extra de sistema só desta execução (ex.: regras do Grupo de Área). */
  system?: string;
  /**
   * Mensagens de contexto só desta execução (ex.: conversa recente do grupo): o modelo as lê,
   * mas elas não entram na memória nem passam pelos guardrails do pedido.
   */
  context?: readonly string[];
  /**
   * Simulação e prévia: ferramentas só de leitura e rastreio sem entrada nem saída (o texto não
   * fica gravado em lugar nenhum).
   */
  semRastroNemEscrita?: boolean;
}

type TripwireLike = { reason?: string; processorId?: string; metadata?: unknown } | undefined;

/** Nome da ferramenta de uma chamada do Mastra (chunk `{ payload: { toolName } }` ou `{ toolName }`). */
function nomeDaChamada(call: unknown): string {
  const c = call as { toolName?: unknown; payload?: { toolName?: unknown } } | null;
  const nome = c?.payload?.toolName ?? c?.toolName;
  return typeof nome === "string" ? nome : "";
}

type PassoLike = { text?: string | null; toolCalls?: ReadonlyArray<unknown> | null };

/**
 * Texto final do agente. O `text` do Mastra concatena todos os passos, então o rascunho que
 * o Orquestrador/Diretor escreve ANTES de delegar ("Vou perguntar à área…") vazava para a
 * resposta junto com a resposta de verdade. Descarta só o texto dos passos que terminam
 * delegando a outro agente (`agent-*`); o resto (inclusive texto antes de uma ferramenta de
 * dados) é preservado. Sem passos, ou se sobrar vazio, usa o `text` original.
 */
export function textoFinal(output: { text?: string | null; steps?: ReadonlyArray<PassoLike> | null }): string {
  const steps = output.steps ?? [];
  if (steps.length === 0) return output.text ?? "";
  const semDelegacao = steps.filter((p) => !(p.toolCalls ?? []).some((c) => nomeDaChamada(c).startsWith("agent-")));
  if (semDelegacao.length === steps.length) return output.text ?? "";
  const partes = semDelegacao
    .map((p) => (p.text ?? "").trim())
    .filter(Boolean);
  return partes.length > 0 ? partes.join("\n\n") : (output.text ?? "");
}

export async function runAgent(agent: Agent, prompt: string, options: RunAgentOptions): Promise<AgentRunResult> {
  const requestContext = buildMastraRequestContext(options.ctx, {
    runState: options.runState,
    extra: {
      ...(options.extra ?? {}),
      ...(options.semRastroNemEscrita ? { [MAXIMA_SOMENTE_LEITURA_KEY]: true } : {}),
      ...(options.hitlApprovals?.length ? { [MAXIMA_HITL_APPROVALS_KEY]: options.hitlApprovals } : {}),
    },
  });
  const scope = resolveMemoryScope(options.ctx, options.sessionThreadId);
  const execOptions = {
    requestContext,
    maxSteps: options.maxSteps ?? 8,
    ...(options.semRastroNemEscrita ? { tracingOptions: { hideInput: true, hideOutput: true } } : {}),
    ...(options.useMemory ? { memory: { thread: scope.thread, resource: scope.resource } } : {}),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    ...(options.system ? { system: options.system } : {}),
    ...(options.context && options.context.length > 0
      ? { context: options.context.map((content) => ({ role: "user" as const, content })) }
      : {}),
  };
  const hasAttachments = Boolean(options.attachments && options.attachments.length > 0);
  const inputMessage = hasAttachments
    ? [
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: prompt || "Analise o arquivo enviado pelo usuário." },
            ...options.attachments!.map((att) =>
              att.type === "image"
                ? { type: "image" as const, image: att.dataUrl, mimeType: att.mimeType }
                : {
                    type: "file" as const,
                    data: att.data,
                    mimeType: att.mimeType,
                    ...(att.filename ? { filename: att.filename } : {}),
                  },
            ),
          ],
        },
      ]
    : prompt;

  let text: string;
  let tripwire: TripwireLike;
  if (options.onTextDelta) {
    const onTextDelta = options.onTextDelta;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stream = await agent.stream(inputMessage as any, execOptions);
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
    text = textoFinal(full as { text?: string; steps?: PassoLike[] });
    tripwire = (full as { tripwire?: TripwireLike }).tripwire ?? (stream as { tripwire?: TripwireLike }).tripwire;
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await agent.generate(inputMessage as any, execOptions);
    text = textoFinal(result as { text?: string; steps?: PassoLike[] });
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
