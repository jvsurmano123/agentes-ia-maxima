/** Escritório 3D: atividade recente e ao vivo dos agentes de uma Organização. */
import { ehCobrancaDePlanos, GovernanceError } from "@maxima/governance-db";
import { type EscritorioAtendimento, type EscritorioResponse, mascararTexto } from "@maxima/shared-types";
import type { Context, Hono } from "hono";
import type { MaximaRuntime } from "../runtime.js";
import { atendimentoDoPlayground, atendimentoDoWhatsapp } from "./escritorio.js";
import { leituraPermitida, type RequireNivelDeps, requireLeitura } from "./require-nivel.js";

const JANELA_PADRAO_MS = 24 * 60 * 60_000;
const MAX_ATENDIMENTOS = 30;
const MAX_CONVERSAS_PLAYGROUND = 3;

export function registerEscritorioRoutes(
  admin: Hono,
  runtime: MaximaRuntime,
  { nivelDeps, operadorDe }: { nivelDeps: RequireNivelDeps; operadorDe: (c: Context) => string | null },
): void {
  const { store } = runtime;

  /** Turnos do Playground do próprio operador. Turno que usou Organização que ele não lê fica de fora. */
  async function doPlayground(c: Context, orgId: string, desde: number): Promise<EscritorioAtendimento[]> {
    const operador = operadorDe(c);
    if (!operador) return [];
    const podeLer = await leituraPermitida(c, nivelDeps);
    const conversas = (
      await store.listConversasPlayground(orgId, operador, {
        limit: MAX_CONVERSAS_PLAYGROUND,
      })
    ).filter((conversa) => Date.parse(conversa.atualizadoEm) >= desde);
    const turnos = (
      await Promise.all(conversas.map((conversa) => store.getConversaPlayground(orgId, operador, conversa.id)))
    ).flatMap((conversa) => conversa?.turnos ?? []);
    const saida: EscritorioAtendimento[] = [];
    for (const turno of turnos) {
      if (!turno.resposta || Date.parse(turno.enviadoEm) + (turno.duracaoMs ?? 0) < desde) continue;
      const orgs = new Set([turno.resposta.organizationId, turno.resposta.effectiveOrganizationId]);
      let permitido = true;
      for (const org of orgs) if (org && org !== orgId && !(await podeLer(org))) permitido = false;
      if (permitido) saida.push(atendimentoDoPlayground(turno));
    }
    return saida;
  }

  admin.get("/organizacoes/:orgId/escritorio", requireLeitura(nivelDeps, "Ver o escritório"), async (c) => {
    const orgId = c.req.param("orgId");
    if (!(await store.getOrganizacao(orgId))) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    const agora = Date.now();
    const pedido = c.req.query("desde");
    const pedidoMs = pedido ? Date.parse(pedido) : agora - JANELA_PADRAO_MS;
    if (Number.isNaN(pedidoMs)) throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
    const desdeMs = Math.max(pedidoMs, agora - JANELA_PADRAO_MS);
    const desde = new Date(desdeMs).toISOString();

    const [whatsapp, playground, execucoes, agendamentos, telas] = await Promise.all([
      store.listAtendimentosWhatsapp(orgId, {
        desde,
        limit: MAX_ATENDIMENTOS,
      }),
      doPlayground(c, orgId, desdeMs),
      store.listExecucoesRotina(orgId, { desde, limit: 20 }),
      store.listAgendamentos(orgId),
      store.listTelasVermelhas(orgId, { status: "aberta" }),
    ]);
    const rotinas = new Map(agendamentos.map((a) => [a.id, a]));
    const resposta: EscritorioResponse = {
      geradoEm: new Date(agora).toISOString(),
      atendimentos: [...whatsapp.map(atendimentoDoWhatsapp), ...playground]
        .sort((a, b) => Date.parse(a.iniciadoEm) - Date.parse(b.iniciadoEm))
        .slice(-MAX_ATENDIMENTOS),
      rotinas: execucoes.flatMap((e) => {
        const rotina = rotinas.get(e.agendamentoId);
        if (!rotina) return [];
        return [
          {
            id: e.id,
            agenteId: rotina.agentId,
            nome: ehCobrancaDePlanos(rotina.payload) ? "Cobrança dos Planos de Ação" : "Rotina agendada",
            modo: e.modo,
            status: e.status,
            envios: e.envios,
            iniciadaEm: e.reservadaEm,
            finalizadaEm: e.finalizadaEm,
          },
        ];
      }),
      aprovacoes: telas.slice(0, 20).map((t) => ({
        id: t.id,
        agenteId: t.agentId,
        resumo: mascararTexto(t.resumo).slice(0, 200),
        criadaEm: t.criadoEm,
      })),
    };
    return c.json(resposta);
  });
}
