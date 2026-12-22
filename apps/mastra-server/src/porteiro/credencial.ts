import { GovernanceError } from "@maxima/governance-db";
import type { ContextVariableMap } from "hono";
import type { CredencialOperador } from "./porta.js";

/** Só o que nasceu aqui vale: objeto montado à mão, copiado ou vindo de JSON não está no mapa. */
const emitidas = new WeakMap<CredencialOperador, string>();

/** Chame só em rota do Admin, depois de conferir o nível. Sem operador da equipe identificado, recusa. */
export function credencialDoOperador(c: { get(chave: "operadorResolvido"): ContextVariableMap["operadorResolvido"] }): CredencialOperador {
  const operador = c.get("operadorResolvido");
  if (operador?.tipo !== "equipe") {
    throw new GovernanceError("NAO_AUTORIZADO", "Enviar mensagem pelo Admin exige um operador identificado. Entre com o seu login. Nada foi enviado.");
  }
  const credencial = Object.freeze({}) as CredencialOperador;
  emitidas.set(credencial, operador.ref.userId);
  return credencial;
}

/** Id do operador, ou `null` se a credencial não foi emitida aqui. */
export const operadorDaCredencial = (credencial: CredencialOperador): string | null => emitidas.get(credencial) ?? null;
