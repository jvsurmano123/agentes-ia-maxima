"use client";

import type { EffectiveAgent, EscritorioAtendimento } from "@maxima/shared-types";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { montarPlanta } from "@/lib/escritorio/planta";
import type { CenaEscritorio } from "./cena/CenaEscritorio";
import type { EstadoMaestro, Maestro } from "./cena/maestro";
import type { Tema } from "./cena/visual";

export interface ControlePalco {
  tocar: (a: EscritorioAtendimento, modo: "reprise" | "demo") => void;
  /** A cena já montou e aceita pedidos. */
  pronto: () => boolean;
  livre: () => boolean;
  focar: (agenteId: string) => void;
  enquadrar: () => void;
  aproximar: (fator: number) => void;
}

interface Props {
  agentes: readonly EffectiveAgent[];
  atendimentos: readonly EscritorioAtendimento[] | null;
  tema: Tema;
  calmo: boolean;
  seguir: boolean;
  escolhido: string | null;
  nomeDe: (id: string) => string;
  aoEscolher: (id: string | null) => void;
  aoMudar: (e: EstadoMaestro) => void;
  ref?: Ref<ControlePalco>;
}

/** Ponte entre o React e a cena: o Three.js só é baixado quando esta tela abre. */
export function Palco({ agentes, atendimentos, tema, calmo, seguir, escolhido, nomeDe, aoEscolher, aoMudar, ref }: Props) {
  const caixa = useRef<HTMLDivElement>(null);
  const cena = useRef<CenaEscritorio | null>(null);
  const maestro = useRef<Maestro | null>(null);
  const [situacao, setSituacao] = useState<"carregando" | "pronto" | "sem-3d">("carregando");
  const vivo = useRef({ nomeDe, aoEscolher, aoMudar });
  vivo.current = { nomeDe, aoEscolher, aoMudar };

  // Remonta o prédio só quando a equipe muda de verdade, não a cada consulta.
  const equipe = agentes.map((a) => `${a.id}:${a.parentDirectorId ?? ""}:${a.status}:${a.nome}`).join("|");
  const agentesRef = useRef(agentes);
  agentesRef.current = agentes;

  useEffect(() => {
    const el = caixa.current;
    if (!el || !equipe) return;
    let desmontado = false;
    let nova: CenaEscritorio | null = null;
    setSituacao("carregando");
    void (async () => {
      try {
        const [{ CenaEscritorio: Cena }, { Maestro: Regente }, acervo] = await Promise.all([
          import("./cena/CenaEscritorio"),
          import("./cena/maestro"),
          import("./cena/acervo").then((m) => m.carregarAcervo()),
        ]);
        if (desmontado) return;
        nova = new Cena(el, {
          planta: montarPlanta(agentesRef.current),
          acervo,
          tema,
          calmo,
          nomeDe: (id) => vivo.current.nomeDe(id),
          aoEscolher: (id) => vivo.current.aoEscolher(id),
        });
        cena.current = nova;
        maestro.current = new Regente(
          nova,
          (id) => vivo.current.nomeDe(id),
          (e) => vivo.current.aoMudar(e),
        );
        setSituacao("pronto");
      } catch (erro) {
        console.error("Escritório 3D não abriu:", erro);
        if (!desmontado) setSituacao("sem-3d");
      }
    })();
    return () => {
      desmontado = true;
      nova?.destruir();
      cena.current = null;
      maestro.current = null;
    };
  }, [equipe, tema, calmo]);

  useEffect(() => {
    if (situacao === "pronto" && atendimentos) maestro.current?.atualizar(atendimentos);
  }, [atendimentos, situacao]);
  useEffect(() => {
    if (cena.current) cena.current.seguir = seguir;
  }, [seguir, situacao]);
  useEffect(() => {
    cena.current?.escolher(escolhido);
  }, [escolhido, situacao]);

  useImperativeHandle(
    ref,
    () => ({
      tocar: (a, modo) => maestro.current?.tocar(a, modo),
      pronto: () => maestro.current !== null,
      livre: () => maestro.current?.livre ?? false,
      focar: (id) => cena.current?.focar(id),
      enquadrar: () => cena.current?.enquadrar(),
      aproximar: (f) => cena.current?.aproximar(f),
    }),
    [],
  );

  return (
    <>
      <div
        ref={caixa}
        className="esc-palco"
        role="img"
        aria-label="Escritório 3D com os agentes em seus setores. O painel ao lado traz as mesmas informações em texto."
      />
      {situacao === "carregando" ? (
        <div className="esc-aviso" role="status">
          Montando o escritório…
        </div>
      ) : null}
      {situacao === "sem-3d" ? (
        <div className="esc-aviso" role="alert">
          Não foi possível abrir o 3D neste navegador. Atualize a página para tentar de novo. As conversas, os dados e as tarefas continuam no painel.
        </div>
      ) : null}
    </>
  );
}
