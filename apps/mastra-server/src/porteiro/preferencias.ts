import { janelaDaTarde, type HorarioPermitido } from "./contrato.js";

export type ComandoDePreferencia = "parar" | "pausar" | "so_tarde" | "voltar";
export const DIAS_DE_PAUSA = 7;

const FRASES: Readonly<Record<string, ComandoDePreferencia>> = {
  parar: "parar", pausar: "pausar", "so a tarde": "so_tarde", "so de tarde": "so_tarde", voltar: "voltar",
};
/** Sem acento, maiúscula, espaço repetido nem ponto final. Caractere invisível fica, e por isso não casa. */
const frase = (texto: string): string =>
  texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[ \t\r\n\u00a0]+/g, " ").replace(/^ | ?[.!]* ?$/g, "");

/** Só a mensagem inteira vale: "parar o lote 3" é assunto da fazenda. Pergunta também não é comando. */
export const lerPreferencia = (texto: string): ComandoDePreferencia | null => FRASES[frase(texto)] ?? null;

const CONTINUA = "Pedido de liberação e resposta ao que você me perguntar continuam chegando.";
const VOLTAR = "Para receber de novo, escreva *voltar*.";
const hora = (minutos: number): string => {
  const resto = minutos % 60;
  return `${Math.floor(minutos / 60)}h${resto ? String(resto).padStart(2, "0") : ""}`;
};

const confirmarTarde = ({ abre, fecha }: HorarioPermitido): string =>
  fecha - 60 < 12 * 60
    ? `Certo. O horário de mensagens da fazenda fecha às ${hora(fecha)}, então só te mando das ${hora(abre)} às ${hora(fecha)}.`
    : `Certo, só te mando mensagem à tarde, das ${hora(abre)} às ${hora(fecha)}.`;

/** Confirmação na hora. `pausadoAte` e `horario` são os que ficaram gravados. */
export const TEXTOS_DE_PREFERENCIA = {
  parar: () => `Certo, parei de te mandar mensagem por conta própria.\n${CONTINUA}\n${VOLTAR}`,
  pausar: (d: { pausadoAte: Date; fuso: string }) =>
    `Certo, pausei por ${DIAS_DE_PAUSA} dias, até ${d.pausadoAte.toLocaleDateString("pt-BR", { timeZone: d.fuso, day: "2-digit", month: "2-digit" })}.\n${CONTINUA}\nPara voltar antes, escreva *voltar*.`,
  so_tarde: ({ horario }: { horario: HorarioPermitido }) =>
    `${confirmarTarde(janelaDaTarde(horario))}\n${CONTINUA}\nPara voltar ao normal, escreva *voltar*.`,
  voltar: () => "Certo, voltei a te mandar mensagem normalmente.\nPara parar de novo, escreva *parar*, *pausar* ou *só à tarde*.",
};
