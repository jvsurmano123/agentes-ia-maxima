/**
 * Modelo de linguagem roteirizado (AI SDK `LanguageModelV2`) para testes e evals
 * determinísticos — roda o loop real do Mastra (tools, subagentes, processors) sem
 * nenhuma chave de API ou chamada de rede.
 */
import type { MastraModelConfig } from "@mastra/core/llm";

export interface ScriptedToolCall {
  toolName: string;
  input: unknown;
}

export type ScriptedReply = { text: string } | { toolCalls: ScriptedToolCall[] };

export interface ScriptedToolResult {
  toolName: string;
  output: unknown;
}

export interface ScriptedCall {
  modelId: string;
  /** Instruções de sistema concatenadas. */
  system: string;
  /** Última mensagem do usuário. */
  lastUserText: string;
  /** Todas as mensagens de usuário (texto). */
  userTexts: string[];
  /** Ferramentas disponíveis neste passo. */
  toolNames: string[];
  /** Resultados de ferramentas obtidos após a última mensagem do usuário (ordem cronológica). */
  toolResults: ScriptedToolResult[];
  /** Quantidade de chamadas ao modelo nesta execução (0 = primeira). */
  step: number;
}

export type ScriptedResponder = (call: ScriptedCall) => ScriptedReply | Promise<ScriptedReply>;

interface PromptPart {
  type: string;
  text?: string;
  toolName?: string;
  output?: { type: string; value: unknown };
}
interface PromptMessage {
  role: string;
  content: string | PromptPart[];
}

function parseOutput(output: PromptPart["output"]): unknown {
  if (!output) return undefined;
  if (output.type === "text" || output.type === "error-text") {
    const v = output.value;
    if (typeof v === "string") {
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }
    return v;
  }
  return output.value;
}

function toCall(modelId: string, options: { prompt?: PromptMessage[]; tools?: Array<{ name: string }> }): ScriptedCall {
  const prompt = options.prompt ?? [];
  const system: string[] = [];
  const userTexts: string[] = [];
  const toolResults: ScriptedToolResult[] = [];
  let step = 0;
  for (const msg of prompt) {
    if (msg.role === "system") {
      system.push(typeof msg.content === "string" ? msg.content : msg.content.map((p) => p.text ?? "").join("\n"));
      continue;
    }
    const parts = typeof msg.content === "string" ? [{ type: "text", text: msg.content }] : msg.content;
    if (msg.role === "user") {
      userTexts.push(parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n"));
      // Histórico de memória: só contam passos/resultados posteriores à última mensagem do usuário.
      toolResults.length = 0;
      step = 0;
    }
    if (msg.role === "assistant") step++;
    if (msg.role === "tool") {
      for (const p of parts) {
        if (p.type === "tool-result") toolResults.push({ toolName: p.toolName ?? "", output: parseOutput(p.output) });
      }
    }
  }
  return {
    modelId,
    system: system.join("\n"),
    lastUserText: userTexts[userTexts.length - 1] ?? "",
    userTexts,
    toolNames: (options.tools ?? []).map((t) => t.name),
    toolResults,
    step,
  };
}

const USAGE = { inputTokens: 10, outputTokens: 10, totalTokens: 20 };

export interface ScriptedModelOptions {
  modelId: string;
  provider?: string;
  respond: ScriptedResponder;
}

export interface ScriptedModelHandle {
  model: MastraModelConfig;
  calls: ScriptedCall[];
}

/** Cria um `LanguageModelV2` roteirizado (doGenerate + doStream). */
export function createScriptedModel(options: ScriptedModelOptions): ScriptedModelHandle {
  const calls: ScriptedCall[] = [];
  let seq = 0;
  const provider = options.provider ?? options.modelId.split("/")[0] ?? "scripted";
  const modelName = options.modelId.split("/").slice(1).join("/") || options.modelId;

  const next = async (raw: unknown) => {
    const call = toCall(options.modelId, raw as { prompt?: PromptMessage[]; tools?: Array<{ name: string }> });
    calls.push(call);
    const reply = await options.respond(call);
    return { reply, id: `${modelName}-${++seq}` };
  };

  const model = {
    specificationVersion: "v2" as const,
    provider,
    modelId: modelName,
    supportedUrls: {},
    async doGenerate(raw: unknown) {
      const { reply, id } = await next(raw);
      const content =
        "toolCalls" in reply
          ? reply.toolCalls.map((tc, i) => ({
              type: "tool-call" as const,
              toolCallId: `${id}-${i}`,
              toolName: tc.toolName,
              input: JSON.stringify(tc.input ?? {}),
            }))
          : [{ type: "text" as const, text: reply.text }];
      return {
        content,
        finishReason: "toolCalls" in reply ? "tool-calls" : "stop",
        usage: USAGE,
        warnings: [],
        request: {},
        response: { id, modelId: modelName, timestamp: new Date(0) },
      };
    },
    async doStream(raw: unknown) {
      const { reply, id } = await next(raw);
      const parts: unknown[] = [
        { type: "stream-start", warnings: [] },
        { type: "response-metadata", id, modelId: modelName, timestamp: new Date(0) },
      ];
      if ("toolCalls" in reply) {
        reply.toolCalls.forEach((tc, i) =>
          parts.push({ type: "tool-call", toolCallId: `${id}-${i}`, toolName: tc.toolName, input: JSON.stringify(tc.input ?? {}) }),
        );
        parts.push({ type: "finish", finishReason: "tool-calls", usage: USAGE });
      } else {
        parts.push({ type: "text-start", id }, { type: "text-delta", id, delta: reply.text }, { type: "text-end", id });
        parts.push({ type: "finish", finishReason: "stop", usage: USAGE });
      }
      const stream = new ReadableStream({
        start(controller) {
          for (const p of parts) controller.enqueue(p);
          controller.close();
        },
      });
      return { stream, request: {}, response: {} };
    },
  };
  return { model: model as unknown as MastraModelConfig, calls };
}
