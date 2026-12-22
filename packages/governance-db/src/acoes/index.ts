import type { ContextoMemoria, ContextoPostgres } from "../contexto.js";

// biome-ignore lint/suspicious/noEmptyInterface: contrato preenchido pela frente dona do módulo
export interface AcoesStore {}

export function criarAcoesMemoria(_ctx: ContextoMemoria): AcoesStore {
  return {};
}

export function criarAcoesPostgres(_ctx: ContextoPostgres): AcoesStore {
  return {};
}
