/** Leitura de expressões cron de 5 campos com fuso horário. */

// ---------------------------------------------------------------------------
// Cron (5 campos: minuto hora dia-do-mês mês dia-da-semana) com timezone
// ---------------------------------------------------------------------------
const FIELD_RANGES: ReadonlyArray<[number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

export class CronParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronParseError";
  }
}

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

function parseField(field: string, [min, max]: [number, number]): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new CronParseError(`Passo inválido em '${part}'.`);
    let lo: number;
    let hi: number;
    if (rangePart === "*" || rangePart === undefined) {
      lo = min;
      hi = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-").map(Number);
      lo = a!;
      hi = b!;
    } else {
      lo = Number(rangePart);
      hi = stepPart === undefined ? lo : max;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
      throw new CronParseError(`Valor fora do intervalo em '${part}' (${min}-${max}).`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): ParsedCron {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new CronParseError(`Expressão cron deve ter 5 campos: '${expr}'.`);
  const [mi, h, dom, mo, dow] = fields.map((f, i) => parseField(f, FIELD_RANGES[i]!));
  if (dow!.has(7)) dow!.add(0);
  return {
    minutes: mi!,
    hours: h!,
    daysOfMonth: dom!,
    months: mo!,
    daysOfWeek: dow!,
    domRestricted: fields[2] !== "*",
    dowRestricted: fields[4] !== "*",
  };
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const formatadores = new Map<string, Intl.DateTimeFormat>();
/** Criar um `Intl.DateTimeFormat` é caro, e o agendador converte centenas de instantes por ciclo. */
function formatador(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatadores.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
      hourCycle: "h23",
    });
    formatadores.set(timeZone, fmt);
  }
  return fmt;
}

export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(formatador(timeZone).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: WEEKDAYS[parts.weekday ?? "Sun"] ?? 0,
  };
}

/** Semântica Vixie: se dia-do-mês e dia-da-semana forem restritos, basta um casar. */
export function cronMatches(expr: string | ParsedCron, date: Date, timeZone = "America/Sao_Paulo"): boolean {
  const cron = typeof expr === "string" ? parseCron(expr) : expr;
  const p = zonedParts(date, timeZone);
  if (!cron.minutes.has(p.minute) || !cron.hours.has(p.hour) || !cron.months.has(p.month)) return false;
  const domOk = cron.daysOfMonth.has(p.day);
  const dowOk = cron.daysOfWeek.has(p.weekday);
  if (cron.domRestricted && cron.dowRestricted) return domOk || dowOk;
  return domOk && dowOk;
}
