/**
 * Camada 2 — Validador Determinístico (TypeScript puro, sem LLM).
 *
 * Confere campos obrigatórios, regras rígidas da metodologia (margem mínima, desvio
 * de balança), Tool-First (números sem evidência / FERRAMENTA_NAO_CONCEDIDA) e detecta
 * Ações Irreversíveis que exigem trava HITL.
 */
import { AcaoIrreversivelTipoSchema, type AcaoIrreversivelTipo } from "@maxima/shared-types";
import type { TelaVermelhaMotivo } from "@maxima/governance-db";
import type { ToolExecutionRecord } from "../context.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { normalizeText } from "../hierarchy/router.js";
import { checkAntiHallucination } from "../processors/guardrails.js";

export interface DeterministicViolation {
  code:
    | "RESPOSTA_VAZIA"
    | "ANTI_ALUCINACAO"
    | "NUMEROS_SEM_EVIDENCIA"
    | "MARGEM_MINIMA"
    | "DESVIO_BALANCA"
    | "FERRAMENTA_COM_ERRO";
  motivoTela: TelaVermelhaMotivo;
  detalhe: string;
}

/** Escrita que a trava segurou: o payload é o que a ferramenta recebeu, já com o escopo do servidor. */
export interface HitlRequest {
  agentId: string;
  toolId: string;
  toolKey: string | null;
  acaoIrreversivel: AcaoIrreversivelTipo | null;
  payload: unknown;
  payloadHash: string | null;
  /** Quem recebe, quando a própria ferramenta leu na fonte. */
  destino?: string;
  organizationId: string;
}

export interface DeterministicValidationInput {
  executorText: string;
  toolLog: readonly ToolExecutionRecord[];
  specialist: Pick<MaximaAgentDefinition, "id" | "irreversibleActions"> | null;
  /** Ação Irreversível pedida explicitamente na demanda (detecção determinística). */
  requestedAction: AcaoIrreversivelTipo | null;
}

export interface DeterministicValidationResult {
  ok: boolean;
  violations: DeterministicViolation[];
  irreversibleAction: AcaoIrreversivelTipo | null;
  hitlRequests: HitlRequest[];
}

const FIGURES = /(r\$\s*\d|\d[\d.,]*\s*(kg|%|@|arrobas?|toneladas?|litros?|reais|cabecas?))/;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Só vale o sinal que a própria ferramenta devolveu: conteúdo lido não abre pedido em nome de outra. */
export function escritasTravadas(toolLog: readonly ToolExecutionRecord[]): HitlRequest[] {
  return toolLog.flatMap((rec) => {
    const out = rec.error ? null : asRecord(rec.output);
    if (out?.status !== "HITL_REQUIRED" || out.toolId !== rec.toolId || out.organizationId !== rec.organizationId) return [];
    const acao = AcaoIrreversivelTipoSchema.safeParse(out.acaoIrreversivel);
    return [
      {
        agentId: rec.agentId,
        toolId: rec.toolId,
        toolKey: typeof out.toolKey === "string" ? out.toolKey : null,
        acaoIrreversivel: acao.success ? acao.data : null,
        payload: out.payload ?? rec.input,
        payloadHash: typeof out.payloadHash === "string" ? out.payloadHash : null,
        ...(typeof out.destino === "string" ? { destino: out.destino } : {}),
        organizationId: rec.organizationId,
      },
    ];
  });
}

export function validateDeterministically(input: DeterministicValidationInput): DeterministicValidationResult {
  const violations: DeterministicViolation[] = [];
  const hitlRequests = escritasTravadas(input.toolLog);
  const text = input.executorText.trim();

  if (!text) {
    violations.push({ code: "RESPOSTA_VAZIA", motivoTela: "violacao_regra_deterministica", detalhe: "Executor não produziu resposta." });
  }

  const anti = checkAntiHallucination(text, [...input.toolLog]);
  if (!anti.ok) {
    violations.push({
      code: "ANTI_ALUCINACAO",
      motivoTela: "violacao_regra_deterministica",
      detalhe: `Ferramenta não concedida (${anti.missing.map((m) => m.requestedCapability).join(", ")}) e a resposta não declarou a falta de acesso corretamente.`,
    });
  }

  const evidencias = input.toolLog.filter((r) => !r.error && r.toolId !== "verificar_ferramenta_disponivel");
  if (text && FIGURES.test(normalizeText(text)) && evidencias.length === 0) {
    violations.push({
      code: "NUMEROS_SEM_EVIDENCIA",
      motivoTela: "violacao_regra_deterministica",
      detalhe: "A resposta contém números de negócio sem nenhuma saída de ferramenta que os sustente.",
    });
  }

  for (const rec of input.toolLog) {
    const out = asRecord(rec.output);
    if (rec.error) {
      violations.push({ code: "FERRAMENTA_COM_ERRO", motivoTela: "violacao_regra_deterministica", detalhe: `${rec.toolId}: ${rec.error}` });
      continue;
    }
    if (!out) continue;
    if (rec.toolId === "calcularMargemProposta" && out.dispararTelaVermelha === true) {
      violations.push({
        code: "MARGEM_MINIMA",
        motivoTela: "violacao_margem_minima",
        detalhe: `Margem ${String(out.margemPct)}% abaixo da mínima (déficit ${String(out.deficitMargemPct)} p.p.).`,
      });
    }
    if (rec.toolId === "validarDesvioBalanca" && out.requerTelaVermelha === true) {
      violations.push({ code: "DESVIO_BALANCA", motivoTela: "violacao_regra_deterministica", detalhe: String(out.motivo ?? "Desvio de balança.") });
    }
  }

  const allowed = input.specialist?.irreversibleActions ?? [];
  const fromTools = hitlRequests.find((h) => h.acaoIrreversivel)?.acaoIrreversivel ?? null;
  const requested = input.requestedAction && allowed.includes(input.requestedAction) ? input.requestedAction : null;
  const irreversibleAction = fromTools ?? requested ?? (hitlRequests.length > 0 ? allowed[0] ?? null : null);

  return { ok: violations.length === 0, violations, irreversibleAction, hitlRequests };
}
