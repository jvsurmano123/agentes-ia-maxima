import { describe, expect, it } from "vitest";
import {
  AgentTrainingConfigSchema,
  CloneAgentRequestSchema,
  CreateAgentRequestSchema,
  PlaygroundSimulateRequestSchema,
  STRUCTURAL_AGENT_IDS,
  UpdateAgentRequestSchema,
  UpsertSkillRequestSchema,
  emptyTrainingConfig,
  isCanonicalAgentId,
  isCrossModelIndependent,
  isStructuralAgentId,
  modelFamilyOf,
} from "../index.js";

describe("Agent Studio — contratos compartilhados", () => {
  it("os 3 agentes estruturais de Nível 0 são reconhecidos", () => {
    expect([...STRUCTURAL_AGENT_IDS].sort()).toEqual(["arquiteto-agentes", "auditor-cross-model", "orquestrador"]);
    expect(isStructuralAgentId("orquestrador")).toBe(true);
    expect(isStructuralAgentId("dir-negocios-pecuaria")).toBe(false);
    expect(isCanonicalAgentId("fazenda-confinamento")).toBe(true);
    expect(isCanonicalAgentId("fazenda-sanidade-lote")).toBe(false);
  });

  it("família de modelo e independência cross-model", () => {
    expect(modelFamilyOf("anthropic/claude-sonnet-5-5")).toBe("anthropic");
    expect(modelFamilyOf("google/gemini-3.1-pro-preview")).toBe("google");
    expect(modelFamilyOf("claude-haiku-5-5")).toBe("anthropic");
    expect(isCrossModelIndependent("anthropic/claude-sonnet-5-5", "google/gemini-3.1-pro-preview")).toBe(true);
    expect(isCrossModelIndependent("anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5")).toBe(false);
  });

  it("treinamento aplica defaults e valida few-shot", () => {
    expect(AgentTrainingConfigSchema.parse({})).toEqual(emptyTrainingConfig());
    const ok = AgentTrainingConfigSchema.parse({
      systemInstructions: "Responda em até 6 linhas.",
      fewShotExamples: [{ userMessage: "qto foi o gmd do lote 3?", expectedBehavior: "chama calcularGMD", idealResponse: "GMD {gmd} kg/dia (saída de calcularGMD)." }],
    });
    expect(ok.fewShotExamples).toHaveLength(1);
    expect(AgentTrainingConfigSchema.safeParse({ fewShotExamples: [{ userMessage: "", expectedBehavior: "x", idealResponse: "y" }] }).success).toBe(false);
  });

  it("criação de agente: slug, Nível 1|2 e padrão sandbox", () => {
    const parsed = CreateAgentRequestSchema.parse({
      id: "fazenda-sanidade-lote",
      nome: "Sanidade do Lote",
      descricao: "Calendário sanitário por lote.",
      tier: 2,
      front: "cliente",
      parentDirectorId: "dir-negocios-pecuaria",
    });
    expect(parsed.status).toBe("sandbox");
    expect(CreateAgentRequestSchema.safeParse({ ...parsed, id: "Fazenda Sanidade" }).success).toBe(false);
    expect(CreateAgentRequestSchema.safeParse({ ...parsed, tier: 0 }).success).toBe(false);
    expect(CreateAgentRequestSchema.safeParse({ ...parsed, front: "estrutural" }).success).toBe(false);
  });

  it("update/clone/skill/playground aceitam formatos parciais", () => {
    expect(UpdateAgentRequestSchema.parse({ status: "inativo" })).toEqual({ status: "inativo" });
    expect(CloneAgentRequestSchema.parse({ novoAgentId: "fazenda-confinamento-b", novoNome: "Confinamento B" }).status).toBe("sandbox");
    expect(UpsertSkillRequestSchema.safeParse({ instructions: "Instruções do POP com mais de vinte caracteres." }).success).toBe(true);
    const sim = PlaygroundSimulateRequestSchema.parse({ senderPhone: "+5527999990011", text: "pagar boleto", channel: "whatsapp_group", targetAgentId: "orquestrador" });
    expect(sim.channel).toBe("whatsapp_group");
    expect(PlaygroundSimulateRequestSchema.safeParse({ senderPhone: "+55", text: "oi" }).success).toBe(false);
  });
});
