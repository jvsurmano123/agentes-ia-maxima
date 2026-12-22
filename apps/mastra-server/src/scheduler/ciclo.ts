/**
 * O que o relógio faz além das rotinas: prazos da liberação e mensagens que esperam. Não depende de
 * `MAXIMA_ROTINAS_MODO`: a trava das rotinas é do porteiro, por classe de envio.
 */
import type { GovernanceStore } from "@maxima/governance-db";
import type { Porteiro } from "../porteiro/porta.js";
import type { CronDispatcherOptions } from "./cron-dispatcher.js";

type AoErrar = CronDispatcherOptions["onError"];

/**
 * Organizações com algo a tratar agora. Só usa o banco: a função agendada decide com isto se sobe o runtime.
 * De passagem, vence prazos, encerra entregas paradas e apaga o texto das adiadas de 7 dias.
 */
export async function levantarEsperas(
  store: GovernanceStore,
  organizationIds: readonly string[],
  now: () => Date,
  onError?: AoErrar,
): Promise<string[]> {
  const comTrabalho: string[] = [];
  for (const organizationId of organizationIds) {
    try {
      if (!(await store.getOrganizacao(organizationId))?.ativa) continue;
      const envios = await store.envios.trabalhoDeEnvio(organizationId, now());
      if (envios.vencidas > 0) {
        await store.envios.encerrarEntregasVencidas(organizationId, now());
        await store.envios.expirarAdiadas(organizationId, now());
      }
      const prazos = await store.liberacao.trabalhoDoRelogio(organizationId);
      // Ligada, pode haver aviso de decisão que caiu no meio: quem confere é o ciclo.
      const { ligada } = await store.liberacao.lerConfiguracao(organizationId);
      // Pedido de ação aberto: o gestor pode ter saído, e quem confere também é o ciclo.
      const pedidos = await store.acoes.listarPedidos(organizationId, { status: "aberto" });
      if (ligada || prazos.length + envios.adiadas.length + envios.aRepetir.length + pedidos.length > 0) comTrabalho.push(organizationId);
    } catch (error) {
      onError?.(error, { organizationId });
    }
  }
  return comTrabalho;
}

export interface PartesDoCiclo {
  store: GovernanceStore;
  porteiro: Pick<Porteiro, "repetirRecusadas" | "sairAdiadas">;
  prazos(organizationId: string, haTempo: () => boolean): Promise<unknown>;
  now(): Date;
  onError?: AoErrar;
}

/** Prazo de liberação vem antes de repetição, que vem antes de adiada. Uma Organização com erro não atrapalha as outras. */
export async function tratarEsperas(
  { store, porteiro, prazos, now, onError }: PartesDoCiclo,
  organizationIds: readonly string[],
  haTempo: () => boolean,
): Promise<void> {
  const organizacoes = await levantarEsperas(store, organizationIds, now, onError);
  const etapas = [
    prazos,
    (org: string) => porteiro.repetirRecusadas(org, haTempo),
    (org: string) => porteiro.sairAdiadas(org, haTempo),
  ];
  for (const etapa of etapas) {
    for (const organizationId of organizacoes) {
      if (!haTempo()) return;
      try {
        await etapa(organizationId, haTempo);
      } catch (error) {
        onError?.(error, { organizationId });
      }
    }
  }
}
