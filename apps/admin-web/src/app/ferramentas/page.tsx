"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { BrainCircuit, Loader2, Plug, Plus } from "lucide-react";
import { PageFrame, Topbar } from "@/components/Topbar";
import { Tabs } from "@/components/Tabs";
import { ConcessoesTab, MOTIVO_OFFLINE_CONCESSOES } from "@/components/ferramentas/ConcessoesTab";
import { CentralIaTab } from "@/components/ferramentas/CentralIaTab";
import type { ApiSource } from "@/lib/types";

const CRUMBS = [{ label: "Ferramentas & Central de IA" }] as const;

type Aba = "concessoes" | "ia";

/** `?tab=provedores` é o endereço antigo da Central de IA (Provedores de IA). */
function abaDaUrl(valor: string | null): Aba {
  return valor === "ia" || valor === "provedores" ? "ia" : "concessoes";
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
            { id: "ia", label: "Central de IA", icon: <BrainCircuit size={13} /> },
          ]}
        />
      }
    >
      <div className="page-narrow">
        <div className="page-head">
          <div className="grow">
            <h1 className="page-title">Ferramentas & Central de IA</h1>
            <p className="page-desc">
              {aba === "concessoes"
                ? "Concessões de Ferramenta autorizam cada agente a acessar sistemas externos; Ferramentas Determinísticas fazem as contas em código, sem LLM. Segredos ficam cifrados e nunca voltam para o console."
                : "Conexões com os fornecedores de IA e o modelo de cada função da plataforma (roteador, executor, auditor, transcrição). Só Nível 4 da Máxima altera; as chaves valem para todas as Organizações."}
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
            <CentralIaTab />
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
