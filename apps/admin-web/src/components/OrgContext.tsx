"use client";

import { createContext, useContext } from "react";
import type { Organizacao } from "@maxima/shared-types";
import type { ApiSource, HealthStatus } from "@/lib/types";

export interface OrgContextValue {
  organizacoes: Organizacao[];
  activeOrg: Organizacao;
  activeOrgId: string;
  setActiveOrgId: (id: string) => void;
  registrarOrganizacao: (org: Organizacao) => void;
  health: HealthStatus;
  /** `live` = mastra-server respondeu via /api/studio; `preview` = dados de demonstração. */
  source: ApiSource;
  healthSource: ApiSource;
  /** Motivo do fallback (ex.: HTTP 502 MASTRA_INACESSIVEL). */
  fallbackReason?: string;
  refreshHealth: () => Promise<void>;
  /** Telas Vermelhas abertas na Organização ativa (badge da sidebar). */
  telasAbertas: number | null;
  refreshTelas: () => Promise<void>;
}

export const OrgContext = createContext<OrgContextValue | null>(null);

export function useOrg(): OrgContextValue {
  const valor = useContext(OrgContext);
  if (!valor) {
    throw new Error("useOrg precisa ser usado dentro de Providers");
  }
  return valor;
}
