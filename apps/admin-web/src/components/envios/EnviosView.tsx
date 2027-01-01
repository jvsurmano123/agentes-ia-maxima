"use client";

import { useCallback, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChartColumn, CircleHelp, RefreshCw, Send, UserX } from "lucide-react";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { PageFrame } from "@/components/Topbar";
import { AvisoDesatualizado, Carregando, ErroDeLeitura } from "@/components/operacao/Estados";
import { api } from "@/lib/api";
import type { StudioResult } from "@/lib/types";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import { useLeitura } from "@/lib/useLeitura";
import { ListaIncertos, ListaRecentes, ListaSemDestino, PainelVolume } from "./PartesEnvios";

const CRUMBS = [{ label: "Envios" }] as const;
const INTERVALO_MS = 60_000;

export type AbaEnvios = "incertos" | "recentes" | "sem_destino" | "volume";
const ABAS: ReadonlyArray<{ id: AbaEnvios; label: string; icon: ReactNode }> = [
  { id: "incertos", label: "Incertos", icon: <CircleHelp size={13} aria-hidden="true" /> },
  { id: "recentes", label: "Recentes", icon: <Send size={13} aria-hidden="true" /> },
  { id: "sem_destino", label: "Sem destino", icon: <UserX size={13} aria-hidden="true" /> },
  { id: "volume", label: "Volume", icon: <ChartColumn size={13} aria-hidden="true" /> },
];

export function abaEnvios(valor: string | null): AbaEnvios {
  return ABAS.find((aba) => aba.id === valor)?.id ?? "incertos";
}

export function EnviosView() {
  const router = useRouter();
  const aba = abaEnvios(useSearchParams().get("aba"));
  const { activeOrg } = useOrg();
  const orgId = activeOrg.id;

  return (
    <PageFrame
      crumbs={CRUMBS}
      bar={
        <Tabs
          variant="pill"
          ariaLabel="Envios"
          active={aba}
          tabs={ABAS}
          onChange={(nova) => router.replace(nova === "incertos" ? "/envios" : `/envios?aba=${nova}`, { scroll: false })}
        />
      }
    >
      <div className="page-narrow">
        <h1 className="sr-only">Envios</h1>
        <div role="tabpanel" id={`tabpanel-${aba}`} aria-labelledby={`tab-${aba}`} className="op-painel">
          {aba === "incertos" ? (
            <Aba key={aba} orgId={orgId} buscar={buscarIncertos} mostrar={(envios) => <ListaIncertos envios={envios} />} />
          ) : aba === "recentes" ? (
            <Aba key={aba} orgId={orgId} buscar={buscarRecentes} mostrar={(envios) => <ListaRecentes envios={envios} />} />
          ) : aba === "sem_destino" ? (
            <Aba key={aba} orgId={orgId} buscar={buscarSemDestino} mostrar={(excecoes) => <ListaSemDestino excecoes={excecoes} />} />
          ) : (
            <Aba key={aba} orgId={orgId} buscar={buscarVolume} mostrar={(volume) => <PainelVolume volume={volume} />} />
          )}
        </div>
      </div>
    </PageFrame>
  );
}

const buscarIncertos = (orgId: string) => api.listEnviosIncertos(orgId);
const buscarRecentes = (orgId: string) => api.listEnviosRecentes(orgId);
const buscarSemDestino = (orgId: string) => api.listEnviosSemDestino(orgId);
const buscarVolume = (orgId: string) => api.getVolumeEnvios(orgId);

function Aba<T>({
  orgId,
  buscar,
  mostrar,
}: {
  orgId: string;
  buscar: (orgId: string) => Promise<StudioResult<T>>;
  mostrar: (dados: T) => ReactNode;
}) {
  const { dados, erro, carregando, recarregar } = useLeitura(useCallback(() => buscar(orgId), [buscar, orgId]));
  useAtualizacaoPeriodica(recarregar, INTERVALO_MS);

  if (dados === null) {
    return erro ? (
      <ErroDeLeitura erro={erro} titulo="Não foi possível carregar os envios" nivel="Nível 2 nesta Organização" onTentar={() => void recarregar()} />
    ) : (
      <Carregando rotulo="Carregando envios…" />
    );
  }
  return (
    <>
      {erro ? <AvisoDesatualizado onTentar={() => void recarregar()} /> : null}
      {mostrar(dados)}
      <button type="button" className="btn btn-sm op-atualizar" onClick={() => void recarregar()} disabled={carregando}>
        <RefreshCw size={12} className={carregando ? "spin" : undefined} aria-hidden="true" /> Atualizar
      </button>
    </>
  );
}
