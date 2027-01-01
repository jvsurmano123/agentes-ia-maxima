"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { Organizacao } from "@maxima/shared-types";
import { api } from "@/lib/api";
import { carregarOperador } from "@/lib/auth/browser";
import { acessoDoOperador, ehNivel4Interno, organizacoesDoOperador, type AcessoAdmin } from "@/lib/equipes";
import { contarAbertas } from "@/lib/liberacoes";
import { getPreviewHealth } from "@/lib/preview-data";
import type { ApiSource, HealthStatus } from "@/lib/types";
import { AcessoRestrito } from "./AcessoRestrito";
import { OrgContext, type OrgContextValue } from "./OrgContext";
import { GavetaNavegacao, ProvedorNavegacaoMovel } from "./NavegacaoMovel";
import { Sidebar } from "./Sidebar";
import { ToastProvider } from "./Toast";
import { NumeroDesconectadoBanner } from "./whatsapp/NumeroDesconectadoBanner";

const STORAGE_KEY = "maxima.admin.orgId";

interface EstadoInicial {
  organizacoes: Organizacao[];
  activeOrgId: string;
  source: ApiSource;
  fallbackReason?: string;
  health: HealthStatus;
  healthSource: ApiSource;
  /** O Admin é só da equipe Máxima (ADR-0012). */
  acesso: AcessoAdmin;
  nivel4Interno: boolean;
}

/** `?org=<id>` abre o console já numa Organização (links da prévia de impacto e dos Pedidos). */
function orgDaUrl(): string | null {
  try {
    const url = new URL(window.location.href);
    const org = url.searchParams.get("org");
    if (!org) return null;
    url.searchParams.delete("org");
    window.history.replaceState(window.history.state, "", url);
    return org;
  } catch {
    return null;
  }
}

function ShellCarregando() {
  return (
    <div className="app-shell" aria-busy="true">
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="skeleton" style={{ height: 22, width: 150 }} />
        </div>
        <div className="stack-sm" style={{ padding: "10px 6px" }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton" style={{ height: 18, width: `${70 - i * 4}%` }} />
          ))}
        </div>
      </aside>
      <div className="canvas">
        <div className="topbar">
          <div className="skeleton" style={{ height: 14, width: 180 }} />
        </div>
        <div className="loading-row">Conectando ao mastra-server via /api/studio…</div>
      </div>
    </div>
  );
}

/** Rotas públicas renderizadas sem o shell (sidebar/Organização ativa). */
function rotaSemShell(pathname: string | null): boolean {
  return pathname === "/login" || (pathname ?? "").startsWith("/login/");
}

export function Providers({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (rotaSemShell(pathname)) return <ToastProvider>{children}</ToastProvider>;
  return <AppProviders>{children}</AppProviders>;
}

function AppProviders({ children }: { children: ReactNode }) {
  // As páginas só montam depois que a lista REAL de Organizações chegou: nenhuma
  // requisição sai com IDs de demonstração (evita 404 no carregamento inicial).
  const [estado, setEstado] = useState<EstadoInicial | null>(null);
  const [telasAbertas, setTelasAbertas] = useState<number | null>(null);

  const carregar = useCallback(async () => {
    const [orgRes, healthRes, operador] = await Promise.all([api.listOrganizacoes(), api.getHealth(), carregarOperador()]);
    // Seletor: a Máxima e as fazendas da Carteira do operador (Nível 4 da Máxima vê todas).
    const organizacoes = organizacoesDoOperador(orgRes.data, operador?.perfil);
    let activeOrgId = organizacoes[0]?.id ?? "";
    const pedidaNaUrl = orgDaUrl();
    try {
      const salvo = window.localStorage.getItem(STORAGE_KEY);
      if (salvo && organizacoes.some((org) => org.id === salvo)) activeOrgId = salvo;
    } catch {
      // localStorage indisponível — mantém a primeira Organização
    }
    if (pedidaNaUrl && organizacoes.some((org) => org.id === pedidaNaUrl)) {
      activeOrgId = pedidaNaUrl;
      try {
        window.localStorage.setItem(STORAGE_KEY, pedidaNaUrl);
      } catch {
        // ignora indisponibilidade do armazenamento local
      }
    }
    setEstado({
      organizacoes,
      activeOrgId,
      source: orgRes.source,
      ...(orgRes.fallbackReason ? { fallbackReason: orgRes.fallbackReason } : {}),
      health: healthRes.data,
      healthSource: healthRes.source,
      acesso: acessoDoOperador(operador),
      nivel4Interno: ehNivel4Interno(operador?.perfil),
    });
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const setActiveOrgId = useCallback((id: string) => {
    setEstado((atual) => (atual ? { ...atual, activeOrgId: id } : atual));
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // ignora indisponibilidade do armazenamento local
    }
  }, []);

  const registrarOrganizacao = useCallback(
    (org: Organizacao) => {
      setEstado((atual) =>
        atual
          ? {
              ...atual,
              organizacoes: atual.organizacoes.some((item) => item.id === org.id)
                ? atual.organizacoes
                : [...atual.organizacoes, org],
            }
          : atual,
      );
      setActiveOrgId(org.id);
    },
    [setActiveOrgId],
  );

  const atualizarOrganizacaoLocal = useCallback((org: Organizacao) => {
    setEstado((atual) =>
      atual
        ? { ...atual, organizacoes: atual.organizacoes.map((item) => (item.id === org.id ? org : item)) }
        : atual,
    );
  }, []);

  const removerOrganizacaoLocal = useCallback(
    (id: string) => {
      if (!estado) return;
      const restantes = estado.organizacoes.filter((org) => org.id !== id);
      // A Organização interna nunca é apagada: a lista jamais fica vazia.
      if (restantes.length === 0) return;
      setEstado((atual) =>
        atual ? { ...atual, organizacoes: atual.organizacoes.filter((org) => org.id !== id) } : atual,
      );
      if (estado.activeOrgId === id) {
        const proxima = restantes.find((org) => org.tipo === "interna") ?? restantes[0]!;
        setActiveOrgId(proxima.id);
      }
    },
    [estado, setActiveOrgId],
  );

  const refreshHealth = useCallback(async () => {
    const resposta = await api.getHealth();
    setEstado((atual) => (atual ? { ...atual, health: resposta.data, healthSource: resposta.source } : atual));
  }, []);

  const activeOrgId = estado?.activeOrgId ?? "";
  const source = estado?.source ?? "preview";

  const refreshTelas = useCallback(async () => {
    if (!activeOrgId) return;
    const resposta = await api.listLiberacoes(activeOrgId);
    setTelasAbertas(resposta.ok ? contarAbertas(resposta.data) : null);
  }, [activeOrgId]);

  useEffect(() => {
    if (!estado) return;
    void refreshTelas();
  }, [estado, refreshTelas]);

  const value = useMemo<OrgContextValue | null>(() => {
    if (!estado || estado.organizacoes.length === 0) return null;
    const activeOrg = estado.organizacoes.find((org) => org.id === estado.activeOrgId) ?? estado.organizacoes[0]!;
    return {
      organizacoes: estado.organizacoes,
      activeOrg,
      activeOrgId: activeOrg.id,
      setActiveOrgId,
      registrarOrganizacao,
      atualizarOrganizacaoLocal,
      removerOrganizacaoLocal,
      health: estado.health ?? getPreviewHealth(),
      source,
      healthSource: estado.healthSource,
      ...(estado.fallbackReason ? { fallbackReason: estado.fallbackReason } : {}),
      refreshHealth,
      nivel4Interno: estado.nivel4Interno,
      telasAbertas,
      refreshTelas,
    };
  }, [
    estado,
    source,
    setActiveOrgId,
    registrarOrganizacao,
    atualizarOrganizacaoLocal,
    removerOrganizacaoLocal,
    refreshHealth,
    telasAbertas,
    refreshTelas,
  ]);

  if (estado?.acesso.tipo === "restrito") {
    return (
      <ToastProvider>
        <AcessoRestrito acesso={estado.acesso} />
      </ToastProvider>
    );
  }

  if (!value) return <ShellCarregando />;

  return (
    <OrgContext.Provider value={value}>
      <ToastProvider>
        <ProvedorNavegacaoMovel>
          <div className="app-shell">
            <Sidebar />
            <main className="canvas" key={value.activeOrgId}>
              <NumeroDesconectadoBanner />
              {children}
            </main>
          </div>
          <GavetaNavegacao />
        </ProvedorNavegacaoMovel>
      </ToastProvider>
    </OrgContext.Provider>
  );
}
