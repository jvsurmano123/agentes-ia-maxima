"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { ID_GAVETA_NAVEGACAO, abrirGaveta, aoTeclarNaGaveta, estadoInicialGaveta, fecharGaveta } from "@/lib/navegacao-movel";
import { SidebarConteudo } from "./Sidebar";

interface NavegacaoMovelValor { aberta: boolean; alternar: () => void; fechar: () => void; }
const Contexto = createContext<NavegacaoMovelValor | null>(null);

export function useNavegacaoMovel(): NavegacaoMovelValor {
  const valor = useContext(Contexto);
  if (!valor) throw new Error("useNavegacaoMovel precisa de ProvedorNavegacaoMovel");
  return valor;
}

export function ProvedorNavegacaoMovel({ children }: { children: ReactNode }) {
  const [estado, setEstado] = useState(estadoInicialGaveta);
  const alternar = useCallback(() => setEstado((atual) => (atual.aberta ? fecharGaveta() : abrirGaveta())), []);
  const fechar = useCallback(() => setEstado(fecharGaveta()), []);
  return <Contexto.Provider value={{ aberta: estado.aberta, alternar, fechar }}>{children}</Contexto.Provider>;
}

export function BotaoMenuNavegacao() {
  const { aberta, alternar } = useNavegacaoMovel();
  return (
    <button type="button" className="icon-btn mobile-nav-trigger" aria-label="Abrir navegação" aria-expanded={aberta} aria-controls={ID_GAVETA_NAVEGACAO} title="Abrir navegação" onClick={alternar}>
      <Menu size={20} aria-hidden="true" />
    </button>
  );
}

const FOCAVEIS = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function GavetaNavegacao() {
  const { aberta, fechar } = useNavegacaoMovel();
  const pathname = usePathname();
  const painelRef = useRef<HTMLElement>(null);
  const focoAnterior = useRef<HTMLElement | null>(null);
  const rotaAnterior = useRef(pathname);

  useEffect(() => {
    if (!aberta) return;
    focoAnterior.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const app = document.querySelector<HTMLElement>(".app-shell");
    app?.setAttribute("inert", "");
    painelRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      document.body.style.overflow = overflow;
      app?.removeAttribute("inert");
      (focoAnterior.current?.isConnected ? focoAnterior.current : document.querySelector<HTMLElement>(".mobile-nav-trigger"))?.focus();
    };
  }, [aberta]);

  useEffect(() => {
    if (!aberta) return;
    const aoTeclar = (event: KeyboardEvent) => {
      const focaveis = Array.from(painelRef.current?.querySelectorAll<HTMLElement>(FOCAVEIS) ?? []).filter((el) => el.getClientRects().length > 0);
      const ativo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const indice = ativo && painelRef.current?.contains(ativo) ? focaveis.indexOf(ativo) : -1;
      const passo = aoTeclarNaGaveta(event.key, focaveis.length, indice, event.shiftKey);
      if (passo.prevenir) event.preventDefault();
      if (!passo.estado.aberta) fechar();
      else if (passo.moverPara !== null) focaveis[passo.moverPara]?.focus();
    };
    const consulta = window.matchMedia("(max-width: 820px)");
    const aoMudarFaixa = (evento: MediaQueryListEvent) => {
      if (!evento.matches) fechar();
    };
    document.addEventListener("keydown", aoTeclar);
    consulta.addEventListener("change", aoMudarFaixa);
    return () => {
      document.removeEventListener("keydown", aoTeclar);
      consulta.removeEventListener("change", aoMudarFaixa);
    };
  }, [aberta, fechar]);

  useEffect(() => {
    if (rotaAnterior.current !== pathname && aberta) fechar();
    rotaAnterior.current = pathname;
  }, [pathname, aberta, fechar]);

  if (!aberta) return null;

  return (
    <div className="drawer-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) fechar(); }}>
      <aside ref={painelRef} id={ID_GAVETA_NAVEGACAO} className="drawer" role="dialog" aria-modal="true" aria-labelledby="titulo-gaveta" tabIndex={-1}>
        <header className="drawer-header">
          <h2 id="titulo-gaveta" className="drawer-title">Navegação</h2>
          <button type="button" className="icon-btn" data-autofocus aria-label="Fechar navegação" onClick={fechar}><X size={20} aria-hidden="true" /></button>
        </header>
        <div className="drawer-panel" onClick={(event) => { if (event.target instanceof Element && event.target.closest("a[href]")) fechar(); }}>
          <SidebarConteudo />
        </div>
      </aside>
    </div>
  );
}
