/**
 * Catálogo canônico de cada equipe (ADR-0012).
 *
 * - Máxima (`interna`): Max, Auditor, Arquiteto e as Diretorias de Operações e de Expansão.
 * - Fazendas (`cliente`): Max (identidade "Max, da Máxima"), Auditor, as áreas da Fazenda e a
 *   Ponte B2B. É a base do Modelo Fazenda.
 *
 * O `AGENT_CATALOG` continua sendo o manifesto completo (59 agentes); cada Organização só recebe
 * a equipe do seu tipo.
 */
import { CANONICAL_AGENT_IDS, agenteNaEquipe, type OrganizacaoTipo } from "@maxima/shared-types";
import { AGENT_CATALOG, type MaximaAgentDefinition } from "./catalog.js";
import { IDENTIDADE_MAX_FAZENDA } from "./identidades.js";

/** Descrição do Max na equipe das fazendas. */
export const DESCRICAO_MAX_FAZENDA =
  "Max, da Máxima: Ponto Único de Contato da fazenda no WhatsApp. Identifica quem fala e leva cada demanda para a área certa da fazenda ou para a Ponte B2B com a Máxima.";

function copia(def: MaximaAgentDefinition): MaximaAgentDefinition {
  return {
    ...def,
    subordinateIds: [...def.subordinateIds],
    skillIds: [...def.skillIds],
    deterministicToolIds: [...def.deterministicToolIds],
    requiredExternalCapabilities: [...def.requiredExternalCapabilities],
    irreversibleActions: [...def.irreversibleActions],
    routingKeywords: [...def.routingKeywords],
  };
}

/** Agentes canônicos da equipe deste tipo de Organização (cópias; a ordem é a do manifesto). */
export function catalogoCanonicoDaEquipe(tipo: OrganizacaoTipo): MaximaAgentDefinition[] {
  const equipe = AGENT_CATALOG.filter((def) => agenteNaEquipe(def, tipo)).map(copia);
  for (const def of equipe) {
    if (def.tier === 1) def.subordinateIds = equipe.filter((s) => s.tier === 2 && s.parentDirectorId === def.id).map((s) => s.id);
  }
  const orq = equipe.find((d) => d.id === CANONICAL_AGENT_IDS.ORQUESTRADOR);
  if (orq) {
    const temArquiteto = equipe.some((d) => d.id === CANONICAL_AGENT_IDS.ARQUITETO_AGENTES);
    orq.subordinateIds = [
      ...equipe.filter((d) => d.tier === 1).map((d) => d.id),
      ...(temArquiteto ? [CANONICAL_AGENT_IDS.ARQUITETO_AGENTES] : []),
    ];
    if (tipo === "cliente") {
      orq.descricao = DESCRICAO_MAX_FAZENDA;
      orq.metodologia = IDENTIDADE_MAX_FAZENDA;
    }
  }
  return equipe;
}

/** Quantos agentes canônicos cada equipe recebe (38 na Máxima, 23 nas fazendas). */
export function tamanhoDaEquipe(tipo: OrganizacaoTipo): number {
  return AGENT_CATALOG.filter((def) => agenteNaEquipe(def, tipo)).length;
}
