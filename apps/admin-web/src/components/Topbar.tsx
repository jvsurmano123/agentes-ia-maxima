"use client";

import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { ChevronRight, RefreshCw, WifiOff } from "lucide-react";
import { useOrg } from "./OrgContext";
import { iniciaisOrg } from "./Sidebar";
import { BotaoMenuNavegacao } from "./NavegacaoMovel";

export interface Crumb {
  label: ReactNode;
  href?: string;
}

/**
 * Barra superior de 44px (Linear): `Organização › Seção › …` + ações à direita.
 * Mostra o banner vermelho quando o mastra-server não responde via /api/studio.
 */
export function Topbar({ crumbs, actions }: { crumbs: readonly Crumb[]; actions?: ReactNode }) {
  const { activeOrg, source, fallbackReason } = useOrg();
  return (
    <>
      <header className="topbar">
        <BotaoMenuNavegacao />
        <nav className="crumbs" aria-label="Trilha de navegação">
          <Link href="/" className="crumb is-link">
            <span className={`ws-avatar${activeOrg.tipo === "cliente" ? " is-cliente" : ""}`} aria-hidden="true">
              {iniciaisOrg(activeOrg.nome)}
            </span>
            <span className="truncate">{activeOrg.nome}</span>
          </Link>
          {crumbs.map((crumb, indice) => {
            const ultimo = indice === crumbs.length - 1;
            return (
              <Fragment key={indice}>
                <ChevronRight size={13} className="crumb-sep" aria-hidden="true" />
                {crumb.href && !ultimo ? (
                  <Link
                    href={crumb.href}
                    className="crumb is-link"
                    title={typeof crumb.label === "string" ? crumb.label : undefined}
                  >
                    <span className="truncate">{crumb.label}</span>
                  </Link>
                ) : (
                  <span className="crumb truncate" aria-current={ultimo ? "page" : undefined}>
                    {crumb.label}
                  </span>
                )}
              </Fragment>
            );
          })}
        </nav>
        {actions ? <div className="topbar-actions">{actions}</div> : null}
      </header>
      {source === "preview" ? (
        <div className="conn-banner" role="alert">
          <WifiOff size={14} />
          <span>
            <strong>mastra-server indisponível via /api/studio.</strong> Algumas páginas mostram dados de demonstração.
            Criar, editar e apagar ficam bloqueados até a conexão voltar.
            {fallbackReason ? <span className="text-3"> ({fallbackReason})</span> : null}
          </span>
          <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
            <RefreshCw size={12} /> Reconectar
          </button>
        </div>
      ) : null}
    </>
  );
}

/** Página padrão: Topbar fixa + área rolável. */
export function PageFrame({
  crumbs,
  actions,
  children,
  bar,
}: {
  crumbs: readonly Crumb[];
  actions?: ReactNode;
  children: ReactNode;
  /** Barra secundária (filtros/tabs) fixa abaixo da Topbar. */
  bar?: ReactNode;
}) {
  return (
    <>
      <Topbar crumbs={crumbs} actions={actions} />
      {bar ? <div className="view-bar">{bar}</div> : null}
      <div className="canvas-scroll">{children}</div>
    </>
  );
}
