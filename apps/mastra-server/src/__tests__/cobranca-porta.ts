/** A porta de verdade (`criarPorteiro`) sobre um canal em memória, para os testes de cobrança. */
import type { GovernanceStore } from "@maxima/governance-db";
import { cobrancaAindaVale } from "../metodologia/index.js";
import { segredoDeTesteDe } from "../porteiro/contexto.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";
import { credencialDoOperador } from "../porteiro/credencial.js";
import { criarPorteiro } from "../porteiro/porteiro.js";
import { criarRecibos, guardaDoBanco } from "../porteiro/recibos.js";

export interface EnviadaNoTeste {
  chatId: string;
  text: string;
  providerMessageId: string;
}
/** O canal recusou com certeza: a mensagem não saiu. */
export class RecusaDoCanal extends Error {
  readonly status = 401;
}
export const SESSAO = "maxima";

export async function portaDeTeste(store: GovernanceStore, { agora, canal }: { agora(): Date; /** Roda no lugar do canal, antes de a mensagem contar como enviada. */ canal?(m: EnviadaNoTeste): Promise<void> | void }) {
  const interna = await store.createOrganizacao({ slug: "equipe", nome: "Equipe", tipo: "interna" });
  await store.registrarSessaoWaha(interna.id, { sessionName: SESSAO, riskProfile: "internal" });
  const operador = await store.createUsuario(interna.id, { nome: "Operadora", telefoneWhatsapp: "5500099990000" });
  const enviadas: EnviadaNoTeste[] = [];
  const pedidos: PedidoDeEnvio[] = [];
  const recibos = criarRecibos(store, guardaDoBanco(store, agora));
  let sequencia = 0;
  const real = criarPorteiro({
    store,
    now: agora,
    espacar: false,
    rotinasLigadas: () => true,
    registrarNoHistorico: async () => undefined,
    enderecoPrivado: async (_org, telefone) => ({ sessao: SESSAO, chatId: `${telefone}@c.us` }),
    segredoDeTeste: segredoDeTesteDe("ab".repeat(32)),
    aposConcluir: recibos.aposConcluir,
    aindaVale: (envio) => cobrancaAindaVale(store, envio, agora()),
    canal: {
      async sendNow({ chatId, text }, opcoes) {
        await opcoes?.antesDeEnviar?.();
        const m = { chatId, text, providerMessageId: `msg-${(sequencia += 1)}` };
        await canal?.(m);
        enviadas.push(m);
        return { sessionId: SESSAO, chatId, providerMessageId: m.providerMessageId, timestamp: agora().toISOString() };
      },
    },
  });
  const porteiro: typeof real = {
    ...real,
    enviar: (pedido, ganchos) => (pedidos.push(pedido), real.enviar(pedido, ganchos)),
    enviarComoOperador: (credencial, pedido, ganchos) => (pedidos.push(pedido), real.enviarComoOperador(credencial, pedido, ganchos)),
  };
  return {
    porteiro,
    enviadas,
    pedidos,
    receber: recibos.receber,
    credencial: credencialDoOperador({ get: (() => ({ tipo: "equipe", ref: { userId: operador.id, organizationId: interna.id }, nome: "Operadora", nivelInterno: 4 })) as never }),
    sairAdiadas: (org: string) => real.sairAdiadas(org, () => true),
    repetirRecusadas: (org: string) => real.repetirRecusadas(org, () => true),
  };
}
