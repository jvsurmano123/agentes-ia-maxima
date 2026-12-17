"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Bot,
  FileText,
  FlaskConical,
  GraduationCap,
  Loader2,
  Lock,
  PencilRuler,
  RotateCcw,
  Save,
  ShieldCheck,
  Waypoints,
} from "lucide-react";
import { CANONICAL_AGENT_IDS, type EffectiveAgent } from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { api } from "@/lib/api";
import { linkPlaygroundAgente } from "@/lib/playground";
import {
  ROTULOS_CAMPOS_AGENTE,
  calcularPatchAgente,
  camposAlterados,
  rascunhoDoAgente,
  validarTreinamento,
  type AgenteRascunho,
} from "@/lib/studio";
import type { ApiErrorInfo } from "@/lib/types";
import { CloneAgentModal, DeleteAgentModal } from "./AgentActions";
import { PropertiesPanel } from "./PropertiesPanel";
import { SkillsPanel } from "./SkillsPanel";
import { StatusAgenteBadge } from "./StudioBadges";
import { TrainingEditor } from "./TrainingEditor";

type Aba = "treinamento" | "pops";

function IconeAgente({ agente }: { agente: EffectiveAgent }) {
  if (agente.id === CANONICAL_AGENT_IDS.ORQUESTRADOR) return <Waypoints size={17} />;
  if (agente.id === CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL) return <ShieldCheck size={17} />;
  if (agente.id === CANONICAL_AGENT_IDS.ARQUITETO_AGENTES) return <PencilRuler size={17} />;
  return <Bot size={17} />;
}

export function AgentInspector({ agentId }: { agentId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { activeOrg, source } = useOrg();
  const offline = source !== "live";
  const [agente, setAgente] = useState<EffectiveAgent | null>(null);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [rascunho, setRascunho] = useState<AgenteRascunho | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [motivoAusente, setMotivoAusente] = useState<string | undefined>(undefined);
  const [aba, setAba] = useState<Aba>("treinamento");
  const [jsonValido, setJsonValido] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [clonando, setClonando] = useState(false);
  const [apagando, setApagando] = useState(false);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void (async () => {
      const [detalhe, lista] = await Promise.all([
        api.obterAgente(activeOrg.id, agentId),
        api.listarAgentes(activeOrg.id),
      ]);
      if (!ativo) return;
      const encontrado = detalhe.data ?? null;
      setAgentes(lista.data.agentes);
      setAgente(encontrado);
      setRascunho(encontrado ? rascunhoDoAgente(encontrado) : null);
      setMotivoAusente(detalhe.fallbackReason);
      setCarregando(false);
    })();
    return () => {
      ativo = false;
    };
  }, [activeOrg.id, agentId]);

  const patch = useMemo(() => (agente && rascunho ? calcularPatchAgente(agente, rascunho) : {}), [agente, rascunho]);
  const alterados = camposAlterados(patch);
  const sujo = alterados.length > 0;
  const problemasTreino = rascunho ? validarTreinamento(rascunho.trainingConfig) : [];
  const treinoSujo = alterados.includes("trainingConfig");

  useEffect(() => {
    if (!sujo) return;
    const aviso = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sujo]);

  const atualizarRascunho = useCallback((parcial: Partial<AgenteRascunho>) => {
    setRascunho((atual) => (atual ? { ...atual, ...parcial } : atual));
  }, []);

  const salvar = useCallback(async () => {
    if (!agente || !sujo || salvando) return;
    if (!jsonValido || problemasTreino.length > 0) {
      setAba("treinamento");
      toast.error("Revise o Treinamento", problemasTreino[0]?.mensagem ?? "Parâmetros customizados com JSON inválido.");
      return;
    }
    if (rascunho && (rascunho.nome.trim().length < 2 || rascunho.descricao.trim().length < 5)) {
      toast.error("Nome e descrição são obrigatórios", "Nome com 2+ caracteres e descrição com 5+.");
      return;
    }
    setSalvando(true);
    setErroApi(null);
    const resultado = await api.atualizarAgente(activeOrg.id, agente.id, patch);
    setSalvando(false);
    if (!resultado.ok) {
      setErroApi(resultado.error);
      toast.error("Alterações não salvas", resumoErro(resultado.error));
      return;
    }
    setAgente(resultado.data);
    setRascunho(rascunhoDoAgente(resultado.data));
    setAgentes((atual) => atual.map((item) => (item.id === resultado.data.id ? resultado.data : item)));
    toast.success(
      "Alterações salvas",
      `${alterados.map((campo) => ROTULOS_CAMPOS_AGENTE[campo] ?? campo).join(", ")} · vale na próxima mensagem, sem restart.`,
    );
  }, [activeOrg.id, agente, alterados, jsonValido, patch, problemasTreino, rascunho, salvando, sujo, toast]);

  // ⌘S / Ctrl+S salva.
  useEffect(() => {
    const atalho = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void salvar();
      }
    };
    window.addEventListener("keydown", atalho);
    return () => window.removeEventListener("keydown", atalho);
  }, [salvar]);

  function descartar() {
    if (!agente) return;
    setRascunho(rascunhoDoAgente(agente));
    setJsonValido(true);
    setErroApi(null);
  }

  if (carregando) {
    return (
      <>
        <Topbar crumbs={[{ label: "Studio de Agentes", href: "/hierarquia" }, { label: agentId }]} />
        <div className="split">
          <div className="split-main">
            <div className="inspector-head">
              <div className="skeleton" style={{ width: 36, height: 36 }} />
              <div className="stack-sm grow">
                <div className="skeleton" style={{ height: 22, width: "40%" }} />
                <div className="skeleton" style={{ height: 14, width: "70%" }} />
              </div>
            </div>
          </div>
          <aside className="split-aside">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="skeleton" style={{ height: 22, margin: "10px 6px" }} />
            ))}
          </aside>
        </div>
      </>
    );
  }

  if (!agente || !rascunho) {
    return (
      <>
        <Topbar crumbs={[{ label: "Studio de Agentes", href: "/hierarquia" }, { label: agentId }]} />
        <div className="canvas-scroll">
          <div className="empty">
            <Bot size={22} />
            <span className="empty-title">Agente não encontrado</span>
            <span>
              <code>{agentId}</code> não existe ou está oculto em {activeOrg.nome}.
              {motivoAusente ? ` ${motivoAusente}` : ""}
            </span>
            <Link href="/hierarquia" className="btn" style={{ marginTop: 8 }}>
              Voltar ao Studio de Agentes
            </Link>
          </div>
        </div>
      </>
    );
  }

  const estrutural = agente.isStructural;
  const diretor = agente.parentDirectorId ? agentes.find((item) => item.id === agente.parentDirectorId) : undefined;

  return (
    <>
      <Topbar
        crumbs={[
          { label: "Studio de Agentes", href: "/hierarquia" },
          ...(diretor ? [{ label: diretor.nome, href: `/agentes/${encodeURIComponent(diretor.id)}` }] : []),
          { label: agente.nome },
        ]}
        actions={
          <>
            {sujo ? (
              <span className="row text-2 text-sm" style={{ gap: 6, marginRight: 4 }}>
                <span className="dirty-dot" aria-hidden="true" /> Não salvo
              </span>
            ) : null}
            <Link href={linkPlaygroundAgente(agente.id)} className="btn">
              <FlaskConical size={14} /> Testar
            </Link>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void salvar()}
              disabled={!sujo || salvando || offline || !jsonValido}
              title="Salvar alterações (Ctrl+S)"
            >
              {salvando ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Salvar alterações
            </button>
          </>
        }
      />
      <div className="split">
        <div className="split-main">
          <div className="inspector-head">
            <span className="agent-icon" aria-hidden="true">
              <IconeAgente agente={agente} />
            </span>
            <div className="grow" style={{ minWidth: 0 }}>
              <input
                className="inspector-title-input"
                value={rascunho.nome}
                aria-label="Nome do agente"
                disabled={estrutural || offline}
                onChange={(event) => atualizarRascunho({ nome: event.target.value })}
              />
              <textarea
                className="inspector-desc-input"
                rows={2}
                value={rascunho.descricao}
                aria-label="Descrição do agente"
                disabled={estrutural || offline}
                onChange={(event) => atualizarRascunho({ descricao: event.target.value })}
              />
              <div className="row-wrap" style={{ marginTop: 8 }}>
                <span className="chip is-mono">{agente.id}</span>
                <StatusAgenteBadge status={agente.status} />
                {estrutural ? (
                  <span className="chip" title="Agente estrutural de Nível 0">
                    <Lock size={11} /> Estrutural · protegido
                  </span>
                ) : null}
                {agente.status === "sandbox" ? (
                  <span className="text-3 text-sm">
                    Em Sandbox o Diretor não delega para ele —{" "}
                    <Link href={linkPlaygroundAgente(agente.id)} className="text-2" style={{ textDecoration: "underline" }}>
                      teste direto no Playground
                    </Link>
                    .
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <Tabs<Aba>
            ariaLabel="Seções do agente"
            active={aba}
            onChange={setAba}
            tabs={[
              {
                id: "treinamento",
                label: "Treinamento & Metodologia",
                icon: <GraduationCap size={14} />,
                badge: treinoSujo ? <span className="dirty-dot" aria-label="alterado" /> : undefined,
              },
              { id: "pops", label: "POPs / Skills", icon: <FileText size={14} /> },
            ]}
          />

          {erroApi ? (
            <div style={{ padding: "16px 32px 0", maxWidth: 920 }}>
              <ErrorAlert erro={erroApi} titulo="O mastra-server recusou as alterações" />
            </div>
          ) : null}

          <div role="tabpanel" id={`tabpanel-${aba}`} aria-labelledby={`tab-${aba}`} style={{ flex: "1 1 auto" }}>
            {aba === "treinamento" ? (
              <TrainingEditor
                valor={rascunho.trainingConfig}
                onChange={(trainingConfig) => atualizarRascunho({ trainingConfig })}
                onJsonValidoChange={setJsonValido}
                disabled={offline}
              />
            ) : (
              <SkillsPanel orgId={activeOrg.id} agente={agente} />
            )}
          </div>

          {sujo ? (
            <div className="savebar is-dirty" role="region" aria-label="Alterações pendentes">
              <span className="dirty-dot" aria-hidden="true" />
              <span className="truncate">
                <strong>
                  {alterados.length} {alterados.length === 1 ? "alteração não salva" : "alterações não salvas"}
                </strong>
                <span className="text-2"> · {alterados.map((campo) => ROTULOS_CAMPOS_AGENTE[campo] ?? campo).join(", ")}</span>
              </span>
              <span className="savebar-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={descartar} disabled={salvando}>
                  <RotateCcw size={12} /> Descartar
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void salvar()}
                  disabled={salvando || offline || !jsonValido}
                >
                  {salvando ? <Loader2 size={12} className="spin" /> : <Save size={12} />} Salvar alterações
                </button>
              </span>
            </div>
          ) : null}
        </div>

        <PropertiesPanel
          agente={agente}
          rascunho={rascunho}
          agentes={agentes}
          onChange={atualizarRascunho}
          onClonar={() => setClonando(true)}
          onApagar={() => setApagando(true)}
          desabilitado={offline}
        />
      </div>

      <CloneAgentModal
        agente={clonando ? agente : null}
        agentes={agentes}
        onClose={() => setClonando(false)}
        onClonado={(clone) => {
          setClonando(false);
          toast.success(`Clone “${clone.nome}” criado em Sandbox`, clone.id);
          router.push(`/agentes/${encodeURIComponent(clone.id)}`);
        }}
      />
      <DeleteAgentModal
        agente={apagando ? agente : null}
        agentes={agentes}
        onClose={() => setApagando(false)}
        onApagado={(resultado, apagado) => {
          setApagando(false);
          toast.success(
            resultado.modo === "tombstone" ? `“${apagado.nome}” ocultado nesta Organização` : `“${apagado.nome}” apagado`,
          );
          router.push("/hierarquia");
        }}
      />
    </>
  );
}
