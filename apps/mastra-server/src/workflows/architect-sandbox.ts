/**
 * Workflow do `arquiteto-agentes` (ADR-0010): proposta de novo agente + POP em modo sandbox.
 *
 * 1. `step-1-validar-e-salvar-sandbox` — valida o SKILL.md com `validateSkillPopDocument`
 *    (sinalizando Ferramentas Determinísticas inexistentes em código), valida a
 *    `AgentDefinition` e grava AMBOS no GovernanceStore com `status 'sandbox'`.
 * 2. `step-2-aprovacao-humana` — abre Tela Vermelha `aprovacao_agente_sandbox`
 *    (`minNivelAprovador` 4) e `suspend()`. Só promove para `'ativo'` no `resume()`
 *    cuja Tela Vermelha esteja `aprovada` no store (o próprio store revalida o Nível 4).
 *
 * Equipes (ADR-0012): a proposta nasce numa camada (`escopo`) — a equipe da Máxima, o Modelo
 * Fazenda (Organização interna) ou uma fazenda (agente exclusivo) — e a frente e o Diretor pai
 * precisam ser dessa equipe.
 */
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import type { GovernanceStore } from "@maxima/governance-db";
import {
  AgentDefinitionSchema,
  agenteNaEquipe,
  equipeDe,
  EscopoRegistroSchema,
  frentesEditaveis,
  SkillPopFrontmatterSchema,
  tipoDaEquipe,
  type AgentDefinition,
  type SkillPopDocument,
} from "@maxima/shared-types";
import { validateSkillPopDocument } from "@maxima/sop-engine";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import { getAgentDefinition } from "../hierarchy/catalog.js";
import { HitlResumeSchema } from "./three-layer-audit.js";

export const ARCHITECT_SANDBOX_WORKFLOW_ID = "maxima-architect-sandbox";
export const ARCHITECT_APPROVAL_STEP_ID = "step-2-aprovacao-humana";
export const NIVEL_APROVACAO_SANDBOX = 4 as const;

const IssueSchema = z.object({ code: z.string(), field: z.string().optional(), message: z.string() });

export const ArchitectProposalSchema = z.object({
  correlationId: z.string().min(1),
  /** Organização onde o agente dinâmico nasce (Organização efetiva de quem pediu). */
  organizationId: z.string().uuid(),
  /** Camada da proposta: a própria Organização (padrão) ou o Modelo Fazenda (só na interna). */
  escopo: EscopoRegistroSchema.default("organizacao"),
  solicitanteUserId: z.string().uuid().nullable().default(null),
  agent: z.object({
    id: z.string().min(2),
    nome: z.string().min(2),
    descricao: z.string().min(5),
    tier: z.literal(2).default(2),
    front: z.enum(["interna", "cliente", "ponte_b2b"]),
    parentDirectorId: z.string().min(2),
    minNivelPermissao: z.number().int().min(0).max(4).default(1),
    defaultModel: z.string().min(3).default("anthropic/claude-sonnet-5-5"),
    requiredExternalCapabilities: z.array(z.string()).default([]),
    requiresCrossModelAudit: z.boolean().default(false),
    hasIrreversibleActions: z.boolean().default(false),
  }),
  skill: z.object({
    frontmatter: z.record(z.string(), z.unknown()),
    instructions: z.string(),
    references: z.record(z.string(), z.string()).default({}),
  }),
});
export type ArchitectProposal = z.input<typeof ArchitectProposalSchema>;

const SandboxResultSchema = z.object({
  correlationId: z.string(),
  organizationId: z.string(),
  escopo: EscopoRegistroSchema.default("organizacao"),
  solicitanteUserId: z.string().nullable(),
  agentId: z.string(),
  valido: z.boolean(),
  erros: z.array(IssueSchema),
  avisos: z.array(IssueSchema),
  ferramentasFaltantes: z.array(z.string()),
  agenteDinamicoId: z.string().nullable(),
  skillDinamicaId: z.string().nullable(),
});

export const ArchitectSuspendSchema = z.object({
  telaVermelhaId: z.string().uuid(),
  organizationId: z.string().uuid(),
  motivo: z.literal("aprovacao_agente_sandbox"),
  agentId: z.string(),
  minNivelAprovador: z.literal(NIVEL_APROVACAO_SANDBOX),
});

export const ArchitectOutputSchema = z.object({
  status: z.enum(["invalido", "sandbox_ferramenta_faltante", "ativo", "rejeitado"]),
  agentId: z.string(),
  organizationId: z.string(),
  agenteDinamicoId: z.string().nullable(),
  skillDinamicaId: z.string().nullable(),
  telaVermelhaId: z.string().nullable(),
  erros: z.array(IssueSchema),
  avisos: z.array(IssueSchema),
  ferramentasFaltantes: z.array(z.string()),
  mensagem: z.string(),
});
export type ArchitectOutput = z.infer<typeof ArchitectOutputSchema>;

export interface ArchitectSandboxDeps {
  store: GovernanceStore;
  knownDeterministicTools?: readonly string[];
}

export function createArchitectSandboxWorkflow(deps: ArchitectSandboxDeps) {
  const knownTools = deps.knownDeterministicTools ?? Object.keys(ALL_DETERMINISTIC_TOOLS);

  const step1 = createStep({
    id: "step-1-validar-e-salvar-sandbox",
    description: "Valida AgentDefinition + SKILL.md e grava em sandbox no GovernanceStore.",
    inputSchema: ArchitectProposalSchema,
    outputSchema: SandboxResultSchema,
    execute: async ({ inputData }) => {
      const erros: Array<z.infer<typeof IssueSchema>> = [];
      const avisos: Array<z.infer<typeof IssueSchema>> = [];
      const a = inputData.agent;

      if (getAgentDefinition(a.id)) {
        erros.push({ code: "CONFLITO_AGENTE_CANONICO", field: "agent.id", message: `O id '${a.id}' pertence a um agente canônico.` });
      }
      const parent = getAgentDefinition(a.parentDirectorId);
      if (!parent || parent.tier !== 1) {
        erros.push({ code: "DIRETOR_INEXISTENTE", field: "agent.parentDirectorId", message: `Diretor '${a.parentDirectorId}' não existe.` });
      }
      // A proposta precisa caber na equipe da camada (ADR-0012).
      const org = await deps.store.getOrganizacao(inputData.organizationId);
      if (!org) {
        erros.push({ code: "ORGANIZACAO_INEXISTENTE", field: "organizationId", message: "Organização não encontrada." });
      } else if (inputData.escopo === "modelo_fazenda" && org.tipo !== "interna") {
        erros.push({ code: "ESCOPO_INVALIDO", field: "escopo", message: "O Modelo Fazenda pertence à Organização interna da Máxima." });
      } else {
        const tipoEquipe = tipoDaEquipe(equipeDe(org.tipo, inputData.escopo));
        const equipe = tipoEquipe === "interna" ? "da Máxima" : "das fazendas";
        if (!frentesEditaveis(tipoEquipe).includes(a.front)) {
          erros.push({ code: "FRENTE_FORA_DA_EQUIPE", field: "agent.front", message: `A frente '${a.front}' não faz parte da equipe ${equipe}.` });
        }
        if (parent && parent.tier === 1 && (!agenteNaEquipe(parent, tipoEquipe) || parent.front !== a.front)) {
          erros.push({
            code: "DIRETOR_FORA_DA_EQUIPE",
            field: "agent.parentDirectorId",
            message: `O Diretor '${a.parentDirectorId}' (frente ${parent.front}) não comanda a frente '${a.front}' da equipe ${equipe}.`,
          });
        }
      }

      const doc: SkillPopDocument | unknown = {
        frontmatter: { ...inputData.skill.frontmatter, agentId: a.id, directorId: a.parentDirectorId },
        instructions: inputData.skill.instructions,
        references: inputData.skill.references,
        source: "architect_sandbox",
      };
      const validation = validateSkillPopDocument(doc, { knownDeterministicTools: knownTools });
      erros.push(...validation.errors.filter((e) => e.code !== "UNKNOWN_DETERMINISTIC_TOOL"));
      avisos.push(...validation.warnings);
      const ferramentasFaltantes = [...validation.missingDeterministicTools];

      const base = {
        correlationId: inputData.correlationId,
        organizationId: inputData.organizationId,
        escopo: inputData.escopo,
        solicitanteUserId: inputData.solicitanteUserId,
        agentId: a.id,
        erros,
        avisos,
        ferramentasFaltantes,
      };
      if (erros.length > 0 || !validation.document) {
        return { ...base, valido: false, agenteDinamicoId: null, skillDinamicaId: null };
      }

      const fm = SkillPopFrontmatterSchema.parse(validation.document.frontmatter);
      const definition: AgentDefinition = AgentDefinitionSchema.parse({
        id: a.id,
        nome: a.nome,
        tier: a.tier,
        front: a.front,
        parentDirectorId: a.parentDirectorId,
        subordinateIds: [],
        descricao: a.descricao,
        minNivelPermissao: Math.max(a.minNivelPermissao, fm.minNivelPermissao),
        defaultModel: a.defaultModel,
        // Ferramentas faltantes NÃO entram na definição: ficam sinalizadas para implementação em código.
        deterministicToolIds: fm.requiredDeterministicTools.filter((t) => !ferramentasFaltantes.includes(t)),
        requiredExternalCapabilities: [...new Set([...a.requiredExternalCapabilities, ...fm.requiredExternalCapabilities])],
        skillIds: [fm.name],
        requiresCrossModelAudit: a.requiresCrossModelAudit || fm.requiresCrossModelAudit,
        hasIrreversibleActions: a.hasIrreversibleActions || fm.irreversibleAction !== null,
        status: "sandbox",
      });

      const agente = await deps.store.createAgenteDinamico(inputData.organizationId, {
        definition,
        criadoPor: inputData.solicitanteUserId,
        escopo: inputData.escopo,
      });
      const skill = await deps.store.createSkillDinamica(inputData.organizationId, {
        frontmatter: fm,
        instructions: validation.document.instructions,
        references: validation.document.references,
        escopo: inputData.escopo,
      });
      await deps.store.appendAuditLog(inputData.organizationId, {
        correlationId: inputData.correlationId,
        userId: inputData.solicitanteUserId,
        agentId: "arquiteto-agentes",
        eventType: "arquiteto.proposta_sandbox",
        payload: { agentId: a.id, skill: fm.name, escopo: inputData.escopo, ferramentasFaltantes, avisos: avisos.map((w) => w.code) },
      });
      return { ...base, valido: true, agenteDinamicoId: agente.id, skillDinamicaId: skill.id };
    },
  });

  const step2 = createStep({
    id: ARCHITECT_APPROVAL_STEP_ID,
    description: "Pedido de liberação `aprovacao_agente_sandbox` (Nível 4) + suspend; ativa somente no resume aprovado.",
    inputSchema: SandboxResultSchema,
    outputSchema: ArchitectOutputSchema,
    suspendSchema: ArchitectSuspendSchema,
    resumeSchema: HitlResumeSchema,
    execute: async ({ inputData, resumeData, suspend, runId }) => {
      const base = {
        agentId: inputData.agentId,
        organizationId: inputData.organizationId,
        agenteDinamicoId: inputData.agenteDinamicoId,
        skillDinamicaId: inputData.skillDinamicaId,
        erros: inputData.erros,
        avisos: inputData.avisos,
        ferramentasFaltantes: inputData.ferramentasFaltantes,
      };
      if (!inputData.valido) {
        return {
          ...base,
          status: "invalido" as const,
          telaVermelhaId: null,
          mensagem: `Proposta inválida: ${inputData.erros.map((e) => e.message).join(" | ")}`,
        };
      }
      if (inputData.ferramentasFaltantes.length > 0) {
        return {
          ...base,
          status: "sandbox_ferramenta_faltante" as const,
          telaVermelhaId: null,
          mensagem: `Agente '${inputData.agentId}' salvo em SANDBOX. Ferramentas Determinísticas inexistentes em código (implementar antes de solicitar ativação): ${inputData.ferramentasFaltantes.join(", ")}.`,
        };
      }

      if (!resumeData) {
        const tela = await deps.store.abrirTelaVermelha(inputData.organizationId, {
          workflowRunId: runId,
          agentId: inputData.agentId,
          sopId: null,
          motivo: "aprovacao_agente_sandbox",
          resumo: `Ativação do agente dinâmico '${inputData.agentId}' (sandbox → ativo) proposto pelo arquiteto-agentes.`,
          payloadExecutor: {
            workflowId: ARCHITECT_SANDBOX_WORKFLOW_ID,
            stepId: ARCHITECT_APPROVAL_STEP_ID,
            runId,
            agenteDinamicoId: inputData.agenteDinamicoId,
            skillDinamicaId: inputData.skillDinamicaId,
            avisos: inputData.avisos,
          },
          minNivelAprovador: NIVEL_APROVACAO_SANDBOX,
          correlationId: inputData.correlationId,
        });
        return await suspend({
          telaVermelhaId: tela.id,
          organizationId: inputData.organizationId,
          motivo: "aprovacao_agente_sandbox" as const,
          agentId: inputData.agentId,
          minNivelAprovador: NIVEL_APROVACAO_SANDBOX,
        });
      }

      const tela = await deps.store.getTelaVermelha(inputData.organizationId, resumeData.telaVermelhaId);
      if (!tela || tela.motivo !== "aprovacao_agente_sandbox" || tela.workflowRunId !== runId) {
        throw new Error("O pedido de liberação do sandbox não corresponde a esta execução.");
      }
      if (tela.status !== resumeData.decisao) {
        throw new Error(`Retomada recusada: o pedido de liberação está '${tela.status}', não '${resumeData.decisao}'.`);
      }
      if (tela.status === "rejeitada") {
        return {
          ...base,
          status: "rejeitado" as const,
          telaVermelhaId: tela.id,
          mensagem: `Ativação do agente '${inputData.agentId}' rejeitada. Permanece em sandbox.`,
        };
      }
      const aprovacao = tela.aprovacoes.find((x) => x.decisao === "aprovada" && x.nivelPermissaoEfetivo >= NIVEL_APROVACAO_SANDBOX);
      if (!aprovacao) throw new Error("Nenhuma aprovação Nível 4 registrada no pedido de liberação.");
      const aprovador = { userId: aprovacao.userId, organizationId: aprovacao.organizationId };
      // O GovernanceStore revalida o Nível efetivo 4 do aprovador antes de promover.
      await deps.store.definirStatusAgenteDinamico(inputData.organizationId, inputData.agentId, "ativo", aprovador, {
        escopo: inputData.escopo,
      });
      if (inputData.skillDinamicaId) {
        await deps.store.definirStatusSkillDinamica(inputData.organizationId, inputData.skillDinamicaId, "ativo", aprovador);
      }
      return {
        ...base,
        status: "ativo" as const,
        telaVermelhaId: tela.id,
        mensagem: `Agente '${inputData.agentId}' ativado após Aprovação Humana Nível 4.`,
      };
    },
  });

  return createWorkflow({
    id: ARCHITECT_SANDBOX_WORKFLOW_ID,
    description: "arquiteto-agentes: valida, salva em sandbox e ativa somente com Aprovação Humana Nível 4.",
    inputSchema: ArchitectProposalSchema,
    outputSchema: ArchitectOutputSchema,
  })
    .then(step1)
    .then(step2)
    .commit();
}

export type ArchitectSandboxWorkflow = ReturnType<typeof createArchitectSandboxWorkflow>;
