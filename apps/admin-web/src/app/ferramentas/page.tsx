"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { BrainCircuit, Loader2, Plug, Plus } from "lucide-react";
import { PageFrame, Topbar } from "@/components/Topbar";
import { Tabs } from "@/components/Tabs";
import { ConcessoesTab, MOTIVO_OFFLINE_CONCESSOES } from "@/components/ferramentas/ConcessoesTab";
import { ProvedoresTab } from "@/components/ferramentas/ProvedoresTab";
import type { ApiSource } from "@/lib/types";

const CRUMBS = [{ label: "Ferramentas & Provedores IA" }] as const;

type Aba = "concessoes" | "provedores";

function abaDaUrl(valor: string | null): Aba {
  return valor === "provedores" ? "provedores" : "concessoes";
}

function FerramentasView() {
  const router = useRouter();
  const params = useSearchParams();
  const aba = abaDaUrl(params.get("tab"));
  const [contagem, setContagem] = useState<{ total: number; fonte: ApiSource | null }>({ total: 0, fonte: null });
  const [criarSolicitado, setCriarSolicitado] = useState(0);

  function trocarAba(proxima: Aba) {
    router.replace(proxima === "concessoes" ? "/ferramentas" : `/ferramentas?tab=${proxima}`, { scroll: false });
  }

  const bloqueado = contagem.fonte === "preview";

  return (
    <PageFrame
      crumbs={CRUMBS}
      actions={
        aba === "concessoes" ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCriarSolicitado((valor) => valor + 1)}
            disabled={bloqueado}
            title={bloqueado ? MOTIVO_OFFLINE_CONCESSOES : undefined}
          >
            <Plus size={14} /> Nova concessão
          </button>
        ) : undefined
      }
      bar={
        <Tabs
          variant="pill"
          ariaLabel="Seções de Ferramentas"
          active={aba}
          onChange={trocarAba}
          tabs={[
            {
              id: "concessoes",
              label: "Concessões de Ferramenta",
              icon: <Plug size={13} />,
              ...(contagem.fonte ? { count: contagem.total } : {}),
            },
            { id: "provedores", label: "Provedores de IA (Cross-Model)", icon: <BrainCircuit size={13} /> },
          ]}
        />
      }
    >
      <div className="page-narrow">
        <div className="page-head">
          <div className="grow">
            <h1 className="page-title">Ferramentas & Provedores IA</h1>
            <p className="page-desc">
              {aba === "concessoes"
                ? "Concessões de Ferramenta autorizam cada agente a acessar sistemas externos; Ferramentas Determinísticas fazem as contas em código, sem LLM. Segredos ficam cifrados e nunca voltam para o console."
                : "Chaves dos provedores de LLM por Organização. A Auditoria Cross-Model exige ao menos duas famílias de modelo independentes."}
            </p>
          </div>
        </div>
        <div role="tabpanel" id={`tabpanel-${aba}`} aria-labelledby={`tab-${aba}`}>
          {aba === "concessoes" ? (
            <ConcessoesTab
              refreshKey={0}
              criarSolicitado={criarSolicitado}
              onContagem={(total, fonte) => setContagem({ total, fonte })}
            />
          ) : (
            <ProvedoresTab refreshKey={0} />
          )}
        </div>
      </div>
    </PageFrame>
  );
}

export default function FerramentasPage() {
  return (
    <Suspense
      fallback={
        <>
          <Topbar crumbs={CRUMBS} />
          <div className="loading-row">
            <Loader2 size={14} className="spin" /> Carregando Ferramentas…
          </div>
        </>
      }
    >
      <FerramentasView />
    </Suspense>
  );
}
