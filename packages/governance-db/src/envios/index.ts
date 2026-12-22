import type { ContextoMemoria, ContextoPostgres } from "../contexto.js";

// biome-ignore lint/suspicious/noEmptyInterface: contrato preenchido pela frente dona do módulo
export interface EnviosStore {}

export function criarEnviosMemoria(_ctx: ContextoMemoria): EnviosStore {
  return {};
}

export function criarEnviosPostgres(_ctx: ContextoPostgres): EnviosStore {
  return {};
}
