import { createHash } from "node:crypto";
import { createTool } from "@mastra/core/tools";
import type { AcaoIrreversivelTipo, ConcessaoFerramenta } from "@maxima/shared-types";
import { z } from "zod";
import {
  sanitizeToolId,
  type AnyTool,
  type HitlApproval,
  type HitlGuardOptions,
  type HitlRequiredResult,
  type ToolErrorResult,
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
  /** Lê na fonte, antes de pedir a liberação, quem recebe. Um erro volta no lugar do pedido. */
  lerDestino?: (input: unknown) => Promise<string | ToolErrorResult>;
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
 * Procura uma aprovação válida (mesma Organização, tool e conteúdo, não expirada, não consumida) e a
 * consome. O token é marcado antes de qualquer espera: duas chamadas juntas não passam com o mesmo, e
 * aprovação recusada na conferência não volta a valer.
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
    if (!approval.token || approval.payloadHash !== payloadHash) continue;
    if (consumed?.has(approval.token)) continue;
    if (approval.expiresAt && new Date(approval.expiresAt).getTime() <= now.getTime()) continue;
    consumed?.add(approval.token);
    if (options.verifier && !(await options.verifier(approval))) continue;
    if (approval.confirmarReserva && !(await approval.confirmarReserva())) continue;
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
  const guarda: HitlGuardOptions = { ...options, consumedTokens: options.consumedTokens ?? new Set() };
  return createTool({
    id: spec.toolId,
    description:
      `[ESCRITA COM APROVAÇÃO HUMANA${spec.acaoIrreversivel ? ` — Ação Irreversível: ${spec.acaoIrreversivel}` : ""}] ` +
      `Sem aprovação, retorna status HITL_REQUIRED e nada é executado. ${original.description}`,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inputSchema: original.inputSchema as any,
    ...(original.mcp ? { mcp: original.mcp } : {}),
    execute: async (input: unknown, context: unknown) => {
      const approval = await consumeMatchingApproval(guarda, spec.toolId, input);
      if (!approval) {
        const pedido = buildHitlRequired(spec, options.organizationId, input);
        if (!spec.lerDestino) return pedido;
        const destino = await spec.lerDestino(input);
        return typeof destino === "string" ? { ...pedido, destino } : destino;
      }
      if (!original.execute) {
        throw new Error(`Tool ${original.id} não possui execute.`);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return original.execute(input as any, context as any);
    },
  }) as AnyTool;
}

// ---------------------------------------------------------------------------
// Como ler o conteúdo de uma escrita na hora de pedir liberação
// ---------------------------------------------------------------------------
/** Caminho com pontos no payload: `valor`, `titulo.valor`. */
const CaminhoSchema = z.string().regex(/^[^.\s]+(?:\.[^.\s]+)*$/);

/**
 * `config.liberacao` da concessão, por operação REST ou ferramenta MCP (nome cru ou id completo):
 * `{ "pagar_titulo": { "campoValor": "valor", "campoReferencia": "tituloId", "campoDestino": "favorecido" } }`.
 * Quem escreve é o administrador. Sem ela, o valor é ilegível e a ação pede 2 pessoas.
 */
export const LiberacaoDaConcessaoSchema = z.record(
  z.string().min(1),
  z.strictObject({
    /** Valor em reais (número). */
    campoValor: CaminhoSchema.optional(),
    /** Identidade do negócio: a mesma referência com outro conteúdo substitui o pedido aberto. */
    campoReferencia: CaminhoSchema.optional(),
    /** Nome de quem recebe, mostrado a quem decide. */
    campoDestino: CaminhoSchema.optional(),
  }),
);

export interface LeituraDaEscrita {
  /** Nome da concessão que oferece a ferramenta. */
  fonte: string | null;
  campoValor: string | null;
  campoReferencia: string | null;
  campoDestino: string | null;
  /** Quem recebe vem lido pela ferramenta (`HitlRequiredResult.destino`), não do conteúdo. */
  destinoDaFerramenta?: true;
  /** Textos livres escritos pelo modelo: não distinguem um pedido de outro. */
  textosDoModelo?: readonly string[];
}

/** Concessões que discordam sobre a mesma ferramenta não valem: na dúvida, nenhum campo. */
export function leituraDaEscrita(grants: readonly ConcessaoFerramenta[], toolKey: string | null, toolId: string): LeituraDaEscrita {
  const achadas = grants.filter((g) => g.ativa && g.modo === "escrita_hitl" && g.toolKey === toolKey).map((g) => lerConcessao(g, toolId));
  const [primeira] = achadas;
  const mesma = achadas.every((l) => JSON.stringify(l) === JSON.stringify(primeira));
  return primeira && mesma ? primeira : { fonte: null, campoValor: null, campoReferencia: null, campoDestino: null };
}

function lerConcessao(grant: ConcessaoFerramenta, toolId: string): LeituraDaEscrita {
  const base = { fonte: grant.nome, campoReferencia: null, campoDestino: null };
  // O formato do pagamento é definido aqui no código, não na concessão.
  if (grant.tipo === "open_finance_pluggy") {
    return { ...base, campoValor: "valor", campoReferencia: "recipientId", destinoDaFerramenta: true, textosDoModelo: ["descricao", "justificativa"] };
  }
  const lida = LiberacaoDaConcessaoSchema.safeParse(grant.config.liberacao ?? {});
  const regra = Object.entries(lida.success ? lida.data : {}).find(
    ([nome]) => sanitizeToolId(nome) === toolId || sanitizeToolId(`${grant.toolKey}_${nome}`) === toolId,
  )?.[1];
  return {
    ...base,
    campoValor: regra?.campoValor ?? null,
    campoReferencia: regra?.campoReferencia ?? null,
    campoDestino: regra?.campoDestino ?? null,
  };
}
