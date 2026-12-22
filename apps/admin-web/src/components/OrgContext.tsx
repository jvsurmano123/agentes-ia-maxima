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
  /** Substitui a Organização editada na lista (nome, ativa, Parâmetros de Metodologia). */
  atualizarOrganizacaoLocal: (org: Organizacao) => void;
  /**
   * Tira da lista a Organização apagada. Se era a ativa, a seleção passa para a
   * Organização interna (ou a primeira restante).
   */
  removerOrganizacaoLocal: (id: string) => void;
  health: HealthStatus;
  /** `live` = mastra-server respondeu via /api/studio; `preview` = dados de demonstração. */
  source: ApiSource;
  healthSource: ApiSource;
  /** Motivo do fallback (ex.: HTTP 502 MASTRA_INACESSIVEL). */
  fallbackReason?: string;
  refreshHealth: () => Promise<void>;
  /** Nível 4 da Máxima: pode mudar chaves, modo de envio e cadastro sensível. */
  nivel4Interno: boolean;
  /** Pedidos de liberação abertos na Organização ativa (contador do menu); `null` quando não deu para ler. */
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
