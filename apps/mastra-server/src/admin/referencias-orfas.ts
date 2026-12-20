/**
 * Limpeza idempotente de referências a agentes/POPs extintos nas Organizações.
 *
 * Por padrão roda em seco (dry-run). Com `aplicar: true`, pausa rotinas (não apaga)
 * e inativa POPs da Organização que apontam para agentes que deixaram de existir.
 * O relatório devolve o registro original de cada achado como backup para rollback manual.
 */
import type { AgendamentoOrgRecord, GovernanceStore, SkillDinamicaRecord } from "@maxima/governance-db";

/** Ids que saíram do catálogo canônico e deixaram de existir no runtime. */
export const AGENTES_EXTINTOS: ReadonlySet<string> = new Set(["fazenda-sal-rotas", "max-planos-acao-onboarding"]);

export type ReferenciaOrfa = {
  organizationId: string;
  tipo: "agendamento" | "skill";
  id: string;
  referencia: string;
  acao: "pausar_agendamento" | "inativar_skill";
  escopo?: SkillDinamicaRecord["escopo"];
  registro: AgendamentoOrgRecord | SkillDinamicaRecord;
};

export type RelatorioDeReferenciasOrfas = {
  aplicar: boolean;
  achados: ReferenciaOrfa[];
};

function ehExtinto(valor: string | null): boolean {
  return valor !== null && AGENTES_EXTINTOS.has(valor);
}

export async function limparReferenciasOrfas(
  store: GovernanceStore,
  opcoes: { aplicar?: boolean } = {},
): Promise<RelatorioDeReferenciasOrfas> {
  const aplicar = opcoes.aplicar === true;
  const achados: ReferenciaOrfa[] = [];
  for (const org of await store.listAllOrganizacoes()) {
    for (const ag of await store.listAgendamentos(org.id)) {
      if (!ag.ativo || (!ehExtinto(ag.agentId) && !ehExtinto(ag.sopId))) continue;
      achados.push({
        organizationId: org.id,
        tipo: "agendamento",
        id: ag.id,
        referencia: ehExtinto(ag.agentId) ? ag.agentId : (ag.sopId ?? ""),
        acao: "pausar_agendamento",
        registro: ag,
      });
      if (aplicar && ag.ativo) await store.updateAgendamento(org.id, ag.id, { ativo: false });
    }
    const escopos: Array<SkillDinamicaRecord["escopo"]> =
      org.tipo === "interna" ? ["organizacao", "modelo_fazenda"] : ["organizacao"];
    for (const escopo of escopos) {
      // O delete age por nome (todas as versões não excluídas da camada); por isso o critério também é por POP.
      const versoesPorNome = new Map<string, SkillDinamicaRecord[]>();
      for (const skill of await store.listSkillsDinamicas(org.id, { escopo })) {
        versoesPorNome.set(skill.skillName, [...(versoesPorNome.get(skill.skillName) ?? []), skill]);
      }
      for (const [skillName, versoes] of versoesPorNome) {
        // Vigente = maior versão não excluída (mesma regra de updateSkillDinamica). Só ela decide se o POP é órfão.
        const vigente = versoes.reduce((maior, v) => (v.versao > maior.versao ? v : maior));
        if (!ehExtinto(vigente.agentId) && !ehExtinto(vigente.skillName)) continue;
        for (const skill of versoes) {
          achados.push({
            organizationId: org.id,
            tipo: "skill",
            id: skill.id,
            referencia: ehExtinto(vigente.agentId) ? vigente.agentId : vigente.skillName,
            acao: "inativar_skill",
            escopo,
            registro: skill,
          });
        }
        if (aplicar) await store.deleteSkillDinamica(org.id, skillName, { escopo });
      }
    }
  }
  return { aplicar, achados };
}
