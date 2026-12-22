/**
 * Porteiro de teste que respeita o contrato de `porteiro/porta.ts`: decide com a regra real, grava em `store.envios` e
 * entrega num canal em memória. A porta de verdade é provada em `porteiro-*.test.ts`.
 */
import type { EnvioRecord, GovernanceStore } from "@maxima/governance-db";
import { HORARIO_PADRAO, type PedidoDeEnvio } from "../porteiro/contrato.js";
import { decidirEnvio } from "../porteiro/decidir.js";
import type { CredencialOperador, Ganchos, Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";

export interface EnviadaPeloFalso {
  usuarioId: string;
  chatId: string;
  text: string;
  classe: string;
  origem: string;
  chave: string;
  providerMessageId: string;
}
/** O canal recusou com certeza: a mensagem não saiu. Qualquer outro erro é dúvida. */
export class RecusaDoCanal extends Error {}
export const CREDENCIAL = Object.freeze({}) as CredencialOperador;
export const SESSAO_FALSA = "maxima";

export function porteiroFalso(
  store: GovernanceStore,
  opcoes: {
    agora(): Date;
    /** Roda no lugar do canal, antes de a mensagem contar como enviada. */
    canal?(m: EnviadaPeloFalso): Promise<void> | void;
    aposConcluir?(m: { sessao: string; providerMessageId: string }): Promise<void>;
  },
) {
  const enviadas: EnviadaPeloFalso[] = [];
  const pedidos: PedidoDeEnvio[] = [];
  let sequencia = 0;

  async function entregar(envio: EnvioRecord, texto: string, ganchos: Ganchos = {}): Promise<ResultadoDoPorteiro> {
    const org = envio.organizationId;
    const concluir = (r: Parameters<typeof store.envios.concluirEntrega>[2]) => store.envios.concluirEntrega(org, envio.id, r, opcoes.agora());
    if (!(await store.envios.iniciarEntrega(org, envio.id, opcoes.agora()))) {
      return { tipo: "duplicado", envioId: envio.id, entrega: (await store.envios.obterEnvio(org, envio.id))?.entrega ?? null };
    }
    const preferencia = await store.envios.lerPreferencia(org, envio.destinoId);
    const veto = envio.classe !== "operador_manual" && preferencia?.paradoEm ? "pessoa_pediu_parar" : ganchos.autorizar && !(await ganchos.autorizar()) ? "nao_autorizado" : null;
    if (veto) {
      await concluir({ tipo: "cancelada", motivo: veto });
      return { tipo: "cancelado", envioId: envio.id, motivo: veto };
    }
    const usuario = await store.getUsuario(org, envio.destinoId);
    const m: EnviadaPeloFalso = {
      usuarioId: envio.destinoId, chatId: `${usuario!.telefoneWhatsapp}@c.us`, text: texto, classe: envio.classe, origem: envio.origem,
      chave: envio.chaveIdempotencia, providerMessageId: `msg-${++sequencia}`,
    };
    try {
      await opcoes.canal?.(m);
    } catch (error) {
      const certa = error instanceof RecusaDoCanal;
      await concluir({ tipo: certa ? "falhou" : "incerta" });
      return certa ? { tipo: "falhou", envioId: envio.id, erro: error.message } : { tipo: "incerto", envioId: envio.id };
    }
    enviadas.push(m);
    await concluir({ tipo: "aceita", sessao: SESSAO_FALSA, providerMessageId: m.providerMessageId });
    await opcoes.aposConcluir?.({ sessao: SESSAO_FALSA, providerMessageId: m.providerMessageId });
    return { tipo: "enviado", envioId: envio.id, sessao: SESSAO_FALSA, providerMessageId: m.providerMessageId };
  }

  async function processar(pedido: PedidoDeEnvio, operador: boolean, ganchos?: Ganchos): Promise<ResultadoDoPorteiro> {
    pedidos.push(pedido);
    if ((pedido.classe === "operador_manual") !== operador) return { tipo: "bloqueado", envioId: null, motivo: "operador_nao_identificado" };
    if (pedido.destino.tipo !== "pessoa") throw new Error("O falso só atende pessoa.");
    const { organizationId: org, destino: { usuarioId } } = pedido;
    const agora = opcoes.agora();
    const usuario = await store.getUsuario(org, usuarioId);
    const reserva = await store.envios.reservarEnvio(
      org,
      {
        ...pedido, destino: { tipo: "pessoa", id: usuarioId }, pessoa: { id: usuarioId, organizationId: org }, mencionados: [],
        referencia: pedido.referencia ?? null, valeAte: pedido.valeAte ?? new Date(agora.getTime() + 12 * 60 * 60_000), agora,
        conteudo: { texto: pedido.conteudo.texto, ...(pedido.conteudo.assunto ? { assunto: pedido.conteudo.assunto } : {}) },
      },
      (estado) => {
        const decisao = decidirEnvio(
          pedido,
          {
            operadorAutenticado: operador, registroAnterior: estado.registroAnterior, chatEhGrupo: false, preferencia: estado.preferencia,
            destino: usuario ? { tipo: "pessoa", ativo: usuario.ativo, temNumero: true, nivel: 0 } : null,
            horario: { ...HORARIO_PADRAO, ...estado.configuracao.horario }, enviosNaUltimaHora: estado.enviosNaUltimaHora,
          },
          agora,
        );
        return { efetivo: pedido.classe !== "cobranca" || estado.configuracao.modo === "aplicar", decisao };
      },
    );
    const { envio } = reserva;
    switch (reserva.tipo) {
      case "enviar":
        return entregar(envio, reserva.conteudo.texto, ganchos);
      case "adiado":
        return { tipo: "adiado", envioId: envio.id, ate: envio.adiadoAte!, motivo: envio.motivo! };
      case "bloqueado":
        return { tipo: "bloqueado", envioId: envio.id, motivo: envio.motivo! };
      case "duplicado":
        return { tipo: "duplicado", envioId: envio.id, entrega: envio.entrega };
      case "registrado":
        return { tipo: "registrado", envioId: envio.id };
    }
  }

  const porteiro: Pick<Porteiro, "enviar" | "enviarComoOperador" | "podeReceber"> = {
    enviar: (pedido, ganchos) => processar(pedido, false, ganchos),
    enviarComoOperador: (credencial, pedido, ganchos) => processar(pedido, credencial === CREDENCIAL, ganchos),
    async podeReceber(org, { usuarioId }) {
      const [usuario, p] = await Promise.all([store.getUsuario(org, usuarioId), store.envios.lerPreferencia(org, usuarioId)]);
      return usuario?.ativo === true && !p?.paradoEm && !(p?.pausadoAte && p.pausadoAte > opcoes.agora());
    },
  };
  return {
    porteiro,
    enviadas,
    pedidos,
    /** Solta o que esperava o horário desta pessoa, juntando como o porteiro junta. */
    async soltarAdiadas(org: string, usuarioId: string): Promise<void> {
      const agora = opcoes.agora();
      const saida = await store.envios.prepararSaida(
        org,
        { destino: { tipo: "pessoa", id: usuarioId }, agora, valeAte: new Date(agora.getTime() + 12 * 60 * 60_000) },
        () => ({ tipo: "enviar" }),
        (envios) => ({ texto: envios.slice(0, 3).map((e) => `• ${e.conteudo.assunto}`).join("\n") }),
      );
      if (saida) await entregar(saida.envio, saida.conteudo.texto);
    },
  };
}
