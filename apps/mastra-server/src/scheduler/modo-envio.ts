/**
 * Trava geral das rotinas (ADR-0024 §2, SAA-212). O envio AUTOMÁTICO (dispatcher e follow-up) usa o MENOR
 * entre `MAXIMA_ROTINAS_MODO`, o `modo_envio` da rotina e a Organização (só `real` com o porteiro em `aplicar`).
 * Só `real` envia. "Executar agora" fica fora desta trava.
 */
import type { ModoEnvioRotina } from "@maxima/governance-db";

export const ROTINAS_MODOS = ["desligado", "simulacao", "real"] as const;
export type RotinasModo = (typeof ROTINAS_MODOS)[number];

export interface ModoEfetivoInput {
  /** `MAXIMA_ROTINAS_MODO`; ausente ou inválida já chega como `desligado`. */
  geral: RotinasModo;
  /** `modo_envio` da rotina; `null` só no follow-up, que não é rotina cadastrada. */
  rotina: ModoEnvioRotina | null;
  /** Porteiro da Organização em `aplicar` (SAA-177). Até lá, o runtime passa sempre `false`. */
  porteiroAplicando: boolean;
}

export function modoEfetivo({ geral, rotina, porteiroAplicando }: ModoEfetivoInput): RotinasModo {
  // Valor desconhecido na rotina conta como bloqueada (falha fechada).
  const daRotina: RotinasModo = rotina === null ? "real" : rotina === "simulacao" || rotina === "real" ? rotina : "desligado";
  const modos: RotinasModo[] = [geral, daRotina, porteiroAplicando ? "real" : "simulacao"];
  return ROTINAS_MODOS[Math.min(...modos.map((m) => ROTINAS_MODOS.indexOf(m)))]!;
}
