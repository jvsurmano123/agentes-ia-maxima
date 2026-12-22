"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiErrorInfo, StudioResult } from "./types";

export interface Leitura<T> {
  dados: T | null;
  /** Com `dados` presentes, quer dizer que a última atualização falhou. */
  erro: ApiErrorInfo | null;
  carregando: boolean;
  recarregar: () => Promise<void>;
}

/** Lê ao montar e sob demanda; resposta atrasada nunca passa por cima da mais nova. `ler` precisa ser estável. */
export function useLeitura<T>(ler: () => Promise<StudioResult<T>>): Leitura<T> {
  const [dados, setDados] = useState<T | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const pedido = useRef(0);

  const recarregar = useCallback(async () => {
    const atual = ++pedido.current;
    setCarregando(true);
    const resposta = await ler();
    if (atual !== pedido.current) return;
    if (resposta.ok) setDados(resposta.data);
    setErro(resposta.ok ? null : resposta.error);
    setCarregando(false);
  }, [ler]);

  useEffect(() => {
    void recarregar();
    return () => {
      pedido.current += 1;
    };
  }, [recarregar]);

  return { dados, erro, carregando, recarregar };
}
