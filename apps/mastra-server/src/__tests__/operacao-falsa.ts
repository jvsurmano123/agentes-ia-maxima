/**
 * Porteiro, execução e avisos de mentira, com as regras do contrato que as rotas do Admin enxergam: só
 * operador identificado envia, dado sensível não vai a grupo e a mensagem entregue fica no histórico.
 */
import type { InMemoryChannelDriver } from "@maxima/channel-whatsapp";
import { GovernanceError, type GovernanceStore } from "@maxima/governance-db";
import { ehChatDeGrupo } from "@maxima/shared-types";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import type { OperacaoDoAdmin } from "../admin/liberacao-routes.js";
import type { AvisosDeLiberacao, ExecutorDeLiberacao } from "../liberacao/contrato.js";
import { PedidoDeEnvioSchema, type PedidoDeEnvio } from "../porteiro/contrato.js";
import type { CredencialOperador, ResultadoDoPorteiro } from "../porteiro/porta.js";

type Canal = Pick<InMemoryChannelDriver, "sendMessage">;

export function operacaoFalsa(store: GovernanceStore, canal: Canal, { semOperador = false }: { /** Suítes antigas, que chamam o Admin só com o token. */ semOperador?: boolean } = {}) {
  const pedidos: PedidoDeEnvio[] = [];

  async function destinoDe(p: PedidoDeEnvio): Promise<{ sessao: string; chatId: string } | null> {
    const { destino, organizationId } = p;
    if (destino.tipo === "teste") return { sessao: destino.sessionName, chatId: destino.chatId };
    if (destino.tipo === "conversa") {
      const conversa = await store.getWhatsappConversa(organizationId, destino.conversaId, { limit: 1 });
      return conversa && { sessao: conversa.sessionName, chatId: conversa.chatId };
    }
    if (destino.tipo === "pessoa") {
      const u = await store.getUsuario(destino.organizacaoDaPessoa ?? organizationId, destino.usuarioId);
      return u?.ativo ? { sessao: "maxima", chatId: `${u.telefoneWhatsapp}@s.whatsapp.net` } : null;
    }
    return null;
  }

  async function processar(entrada: PedidoDeEnvio): Promise<ResultadoDoPorteiro> {
    const p = PedidoDeEnvioSchema.parse(entrada);
    pedidos.push(p);
    const envioId = randomUUID();
    const destino = await destinoDe(p);
    if (!destino) return { tipo: "bloqueado", envioId, motivo: "destino_invalido" };
    const grupo = ehChatDeGrupo(destino.chatId);
    if (grupo && (p.sensivel || p.classe === "liberacao")) return { tipo: "bloqueado", envioId, motivo: "sensivel_em_grupo" };
    const { providerMessageId } = await canal.sendMessage({ sessionId: destino.sessao, chatId: destino.chatId, text: p.conteudo.texto, correlationId: p.correlationId });
    if (p.classe !== "liberacao") {
      await store.registrarMensagemWhatsapp(p.organizationId, {
        sessionName: destino.sessao,
        chatId: destino.chatId,
        canal: grupo ? "whatsapp_group" : "whatsapp_dm",
        direcao: "outbound_operador",
        providerMessageId,
        correlationId: p.correlationId,
        texto: p.conteudo.texto,
        statusEntrega: "enviada",
      });
    }
    return { tipo: "enviado", envioId, sessao: destino.sessao, providerMessageId: providerMessageId ?? null };
  }

  const porteiro = {
    enviar: vi.fn((p: PedidoDeEnvio) => processar(p)),
    enviarComoOperador: vi.fn((_credencial: CredencialOperador, p: PedidoDeEnvio) => processar(p)),
    podeReceber: vi.fn(async () => true),
    sairAdiadas: vi.fn(),
    repetirRecusadas: vi.fn(),
    aplicando: vi.fn(async () => true),
  } satisfies OperacaoDoAdmin["porteiro"];
  const executor = { executar: vi.fn<ExecutorDeLiberacao["executar"]>(async () => null) };
  const avisos = {
    abertura: vi.fn<AvisosDeLiberacao["abertura"]>(async () => ({ respostaAoSolicitante: "" })),
    decisao: vi.fn<AvisosDeLiberacao["decisao"]>(async () => undefined),
    resultado: vi.fn<AvisosDeLiberacao["resultado"]>(async () => undefined),
    caidos: vi.fn<AvisosDeLiberacao["caidos"]>(async () => undefined),
    reenviar: vi.fn<AvisosDeLiberacao["reenviar"]>(async (org, pedidoId, operadorId) => (await store.liberacao.reservarReenvio(org, pedidoId, operadorId)) !== null),
  };
  const credencial: OperacaoDoAdmin["credencial"] = (c) => {
    if (!semOperador && c.get("operadorResolvido")?.tipo !== "equipe") throw new GovernanceError("NAO_AUTORIZADO", "Enviar exige um operador identificado.");
    return {} as CredencialOperador;
  };
  return { porteiro, executor, avisos, credencial, pedidos };
}
