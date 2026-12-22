import { diaCurto, frase, relogioDeParede } from "../conversa/texto.js";
import type { HorarioPermitido } from "./contrato.js";

export type ComandoDePreferencia = "parar" | "pausar" | "so_tarde" | "voltar";
export const DIAS_DE_PAUSA = 7;

const FRASES: Readonly<Record<string, ComandoDePreferencia>> = {
  PARAR: "parar", PAUSAR: "pausar", "SO A TARDE": "so_tarde", "SO DE TARDE": "so_tarde", VOLTAR: "voltar",
};

/** Só a mensagem inteira vale: "parar o lote 3" é assunto da fazenda. Pergunta também não é comando. */
export const lerPreferencia = (texto: string): ComandoDePreferencia | null =>
  /\?\s*$/.test(texto) ? null : FRASES[frase(texto)] ?? null;

const CONTINUA = "Pedido de liberação e resposta ao que você me perguntar continuam chegando.";
const VOLTAR = "Para receber de novo, escreva *voltar*.";
const hora = (minutos: number): string => {
  const resto = minutos % 60;
  return `${Math.floor(minutos / 60)}h${resto ? String(resto).padStart(2, "0") : ""}`;
};

/** Confirmação na hora. `pausadoAte` e `horario` são os que ficaram gravados. */
export const TEXTOS_DE_PREFERENCIA = {
  parar: () => `Certo, parei de te mandar mensagem por conta própria.\n${CONTINUA}\n${VOLTAR}`,
  pausar: (d: { pausadoAte: Date; fuso: string }) =>
    `Certo, pausei por ${DIAS_DE_PAUSA} dias, até ${diaCurto(relogioDeParede(d.pausadoAte, d.fuso).dia)}.\n${CONTINUA}\nPara voltar antes, escreva *voltar*.`,
  so_tarde: (d: { horario: HorarioPermitido }) =>
    `Certo, só te mando mensagem à tarde, das 12h às ${hora(d.horario.fecha)}.\n${CONTINUA}\nPara voltar ao normal, escreva *voltar*.`,
  voltar: () => "Certo, voltei a te mandar mensagem normalmente.\nPara parar de novo, escreva *parar*, *pausar* ou *só à tarde*.",
};
