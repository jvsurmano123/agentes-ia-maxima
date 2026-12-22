import type { ContextoMemoria, ContextoPostgres } from "../contexto.js";

// biome-ignore lint/suspicious/noEmptyInterface: contrato preenchido pela frente dona do módulo
export interface LiberacaoStore {}

export function criarLiberacaoMemoria(_ctx: ContextoMemoria): LiberacaoStore {
  return {};
}

export function criarLiberacaoPostgres(_ctx: ContextoPostgres): LiberacaoStore {
  return {};
}
