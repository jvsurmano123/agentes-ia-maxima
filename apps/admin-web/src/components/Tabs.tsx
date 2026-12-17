"use client";

import type { ReactNode } from "react";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
  count?: number;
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
  return (
    <div className={`${pill ? "pill-tabs" : "utabs"}${className ? ` ${className}` : ""}`} role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => {
        const selecionada = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={selecionada}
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
