"use client";

import { useEffect, useRef } from "react";

/**
 * Rebusca dados em segundo plano: a cada `intervaloMs` enquanto a aba está visível e
 * imediatamente ao voltar para a aba. Ignora chamadas concorrentes e engole falhas (a
 * próxima rodada tenta de novo) — sem toast repetido nem esqueleto piscando.
 */
export function useAtualizacaoPeriodica(atualizar: () => Promise<unknown>, intervaloMs: number, ativo = true): void {
  const atualizarRef = useRef(atualizar);
  atualizarRef.current = atualizar;

  useEffect(() => {
    if (!ativo) return;
    let emVoo = false;
    const rodar = async () => {
      if (emVoo || document.visibilityState !== "visible") return;
      emVoo = true;
      try {
        await atualizarRef.current();
      } catch {
        // silencioso: a próxima rodada tenta de novo
      } finally {
        emVoo = false;
      }
    };
    const timer = window.setInterval(() => void rodar(), intervaloMs);
    const aoVoltar = () => {
      if (document.visibilityState === "visible") void rodar();
    };
    document.addEventListener("visibilitychange", aoVoltar);
    window.addEventListener("focus", aoVoltar);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", aoVoltar);
      window.removeEventListener("focus", aoVoltar);
    };
  }, [intervaloMs, ativo]);
}
