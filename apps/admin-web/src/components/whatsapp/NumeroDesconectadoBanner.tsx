"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { PhoneOff } from "lucide-react";
import type { NumeroMaxima } from "@maxima/shared-types";
import { useOrg } from "@/components/OrgContext";
import { api } from "@/lib/api";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import { EVENTO_NUMERO_MAXIMA, numeroDesconectado } from "@/lib/whatsapp-grupos";

const INTERVALO_MS = 60_000;

/**
 * Faixa vermelha no shell quando o Número da Máxima está registrado e desconectado: todos os
 * Grupos de Área ficam sem o Max. Consulta a cada 60 s; em erro ou no modo de demonstração,
 * fica em silêncio (mantém a última leitura).
 */
export function NumeroDesconectadoBanner() {
  const { source } = useOrg();
  const pathname = usePathname();
  const [numero, setNumero] = useState<NumeroMaxima | null>(null);
  const ativo = source === "live";

  const consultar = useCallback(async () => {
    const resposta = await api.getNumeroMaxima();
    if (resposta.ok) setNumero(resposta.data);
  }, []);

  useEffect(() => {
    if (ativo) void consultar();
  }, [ativo, consultar]);

  useAtualizacaoPeriodica(consultar, INTERVALO_MS, ativo);

  // A página de WhatsApp avisa logo depois de conectar, desconectar ou reiniciar o número.
  useEffect(() => {
    const aoAtualizar = (event: Event) => {
      const detalhe = (event as CustomEvent<NumeroMaxima | undefined>).detail;
      if (detalhe) setNumero(detalhe);
    };
    window.addEventListener(EVENTO_NUMERO_MAXIMA, aoAtualizar);
    return () => window.removeEventListener(EVENTO_NUMERO_MAXIMA, aoAtualizar);
  }, []);

  if (!ativo || !numeroDesconectado(numero)) return null;

  return (
    <div className="conn-banner wa-banner-numero" role="alert">
      <PhoneOff size={14} />
      <span>
        <strong>O Número da Máxima está desconectado:</strong> todos os grupos estão sem o Max.
      </span>
      {pathname === "/whatsapp" ? null : (
        <Link className="btn btn-sm" href="/whatsapp">
          Conectar no WhatsApp
        </Link>
      )}
    </div>
  );
}
