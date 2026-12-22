import type { EnvioRecord, GovernanceStore, ReciboDeEnvio } from "@maxima/governance-db";

type Mensagem = Pick<ReciboDeEnvio, "sessao" | "providerMessageId">;

/** Onde espera o recibo que chegou antes de o código da mensagem ser gravado. */
export interface GuardaDeRecibos {
  guardar(recibo: ReciboDeEnvio): Promise<void>;
  lerGuardados(mensagem: Mensagem): Promise<ReciboDeEnvio[]>;
}

/**
 * Guarda entre instâncias, na Organização dona da sessão (o Número da Máxima atende várias). Sessão que não
 * está cadastrada não envia pela porta: o recibo dela não é guardado.
 */
export function guardaDoBanco(store: Pick<GovernanceStore, "envios" | "findSessaoWahaByName">, now: () => Date): GuardaDeRecibos {
  const donaDa = async (sessao: string) => (await store.findSessaoWahaByName(sessao))?.organizationId ?? null;
  return {
    async guardar(recibo) {
      const dona = await donaDa(recibo.sessao);
      if (dona) await store.envios.guardarRecibo(dona, recibo, now());
    },
    async lerGuardados(mensagem) {
      const dona = await donaDa(mensagem.sessao);
      return dona ? store.envios.lerRecibosGuardados(dona, mensagem, now()) : [];
    },
  };
}

/** Vale para um processo só: use `guardaDoBanco` no servidor. */
export function guardaEmMemoria(limite = 1_000): GuardaDeRecibos {
  const recibos: ReciboDeEnvio[] = [];
  return {
    async guardar(recibo) {
      recibos.push(recibo);
      if (recibos.length > limite) recibos.shift();
    },
    async lerGuardados({ sessao, providerMessageId }) {
      return recibos.filter((r) => r.sessao === sessao && r.providerMessageId === providerMessageId);
    },
  };
}

/**
 * Nenhum recibo se perde na corrida com a gravação do código: quem recebe grava e procura de novo; quem
 * envia grava o código e só então procura os guardados. Um dos dois sempre enxerga o outro.
 */
export function criarRecibos(store: Pick<GovernanceStore, "envios">, guarda: GuardaDeRecibos) {
  return {
    /** Recibo do canal. `null` = não é (ou ainda não é) de uma mensagem da porta. */
    async receber(recibo: ReciboDeEnvio): Promise<EnvioRecord | null> {
      const achado = await store.envios.registrarRecibo(recibo);
      if (achado) return achado;
      await guarda.guardar({ ...recibo, providerMessageId: recibo.providerMessageId.trim() });
      return store.envios.registrarRecibo(recibo);
    },
    /** Depois de `concluirEntrega` com o código gravado. Aplicar duas vezes não muda nada. */
    async aposConcluir(mensagem: Mensagem): Promise<void> {
      for (const recibo of await guarda.lerGuardados(mensagem)) await store.envios.registrarRecibo(recibo);
    },
  };
}
