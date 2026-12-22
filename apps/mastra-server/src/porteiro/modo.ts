import type { DecisaoDeEnvio, ModoEnvio, ParecerDeEnvio } from "@maxima/governance-db";
import { HORARIO_PADRAO } from "./contrato.js";
import type { ClasseDeEnvio, ContextoDeEnvio, PedidoDeEnvio } from "./contrato.js";
import { decidirEnvio } from "./decidir.js";

/** De onde cada classe pode vir. Trabalho sem origem conhecida não sai. */
export const ORIGENS_POR_CLASSE: Readonly<Record<ClasseDeEnvio, readonly string[]>> = {
  liberacao: ["liberacao:"],
  liberacao_relogio: ["liberacao:"],
  operador_manual: ["admin:"],
  aviso_sistema: ["pedido-agente:", "acao:", "aviso:", "cadastro:", "liberacao:"],
  cobranca: ["cobranca:"],
  follow_up: ["follow_up:"],
  rotina: ["rotina:"],
};
export const origemConhecida = (classe: ClasseDeEnvio, origem: string): boolean =>
  ORIGENS_POR_CLASSE[classe].some((prefixo) => origem.startsWith(prefixo) && /\S/.test(origem.slice(prefixo.length)));

/** Só saem com a Organização em `aplicar` e as rotinas ligadas no servidor. */
export const dependeDoModo = (classe: ClasseDeEnvio): boolean => classe === "rotina" || classe === "cobranca" || classe === "follow_up";
const usaHorario = (classe: ClasseDeEnvio): boolean => classe !== "operador_manual" && classe !== "liberacao";

/** `null` no fuso: preenchido e inválido. */
export type ContextoDaPorta = Omit<ContextoDeEnvio, "horario"> & { horario: { abre: number; fecha: number }; fuso: string | null };

const DIA_INTEIRO = { ...HORARIO_PADRAO, abre: 0, fecha: 24 * 60 };

function semHorarioNemFreio(pedido: PedidoDeEnvio, contexto: ContextoDaPorta, agora: Date): DecisaoDeEnvio {
  const { fuso, horario, ...resto } = contexto;
  // "Só à tarde" vale em qualquer modo, com a janela que a confirmação prometeu. Sem fuso, não há como contar a hora.
  const soTarde = fuso !== null && resto.preferencia?.soTarde === true;
  const preferencia = resto.preferencia && { ...resto.preferencia, soTarde };
  const daPessoa = soTarde && pedido.destino.tipo === "pessoa";
  const decisao = decidirEnvio(pedido, { ...resto, preferencia, horario: daPessoa ? { ...horario, fuso } : DIA_INTEIRO, enviosNaUltimaHora: 0 }, agora);
  return decisao.tipo === "enviar" && fuso === null && usaHorario(pedido.classe) ? { tipo: "bloquear", motivo: "fuso_invalido" } : decisao;
}

function regraInteira(pedido: PedidoDeEnvio, contexto: ContextoDaPorta, agora: Date): DecisaoDeEnvio {
  const { fuso, horario, ...resto } = contexto;
  if (fuso === null && usaHorario(pedido.classe)) return semHorarioNemFreio(pedido, contexto, agora);
  return decidirEnvio(pedido, { ...resto, horario: { ...horario, fuso: fuso ?? HORARIO_PADRAO.fuso } }, agora);
}

/** O que vale para esta mensagem, pelo modo da Organização e pela classe (ADR-0020 §7 e ADR-0024 §2). */
export function darParecer(
  pedido: PedidoDeEnvio,
  contexto: ContextoDaPorta,
  { modo, rotinasLigadas }: { modo: ModoEnvio; rotinasLigadas: boolean },
  agora: Date,
): ParecerDeEnvio {
  const calculada = regraInteira(pedido, contexto, agora);
  if (dependeDoModo(pedido.classe)) return { efetivo: modo === "aplicar" && rotinasLigadas, decisao: calculada };
  if (pedido.classe !== "aviso_sistema" || modo === "aplicar") return { efetivo: true, decisao: calculada };
  // Em `registrar` o aviso sai como sempre saiu: horário da Organização, freio e nível só são medidos.
  const decisao = semHorarioNemFreio({ ...pedido, nivelMinimo: 0 }, contexto, agora);
  const igual = JSON.stringify(decisao) === JSON.stringify(calculada);
  return { efetivo: true, decisao, ...(igual ? {} : { calculada }) };
}
