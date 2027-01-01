/** Porta única de saída de mensagem ativa (ADR-0020). Fora dela fica só a resposta imediata a quem acabou de escrever. */
import { isUuid } from "@maxima/governance-db";
import { mascararTexto } from "@maxima/shared-types";
import { repetirRecusadas, sairAdiadas } from "./adiadas.js";
import { lerFuso, marcarPessoas, RE_MARCA, pediuSilencio, resolverDestino } from "./contexto.js";
import { HORARIO_PADRAO, PedidoDeEnvioSchema, type PedidoDeEnvio } from "./contrato.js";
import { operadorDaCredencial } from "./credencial.js";
import { entregar, type DepsDoPorteiro } from "./entrega.js";
import { darParecer, origemConhecida } from "./modo.js";
import type { Ganchos, Porteiro, ResultadoDoPorteiro } from "./porta.js";
import { valeAtePadrao } from "./prazo.js";
import { temDadoSensivel } from "./sensivel.js";

export type { DepsDoPorteiro, MensagemEntregue } from "./entrega.js";

export function criarPorteiro(deps: DepsDoPorteiro): Porteiro {
  const { store, now } = deps;

  /** Pedido malformado não vira linha de envio, mas a recusa fica explicada. */
  async function recusar(pedido: PedidoDeEnvio, motivo: string): Promise<ResultadoDoPorteiro> {
    const org = isUuid(pedido?.organizationId) ? await store.getOrganizacao(pedido.organizationId) : null;
    if (org) {
      const texto = (valor: unknown) => (typeof valor === "string" ? mascararTexto(valor).slice(0, 200) : null);
      await store.appendAuditLog(org.id, {
        correlationId: texto(pedido.correlationId)?.trim() || "porteiro:recusa",
        eventType: "porteiro.decisao",
        payload: { envioId: null, classe: texto(pedido.classe), origem: texto(pedido.origem), chave: texto(pedido.chaveIdempotencia), decisao: "bloquear", motivo },
      });
    }
    return { tipo: "bloqueado", envioId: null, motivo };
  }

  async function processar(recebido: PedidoDeEnvio, operadorId: string | null, ganchos?: Ganchos): Promise<ResultadoDoPorteiro> {
    const lido = PedidoDeEnvioSchema.safeParse(recebido);
    if (!lido.success) return recusar(recebido, "conteudo_invalido");
    // Quem chama pode marcar, nunca desmarcar: a porta confere o texto de novo.
    const pedido = { ...lido.data, sensivel: lido.data.sensivel || temDadoSensivel(lido.data.conteudo.texto.replace(RE_MARCA, "(pessoa)")) };
    if ((pedido.classe === "operador_manual") !== (operadorId !== null)) return recusar(pedido, "operador_nao_identificado");
    if (!origemConhecida(pedido.classe, pedido.origem)) return recusar(pedido, "origem_invalida");
    const org = await store.getOrganizacao(pedido.organizationId);
    if (!org) return { tipo: "bloqueado", envioId: null, motivo: "destino_invalido" };

    const destino = await resolverDestino(deps, org, pedido);
    const fuso = lerFuso(org.parametrosMetodologia);
    const { marcadas } = await marcarPessoas(deps, org.id, "", pedido.mencionados ?? [], destino.chatEhGrupo);
    const agora = now();
    const valeAte = pedido.valeAte ?? valeAtePadrao(agora, fuso);
    const { texto, assunto, mediaUrl } = pedido.conteudo;
    const reserva = await store.envios.reservarEnvio(
      org.id,
      {
        chaveIdempotencia: pedido.chaveIdempotencia,
        classe: pedido.classe,
        origem: pedido.origem,
        correlationId: pedido.correlationId,
        destino: destino.registro,
        pessoa: destino.pessoa,
        mencionados: marcadas,
        sensivel: pedido.sensivel,
        nivelMinimo: pedido.nivelMinimo,
        valorReais: pedido.valorReais ?? null,
        referencia: operadorId ? { ...pedido.referencia, operadorId } : (pedido.referencia ?? null),
        conteudo: { texto, ...(assunto ? { assunto } : {}), ...(mediaUrl ? { mediaUrl } : {}) },
        valeAte,
        agora,
      },
      (estado) => {
        const parecer = darParecer(
          pedido,
          {
            operadorAutenticado: operadorId !== null,
            registroAnterior: estado.registroAnterior,
            destino: destino.cadastro,
            chatEhGrupo: destino.chatEhGrupo,
            preferencia: estado.preferencia,
            horario: estado.configuracao.horario ?? HORARIO_PADRAO,
            fuso,
            enviosNaUltimaHora: estado.enviosNaUltimaHora,
          },
          { modo: estado.configuracao.modo, rotinasLigadas: deps.rotinasLigadas() },
          agora,
        );
        return valeAte <= agora ? { ...parecer, decisao: { tipo: "bloquear", motivo: "expirado" } } : parecer;
      },
    );

    const { envio } = reserva;
    switch (reserva.tipo) {
      case "enviar":
        return entregar(deps, { envio, conteudo: reserva.conteudo, pedido, destino, ...(ganchos ? { ganchos } : {}) });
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

  return {
    enviar: (pedido, ganchos) => processar(pedido, null, ganchos),
    async enviarComoOperador(credencial, pedido, ganchos) {
      const operadorId = operadorDaCredencial(credencial);
      return operadorId ? processar(pedido, operadorId, ganchos) : recusar(pedido, "operador_nao_identificado");
    },
    async podeReceber(organizationId, { usuarioId, organizacaoDaPessoa }) {
      const org = await store.getOrganizacao(organizationId);
      if (!org || !isUuid(usuarioId)) return false;
      const { cadastro, pessoa } = await resolverDestino(deps, org, {
        classe: "cobranca",
        destino: { tipo: "pessoa", usuarioId, ...(organizacaoDaPessoa ? { organizacaoDaPessoa } : {}) },
      });
      return cadastro?.tipo === "pessoa" && cadastro.ativo && cadastro.temNumero && !(await pediuSilencio(deps, pessoa!));
    },
    sairAdiadas: (organizationId, haTempo) => sairAdiadas(deps, organizationId, haTempo),
    repetirRecusadas: (organizationId, haTempo) => repetirRecusadas(deps, organizationId, haTempo),
    aplicando: async (organizationId) => (await store.envios.lerConfiguracaoEnvio(organizationId)).modo === "aplicar",
  };
}
