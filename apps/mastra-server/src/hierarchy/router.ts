/**
 * Roteador determinístico do `orquestrador` (Ponto Único de Contato).
 *
 * Classifica a demanda em Diretor (Nível 1) + Especialista (Nível 2) a partir das
 * palavras-chave do catálogo e dos gatilhos (`triggers`) dos POPs canônicos, já
 * filtrando pelas frentes acessíveis à Organização efetiva. A decisão é entregue ao
 * `orquestrador` (LLM) como rota sugerida e também usada pelos guardrails (RBAC,
 * Carteira) ANTES de qualquer leitura/escrita em ferramenta.
 */
import type { AcaoIrreversivelTipo, AgentFront, OrganizacaoTipo, SkillPopDocument } from "@maxima/shared-types";
import type { RoutingDecision } from "../context.js";
import { getAgentDefinition, listSpecialists, type MaximaAgentDefinition } from "./catalog.js";

/** Minúsculas, sem acentos, pontuação vira espaço. */
export function normalizeText(text: string): string {
  return ` ${text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9@\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

function containsTerm(normalizedText: string, term: string): boolean {
  const t = normalizeText(term).trim();
  if (!t) return false;
  // Casamento por palavra inteira (permite sufixos de plural simples).
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[- ]?");
  return new RegExp(`(^|\\s)${escaped}(s|es)?(?=\\s|$)`).test(normalizedText);
}

/**
 * Frentes acessíveis conforme a Organização do usuário e a Organização efetiva (ADR-0012:
 * a Ponte B2B é da equipe das fazendas):
 * - Máxima sem alvo: frente interna
 * - Máxima operando via Carteira: frentes da fazenda + áreas da Máxima (ex.: Consultoria) + ponte B2B
 * - Organização cliente: frentes da fazenda + ponte B2B
 */
export function allowedFrontsFor(organizationTipo: OrganizacaoTipo, hasTarget: boolean): AgentFront[] {
  if (organizationTipo === "interna" && !hasTarget) return ["interna"];
  if (organizationTipo === "interna" && hasTarget) return ["cliente", "interna", "ponte_b2b"];
  return ["cliente", "ponte_b2b"];
}

const ARCHITECT_PATTERN =
  /\b(cri(ar|e|em)|gerar|gere|montar|monte|desenh(ar|e)|novo|nova)\b.{0,40}\b(agente|pop|metodologia|skill|especialista)\b/;

/**
 * Na fazenda, formas coloquiais de pedir agente novo também viram Pedido de Agente (ADR-0012):
 * "cria um agente…", "preciso de um agente novo…". Sem isso, o Max prometeria levar o pedido à
 * equipe Máxima sem registrá-lo. Na Máxima o roteamento segue igual (o Arquiteto está na equipe).
 */
const PEDIDO_AGENTE_FAZENDA_PATTERN =
  /\bcria\b.{0,40}\b(agente|pop|especialista)\b|\b(quero|queria|preciso|precisamos|gostaria)\b.{0,30}\b(agente|especialista)s? nov[oa]s?\b/;

/** Perguntas estritamente sobre o histórico recente da própria conversa (respondidas pelo orquestrador via memória). */
const CONVERSATION_RECALL_PATTERN =
  /\b(acabamos de|a gente acabou de|que falamos|que discutimos|que mencionei|que eu disse|nesta conversa|na conversa anterior|agora pouco|mais cedo|lembra qual|qual foi o nome)\b/;

export interface RouteDemandOptions {
  organizationTipo: OrganizacaoTipo;
  hasTarget: boolean;
  /** POPs canônicos (gatilhos ampliam o vocabulário do roteador). */
  skills?: readonly SkillPopDocument[];
  /** Restrição explícita de frentes (sobrepõe o cálculo padrão). */
  fronts?: AgentFront[];
  /**
   * Especialistas EFETIVOS da Organização (catálogo canônico ⊕ overrides ⊕ customizados −
   * tombstones). Padrão: os 22 especialistas canônicos.
   */
  specialists?: readonly MaximaAgentDefinition[];
  /** Lookup de definições efetivas (Diretores customizados/overrides). Padrão: catálogo canônico. */
  lookup?: (agentId: string) => MaximaAgentDefinition | undefined;
}

/** Pontua um especialista contra o texto normalizado. */
function scoreSpecialist(
  def: MaximaAgentDefinition,
  normalized: string,
  skills: readonly SkillPopDocument[],
  lookup: (agentId: string) => MaximaAgentDefinition | undefined,
): number {
  let score = 0;
  for (const kw of def.routingKeywords) {
    if (containsTerm(normalized, kw)) score += kw.includes(" ") ? 3 : 2;
  }
  for (const skill of skills) {
    if (skill.frontmatter.agentId !== def.id) continue;
    for (const trigger of skill.frontmatter.triggers) {
      if (containsTerm(normalized, trigger)) score += 4;
    }
  }
  const parent = def.parentDirectorId ? lookup(def.parentDirectorId) : undefined;
  for (const kw of parent?.routingKeywords ?? []) {
    if (containsTerm(normalized, kw)) score += 1;
  }
  return score;
}

export function routeDemand(text: string, options: RouteDemandOptions): RoutingDecision {
  const normalized = normalizeText(text);
  if (
    ARCHITECT_PATTERN.test(normalized) ||
    (options.organizationTipo === "cliente" && PEDIDO_AGENTE_FAZENDA_PATTERN.test(normalized))
  ) {
    return { directorId: null, specialistId: null, architect: true, score: 10, motivo: "Pedido de criação de agente/POP." };
  }
  if (CONVERSATION_RECALL_PATTERN.test(normalized)) {
    return {
      directorId: null,
      specialistId: null,
      architect: false,
      score: 0,
      motivo: "Pergunta sobre o histórico recente da conversa (memória do orquestrador).",
    };
  }
  const fronts = options.fronts ?? allowedFrontsFor(options.organizationTipo, options.hasTarget);
  const skills = options.skills ?? [];
  const lookup = options.lookup ?? getAgentDefinition;
  let best: { def: MaximaAgentDefinition; score: number } | null = null;
  for (const def of options.specialists ?? listSpecialists()) {
    if (def.tier !== 2 || def.status !== "ativo") continue;
    if (!fronts.includes(def.front)) continue;
    const score = scoreSpecialist(def, normalized, skills, lookup);
    if (score > 0 && (!best || score > best.score)) best = { def, score };
  }
  if (!best) {
    return {
      directorId: null,
      specialistId: null,
      architect: false,
      score: 0,
      motivo: "Nenhum especialista compatível com a demanda nas frentes acessíveis.",
    };
  }
  return {
    directorId: best.def.parentDirectorId,
    specialistId: best.def.id,
    architect: false,
    score: best.score,
    motivo: `Demanda compatível com ${best.def.id} (pontuação ${best.score}).`,
  };
}

/**
 * Especialistas que exigem uma Organização cliente definida (dados da fazenda): os da equipe das
 * fazendas (frente cliente e Ponte B2B) e a Consultoria da Máxima.
 */
export function requiresClientOrganization(
  specialistId: string | null,
  effective?: Pick<MaximaAgentDefinition, "front" | "parentDirectorId">,
): boolean {
  if (!specialistId) return false;
  const def = effective ?? getAgentDefinition(specialistId);
  if (!def) return false;
  return def.front === "cliente" || def.front === "ponte_b2b" || def.parentDirectorId === "dir-consultoria";
}

const IRREVERSIBLE_PATTERNS: Array<[AcaoIrreversivelTipo, RegExp]> = [
  ["prorrogacao_boleto", /\bprorrog(ar|a|ue|acao)\b/],
  ["emissao_boleto", /\b(emit(ir|a|e)|ger(ar|e|a))\b.{0,30}\bboletos?\b/],
  // "emite a nota" é ordem de emissão tanto quanto "emite a NF" (só vale para agentes com `emissao_fiscal`).
  ["emissao_fiscal", /\bemit(ir|a|e)\b.{0,30}\b(nota fiscal|notas?|nfs?|nfe|nf-e)\b/],
  ["pagamento_bancario", /\b(pag(ar|ue|a)|pagamento|transferir|transfira|pix)\b/],
  ["confirmacao_pedido_b2b", /\b(confirm(ar|e|a)|fech(ar|e|a)|aprov(ar|e|a))\b.{0,30}\b(pre-pedido|pre pedido|pedido)\b/],
  // "fecha com o fornecedor" também é fechar a compra; "confirma com o fornecedor (o prazo)" não.
  [
    "fechamento_compra",
    /\b(fech(ar|e|a)|aprov(ar|e|a)|confirm(ar|e|a))\b.{0,30}\b(compra|cotacao|pedido de compra|pedido-mae|pedido mae)\b|\bfech(ar|e|a)\b.{0,20}\bcom (o|os) fornecedor(es)?\b/,
  ],
  ["envio_proposta_abaixo_margem", /\b(envi(ar|e|a)|mand(ar|e|a))\b.{0,30}\bproposta\b/],
  ["publicacao_marketing", /\b(public(ar|ue|a)|postar|poste)\b/],
];

/**
 * Detecta pedido EXPLÍCITO de execução de Ação Irreversível compatível com o agente.
 * (Consultas sobre boletos/pagamentos NÃO disparam a trava; ordens de execução sim.)
 */
export function detectIrreversibleAction(
  text: string,
  agentId: string | null,
  effective?: Pick<MaximaAgentDefinition, "irreversibleActions">,
): AcaoIrreversivelTipo | null {
  if (!agentId) return null;
  const def = effective ?? getAgentDefinition(agentId);
  if (!def || def.irreversibleActions.length === 0) return null;
  const normalized = normalizeText(text);
  for (const [acao, pattern] of IRREVERSIBLE_PATTERNS) {
    if (def.irreversibleActions.includes(acao) && pattern.test(normalized)) return acao;
  }
  return null;
}

/** Especialista exige o workflow crítico de 3 camadas para esta demanda? */
export function requiresCriticalWorkflow(
  specialistId: string | null,
  text: string,
  effective?: Pick<MaximaAgentDefinition, "requiresCrossModelAudit" | "irreversibleActions">,
): boolean {
  if (!specialistId) return false;
  const def = effective ?? getAgentDefinition(specialistId);
  if (!def) return false;
  return def.requiresCrossModelAudit || detectIrreversibleAction(text, specialistId, def) !== null;
}

