/**
 * Quando uma rotina deve sair (ADR-0024 §3): ocorrências do horário, janela de atraso, faixa do dia e
 * horários liberáveis. Funções puras; quem decide de fato é a reserva no banco.
 */
import { rotinaValeDepoisDe, type AgendamentoOrgRecord, type OcorrenciasPerdidas } from "@maxima/governance-db";
import { cronMatches, parseCron, zonedParts, type ParsedCron } from "./cron.js";

const MINUTO = 60_000;
/** Atraso máximo aceito. Acima disso a ocorrência é perdida. */
export const JANELA_ATRASO_MS = 45 * MINUTO;
/** Mensagem automática só sai das 7h às 19h, no fuso da Organização. */
export const FAIXA_ENVIO = { inicio: 7 * 60, fim: 19 * 60 } as const;
/** Horários que podem ser liberados: 7h00 às 18h15 (18h15 + 45 min de atraso = 19h). */
export const FAIXA_LIBERAVEL = { inicio: 7 * 60, fim: 18 * 60 + 15 } as const;
/** O relógio externo acorda das 7h às 20h45 de Brasília (`vercel.json`). */
export const RELOGIO = { fuso: "America/Sao_Paulo", inicio: 7 * 60, fim: 20 * 60 + 45 } as const;
/** Até onde olhar para trás ao contar ocorrências perdidas. */
const RETROSPECTO_MS = 7 * 24 * 60 * MINUTO;

const minutoDoDia = (instante: Date, fuso: string): number => {
  const p = zonedParts(instante, fuso);
  return p.hour * 60 + p.minute;
};

/** 7h00 (inclusive) até 19h00 (exclusive). */
export function dentroDaFaixaDeEnvio(instante: Date, fusoDaOrg: string): boolean {
  const m = minutoDoDia(instante, fusoDaOrg);
  return m >= FAIXA_ENVIO.inicio && m < FAIXA_ENVIO.fim;
}

/** Ocorrências em `(depoisDe, ate]`, da mais antiga para a mais nova. */
export function ocorrenciasEntre(expr: string | ParsedCron, fuso: string, depoisDe: Date, ate: Date): Date[] {
  const cron = typeof expr === "string" ? parseCron(expr) : expr;
  const out: Date[] = [];
  let t = (Math.floor(depoisDe.getTime() / MINUTO) + 1) * MINUTO;
  while (t <= ate.getTime()) {
    // Hora local fora do horário: pula para o próximo quarto de hora (todo fuso é múltiplo de 15 min).
    if (!cron.hours.has(zonedParts(new Date(t), fuso).hour)) {
      t = (Math.floor(t / (15 * MINUTO)) + 1) * 15 * MINUTO;
      continue;
    }
    if (cronMatches(cron, new Date(t), fuso)) out.push(new Date(t));
    t += MINUTO;
  }
  return out;
}

export interface PlanoDaRotina {
  /** Ocorrência que deve sair agora. */
  enviar: Date | null;
  /** Ocorrências que não vão mais sair. */
  perdidas: OcorrenciasPerdidas | null;
}

/**
 * O que fazer com a rotina em `agora`. Sai só a ocorrência mais recente dentro da janela: depois de uma
 * parada, ninguém recebe a mesma rotina várias vezes seguidas. Fora da faixa do dia, espera.
 */
export function planejarRotina(rotina: AgendamentoOrgRecord, agora: Date, fusoDaOrg: string): PlanoDaRotina {
  const base = rotinaValeDepoisDe(rotina);
  if (!rotina.ativo || rotina.modoEnvio === "bloqueada" || base === null) return { enviar: null, perdidas: null };
  const desde = new Date(Math.max(Date.parse(base), agora.getTime() - RETROSPECTO_MS));
  const previstas = ocorrenciasEntre(rotina.cronExpr, rotina.timezone, desde, agora);
  const naJanela = previstas.filter((p) => agora.getTime() - p.getTime() <= JANELA_ATRASO_MS);
  const atrasadas = previstas.slice(0, previstas.length - naJanela.length);
  const enviar = dentroDaFaixaDeEnvio(agora, fusoDaOrg) ? (naJanela.at(-1) ?? null) : null;
  const descartadas = enviar ? [...atrasadas, ...naJanela.slice(0, -1)] : atrasadas;
  if (descartadas.length === 0) return { enviar, perdidas: null };
  return {
    enviar,
    perdidas: {
      primeira: descartadas[0]!,
      ultima: descartadas.at(-1)!,
      quantidade: descartadas.length,
      motivo: atrasadas.length > 0 ? "atraso" : "substituida",
    },
  };
}

/** Ocorrência que o clique manual atende: a pendente na janela ou, sem ela, a próxima do mesmo dia. */
export function ocorrenciaDoClique(rotina: AgendamentoOrgRecord, agora: Date): Date | null {
  const base = rotinaValeDepoisDe(rotina);
  if (!rotina.ativo || rotina.modoEnvio !== "real" || base === null) return null;
  const desde = new Date(Math.max(Date.parse(base), agora.getTime() - JANELA_ATRASO_MS - 1));
  const pendente = ocorrenciasEntre(rotina.cronExpr, rotina.timezone, desde, agora).at(-1);
  if (pendente) return pendente;
  const hoje = zonedParts(agora, rotina.timezone).day;
  const depoisDe = new Date(Math.max(Date.parse(base), agora.getTime()));
  const proxima = ocorrenciasEntre(rotina.cronExpr, rotina.timezone, depoisDe, new Date(agora.getTime() + 24 * 60 * MINUTO))[0];
  return proxima && zonedParts(proxima, rotina.timezone).day === hoje ? proxima : null;
}

/** Algum horário da rotina cai fora de 7h00–18h15 no fuso da Organização, ou sem nenhum ciclo do relógio na janela de atraso? */
export function horarioForaDaFaixaLiberavel(expr: string, fuso: string, fusoDaOrg: string, agora: Date): boolean {
  const cron = parseCron(expr);
  // Horário de verão muda a diferença entre fusos: confere agora e daqui a seis meses.
  return [agora, new Date(agora.getTime() + 182 * 24 * 60 * MINUTO)].some((ref) => {
    const diferenca = minutoDoDia(ref, fusoDaOrg) - minutoDoDia(ref, fuso);
    const doRelogio = minutoDoDia(ref, RELOGIO.fuso) - minutoDoDia(ref, fuso);
    for (const hora of cron.hours) {
      for (const minuto of cron.minutes) {
        const local = (hora * 60 + minuto + diferenca + 2 * 1440) % 1440;
        if (local < FAIXA_LIBERAVEL.inicio || local > FAIXA_LIBERAVEL.fim) return true;
        const brasilia = (hora * 60 + minuto + doRelogio + 2 * 1440) % 1440;
        if (brasilia < RELOGIO.inicio - JANELA_ATRASO_MS / MINUTO || brasilia > RELOGIO.fim) return true;
      }
    }
    return false;
  });
}
