/**
 * Liberação de envio das Rotinas (ADR-0024): lógica pura, testável sem navegador.
 *
 * Regra central: só se libera o que a pessoa viu. O pedido leva a `versao` que veio na prévia,
 * nunca a da lista, e tudo o que faltar ou não conferir conta como "não pode liberar".
 */
import {
  ehRotinaCobranca,
  type AgendamentoResponse,
  type ContagensExecucao,
  type ExecutarAgendamentoResponse,
  type ModoEnvioRotina,
  type PreviaAgendamentoResponse,
  type UltimaOcorrencia,
} from "@maxima/shared-types";
import type { ApiErrorInfo } from "./types";

export type ModoLiberavel = Exclude<ModoEnvioRotina, "bloqueada">;

/** `versao` é obrigatória no tipo para todo modo que não seja `bloqueada`. */
export type PedidoModoEnvio = { modoEnvio: "bloqueada" } | { modoEnvio: ModoLiberavel; versao: string };

/** Rótulos falam de "envio" para não se confundir com Rotina ativa ou pausada. */
export const ESTADOS_ENVIO: Record<ModoEnvioRotina, { rotulo: string; tom: "" | "is-amber" | "is-green" }> = {
  bloqueada: { rotulo: "Envio bloqueado", tom: "" },
  simulacao: { rotulo: "Só simulação", tom: "is-amber" },
  real: { rotulo: "Envio liberado", tom: "is-green" },
};

export const AVISO_TRAVA_GERAL =
  "Liberar não quer dizer que já está saindo. Com a trava geral do servidor desligada, nenhuma rotina roda no horário, nem em simulação. E o envio de verdade ainda depende da proteção de envio desta Organização. Esta tela não mostra o estado das duas.";

/** O que acontece quando chega o horário, juntando pausa e modo de envio. */
export function efeitoNoHorario({ ativo, modoEnvio }: Pick<AgendamentoResponse, "ativo" | "modoEnvio">): string {
  if (!ativo) return "Rotina pausada: não roda no horário.";
  if (modoEnvio === "real") return "Pode enviar sozinha no horário.";
  if (modoEnvio === "simulacao") return "No horário, roda sem enviar, se a trava geral permitir.";
  return "Não envia sozinha.";
}

export type SituacaoPrevia = "erro" | "vazia" | "com_mensagens";

export function situacaoPrevia(previa: PreviaAgendamentoResponse): SituacaoPrevia {
  if (!previa.ok || previa.erro !== undefined) return "erro";
  return previa.mensagens.length === 0 ? "vazia" : "com_mensagens";
}

export type RevisaoRotina =
  | { ok: true; pedido: { modoEnvio: ModoLiberavel; versao: string } }
  | { ok: false; motivo: "previa_com_erro" | "sem_versao" | "mudou"; mensagem: string };

/**
 * Monta o pedido de liberação a partir da prévia vista. A versão da lista serve só para conferir
 * que o horário e o destino mostrados na confirmação são os mesmos que geraram a prévia.
 */
export function prepararLiberacao(
  rotina: Pick<AgendamentoResponse, "versao">,
  previa: PreviaAgendamentoResponse,
  modoEnvio: ModoLiberavel,
): RevisaoRotina {
  if (situacaoPrevia(previa) === "erro") {
    return { ok: false, motivo: "previa_com_erro", mensagem: "A prévia terminou com erro. Corrija a rotina e gere outra prévia para liberar." };
  }
  if (!previa.versao || !rotina.versao) {
    return { ok: false, motivo: "sem_versao", mensagem: "O servidor não informou a versão desta rotina. Sem ela, não dá para liberar." };
  }
  if (previa.versao !== rotina.versao) {
    return { ok: false, motivo: "mudou", mensagem: "A rotina ou o destino mudou depois desta prévia. Gere outra prévia para liberar." };
  }
  return { ok: true, pedido: { modoEnvio, versao: previa.versao } };
}

/** "Grupo com final 1234", a partir do contato que o servidor já mandou mascarado. */
export function rotuloDestinatario({ para, canal }: { para: string; canal: "grupo" | "privado" }): string {
  const tipo = canal === "grupo" ? "Grupo" : "Privado";
  const final = /(\d{1,4})$/.exec(para)?.[1];
  return final ? `${tipo} com final ${final}` : `${tipo}, contato oculto`;
}

export function contarMensagens(total: number): string {
  return total === 0 ? "Nenhuma mensagem" : total === 1 ? "1 mensagem" : `${total} mensagens`;
}

/** Quem recebe, para as confirmações. `destino` é o texto da lista (`resumoDestino`). */
export function quemRecebe(rotina: Pick<AgendamentoResponse, "payload">, destino: string | null): string {
  if (ehRotinaCobranca(rotina.payload)) {
    return "Cada responsável com ação vencendo hoje ou atrasada e, da 3ª cobrança em diante, também o superior. Muda a cada dia.";
  }
  return destino ?? "Destino não identificado";
}

type Tom = "is-green" | "is-amber" | "is-red";

/** Selo do resultado de uma execução. */
export function situacaoExecucao({ ok, contagens }: Pick<ExecutarAgendamentoResponse, "ok" | "contagens">): { rotulo: string; tom: Tom } {
  if (ok) return { rotulo: "Concluída", tom: "is-green" };
  return contagens && contagens.enviadas > 0 ? { rotulo: "Concluída com falhas", tom: "is-amber" } : { rotulo: "Falhou", tom: "is-red" };
}

/** "8 enviadas · 1 com falha": as enviadas sempre aparecem; o resto, só quando houver. */
export function resumoContagens({ enviadas, falhas, incertas, adiadas, excecoes }: ContagensExecucao): string {
  const partes = [enviadas === 1 ? "1 enviada" : `${enviadas} enviadas`];
  if (falhas > 0) partes.push(`${falhas} com falha`);
  if (incertas > 0) partes.push(`${incertas} sem confirmação`);
  if (adiadas > 0) partes.push(adiadas === 1 ? "1 adiada" : `${adiadas} adiadas`);
  if (excecoes > 0) partes.push(excecoes === 1 ? "1 exceção" : `${excecoes} exceções`);
  return partes.join(" · ");
}

const OCORRENCIAS: Partial<Record<UltimaOcorrencia["situacao"], { rotulo: string; tom: Tom }>> = {
  com_falhas: { rotulo: "Concluída com falhas", tom: "is-amber" },
  falhou: { rotulo: "Falhou", tom: "is-red" },
  nao_executada: { rotulo: "Não saiu", tom: "is-red" },
  perdida: { rotulo: "Horário perdido", tom: "is-amber" },
  interrompida: { rotulo: "Interrompida", tom: "is-red" },
  bloqueada: { rotulo: "Bloqueada pelo sistema", tom: "is-amber" },
};

/** O que mostrar na linha da Rotina quando a última ocorrência precisa de atenção. `null` = nada a avisar. */
export function avisoOcorrencia(ultima: UltimaOcorrencia | undefined): { rotulo: string; tom: Tom; detalhe: string } | null {
  const selo = ultima && OCORRENCIAS[ultima.situacao];
  if (!selo) return null;
  const contagens = ultima.contagens && ultima.situacao === "com_falhas" ? resumoContagens(ultima.contagens) : null;
  return { ...selo, detalhe: [contagens, ultima.motivo].filter(Boolean).join(". ") };
}

export interface AvisoEnvio {
  titulo: string;
  mensagem: string;
}

/** O servidor recusou o pedido (4xx) ou não dá para saber o que aconteceu? */
export function recusadoPeloServidor({ status }: ApiErrorInfo): boolean {
  return status !== null && status >= 400 && status < 500 && status !== 408 && status !== 499;
}

/** Falha ao liberar, deixar em simulação ou bloquear. */
export function avisoModoEnvio(erro: ApiErrorInfo, modoEnvio: ModoEnvioRotina): AvisoEnvio & { pedirNovaPrevia: boolean } {
  if (erro.status === 409) {
    return {
      titulo: "A rotina mudou depois da sua revisão",
      mensagem: "Nada foi liberado. Gere outra prévia e confira de novo.",
      pedirNovaPrevia: true,
    };
  }
  if (recusadoPeloServidor(erro)) {
    return {
      titulo: modoEnvio === "bloqueada" ? "O envio não foi bloqueado" : "A rotina não foi liberada",
      mensagem: erro.mensagem,
      pedirNovaPrevia: false,
    };
  }
  return {
    titulo: "Não deu para confirmar a mudança",
    mensagem: "O servidor não respondeu direito. Atualize a lista e confira o estado de envio antes de tentar de novo.",
    pedirNovaPrevia: false,
  };
}

/** Falha no "Executar agora". Sem recusa clara do servidor, a mensagem pode ter saído. */
export function avisoExecucao(erro: ApiErrorInfo): AvisoEnvio {
  if (recusadoPeloServidor(erro)) return { titulo: "A rotina não foi executada", mensagem: erro.mensagem };
  return {
    titulo: "Não deu para confirmar a execução",
    mensagem: "O servidor não respondeu direito e as mensagens podem ter saído. Confira a Auditoria antes de executar de novo.",
  };
}

/** Falha na prévia ou na simulação: nos dois casos, nada foi enviado. */
export function avisoEnsaio(erro: ApiErrorInfo, ensaio: "previa" | "simulacao"): AvisoEnvio {
  const titulo = ensaio === "previa" ? "Não foi possível montar a prévia" : "Não foi possível simular";
  if (recusadoPeloServidor(erro)) return { titulo, mensagem: `${erro.mensagem} Nada foi enviado.` };
  return { titulo, mensagem: "O servidor demorou demais ou não respondeu direito. Nada foi enviado. Tente de novo." };
}
