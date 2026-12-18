/**
 * Diretoria do organograma de cada agente efetivo (usada para agrupar e colorir o Mapa da
 * Hierarquia no Admin Web). A fonte é a identidade canônica (`IDENTIDADES`); agentes sem
 * identidade (customizados, do arquiteto) herdam a Diretoria do seu Diretor; sem Diretor com
 * identidade, ficam em `Outros`.
 */
import type { DiretoriaAgente } from "@maxima/shared-types";
import type { AgentMetodologia } from "./identidades.js";

export interface AgenteParaDiretoria {
  id: string;
  parentDirectorId: string | null;
}

export function resolverDiretorias(
  agentes: readonly AgenteParaDiretoria[],
  identidades: Readonly<Record<string, Pick<AgentMetodologia, "diretoria"> | undefined>>,
): Map<string, DiretoriaAgente> {
  const porId = new Map(agentes.map((a) => [a.id, a]));
  const out = new Map<string, DiretoriaAgente>();
  for (const agente of agentes) {
    const propria = identidades[agente.id]?.diretoria;
    if (propria) {
      out.set(agente.id, propria);
      continue;
    }
    const pai = agente.parentDirectorId ? porId.get(agente.parentDirectorId) : undefined;
    const herdada = pai ? identidades[pai.id]?.diretoria : undefined;
    out.set(agente.id, herdada ?? "Outros");
  }
  return out;
}
