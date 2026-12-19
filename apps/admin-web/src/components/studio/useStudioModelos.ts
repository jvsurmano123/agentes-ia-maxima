"use client";

import { useEffect, useState } from "react";
import type { StudioModelosResponse } from "@maxima/shared-types";
import { useOrg } from "@/components/OrgContext";
import { api } from "@/lib/api";

/**
 * Modelos da Central de IA para o Studio (conexões ativas e o que o "Padrão da plataforma" usa).
 * `null` enquanto carrega, offline ou com servidor antigo: o seletor cai no catálogo fixo.
 */
export function useStudioModelos(): StudioModelosResponse | null {
  const { activeOrg, source } = useOrg();
  const [dados, setDados] = useState<StudioModelosResponse | null>(null);

  useEffect(() => {
    if (source !== "live") {
      setDados(null);
      return;
    }
    let ativo = true;
    void api.getStudioModelos(activeOrg.id).then((resposta) => {
      if (ativo) setDados(resposta.ok ? resposta.data : null);
    });
    return () => {
      ativo = false;
    };
  }, [activeOrg.id, source]);

  return dados;
}
