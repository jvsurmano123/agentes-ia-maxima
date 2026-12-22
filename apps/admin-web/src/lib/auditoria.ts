/** Helpers da linha do tempo de Auditoria (agrupamento por dia, categoria e resumo do payload). */
import type { AuditLogView } from "./types";

const FUSO = "America/Sao_Paulo";

export type CategoriaEvento = "guardrail" | "tela_vermelha" | "erro" | "execucao" | "governanca" | "liberacao" | "porteiro" | "outro";

export function categoriaEvento(eventType: string): CategoriaEvento {
  const tipo = eventType.toLowerCase();
  // Antes das palavras soltas: `liberacao.negada` é decisão, não bloqueio de guardrail.
  if (tipo.startsWith("liberacao.")) return "liberacao";
  if (tipo.startsWith("porteiro.")) return "porteiro";
  if (tipo.includes("tela_vermelha") || tipo.includes("tela-vermelha") || tipo.includes("hitl")) return "tela_vermelha";
  if (tipo.includes("guardrail") || tipo.includes("bloque") || tipo.includes("negad") || tipo.includes("nao_autorizado")) {
    return "guardrail";
  }
  if (tipo.includes("erro") || tipo.includes("error") || tipo.includes("falha") || tipo.includes("failed")) return "erro";
  if (
    tipo.includes("execu") ||
    tipo.includes("cron") ||
    tipo.includes("agendamento") ||
    tipo.includes("resposta") ||
    tipo.includes("tool") ||
    tipo.includes("ferramenta")
  ) {
    return "execucao";
  }
  if (
    tipo.includes("concessao") ||
    tipo.includes("papel") ||
    tipo.includes("usuario") ||
    tipo.includes("carteira") ||
    tipo.includes("provedor") ||
    tipo.includes("skill") ||
    tipo.includes("agente")
  ) {
    return "governanca";
  }
  return "outro";
}

/** `YYYY-MM-DD` no fuso de São Paulo. */
export function diaLocal(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "0000-00-00";
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(data)
    .reduce<Record<string, string>>((acc, parte) => ({ ...acc, [parte.type]: parte.value }), {});
  return `${partes.year}-${partes.month}-${partes.day}`;
}

/** "Hoje", "Ontem" ou "qua., 16/12" para um `YYYY-MM-DD`. */
export function rotuloDia(dia: string, agora: Date = new Date()): string {
  const hoje = diaLocal(agora.toISOString());
  const ontem = diaLocal(new Date(agora.getTime() - 86_400_000).toISOString());
  if (dia === hoje) return "Hoje";
  if (dia === ontem) return "Ontem";
  const [ano, mes, d] = dia.split("-").map(Number);
  if (!ano || !mes || !d) return dia;
  const meioDia = new Date(Date.UTC(ano, mes - 1, d, 15));
  return new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, weekday: "short", day: "2-digit", month: "2-digit" }).format(
    meioDia,
  );
}

export interface GrupoDia {
  dia: string;
  rotulo: string;
  itens: AuditLogView[];
}

/** Agrupa por dia local (mais recente primeiro), preservando a ordem decrescente dentro do dia. */
export function agruparPorDia(logs: readonly AuditLogView[], agora: Date = new Date()): GrupoDia[] {
  const ordenados = [...logs].sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
  const grupos = new Map<string, AuditLogView[]>();
  for (const log of ordenados) {
    const dia = diaLocal(log.criadoEm);
    grupos.set(dia, [...(grupos.get(dia) ?? []), log]);
  }
  return [...grupos.entries()].map(([dia, itens]) => ({ dia, rotulo: rotuloDia(dia, agora), itens }));
}

const CHAVES_RESUMO = ["mensagem", "motivo", "resumo", "texto", "resposta", "guard", "toolId", "decisao", "status", "erro"];

/** Uma linha legível a partir do payload (primeira chave descritiva encontrada). */
export function resumoPayload(payload: Record<string, unknown>, limite = 120): string {
  for (const chave of CHAVES_RESUMO) {
    const valor = payload[chave];
    if (typeof valor === "string" && valor.trim().length > 0) {
      const texto = valor.replace(/\s+/g, " ").trim();
      return texto.length > limite ? `${texto.slice(0, limite)}…` : texto;
    }
  }
  const chaves = Object.keys(payload);
  if (chaves.length === 0) return "Sem payload";
  const lista = chaves.slice(0, 4).join(", ");
  return `{ ${lista}${chaves.length > 4 ? ", …" : ""} }`;
}
