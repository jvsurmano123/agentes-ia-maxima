/** Sem login (desenvolvimento): quem decide pelo Admin segue sendo um operador da Máxima, como com login. */
import type { GovernanceStore } from "@maxima/governance-db";

/** Primeiro operador ativo da Máxima com Nível 4 nesta Organização; `null` = nenhum. Nunca alguém da fazenda. */
export async function operadorSemLogin(store: GovernanceStore, organizationId: string): Promise<{ userId: string; organizationId: string } | null> {
  for (const interna of (await store.listAllOrganizacoes()).filter((o) => o.tipo === "interna" && o.ativa)) {
    for (const { id, ativo } of await store.listUsuarios(interna.id)) {
      const ref = { userId: id, organizationId: interna.id };
      if (ativo && (await store.resolverNivelEfetivo(ref, organizationId)) === 4) return ref;
    }
  }
  return null;
}
