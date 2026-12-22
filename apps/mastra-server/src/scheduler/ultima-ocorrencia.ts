/** O que aconteceu por último com cada rotina, lido da auditoria, para mostrar na lista de Rotinas. */
import type { AuditLogRecord, GovernanceStore } from "@maxima/governance-db";
import { ContagensExecucaoSchema, mascararTexto, type UltimaOcorrencia } from "@maxima/shared-types";

const EVENTOS = [
  "cron.execucao",
  "agendamento.execucao_manual",
  "rotina.simulada",
  "rotina.nao_executada",
  "rotina.perdida",
  "rotina.interrompida",
  "agendamento.modo_alterado",
] as const;

/** Recusa que o administrador precisa ver. As outras (já em execução, já tratada) são o funcionamento normal. */
const RECUSAS: Record<string, string> = {
  desatualizada: "A rotina, o destino ou a área do agente mudou depois da liberação. Confira a prévia e libere de novo.",
  destino_invalido: "O destino ou o número de WhatsApp desta rotina não atende esta Organização. Confira o destino e o número do grupo.",
};

const BLOQUEIOS: Record<string, string> = {
  destino_invalido: RECUSAS.destino_invalido!,
  liberacao_desatualizada: RECUSAS.desatualizada!,
  grupo_criado: "Um grupo novo mudou o destino desta rotina.",
  grupo_alterado: "O grupo que recebe esta rotina mudou.",
  grupo_excluido: "O grupo que recebe esta rotina foi excluído.",
  pessoa_alterada: "O cadastro da pessoa que recebe esta rotina mudou.",
  pessoa_excluida: "A pessoa que recebe esta rotina foi excluída.",
  area_do_agente: "A área do agente mudou.",
  agente_excluido: "O agente desta rotina foi excluído.",
  agente_restaurado: "O agente desta rotina foi restaurado.",
  ajuste_removido: "O ajuste do agente desta rotina foi removido.",
};

function lerEvento({ eventType, payload, criadoEm }: AuditLogRecord): UltimaOcorrencia | null {
  const texto = (chave: string) => (typeof payload[chave] === "string" ? (payload[chave] as string) : null);
  const origem = payload.origem === "manual" || eventType === "agendamento.execucao_manual" ? "manual" : "automatica";
  const base = { em: texto("previstaEm") ?? criadoEm, origem, motivo: null } as const;
  switch (eventType) {
    case "cron.execucao":
    case "agendamento.execucao_manual": {
      const erro = texto("erro");
      const contagens = ContagensExecucaoSchema.safeParse(payload).data;
      const situacao = payload.ok === true ? "concluida" : contagens && contagens.enviadas > 0 ? "com_falhas" : "falhou";
      return { ...base, situacao, motivo: erro && mascararTexto(erro), ...(contagens ? { contagens } : {}) };
    }
    case "rotina.simulada": {
      if (origem === "manual") return null;
      const erro = texto("erro");
      return { ...base, situacao: payload.ok === true ? "simulada" : "falhou", motivo: erro && mascararTexto(erro) };
    }
    case "rotina.nao_executada": {
      const motivo = RECUSAS[texto("motivo") ?? ""];
      return motivo ? { ...base, situacao: "nao_executada", motivo } : null;
    }
    case "rotina.perdida":
      return { ...base, em: texto("ultima") ?? criadoEm, situacao: "perdida", motivo: "O horário passou sem a rotina rodar." };
    case "rotina.interrompida":
      return { ...base, situacao: "interrompida", motivo: payload.envios === 0 ? "O servidor parou no meio. Nada foi enviado." : "O servidor parou no meio. Parte das mensagens pode ter saído." };
    case "agendamento.modo_alterado":
      if (payload.autor !== "sistema") return null;
      return { ...base, situacao: "bloqueada", motivo: BLOQUEIOS[texto("motivo") ?? ""] ?? "O destino ou o agente desta rotina mudou." };
    default:
      return null;
  }
}

/** Por rotina, a mais nova. Rotina sem nada nos últimos 200 registros de cada tipo fica de fora. */
export async function ultimasOcorrencias(store: Pick<GovernanceStore, "listAuditLogs">, organizationId: string): Promise<Map<string, UltimaOcorrencia>> {
  const porTipo = await Promise.all(EVENTOS.map((eventType) => store.listAuditLogs(organizationId, { eventType, limit: 200 })));
  const ultimas = new Map<string, UltimaOcorrencia>();
  const gravadaEm = new Map<string, number>();
  for (const log of porTipo.flat()) {
    const id = log.payload.agendamentoId;
    const em = Date.parse(log.criadoEm);
    if (typeof id !== "string" || em <= (gravadaEm.get(id) ?? -1)) continue;
    const ocorrencia = lerEvento(log);
    if (!ocorrencia) continue;
    ultimas.set(id, ocorrencia);
    gravadaEm.set(id, em);
  }
  return ultimas;
}
