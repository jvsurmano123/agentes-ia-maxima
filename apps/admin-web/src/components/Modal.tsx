"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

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

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    const anterior = document.activeElement as HTMLElement | null;
    const foco = dialogRef.current?.querySelector<HTMLElement>("[data-autofocus], input, textarea, select");
    foco?.focus();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      anterior?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
