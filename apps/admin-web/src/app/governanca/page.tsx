"use client";

import { Suspense, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Building2, Loader2, MessagesSquare, Users, Wallet } from "lucide-react";
import { PageFrame, Topbar } from "@/components/Topbar";
import { Tabs } from "@/components/Tabs";
import { OrganizacoesTab } from "@/components/governanca/OrganizacoesTab";
import { UsuariosTab } from "@/components/governanca/UsuariosTab";
import { CarteirasTab } from "@/components/governanca/CarteirasTab";
import { GruposWhatsappSection } from "@/components/governanca/GruposWhatsappSection";

const CRUMBS = [{ label: "Organizações & Acessos" }] as const;

type Aba = "organizacoes" | "usuarios" | "carteiras" | "grupos";

const ABAS: ReadonlyArray<{ id: Aba; label: string; icon: ReactNode }> = [
  { id: "organizacoes", label: "Organizações & Unidades", icon: <Building2 size={13} /> },
  { id: "usuarios", label: "Usuários & Papéis (0–4)", icon: <Users size={13} /> },
  { id: "carteiras", label: "Carteiras", icon: <Wallet size={13} /> },
  { id: "grupos", label: "Grupos WhatsApp", icon: <MessagesSquare size={13} /> },
];

const DESCRICOES: Record<Aba, string> = {
  organizacoes:
    "Cada Organização isola permissões, ferramentas, memórias e custos. Selecione uma para torná-la ativa no console.",
  usuarios:
    "Usuários conversam com os agentes pelo WhatsApp e operam o console. Papéis definem o Nível de Permissão (0–4) por Unidade.",
  carteiras: "Acesso cross-tenant dos consultores da Máxima às Organizações clientes, sempre com Nível de Permissão explícito.",
  grupos:
    "Grupos de Área do WhatsApp: o Número da Máxima atende cada grupo só nas Áreas escolhidas. Crie, configure e acompanhe os grupos na página WhatsApp.",
};

function abaDaUrl(valor: string | null): Aba {
  return ABAS.some((aba) => aba.id === valor) ? (valor as Aba) : "organizacoes";
}

function GovernancaView() {
  const router = useRouter();
  const params = useSearchParams();
  const aba = abaDaUrl(params.get("tab"));

  function trocarAba(proxima: Aba) {
    router.replace(proxima === "organizacoes" ? "/governanca" : `/governanca?tab=${proxima}`, { scroll: false });
  }

  return (
    <PageFrame
      crumbs={CRUMBS}
      bar={<Tabs variant="pill" ariaLabel="Seções de governança" active={aba} onChange={trocarAba} tabs={ABAS} />}
    >
      <div className="page-narrow gov">
        <header className="page-head">
          <div className="grow">
            <h1 className="page-title">Organizações & Acessos</h1>
            <p className="page-desc">{DESCRICOES[aba]}</p>
          </div>
        </header>
        <div role="tabpanel" id={`tabpanel-${aba}`} aria-labelledby={`tab-${aba}`}>
          {aba === "organizacoes" ? <OrganizacoesTab /> : null}
          {aba === "usuarios" ? <UsuariosTab /> : null}
          {aba === "carteiras" ? <CarteirasTab /> : null}
          {aba === "grupos" ? <GruposWhatsappSection /> : null}
        </div>
      </div>
    </PageFrame>
  );
}

export default function GovernancaPage() {
  return (
    <Suspense
      fallback={
        <>
          <Topbar crumbs={CRUMBS} />
          <div className="loading-row">
            <Loader2 size={14} className="spin" /> Carregando Organizações & Acessos…
          </div>
        </>
      }
    >
      <GovernancaView />
    </Suspense>
  );
}
