"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

/** Diálogos abertos, do mais antigo ao mais recente: só o de cima responde ao teclado. */
const abertos: object[] = [];

const FOCAVEIS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

/** Diálogo mínimo no estilo Linear (06): sombra limpa, padding contido, CTA indigo à direita. */
export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  tabs,
  size = "md",
  bodyClassName,
  bare = false,
}: {
  open: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tabs?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  bodyClassName?: string;
  /** Sem `.modal-body` (conteúdo controla o próprio layout, ex.: Histórico de Versões). */
  bare?: boolean;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // Esc usa sempre o `onClose` atual (ex.: o que recusa fechar durante um envio).
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const marca = {};
    abertos.push(marca);
    const onKeyDown = (event: KeyboardEvent) => {
      const dialogo = dialogRef.current;
      if (!dialogo || abertos[abertos.length - 1] !== marca) return;
      if (event.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const itens = [...dialogo.querySelectorAll<HTMLElement>(FOCAVEIS)].filter((item) => item.getClientRects().length > 0);
      const primeiro = itens[0];
      const ultimo = itens[itens.length - 1];
      if (!primeiro || !ultimo) return;
      const atual = document.activeElement;
      const fora = !atual || !dialogo.contains(atual);
      if (event.shiftKey ? fora || atual === primeiro || atual === dialogo : fora || atual === ultimo) {
        event.preventDefault();
        (event.shiftKey ? ultimo : primeiro).focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    const anterior = document.activeElement as HTMLElement | null;
    const foco = dialogRef.current?.querySelector<HTMLElement>("[data-autofocus], input, textarea, select");
    (foco ?? dialogRef.current)?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      abertos.splice(abertos.indexOf(marca), 1);
      anterior?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`modal is-${size}`}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={typeof title === "string" ? title : undefined}
      >
        <div className="modal-header">
          <div className="grow">
            <h2 className="modal-title">{title}</h2>
            {subtitle ? <p className="modal-subtitle">{subtitle}</p> : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>
        {tabs ? <div className="modal-tabs">{tabs}</div> : null}
        {bare ? children : <div className={`modal-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>{children}</div>}
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}
