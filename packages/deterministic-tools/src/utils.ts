import { z } from "zod";

/** Arredonda para uma quantidade fixa de casas decimais, evitando -0. */
export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Número finito (rejeita NaN, Infinity e -Infinity). */
export const FiniteNumberSchema = z
  .number()
  .refine((value) => Number.isFinite(value), { message: "Deve ser um número finito" });
