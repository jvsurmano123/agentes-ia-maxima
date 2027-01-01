/** Pedidos ao gestor que ninguém da fazenda pode responder. Somem da lista quando são respondidos ou acham gestor. */
import { acaoAberta, type GovernanceStore } from "@maxima/governance-db";
import type { ExcecaoCobranca } from "@maxima/shared-types";
import { limparCampo } from "../conversa/texto.js";
import { codigoDaAcao, codigoDoPedido } from "./comandos.js";
import { chaveDoAvisoAMaxima, gestorResponde } from "./servico.js";

export async function excecoesDePedidos({ store }: { store: GovernanceStore }, organizationId: string): Promise<ExcecaoCobranca[]> {
  const abertos = await store.acoes.listarPedidos(organizationId, { status: "aberto" });
  if (abertos.length === 0) return [];
  const [usuarios, planos, detalhes, avisos] = await Promise.all([
    store.listUsuarios(organizationId),
    store.acoes.listarRetratos(organizationId),
    store.acoes.detalhes(organizationId, [...new Set(abertos.map((p) => p.planoId))], new Date(abertos[0]!.criadoEm)),
    store.envios.listarEnvios(organizationId, { classes: ["aviso_sistema"], entregas: ["aceita"], limite: 200 }),
  ]);
  const saida: ExcecaoCobranca[] = [];
  for (const p of abertos) {
    if (p.gestorId !== null && (await gestorResponde(store, p, usuarios))) continue;
    const acao = planos.find((x) => x.id === p.planoId)?.acoes.find((a) => a.id === p.acaoId);
    const codigo = detalhes.find((d) => d.planoId === p.planoId && d.acaoId === p.acaoId)?.codigo;
    if (!acao || !acaoAberta(acao) || codigo === undefined) continue;
    saida.push({
      id: p.id,
      acao: `${codigoDoPedido(p.codigo)} · ${codigoDaAcao(codigo)} · ${limparCampo(acao.oQue, 180)}`,
      responsavel: limparCampo(usuarios.find((u) => u.id === p.solicitanteId)?.nome ?? acao.quem.nome, 120),
      motivo: "pedido_sem_gestor",
      subiuPara: avisos.some((e) => e.chaveIdempotencia.startsWith(chaveDoAvisoAMaxima(p.id))) ? "equipe Máxima" : null,
      em: p.criadoEm,
      usuarioId: p.solicitanteId,
    });
  }
  return saida;
}
