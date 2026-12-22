"use client";

import type { KeyboardEvent, ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
  count?: number;
}

/** Setas, Home e End no `tablist`; `null` para as outras teclas. */
export function abaPelaTecla(tecla: string, atual: number, total: number): number | null {
  if (tecla === "ArrowRight") return (atual + 1) % total;
  if (tecla === "ArrowLeft") return (atual - 1 + total) % total;
  if (tecla === "Home") return 0;
  if (tecla === "End") return total - 1;
  return null;
}

/** Tabs sublinhadas (Inspector) ou em pílula (filtros de lista, 01). */
export function Tabs<T extends string>({
  tabs,
  active,
  onChange,
  ariaLabel,
  variant = "underline",
  className,
}: {
  tabs: readonly TabItem<T>[];
  active: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  variant?: "underline" | "pill";
  className?: string;
}) {
  const pill = variant === "pill";

  function navegar(event: KeyboardEvent<HTMLDivElement>) {
    const destino = abaPelaTecla(event.key, tabs.findIndex((tab) => tab.id === active), tabs.length);
    if (destino === null) return;
    event.preventDefault();
    onChange(tabs[destino]!.id);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[destino]?.focus();
  }

  return (
    <div className={`${pill ? "pill-tabs" : "utabs"}${className ? ` ${className}` : ""}`} role="tablist" aria-label={ariaLabel} onKeyDown={navegar}>
      {tabs.map((tab) => {
        const selecionada = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={selecionada}
            tabIndex={selecionada ? 0 : -1}
            aria-controls={`tabpanel-${tab.id}`}
            className={`${pill ? "pill-tab" : "utab"}${selecionada ? " is-active" : ""}`}
            onClick={() => onChange(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.count !== undefined ? <span className="pill-count">{tab.count}</span> : null}
            {tab.badge}
          </button>
        );
      })}
    </div>
  );
}
