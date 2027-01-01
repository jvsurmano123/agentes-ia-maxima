"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Bot,
  Building,
  Building2,
  CalendarClock,
  Check,
  ChevronDown,
  FlaskConical,
  Inbox,
  LayoutGrid,
  MessageCircle,
  MessagesSquare,
  Moon,
  Plug,
  ScrollText,
  Send,
  ShieldAlert,
  Sun,
  Wrench,
} from "lucide-react";
import { ROTULOS_TIPO_ORGANIZACAO } from "@/lib/labels";
import { OperadorMenu } from "./OperadorMenu";
import { useOrg } from "./OrgContext";
import { useTheme } from "./ThemeToggle";

interface NavItem {
  href: string;
  label: string;
  icon: typeof LayoutGrid;
  /** Prefixos adicionais que mantêm o item ativo (ex.: Inspector em /agentes/:id). */
  match?: readonly string[];
  contador?: "telas";
}

const NAV_GROUPS: ReadonlyArray<{ label: string; items: readonly NavItem[] }> = [
  {
    label: "Operação",
    items: [
      { href: "/", label: "Visão Geral", icon: LayoutGrid },
      { href: "/escritorio", label: "Escritório 3D", icon: Building },
      { href: "/conversas", label: "Conversas WhatsApp", icon: MessagesSquare },
      { href: "/liberacoes", label: "Pedidos de liberação", icon: ShieldAlert, contador: "telas" },
      { href: "/envios", label: "Envios", icon: Send },
      { href: "/playground", label: "Playground", icon: FlaskConical },
      { href: "/rotinas", label: "Rotinas", icon: CalendarClock },
      { href: "/auditoria", label: "Auditoria & Logs", icon: ScrollText },
    ],
  },
  {
    label: "Agentes & Metodologia",
    items: [
      { href: "/hierarquia", label: "Studio de Agentes", icon: Bot, match: ["/agentes"] },
      { href: "/pedidos", label: "Pedidos das fazendas", icon: Inbox },
      { href: "/ferramentas", label: "Ferramentas & Central de IA", icon: Wrench },
    ],
  },
  {
    label: "Governança",
    items: [
      { href: "/governanca", label: "Organizações & Acessos", icon: Building2 },
      { href: "/whatsapp", label: "WhatsApp", icon: MessageCircle },
    ],
  },
];

export function iniciaisOrg(nome: string): string {
  const partes = nome
    .replace(/[()]/g, "")
    .split(/\s+/)
    .filter((parte) => parte.length > 2 || /^[A-ZÁÉÍÓÚ]/.test(parte));
  const iniciais = partes
    .slice(0, 2)
    .map((parte) => parte[0]?.toUpperCase() ?? "")
    .join("");
  return iniciais || nome.slice(0, 2).toUpperCase();
}

function itemAtivo(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/";
  return [item.href, ...(item.match ?? [])].some((prefixo) => pathname.startsWith(prefixo));
}

function WorkspaceSwitcher() {
  const { organizacoes, activeOrg, setActiveOrgId } = useOrg();
  const [aberto, setAberto] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!aberto) return;
    const fechar = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setAberto(false);
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAberto(false);
    };
    window.addEventListener("mousedown", fechar);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", fechar);
      window.removeEventListener("keydown", esc);
    };
  }, [aberto]);

  return (
    <div className="ws-switcher" ref={ref}>
      <button
        type="button"
        className="ws-trigger"
        aria-haspopup="menu"
        aria-expanded={aberto}
        onClick={() => setAberto((valor) => !valor)}
        title="Trocar Organização ativa"
      >
        <span className={`ws-avatar${activeOrg.tipo === "cliente" ? " is-cliente" : ""}`} aria-hidden="true">
          {iniciaisOrg(activeOrg.nome)}
        </span>
        <span className="ws-name">{activeOrg.nome}</span>
        <ChevronDown size={13} className="text-3" style={{ flex: "0 0 auto" }} />
      </button>
      {aberto ? (
        <div className="menu" role="menu" style={{ top: 34, left: 0 }}>
          <div className="menu-label">Organizações</div>
          {organizacoes.map((org) => (
            <button
              key={org.id}
              type="button"
              role="menuitemradio"
              aria-checked={org.id === activeOrg.id}
              className="menu-item"
              onClick={() => {
                setActiveOrgId(org.id);
                setAberto(false);
              }}
            >
              <span className={`ws-avatar${org.tipo === "cliente" ? " is-cliente" : ""}`} aria-hidden="true">
                {iniciaisOrg(org.nome)}
              </span>
              <span className="grow truncate">{org.nome}</span>
              <span className="text-3 text-sm">{ROTULOS_TIPO_ORGANIZACAO[org.tipo]}</span>
              {org.id === activeOrg.id ? <Check size={14} className="menu-check" /> : <span style={{ width: 14 }} />}
            </button>
          ))}
          <div className="menu-sep" />
          <Link href="/governanca" className="menu-item" onClick={() => setAberto(false)}>
            <Building2 size={14} className="text-2" /> Gerenciar Organizações
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export function SidebarConteudo() {
  const pathname = usePathname();
  const { source, telasAbertas, health } = useOrg();
  const { theme, toggle } = useTheme();
  const online = source === "live";

  return (
    <>
      <div className="sidebar-top">
        <WorkspaceSwitcher />
        <Link href="/playground" className="icon-btn is-bordered" title="Novo teste no Playground" aria-label="Novo teste no Playground">
          <FlaskConical size={14} />
        </Link>
      </div>

      <nav className="sidebar-nav">
        {NAV_GROUPS.map((group) => (
          <div className="nav-group" key={group.label}>
            <span className="nav-group-label">{group.label}</span>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = itemAtivo(item, pathname);
              const contagem = item.contador === "telas" ? telasAbertas : null;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  <Icon size={15} strokeWidth={1.9} />
                  <span className="truncate">{item.label}</span>
                  {contagem ? <span className="nav-count is-alert">{contagem}</span> : null}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <OperadorMenu />
      <div className="sidebar-footer">
        <span
          className="conn-pill"
          title={online ? `Ao vivo · ${health.agentes ?? "—"} agentes · mastra-server via /api/studio (proxy server-side)` : "mastra-server indisponível"}
        >
          <span className={`dot ${online ? "is-green is-pulse" : "is-red"}`} aria-hidden="true" />
          <span className="truncate">{online ? `Ao vivo · ${health.agentes ?? "—"}` : "Sem conexão"}</span>
        </span>
        <span className="spacer" />
        <button
          type="button"
          className="icon-btn"
          onClick={toggle}
          title={theme === "dark" ? "Tema claro" : "Tema escuro"}
          aria-label={theme === "dark" ? "Ativar tema claro" : "Ativar tema escuro"}
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        <Link href="/ferramentas" className="icon-btn" title="Concessões de Ferramenta" aria-label="Concessões de Ferramenta">
          <Plug size={15} />
        </Link>
      </div>
    </>
  );
}

export function Sidebar() {
  return (
    <aside className="sidebar" aria-label="Navegação principal">
      <SidebarConteudo />
    </aside>
  );
}
