import { ehChatDeGrupo } from "@maxima/shared-types";
import { CLASSES_DE_ENVIO, PedidoDeEnvioSchema } from "./contrato.js";
import type { ClasseDeEnvio, ContextoDeEnvio, DecisaoDoPorteiro, HorarioPermitido } from "./contrato.js";
import type { MotivoBloqueio, PedidoDeEnvio } from "./contrato.js";

const MAX_ENVIOS_POR_HORA = 10;
const VALIDADE_DO_ADIADO_MS = 7 * 24 * 60 * 60 * 1000;
const MEIO_DIA = 12 * 60;

/** Menor número sai primeiro (ADR-0020 §3.7). */
export const prioridadeNaFila = (classe: ClasseDeEnvio): number => CLASSES_DE_ENVIO.indexOf(classe);

/** Decide se uma mensagem ativa sai, espera ou é bloqueada. A primeira checagem que decide encerra (ADR-0020 §3). */
export function decidirEnvio(pedido: PedidoDeEnvio, contexto: ContextoDeEnvio, agora: Date): DecisaoDoPorteiro {
  if (!PedidoDeEnvioSchema.safeParse(pedido).success) return bloquear("conteudo_invalido");
  const { classe } = pedido;
  const manual = classe === "operador_manual";
  if (manual && !contexto.operadorAutenticado) return bloquear("conteudo_invalido");

  const anterior = contexto.registroAnterior;
  if (anterior?.modo === "aplicar") {
    if (anterior.decisao !== "adiar") return { tipo: "duplicado", decisaoOriginalId: anterior.id };
    if (agora.getTime() - anterior.adiadoDesde.getTime() >= VALIDADE_DO_ADIADO_MS) return bloquear("expirado");
  }

  const recusa = recusaDoDestino(pedido, contexto);
  if (recusa) return bloquear(recusa);

  const { horario, preferencia } = contexto;
  const isenta = manual || classe === "liberacao" || classe === "liberacao_relogio";
  if (!isenta && pedido.destino.tipo === "pessoa" && preferencia) {
    if (preferencia.paradoEm) return bloquear("pessoa_pediu_parar");
    if (preferencia.pausadoAte && preferencia.pausadoAte > agora) return bloquear("pessoa_pausou");
    const tarde = { ...horario, abre: Math.max(horario.abre, MEIO_DIA) };
    const ate = preferencia.soTarde && proximaAbertura(tarde, agora);
    if (ate) return { tipo: "adiar", ate, motivo: "preferencia_pessoa" };
  }

  if (!manual && classe !== "liberacao") {
    const ate = proximaAbertura(horario, agora);
    if (ate) return { tipo: "adiar", ate, motivo: "fora_do_horario" };
  }

  if (!isenta && contexto.enviosNaUltimaHora >= MAX_ENVIOS_POR_HORA) return bloquear("freio_anti_defeito");
  return { tipo: "enviar" };
}

const bloquear = (motivo: MotivoBloqueio): DecisaoDoPorteiro => ({ tipo: "bloquear", motivo });

function recusaDoDestino(pedido: PedidoDeEnvio, contexto: ContextoDeEnvio): MotivoBloqueio | null {
  const { classe, destino } = pedido;
  const cadastro = contexto.destino;
  if (!cadastro || cadastro.tipo !== destino.tipo) return "destino_invalido";
  if (destino.tipo === "teste" && pedido.origem !== "admin:whatsapp-teste") return "destino_invalido";
  if (!cadastro.ativo) return "destino_inativo";
  if (cadastro.tipo === "pessoa") {
    if (!cadastro.temNumero) return "destino_invalido";
    if (cadastro.nivel < pedido.nivelMinimo) return "sem_permissao";
  }
  const soPrivado = pedido.sensivel || classe === "liberacao" || classe === "liberacao_relogio";
  // Vale o chat que recebe, não o tipo do destino: conversa e teste também podem ser de grupo.
  // Contexto sem a informação conta como grupo.
  const emGrupo =
    contexto.chatEhGrupo !== false || cadastro.tipo === "grupo" || (destino.tipo === "teste" && ehChatDeGrupo(destino.chatId));
  return emGrupo && soPrivado ? "sensivel_em_grupo" : null;
}

/** `null` se a janela está aberta; senão, o próximo instante de abertura no fuso da Organização. */
function proximaAbertura({ abre, fecha, fuso }: HorarioPermitido, agora: Date): Date | null {
  const local = new Date(relogioLocal(agora.getTime(), fuso));
  const minuto = local.getUTCHours() * 60 + local.getUTCMinutes();
  if (minuto >= abre && minuto < fecha) return null;
  const dia = local.getUTCDate() + (minuto < abre ? 0 : 1);
  return instanteNoFuso(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), dia, 0, abre), fuso);
}

/** Meia-noite que encerra o dia de `agora` no fuso. */
export function fimDoDia(agora: Date, fuso: string): Date {
  const local = new Date(relogioLocal(agora.getTime(), fuso));
  return instanteNoFuso(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1), fuso);
}

/** Instante em que o relógio de parede do fuso mostra `alvo` (escrito como se fosse UTC). */
function instanteNoFuso(alvo: number, fuso: string): Date {
  // A segunda conta corrige a diferença de fuso quando o horário de verão muda no caminho.
  const estimado = 2 * alvo - relogioLocal(alvo, fuso);
  return new Date(estimado + alvo - relogioLocal(estimado, fuso));
}

/** Data e hora de parede no fuso, como se fossem UTC. O formato `sv-SE` é "AAAA-MM-DD HH:mm:ss". */
const relogioLocal = (instante: number, fuso: string): number =>
  Date.parse(`${new Date(instante).toLocaleString("sv-SE", { timeZone: fuso }).replace(" ", "T")}Z`);
