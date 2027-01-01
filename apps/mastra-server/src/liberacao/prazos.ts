import type { GovernanceStore, TrabalhoDoRelogio } from "@maxima/governance-db";
import { type AvisosDaConversa, registrarFalha } from "./avisar.js";
import type { ExecutorDeLiberacao } from "./contrato.js";

export interface DepsDosPrazos {
  store: Pick<GovernanceStore, "liberacao">;
  avisos: Pick<AvisosDaConversa, "doRelogio" | "decisoesPendentes" | "resultado">;
  executor: ExecutorDeLiberacao;
}

export interface ResumoDosPrazos {
  feitos: number;
  /** Voltam no próximo ciclo: um tropeçou ou faltou tempo. */
  restantes: number;
}

/** O que alguém já decidiu vem antes do que ainda espera resposta. */
const ORDEM: readonly TrabalhoDoRelogio["tipo"][] = ["executar", "resultado", "aviso", "subida", "lembrete", "expiracao"];

/**
 * Um ciclo do relógio da liberação. Seguro para rodar em duas instâncias: a reserva da execução e a chave do
 * porteiro não deixam nada acontecer duas vezes. O horário permitido é do porteiro: fora dele nada fica guardado,
 * e o ciclo seguinte refaz a conta com o pedido como estiver.
 */
export async function rodarPrazos(
  { store, avisos, executor }: DepsDosPrazos,
  organizationId: string,
  haTempo: () => boolean,
): Promise<ResumoDosPrazos> {
  const trabalho = await store.liberacao.trabalhoDoRelogio(organizationId);
  trabalho.sort((a, b) => ORDEM.indexOf(a.tipo) - ORDEM.indexOf(b.tipo));
  let feitos = 0;
  for (const item of trabalho) {
    if (!haTempo()) break;
    try {
      if (item.tipo === "executar") {
        const desfecho = await executor.executar(organizationId, item.pedido.id);
        if (desfecho) await avisos.resultado(organizationId, desfecho);
      } else {
        await avisos.doRelogio(organizationId, item);
      }
      feitos++;
    } catch (erro) {
      registrarFalha(`prazo (${item.tipo})`, item.pedido.workflowRunId, erro);
    }
  }
  if (haTempo()) await avisos.decisoesPendentes(organizationId, haTempo);
  return { feitos, restantes: trabalho.length - feitos };
}
