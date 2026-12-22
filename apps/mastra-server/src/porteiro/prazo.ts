import { RESERVA_ENTREGA_MS } from "@maxima/governance-db";
import { HORARIO_PADRAO } from "./contrato.js";
import { fimDoDia } from "./decidir.js";

/** Fim do dia na Organização. Perto da meia-noite, sobra ao menos o tempo de uma entrega. */
export const valeAtePadrao = (agora: Date, fuso: string | null): Date =>
  new Date(Math.max(fimDoDia(agora, fuso ?? HORARIO_PADRAO.fuso).getTime(), agora.getTime() + RESERVA_ENTREGA_MS));
