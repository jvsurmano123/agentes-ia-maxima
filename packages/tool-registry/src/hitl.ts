import { createHash } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import type { AcaoIrreversivelTipo } from "@maxima/shared-types";
import type {
  AnyTool,
  HitlApproval,
  HitlGuardOptions,
  HitlRequiredResult,
} from "./types.js";

/** JSON canônico (chaves ordenadas) para hash estável de payloads. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function hashPayload(payload: unknown): string {
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

export interface HitlGuardSpec {
  toolId: string;
  toolKey: string;
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  minNivelAprovador?: number;
  descricaoAcao?: string;
}

export function buildHitlRequired(
  spec: HitlGuardSpec,
  organizationId: string,
  payload: unknown,
): HitlRequiredResult {
  const acao = spec.descricaoAcao ?? spec.acaoIrreversivel ?? "operação de escrita";
  return {
    status: "HITL_REQUIRED",
    acaoIrreversivel: spec.acaoIrreversivel,
    organizationId,
    toolId: spec.toolId,
    toolKey: spec.toolKey,
    payload,
    payloadHash: hashPayload(payload),
    minNivelAprovador: spec.minNivelAprovador ?? 4,
    executado: false,
    mensagemUsuario:
      `A ação "${acao}" NÃO foi executada. Ela exige Aprovação Humana explícita e auditável ` +
      `de uma pessoa com Nível de Permissão autorizado antes de qualquer efeito externo.`,
  };
}

/**
 * Procura uma aprovação válida (mesma Organização, mesma tool, não expirada, hash
 * compatível, não consumida e aceita pelo verificador opcional). Consome o token.
 */
export async function consumeMatchingApproval(
  options: HitlGuardOptions,
  toolId: string,
  payload: unknown,
): Promise<HitlApproval | null> {
  const approvals = options.approvals ?? [];
  if (approvals.length === 0) return null;
  const now = (options.now ?? (() => new Date()))();
  const payloadHash = hashPayload(payload);
  const consumed = options.consumedTokens;

  for (const approval of approvals) {
    if (approval.organizationId !== options.organizationId) continue;
    if (approval.toolId !== toolId) continue;
    if (!approval.token) continue;
    if (consumed?.has(approval.token)) continue;
    if (approval.expiresAt && new Date(approval.expiresAt).getTime() <= now.getTime()) continue;
    if (approval.payloadHash && approval.payloadHash !== payloadHash) continue;
    if (options.verifier && !(await options.verifier(approval))) continue;
    consumed?.add(approval.token);
    return approval;
  }
  return null;
}

/**
 * Envolve uma tool de escrita: sem aprovação válida devolve `HITL_REQUIRED` e NÃO
 * chama a tool original. Com aprovação válida, executa uma única vez.
 */
export function withHitlGuard(
  tool: AnyTool,
  spec: HitlGuardSpec,
  options: HitlGuardOptions,
): AnyTool {
  const original = tool;
  return createTool({
    id: spec.toolId,
    description:
      `[ESCRITA COM APROVAÇÃO HUMANA${spec.acaoIrreversivel ? ` — Ação Irreversível: ${spec.acaoIrreversivel}` : ""}] ` +
      `Sem aprovação, retorna status HITL_REQUIRED e nada é executado. ${original.description}`,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inputSchema: original.inputSchema as any,
    ...(original.mcp ? { mcp: original.mcp } : {}),
    execute: async (input: unknown, context: unknown) => {
      const approval = await consumeMatchingApproval(options, spec.toolId, input);
      if (!approval) {
        return buildHitlRequired(spec, options.organizationId, input);
      }
      if (!original.execute) {
        throw new Error(`Tool ${original.id} não possui execute.`);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return original.execute(input as any, context as any);
    },
  }) as AnyTool;
}
