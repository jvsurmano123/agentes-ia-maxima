/**
 * Workflow do `arquiteto-agentes` (ADR-0010): proposta de novo agente + POP em modo sandbox.
 *
 * 1. `step-1-validar-e-salvar-sandbox` — valida o SKILL.md com `validateSkillPopDocument`
 *    (sinalizando Ferramentas Determinísticas inexistentes em código), valida a
 *    `AgentDefinition` e grava AMBOS no GovernanceStore com `status 'sandbox'`.
 * 2. `step-2-aprovacao-humana` — abre o Pedido de Liberação `aprovacao_agente_sandbox` (Nível 4) e termina
 *    em `aguardando`. Quem ativa, depois de liberado, é `liberacao/execucao.ts`.
 *
 * Equipes (ADR-0012): a proposta nasce numa camada (`escopo`) — a equipe da Máxima, o Modelo
 * Fazenda (Organização interna) ou uma fazenda (agente exclusivo) — e a frente e o Diretor pai
 * precisam ser dessa equipe.
 */
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import type { AberturaPedido, GovernanceStore, NovoPedido } from "@maxima/governance-db";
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
import { NOME_DA_ACAO } from "../liberacao/textos.js";
import { FERRAMENTA_ATIVAR_AGENTE, lerProposta, type ConteudoDaAtivacao } from "../liberacao/execucao.js";
import { responsaveisDoPedido } from "../liberacao/responsaveis.js";
import { limparCampo } from "../conversa/texto.js";

export const ARCHITECT_SANDBOX_WORKFLOW_ID = "maxima-architect-sandbox";
export const ARCHITECT_APPROVAL_STEP_ID = "step-2-aprovacao-humana";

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

export const ArchitectOutputSchema = z.object({
  status: z.enum(["invalido", "sandbox_ferramenta_faltante", "aguardando"]),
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
  /** Pedido aberto, em memória: `codigo` não pode ir para o snapshot do run. */
  aoAbrir?: (correlationId: string, organizationId: string, abertura: AberturaPedido) => void;
}

async function abrirAtivacao(store: GovernanceStore, proposta: z.infer<typeof SandboxResultSchema>, runId: string): Promise<AberturaPedido> {
  const { organizationId, agentId, escopo, skillDinamicaId, solicitanteUserId } = proposta;
  const lida = await lerProposta(store, organizationId, { agentId, escopo, skillDinamicaId });
  if (!lida) throw new Error("A proposta não foi encontrada depois de gravada.");
  const payload: ConteudoDaAtivacao = { agentId, escopo, skillDinamicaId, impressao: lida.impressao };
  const trava = {
    motivo: "aprovacao_agente_sandbox",
    acaoIrreversivel: "ativacao_agente_sandbox",
    ferramenta: FERRAMENTA_ATIVAR_AGENTE,
    payload,
    campoValor: null,
    auditorDivergiu: false,
  } as const satisfies Partial<NovoPedido>;
  return store.liberacao.abrirPedido(organizationId, {
    ...trava,
    workflowRunId: runId,
    agentId,
    resumo: `Ativação do agente dinâmico '${agentId}' (sandbox → ativo) proposto pelo arquiteto-agentes.`,
    referencia: agentId,
    apresentacao: { acao: NOME_DA_ACAO.ativacao_agente_sandbox, destino: limparCampo(lida.agente.definition.nome ?? agentId, 50) },
    solicitante: solicitanteUserId ? { organizationId, usuarioId: solicitanteUserId } : null,
    origem: "privado",
    responsaveis: await responsaveisDoPedido(store, organizationId, trava),
  });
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
    description: "Pedido de liberação `aprovacao_agente_sandbox` (Nível 4): a ativação acontece fora deste run.",
    inputSchema: SandboxResultSchema,
    outputSchema: ArchitectOutputSchema,
    execute: async ({ inputData, runId }) => {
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

      const abertura = await abrirAtivacao(deps.store, inputData, runId);
      deps.aoAbrir?.(inputData.correlationId, inputData.organizationId, abertura);
      return {
        ...base,
        status: "aguardando" as const,
        telaVermelhaId: abertura.pedido.id,
        mensagem: `Agente '${inputData.agentId}' salvo em sandbox. A ativação espera a liberação da equipe Máxima.`,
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
