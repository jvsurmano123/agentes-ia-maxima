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
import {
  CANONICAL_AGENT_IDS,
  type AgentTrainingConfig,
  type CampoAjustavel,
  type EffectiveAgent,
  type ImpactoModelo,
  type SecaoTreinamento,
  type VoltarAoPadraoRequest,
} from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { api } from "@/lib/api";
import {
  ROTULOS_EQUIPE,
  ROTULOS_SECOES_TREINAMENTO,
  equipeDaCamada,
  hrefAgenteNaCamada,
  hrefStudio,
  rotuloVoltar,
  type EscopoStudio,
} from "@/lib/equipes";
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
import { HerancaAviso, MarcaAjuste } from "./HerancaControles";
import { ImpactoModeloModal } from "./ImpactoModeloModal";
import { PromoverAgenteModal, TestarNaFazendaModal } from "./PromoverAgenteModal";
import { PropertiesPanel } from "./PropertiesPanel";
import { SkillsPanel } from "./SkillsPanel";
import { HerancaBadge, StatusAgenteBadge } from "./StudioBadges";
import { TrainingEditor } from "./TrainingEditor";

type Aba = "treinamento" | "pops";

/** Prévia de impacto aberta antes de salvar no Modelo Fazenda. */
interface EstadoImpacto {
  carregando: boolean;
  dados: ImpactoModelo | null;
  erro: ApiErrorInfo | null;
}

function IconeAgente({ agente }: { agente: EffectiveAgent }) {
  if (agente.id === CANONICAL_AGENT_IDS.ORQUESTRADOR) return <Waypoints size={17} />;
  if (agente.id === CANONICAL_AGENT_IDS.AUDITOR_CROSS_MODEL) return <ShieldCheck size={17} />;
  if (agente.id === CANONICAL_AGENT_IDS.ARQUITETO_AGENTES) return <PencilRuler size={17} />;
  return <Bot size={17} />;
}

function copiarCampo<K extends keyof AgenteRascunho>(destino: AgenteRascunho, origem: AgenteRascunho, campo: K) {
  destino[campo] = origem[campo];
}

function copiarSecao<K extends SecaoTreinamento>(destino: AgentTrainingConfig, origem: AgentTrainingConfig, secao: K) {
  destino[secao] = origem[secao];
}

/**
 * Depois de "Voltar ao Modelo/Padrão", só as partes desfeitas voltam ao valor herdado; o resto do
 * rascunho (edições ainda não salvas) fica como estava.
 */
function rascunhoAposVoltar(atual: AgenteRascunho, novo: EffectiveAgent, input: VoltarAoPadraoRequest): AgenteRascunho {
  const base = rascunhoDoAgente(novo);
  if (input.tudo) return base;
  const proximo: AgenteRascunho = { ...atual, trainingConfig: { ...atual.trainingConfig } };
  for (const campo of input.campos ?? []) {
    if (campo in base) copiarCampo(proximo, base, campo as keyof AgenteRascunho);
  }
  for (const secao of input.secoes ?? []) copiarSecao(proximo.trainingConfig, base.trainingConfig, secao);
  if (input.status) proximo.status = base.status;
  return proximo;
}

const ONDE_VALE: Record<"maxima" | "modelo_fazenda" | "fazenda", string> = {
  maxima: "vale na próxima mensagem, sem restart.",
  modelo_fazenda: "vale na hora para as fazendas que seguem o Modelo.",
  fazenda: "vale só nesta fazenda, já na próxima mensagem.",
};

export function AgentInspector({ agentId, escopo = "organizacao" }: { agentId: string; escopo?: EscopoStudio }) {
  const router = useRouter();
  const toast = useToast();
  const { activeOrg, organizacoes, setActiveOrgId, source } = useOrg();
  const offline = source !== "live";
  // O Modelo Fazenda só existe na Organização interna (uma fazenda não tem Modelo).
  const camada: EscopoStudio = activeOrg.tipo === "interna" ? escopo : "organizacao";
  const equipe = equipeDaCamada(activeOrg.tipo, camada);
  const noModelo = camada === "modelo_fazenda";
  const [agente, setAgente] = useState<EffectiveAgent | null>(null);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [rascunho, setRascunho] = useState<AgenteRascunho | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [recarga, setRecarga] = useState(0);
  const [motivoAusente, setMotivoAusente] = useState<string | undefined>(undefined);
  const [aba, setAba] = useState<Aba>("treinamento");
  const [jsonValido, setJsonValido] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [clonando, setClonando] = useState(false);
  const [apagando, setApagando] = useState(false);
  /** Parte sendo desfeita: `campo:<nome>`, `secao:<nome>`, `status` ou `tudo`. */
  const [voltando, setVoltando] = useState<string | null>(null);
  const [impacto, setImpacto] = useState<EstadoImpacto | null>(null);
  const [promovendo, setPromovendo] = useState(false);
  const [popsExclusivos, setPopsExclusivos] = useState<string[]>([]);
  const [testando, setTestando] = useState(false);

  useEffect(() => {
    let ativo = true;
    setCarregando(true);
    void (async () => {
      const [detalhe, lista] = await Promise.all([
        api.obterAgente(activeOrg.id, agentId, camada),
        api.listarAgentes(activeOrg.id, camada),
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
  }, [activeOrg.id, agentId, camada, recarga]);

  const fazendas = useMemo(
    () => organizacoes.filter((org) => org.tipo === "cliente" && org.ativa !== false),
    [organizacoes],
  );
  const patch = useMemo(() => (agente && rascunho ? calcularPatchAgente(agente, rascunho) : {}), [agente, rascunho]);
  const alterados = camposAlterados(patch);
  const sujo = alterados.length > 0;
  const problemasTreino = rascunho ? validarTreinamento(rascunho.trainingConfig) : [];
  const treinoSujo = alterados.includes("trainingConfig");
  const rotulosAlterados = alterados.map((campo) => ROTULOS_CAMPOS_AGENTE[campo] ?? campo).join(", ");

  useEffect(() => {
    if (!sujo) return;
    const aviso = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sujo]);

  const atualizarRascunho = useCallback((parcial: Partial<AgenteRascunho>) => {
    setRascunho((atual) => (atual ? { ...atual, ...parcial } : atual));
  }, []);

  /** Grava o rascunho na camada atual (no Modelo, depois da prévia de impacto). */
  const gravar = useCallback(
    async (aplicarEmTodas = false) => {
      if (!agente) return;
      setSalvando(true);
      setErroApi(null);
      const corpo = noModelo && aplicarEmTodas ? { ...patch, aplicarEmTodas: true } : patch;
      const resultado = await api.atualizarAgente(activeOrg.id, agente.id, corpo, camada);
      setSalvando(false);
      setImpacto(null);
      if (!resultado.ok) {
        setErroApi(resultado.error);
        toast.error("Alterações não salvas", resumoErro(resultado.error));
        return;
      }
      setAgente(resultado.data);
      setRascunho(rascunhoDoAgente(resultado.data));
      setAgentes((atual) => atual.map((item) => (item.id === resultado.data.id ? resultado.data : item)));
      const ondeVale =
        noModelo && aplicarEmTodas
          ? "vale na hora para todas as fazendas, inclusive as que tinham ajuste próprio nestas partes."
          : ONDE_VALE[equipe];
      toast.success("Alterações salvas", `${rotulosAlterados} · ${ondeVale}`);
    },
    [activeOrg.id, agente, camada, equipe, noModelo, patch, rotulosAlterados, toast],
  );

  const salvar = useCallback(async () => {
    if (!agente || !sujo || salvando || impacto) return;
    if (!jsonValido || problemasTreino.length > 0) {
      setAba("treinamento");
      toast.error("Revise o Treinamento", problemasTreino[0]?.mensagem ?? "Parâmetros customizados com JSON inválido.");
      return;
    }
    if (rascunho && (rascunho.nome.trim().length < 2 || rascunho.descricao.trim().length < 5)) {
      toast.error("Nome e descrição são obrigatórios", "Nome com 2+ caracteres e descrição com 5+.");
      return;
    }
    if (!noModelo) {
      await gravar();
      return;
    }
    // Modelo Fazenda: antes de gravar, mostra quais fazendas recebem a mudança e quais têm ajuste próprio.
    setImpacto({ carregando: true, dados: null, erro: null });
    const previa = await api.impactoAgente(activeOrg.id, agente.id, patch);
    setImpacto(
      previa.ok
        ? { carregando: false, dados: previa.data, erro: null }
        : { carregando: false, dados: null, erro: previa.error },
    );
  }, [activeOrg.id, agente, gravar, impacto, jsonValido, noModelo, patch, problemasTreino, rascunho, salvando, sujo, toast]);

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

  /** "Voltar ao Modelo/Padrão" de uma parte (campo, seção, status) ou do ajuste inteiro. */
  const voltar = useCallback(
    async (chave: string, input: VoltarAoPadraoRequest, parte: string) => {
      if (!agente || voltando || offline) return;
      if (input.tudo && sujo) {
        toast.error("Há alterações não salvas", "Salve ou descarte as alterações antes de desfazer o ajuste inteiro.");
        return;
      }
      setVoltando(chave);
      setErroApi(null);
      const resultado = await api.voltarAoPadrao(activeOrg.id, agente.id, input, camada);
      setVoltando(null);
      if (!resultado.ok) {
        setErroApi(resultado.error);
        toast.error(`${rotuloVoltar(equipe)}: não foi possível`, resumoErro(resultado.error));
        return;
      }
      const novo = resultado.data;
      setAgente(novo);
      setAgentes((atual) => atual.map((item) => (item.id === novo.id ? novo : item)));
      setRascunho((atual) => (atual ? rascunhoAposVoltar(atual, novo, input) : rascunhoDoAgente(novo)));
      toast.success(
        `${rotuloVoltar(equipe)}: ${parte}`,
        equipe === "fazenda" ? "Volta a seguir o Modelo Fazenda." : "Volta a seguir o padrão do repositório.",
      );
    },
    [activeOrg.id, agente, camada, equipe, offline, sujo, toast, voltando],
  );

  const voltarCampo = useCallback(
    (campo: CampoAjustavel) =>
      void voltar(`campo:${campo}`, { campos: [campo] }, ROTULOS_CAMPOS_AGENTE[campo] ?? campo),
    [voltar],
  );
  const voltarSecao = useCallback(
    (secao: SecaoTreinamento) => void voltar(`secao:${secao}`, { secoes: [secao] }, ROTULOS_SECOES_TREINAMENTO[secao]),
    [voltar],
  );
  const voltarStatus = useCallback(() => void voltar("status", { status: true }, "Status"), [voltar]);

  async function abrirPromocao() {
    if (!agente) return;
    const grupo = new Set([
      agente.id,
      ...agentes
        .filter((item) => item.parentDirectorId === agente.id && item.heranca?.estado === "exclusivo")
        .map((item) => item.id),
    ]);
    const resposta = await api.listarSkills(activeOrg.id);
    setPopsExclusivos(
      resposta.data
        .filter((skill) => grupo.has(skill.agentId) && (skill.heranca ? skill.heranca.estado === "exclusivo" : skill.source === "custom"))
        .map((skill) => skill.name),
    );
    setPromovendo(true);
  }

  function testar() {
    if (!agente) return;
    if (!noModelo) {
      router.push(linkPlaygroundAgente(agente.id));
      return;
    }
    if (sujo) {
      toast.error("Há alterações não salvas", "Salve ou descarte as alterações antes de testar numa fazenda.");
      return;
    }
    setTestando(true);
  }

  function descartar() {
    if (!agente) return;
    setRascunho(rascunhoDoAgente(agente));
    setJsonValido(true);
    setErroApi(null);
  }

  const crumbsBase = noModelo
    ? [
        { label: "Studio de Agentes", href: hrefStudio("organizacao") },
        { label: ROTULOS_EQUIPE.modelo_fazenda, href: hrefStudio("modelo_fazenda") },
      ]
    : [{ label: "Studio de Agentes", href: hrefStudio("organizacao") }];
  const ondeEsta = noModelo ? "no Modelo Fazenda" : `em ${activeOrg.nome}`;

  if (carregando) {
    return (
      <>
        <Topbar crumbs={[...crumbsBase, { label: agentId }]} />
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
        <Topbar crumbs={[...crumbsBase, { label: agentId }]} />
        <div className="canvas-scroll">
          <div className="empty">
            <Bot size={22} />
            <span className="empty-title">Agente não encontrado</span>
            <span>
              <code>{agentId}</code> não existe ou está oculto {ondeEsta}.
              {motivoAusente ? ` ${motivoAusente}` : ""}
            </span>
            <Link href={hrefStudio(camada)} className="btn" style={{ marginTop: 8 }}>
              Voltar ao Studio de Agentes
            </Link>
          </div>
        </div>
      </>
    );
  }

  const estrutural = agente.isStructural;
  const diretor = agente.parentDirectorId ? agentes.find((item) => item.id === agente.parentDirectorId) : undefined;
  const heranca = agente.heranca;
  const camposAjustados = new Set(heranca?.camposAjustados ?? []);
  const especialistasExclusivos = agentes.filter(
    (item) => item.parentDirectorId === agente.id && item.heranca?.estado === "exclusivo",
  );
  const travadoVoltar = offline || salvando;

  return (
    <>
      <Topbar
        crumbs={[
          ...crumbsBase,
          ...(diretor ? [{ label: diretor.nome, href: hrefAgenteNaCamada(diretor.id, camada) }] : []),
          { label: agente.nome },
        ]}
        actions={
          <>
            {sujo ? (
              <span className="row text-2 text-sm" style={{ gap: 6, marginRight: 4 }}>
                <span className="dirty-dot" aria-hidden="true" /> Não salvo
              </span>
            ) : null}
            <button
              type="button"
              className="btn"
              onClick={testar}
              title={noModelo ? "Escolha a fazenda onde testar" : "Abrir no Playground"}
            >
              <FlaskConical size={14} /> Testar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void salvar()}
              disabled={!sujo || salvando || offline || !jsonValido}
              title={noModelo ? "Salvar no Modelo Fazenda (mostra o impacto antes)" : "Salvar alterações (Ctrl+S)"}
            >
              {salvando ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
              {noModelo ? " Salvar no Modelo" : " Salvar alterações"}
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
                {heranca ? <HerancaBadge heranca={heranca} equipe={equipe} ocultarPadrao /> : null}
                {(["nome", "descricao"] as const)
                  .filter((campo) => camposAjustados.has(campo))
                  .map((campo) => (
                    <span key={campo} className="chip">
                      {ROTULOS_CAMPOS_AGENTE[campo]} ajustado
                      <MarcaAjuste
                        ajustado
                        equipe={equipe}
                        parte={ROTULOS_CAMPOS_AGENTE[campo] ?? campo}
                        onVoltar={() => voltarCampo(campo)}
                        desabilitado={travadoVoltar}
                        voltando={voltando === `campo:${campo}`}
                      />
                    </span>
                  ))}
                {estrutural ? (
                  <span className="chip" title="Agente estrutural de Nível 0">
                    <Lock size={11} /> Estrutural · protegido
                  </span>
                ) : null}
                {agente.status === "sandbox" ? (
                  <span className="text-3 text-sm">
                    Em Sandbox o Diretor não delega para ele —{" "}
                    {noModelo ? (
                      "teste no Playground de uma fazenda."
                    ) : (
                      <>
                        <Link href={linkPlaygroundAgente(agente.id)} className="text-2" style={{ textDecoration: "underline" }}>
                          teste direto no Playground
                        </Link>
                        .
                      </>
                    )}{" "}
                    Aprovar um pedido antigo de ativação só registra a decisão: para ativar, mude o Status.
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <HerancaAviso
            agente={agente}
            equipe={equipe}
            desabilitado={offline || salvando}
            voltando={voltando === "tudo"}
            onVoltarTudo={() => void voltar("tudo", { tudo: true }, "todos os ajustes")}
            onPromover={() => void abrirPromocao()}
          />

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
                equipe={heranca ? equipe : undefined}
                secoesAjustadas={heranca?.secoesAjustadas}
                onVoltarSecao={voltarSecao}
                voltando={voltando}
              />
            ) : (
              <SkillsPanel orgId={activeOrg.id} agente={agente} escopo={camada} equipe={equipe} />
            )}
          </div>

          {sujo ? (
            <div className="savebar is-dirty" role="region" aria-label="Alterações pendentes">
              <span className="dirty-dot" aria-hidden="true" />
              <span className="truncate">
                <strong>
                  {alterados.length} {alterados.length === 1 ? "alteração não salva" : "alterações não salvas"}
                </strong>
                <span className="text-2"> · {rotulosAlterados}</span>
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
                  {salvando ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
                  {noModelo ? " Salvar no Modelo" : " Salvar alterações"}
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
          equipe={equipe}
          onVoltarCampo={voltarCampo}
          onVoltarStatus={voltarStatus}
          voltando={voltando}
        />
      </div>

      <ImpactoModeloModal
        open={impacto !== null}
        alvo={`no agente ${agente.nome}`}
        impacto={impacto?.dados ?? null}
        carregando={impacto?.carregando ?? false}
        erro={impacto?.erro ?? null}
        salvando={salvando}
        hrefFazenda={(fazenda) => `${hrefAgenteNaCamada(agente.id, "organizacao")}?org=${encodeURIComponent(fazenda.organizationId)}`}
        onCancelar={() => setImpacto(null)}
        onConfirmar={(aplicarEmTodas) => void gravar(aplicarEmTodas)}
      />
      <PromoverAgenteModal
        agente={promovendo ? agente : null}
        orgId={activeOrg.id}
        totalFazendas={fazendas.length}
        popsExclusivos={popsExclusivos}
        especialistasExclusivos={especialistasExclusivos}
        onClose={() => setPromovendo(false)}
        onPromovido={(resultado) => {
          setPromovendo(false);
          const extras = resultado.agentes.length - 1;
          toast.success(
            `“${agente.nome}” agora é do Modelo Fazenda`,
            `Vale para todas as fazendas${extras > 0 ? `, com ${extras} especialista(s)` : ""}${
              resultado.pops.length > 0 ? ` e ${resultado.pops.length} POP(s)` : ""
            }. Nesta fazenda ele segue igual, agora herdado do Modelo.`,
          );
          setRecarga((valor) => valor + 1);
        }}
      />
      <TestarNaFazendaModal
        open={testando}
        fazendas={fazendas}
        agenteNome={agente.nome}
        onClose={() => setTestando(false)}
        onEscolher={(fazenda) => {
          setTestando(false);
          setActiveOrgId(fazenda.id);
          router.push(linkPlaygroundAgente(agente.id));
        }}
      />
      <CloneAgentModal
        agente={clonando ? agente : null}
        agentes={agentes}
        escopo={camada}
        onClose={() => setClonando(false)}
        onClonado={(clone) => {
          setClonando(false);
          toast.success(`Clone “${clone.nome}” criado em Sandbox`, clone.id);
          router.push(hrefAgenteNaCamada(clone.id, camada));
        }}
      />
      <DeleteAgentModal
        agente={apagando ? agente : null}
        agentes={agentes}
        escopo={camada}
        equipe={equipe}
        onClose={() => setApagando(false)}
        onApagado={(resultado, apagado) => {
          setApagando(false);
          const onde = equipe === "fazenda" ? "nesta fazenda" : equipe === "modelo_fazenda" ? "no Modelo Fazenda" : "na Máxima";
          toast.success(resultado.modo === "tombstone" ? `“${apagado.nome}” ocultado ${onde}` : `“${apagado.nome}” apagado`);
          router.push(hrefStudio(camada));
        }}
      />
    </>
  );
}
