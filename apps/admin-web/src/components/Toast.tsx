"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

type Tom = "success" | "error" | "info";

interface ToastItem {
  id: number;
  tom: Tom;
  titulo: string;
  descricao?: string;
  acao?: { rotulo: string; onClick: () => void };
}

interface ToastApi {
  success: (titulo: string, descricao?: string, acao?: ToastItem["acao"]) => void;
  error: (titulo: string, descricao?: string) => void;
  info: (titulo: string, descricao?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const ICONES = { success: CheckCircle2, error: AlertCircle, info: Info } as const;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [itens, setItens] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const remover = useCallback((id: number) => {
    setItens((atual) => atual.filter((item) => item.id !== id));
  }, []);

  const empurrar = useCallback(
    (item: Omit<ToastItem, "id">) => {
      seq.current += 1;
      const id = seq.current;
      setItens((atual) => [...atual.slice(-3), { ...item, id }]);
      window.setTimeout(() => remover(id), item.tom === "error" ? 9000 : 5000);
    },
    [remover],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (titulo, descricao, acao) =>
        empurrar({ tom: "success", titulo, ...(descricao ? { descricao } : {}), ...(acao ? { acao } : {}) }),
      error: (titulo, descricao) => empurrar({ tom: "error", titulo, ...(descricao ? { descricao } : {}) }),
      info: (titulo, descricao) => empurrar({ tom: "info", titulo, ...(descricao ? { descricao } : {}) }),
    }),
    [empurrar],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-region" aria-live="polite" aria-atomic="false">
        {itens.map((item) => {
          const Icone = ICONES[item.tom];
          return (
            <div key={item.id} className={`toast is-${item.tom}`} role={item.tom === "error" ? "alert" : "status"}>
              <Icone size={15} />
              <div className="toast-body">
                <div className="toast-title">{item.titulo}</div>
                {item.descricao ? <div className="toast-desc">{item.descricao}</div> : null}
                {item.acao ? (
                  <button
                    type="button"
                    className="toast-action"
                    onClick={() => {
                      item.acao?.onClick();
                      remover(item.id);
                    }}
                  >
                    {item.acao.rotulo} →
                  </button>
                ) : null}
              </div>
              <button type="button" className="toast-close" aria-label="Fechar aviso" onClick={() => remover(item.id)}>
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const valor = useContext(ToastContext);
  if (!valor) throw new Error("useToast precisa estar dentro de ToastProvider");
  return valor;
}
