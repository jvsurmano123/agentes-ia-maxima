/**
 * Rotinas (agendamentos): presets amigáveis, validação e descrição PT-BR de expressões
 * cron de 5 campos (`min hora dia-do-mês mês dia-da-semana`), no fuso da Organização.
 */

export const FUSO_PADRAO = "America/Sao_Paulo";

export interface PresetRotina {
  id: string;
  rotulo: string;
  cron: string;
}

export const PRESETS_ROTINA: readonly PresetRotina[] = [
  { id: "diario-0700", rotulo: "Todo dia às 07:00", cron: "0 7 * * *" },
  { id: "uteis-0800", rotulo: "Dias úteis às 08:00", cron: "0 8 * * 1-5" },
  { id: "segunda-0900", rotulo: "Toda segunda às 09:00", cron: "0 9 * * 1" },
  { id: "sexta-1700", rotulo: "Toda sexta às 17:00", cron: "0 17 * * 5" },
  { id: "diario-1800", rotulo: "Todo dia às 18:00", cron: "0 18 * * *" },
  { id: "mensal-0800", rotulo: "Todo dia 1º às 08:00", cron: "0 8 1 * *" },
  { id: "hora-em-hora", rotulo: "A cada hora", cron: "0 * * * *" },
];

export const PRESET_PERSONALIZADO = "personalizado";

/** Preset que corresponde exatamente à expressão (espaços normalizados), se houver. */
export function presetDaExpressao(expr: string): PresetRotina | null {
  const normalizada = normalizarCron(expr);
  return PRESETS_ROTINA.find((preset) => preset.cron === normalizada) ?? null;
}

export function normalizarCron(expr: string): string {
  return expr.trim().split(/\s+/).join(" ");
}

interface LimitesCampo {
  nome: string;
  min: number;
  max: number;
}

const CAMPOS: readonly LimitesCampo[] = [
  { nome: "minuto", min: 0, max: 59 },
  { nome: "hora", min: 0, max: 23 },
  { nome: "dia do mês", min: 1, max: 31 },
  { nome: "mês", min: 1, max: 12 },
  { nome: "dia da semana", min: 0, max: 7 },
];

function validarParte(parte: string, limites: LimitesCampo): string | null {
  const [base, passo, ...resto] = parte.split("/");
  if (resto.length > 0 || base === undefined || base.length === 0) return `${limites.nome}: "${parte}" inválido`;
  if (passo !== undefined && !/^[1-9]\d*$/.test(passo)) return `${limites.nome}: passo "/${passo}" inválido`;
  if (base === "*") return null;
  const intervalo = /^(\d+)(?:-(\d+))?$/.exec(base);
  if (!intervalo) return `${limites.nome}: "${parte}" inválido (use números, *, -, / e vírgula)`;
  const inicio = Number(intervalo[1]);
  const fim = intervalo[2] !== undefined ? Number(intervalo[2]) : inicio;
  if (inicio < limites.min || fim > limites.max) {
    return `${limites.nome} fora do intervalo ${limites.min}–${limites.max}`;
  }
  if (fim < inicio) return `${limites.nome}: intervalo "${base}" invertido`;
  return null;
}

/** `null` quando válida; senão, a mensagem PT-BR do primeiro problema encontrado. */
export function validarCron(expr: string): string | null {
  const campos = normalizarCron(expr).split(" ").filter(Boolean);
  if (campos.length !== 5) {
    return "Use 5 campos separados por espaço: minuto hora dia-do-mês mês dia-da-semana.";
  }
  for (let indice = 0; indice < 5; indice += 1) {
    const valor = campos[indice]!;
    for (const parte of valor.split(",")) {
      const erro = validarParte(parte, CAMPOS[indice]!);
      if (erro) return `Expressão inválida — ${erro}.`;
    }
  }
  return null;
}

const NOMES_DIA = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"] as const;
const NOMES_MES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
] as const;

function doisDigitos(valor: number): string {
  return String(valor).padStart(2, "0");
}

function listaNumeros(campo: string): number[] | null {
  if (!/^\d+(,\d+)*$/.test(campo)) return null;
  return campo.split(",").map(Number);
}

function juntar(itens: string[]): string {
  if (itens.length <= 1) return itens.join("");
  return `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}`;
}

function descreverDiasSemana(campo: string): string | null {
  if (campo === "*") return null;
  if (campo === "1-5") return "Dias úteis";
  if (campo === "0,6" || campo === "6,0" || campo === "6,7") return "Fins de semana";
  const intervalo = /^(\d)-(\d)$/.exec(campo);
  if (intervalo) {
    const inicio = Number(intervalo[1]) % 7;
    const fim = Number(intervalo[2]) % 7;
    return `De ${NOMES_DIA[inicio]} a ${NOMES_DIA[fim]}`;
  }
  const numeros = listaNumeros(campo);
  if (!numeros) return null;
  const nomes = numeros.map((n) => NOMES_DIA[n % 7]!);
  if (nomes.length === 1) {
    const nome = nomes[0]!;
    const fds = nome === "sábado" || nome === "domingo";
    return `${fds ? "Todo" : "Toda"} ${fds ? nome : `${nome}-feira`}`;
  }
  const texto = juntar(nomes);
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function descreverHorarios(minuto: string, hora: string): string | null {
  const minutos = listaNumeros(minuto);
  const horas = listaNumeros(hora);
  if (!minutos || !horas || minutos.length * horas.length > 6) return null;
  const horarios = horas.flatMap((h) => minutos.map((m) => `${doisDigitos(h)}:${doisDigitos(m)}`));
  return `às ${juntar(horarios)}`;
}

/**
 * Descrição curta e legível da expressão cron (PT-BR). Expressões que fogem dos padrões
 * comuns recebem "Cron personalizado · <expr>".
 */
export function descreverCron(expr: string): string {
  const normalizada = normalizarCron(expr);
  if (validarCron(normalizada)) return `Expressão inválida · ${normalizada}`;
  const [minuto, hora, diaMes, mes, diaSemana] = normalizada.split(" ") as [string, string, string, string, string];

  // Frequências sub-diárias
  const passoMinuto = /^\*\/(\d+)$/.exec(minuto);
  if (passoMinuto && hora === "*" && diaMes === "*" && mes === "*" && diaSemana === "*") {
    return Number(passoMinuto[1]) === 1 ? "A cada minuto" : `A cada ${passoMinuto[1]} minutos`;
  }
  if (minuto === "*" && hora === "*" && diaMes === "*" && mes === "*" && diaSemana === "*") return "A cada minuto";
  if (/^\d+$/.test(minuto) && diaMes === "*" && mes === "*" && diaSemana === "*") {
    if (hora === "*") return Number(minuto) === 0 ? "A cada hora" : `A cada hora, no minuto ${doisDigitos(Number(minuto))}`;
    const passoHora = /^\*\/(\d+)$/.exec(hora);
    if (passoHora) return `A cada ${passoHora[1]} horas, no minuto ${doisDigitos(Number(minuto))}`;
  }

  const horarios = descreverHorarios(minuto, hora);
  if (!horarios) return `Cron personalizado · ${normalizada}`;

  if (mes !== "*") {
    const meses = listaNumeros(mes);
    const dias = listaNumeros(diaMes);
    if (meses && dias && diaSemana === "*" && meses.length === 1 && dias.length === 1) {
      return `Todo ${dias[0]} de ${NOMES_MES[meses[0]! - 1]} ${horarios}`;
    }
    return `Cron personalizado · ${normalizada}`;
  }

  if (diaMes !== "*") {
    const dias = listaNumeros(diaMes);
    if (!dias || diaSemana !== "*") return `Cron personalizado · ${normalizada}`;
    const rotulo = dias.map((dia) => (dia === 1 ? "1º" : String(dia)));
    return `Todo dia ${juntar(rotulo)} do mês ${horarios}`;
  }

  const semana = descreverDiasSemana(diaSemana);
  if (diaSemana !== "*" && semana === null) return `Cron personalizado · ${normalizada}`;
  return `${semana ?? "Todo dia"} ${horarios}`;
}

/** Fusos mais usados pelas Organizações (o campo aceita qualquer IANA válido). */
export const FUSOS_COMUNS: readonly string[] = [
  "America/Sao_Paulo",
  "America/Cuiaba",
  "America/Campo_Grande",
  "America/Manaus",
  "America/Porto_Velho",
  "America/Belem",
  "America/Fortaleza",
  "America/Recife",
  "UTC",
];

export function fusoValido(fuso: string): boolean {
  try {
    new Intl.DateTimeFormat("pt-BR", { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
}
